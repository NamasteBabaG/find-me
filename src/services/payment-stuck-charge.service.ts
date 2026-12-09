import { createHash } from "node:crypto";
import type { Container } from "./container";
import { noticeRecipients } from "@/domain/team-notices";
import { checkPayPlusCharge, payPlusDashboardRefundHeld, type PayPlusChargeCheck } from "./payment-charge-reconciliation.service";

/**
 * payment-stuck/v1 (Keren, 2026-12-08). On 2026-12-07 a parent paid, PayPlus's signed callback was refused ten times in
 * 45 minutes, then PayPlus stopped. The order stayed PENDING, the money stayed taken, and nobody here knew.
 *
 * The cron asks PayPlus's own transaction view about PayPlus orders still unpaid here, and tells the team (ALERT_EMAILS
 * and FINANCE_EMAILS) when it shows a charge, or something a person must look at. It only tells: it never marks an
 * order paid, never refunds, never starts a world (CLAUDE.md rule 3: the webhook is the truth for payment).
 *
 * Each order is asked at most CHECKS times, at 15 minutes, 30, 1h, 2h ... 32h after it was created (doubling), so an
 * abandoned checkout costs eight read-only calls, not one a minute. One compact marker row per order keeps the count;
 * a compare-and-set on it means two overlapping ticks never ask PayPlus about the same order twice.
 */
export const STUCK_AFTER_MS = 15 * 60_000;
export const SCAN_WINDOW_MS = 48 * 60 * 60_000;
export const CHECKS = 8;
const PER_TICK = 5;
const ORDERS_READ = 50;
/** A PayPlus call is bounded at 20s (PayPlusProvider.timeoutMs); start one only if it can finish. */
const CALL_MIN_MS = 21_000;
const ACTION = "payment:stuck-charge-scan";
const ALERT_EVIDENCE: ReadonlySet<PayPlusChargeCheck> = new Set<PayPlusChargeCheck>(["matching-charge", "review"]);

type Marker = { version: "payment-stuck/v1"; checks: number; lastEvidence: PayPlusChargeCheck | null; alert: "none" | "due" | "sent" };
const markerId = (orderId: string) => `aud_psc_${createHash("sha256").update(orderId).digest("hex").slice(0, 40)}`;
const parse = (json: string | null | undefined): Marker | null => {
  try {
    const value = JSON.parse(json ?? "") as Partial<Marker>;
    return value?.version === "payment-stuck/v1" && Number.isInteger(value.checks) && ["none", "due", "sent"].includes(value.alert as string)
      ? value as Marker : null;
  } catch { return null; }
};
/** The age at which check number `checks + 1` is due: 15 minutes, then doubling. */
export const nextCheckAgeMs = (checks: number) => STUCK_AFTER_MS * 2 ** checks;

export type StuckScanOutcome = { checked: number; alerted: number };

export async function alertStuckPayPlusCharges(c: Container, options: { deadlineAt: number; now?: number }): Promise<StuckScanOutcome> {
  const outcome: StuckScanOutcome = { checked: 0, alerted: 0 };
  // Without PayPlus, or without anyone to tell, there is nothing to ask.
  if (c.payment.id !== "payplus" || !c.payment.lookupCheckoutCharge || !noticeRecipients(c, "payment-stuck-charged").length) return outcome;
  const now = options.now ?? Date.now();
  const orders = await c.db.order.findMany({ where: { provider: "payplus", paymentStatus: { in: ["PENDING", "FAILED"] }, paidAt: null, refundedAt: null,
    checkoutUrl: { not: null }, providerPaymentId: { not: null }, createdAt: { gte: new Date(now - SCAN_WINDOW_MS), lte: new Date(now - STUCK_AFTER_MS) } },
    orderBy: { createdAt: "asc" }, take: ORDERS_READ, select: { id: true, gameId: true, createdAt: true } });
  for (const order of orders) {
    if (outcome.checked >= PER_TICK) break;
    const id = markerId(order.id);
    const row = await c.db.auditLog.findUnique({ where: { id }, select: { metaJson: true } });
    const marker = row ? parse(row.metaJson) : null;
    if (row && !marker) continue; // Not ours to interpret: leave it for a person.
    if (marker?.alert === "sent") continue;
    if (marker?.alert === "due") {
      // A charge already seen; only the notice is owed. No second question to PayPlus.
      if (await tell(c, order, marker.lastEvidence)) {
        await c.db.auditLog.updateMany({ where: { id, metaJson: row!.metaJson }, data: { metaJson: JSON.stringify({ ...marker, alert: "sent" }) } });
        outcome.alerted++;
      }
      continue;
    }
    const checks = marker?.checks ?? 0;
    if (checks >= CHECKS || now - order.createdAt.getTime() < nextCheckAgeMs(checks)) continue;
    // A person already holds this checkout for a dashboard refund: they know.
    if (await payPlusDashboardRefundHeld(c.db, order.id)) continue;
    if (options.deadlineAt - Date.now() < CALL_MIN_MS) break;

    // Claim this check before asking, so an overlapping tick skips it.
    const claimed: Marker = { version: "payment-stuck/v1", checks: checks + 1, lastEvidence: marker?.lastEvidence ?? null, alert: "none" };
    if (row) {
      const won = await c.db.auditLog.updateMany({ where: { id, metaJson: row.metaJson }, data: { metaJson: JSON.stringify(claimed) } });
      if (won.count !== 1) continue;
    } else {
      try {
        await c.db.auditLog.create({ data: { id, actorType: "SYSTEM", action: ACTION, entityType: "Order", entityId: order.id, metaJson: JSON.stringify(claimed) } });
      } catch (error) {
        if ((error as { code?: string }).code === "P2002") continue;
        throw error;
      }
    }
    outcome.checked++;
    const evidence = await checkPayPlusCharge(c, { gameId: order.gameId, orderId: order.id }).catch(() => "unavailable" as const);
    const seen: Marker = { ...claimed, lastEvidence: evidence, alert: ALERT_EVIDENCE.has(evidence) ? "due" : "none" };
    await c.db.auditLog.updateMany({ where: { id, metaJson: JSON.stringify(claimed) }, data: { metaJson: JSON.stringify(seen) } });
    if (seen.alert === "due" && await tell(c, order, evidence)) {
      await c.db.auditLog.updateMany({ where: { id, metaJson: JSON.stringify(seen) }, data: { metaJson: JSON.stringify({ ...seen, alert: "sent" }) } });
      outcome.alerted++;
    }
  }
  return outcome;
}

const EVIDENCE_TEXT: Partial<Record<PayPlusChargeCheck, string>> = {
  "matching-charge": "PayPlus מראים חיוב מאושר אחד, בסכום ובמטבע של ההזמנה, והאתר לא קיבל עליו אישור תקין.",
  review: "PayPlus מראים עבור ההזמנה משהו שדורש עין: יותר מעסקה אחת, או עסקה שלא תואמת לסכום, למטבע או לסוג.",
};

/**
 * True once every recipient was dealt with: sent, stored for the cron's retry, already told, or no longer owed (the
 * order settled since). False when the bounded send stopped early, so the next tick finishes it without asking PayPlus.
 */
async function tell(c: Container, order: { id: string; gameId: string }, evidence: PayPlusChargeCheck | null): Promise<boolean> {
  const { sendAdminAlert } = await import("./admin-alert.service");
  const result = await sendAdminAlert(c, { gameId: order.gameId, kind: "payment-stuck-charged", orderId: order.id,
    problems: [EVIDENCE_TEXT[evidence ?? "review"] ?? EVIDENCE_TEXT.review!] }, { deadlineAt: Date.now() + 10_000 });
  return result.sent.length + result.failed.length + result.skipped.length >= noticeRecipients(c, "payment-stuck-charged").length;
}

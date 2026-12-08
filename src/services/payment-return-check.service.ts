import { createHash } from "node:crypto";
import type { Container } from "./container";
import { canCheckPayPlusCharge, payPlusDashboardRefundHeld } from "./payment-charge-reconciliation.service";
import { settleReturnedCharge } from "./order.service";

/**
 * payment-return/v1 (Guy, 2026-12-08). A parent back from PayPlus's page used to wait for PayPlus's callback, which in
 * the first real purchases arrived about a minute late and never matched the stored checkout reference. While the
 * parent waits on /creating, the page asks this service, and it asks PayPlus's transaction view directly. It settles
 * only on the provider's own "matching-charge" with the charge's transaction id (settleReturnedCharge); every other
 * answer leaves the order to the callback and to the stuck-charge scan.
 *
 * Bounded per order: CHECKS calls at most, at least MIN_GAP_MS apart, and only while the checkout is RECENT. A fresh
 * order is the case this is for: the risk named against settling without a callback (a refund made in PayPlus's own
 * dashboard, which the view does not prove absent) needs a person and time, and a held checkout is never touched.
 */
export const RETURN_CHECKS = 12;
export const RETURN_MIN_GAP_MS = 2_000;
export const RETURN_WINDOW_MS = 30 * 60_000;
const VERSION = "payment-return/v1";
const ACTION = "payment:return-view";

export type ReturnCheck = "paid" | "pending" | "not-pending" | "unavailable";

type Marker = { version: typeof VERSION; checks: number; lastAt: number; lastEvidence: string | null };

export function returnCheckMarkerId(orderId: string): string {
  return "aud_prv_" + createHash("sha256").update(orderId).digest("hex").slice(0, 40);
}

function parse(meta: string | null): Marker | null {
  try {
    const m = JSON.parse(meta ?? "") as Partial<Marker>;
    return m.version === VERSION && Number.isSafeInteger(m.checks) && Number.isFinite(m.lastAt) ? m as Marker : null;
  } catch { return null; }
}

/** Claim one provider read for this order, or say why not. Two tabs polling at once ask PayPlus once. */
async function claim(c: Container, orderId: string, now: number): Promise<Marker | null> {
  const id = returnCheckMarkerId(orderId);
  const existing = await c.db.auditLog.findUnique({ where: { id }, select: { metaJson: true } });
  if (!existing) {
    const first: Marker = { version: VERSION, checks: 1, lastAt: now, lastEvidence: null };
    try {
      await c.db.auditLog.create({ data: { id, actorType: "SYSTEM", actorId: null,action: ACTION, entityType: "Order",
        entityId: orderId, metaJson: JSON.stringify(first) } });
      return first;
    } catch { return null; }
  }
  const marker = parse(existing.metaJson);
  if (!marker || marker.checks >= RETURN_CHECKS || now - marker.lastAt < RETURN_MIN_GAP_MS) return null;
  const next: Marker = { ...marker, checks: marker.checks + 1, lastAt: now };
  const won = await c.db.auditLog.updateMany({ where: { id, metaJson: existing.metaJson }, data: { metaJson: JSON.stringify(next) } });
  return won.count === 1 ? next : null;
}

async function remember(c: Container, orderId: string, marker: Marker, evidence: string) {
  await c.db.auditLog.update({ where: { id: returnCheckMarkerId(orderId) }, data: { metaJson: JSON.stringify({ ...marker, lastEvidence: evidence }) } })
    .catch(() => { /* The marker only bounds the reads; a lost note changes nothing. */ });
}

export async function checkReturnedPayment(c: Container, gameId: string, opts: { now?: number } = {}): Promise<ReturnCheck> {
  const now = opts.now ?? Date.now();
  if (c.payment.id !== "payplus" || !c.payment.findCheckoutCharge) return "unavailable";
  const game = await c.db.game.findUnique({ where: { id: gameId }, select: { status: true, deletedAt: true } });
  if (!game || game.deletedAt) return "not-pending";
  if (game.status !== "CHECKOUT_PENDING") return game.status === "PACKAGE_SELECTED" || game.status === "PAYMENT_FAILED" ? "not-pending" : "paid";
  const order = await c.db.order.findFirst({ where: { gameId, provider: "payplus", createdAt: { gte: new Date(now - RETURN_WINDOW_MS) } },
    orderBy: { createdAt: "desc" } });
  if (!order || !canCheckPayPlusCharge(order) || order.paymentStatus !== "PENDING") return "not-pending";
  if (await payPlusDashboardRefundHeld(c.db, order.id)) return "not-pending";
  const marker = await claim(c, order.id, now);
  if (!marker) return "pending";
  const found = await c.payment.findCheckoutCharge({ orderId: order.id, amountAgorot: order.amountAgorot, currency: order.currency })
    .catch(() => ({ evidence: "unavailable" as const, transactionUid: undefined }));
  await remember(c, order.id, marker, found.evidence);
  if (found.evidence !== "matching-charge" || !found.transactionUid) return found.evidence === "unavailable" ? "unavailable" : "pending";
  const settled = await settleReturnedCharge(c, order.id, found.transactionUid).catch(() => null);
  if (!settled || settled.status !== 200) return "pending";
  const after = await c.db.game.findUnique({ where: { id: gameId }, select: { status: true } });
  return after && after.status !== "CHECKOUT_PENDING" ? "paid" : "pending";
}

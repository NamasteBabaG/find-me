import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Container } from "./container";
import { isAfterPayment, isGameStatus } from "@/domain/order-state";
import { canCheckPayPlusCharge, checkPayPlusCharge, payPlusDashboardRefundHeld } from "./payment-charge-reconciliation.service";

/** Bounded provider reads help a returning parent while the signed payment callback is in flight. */
export const RETURN_CHECKS = 12;
export const RETURN_MIN_GAP_MS = 2_000;
export const RETURN_WINDOW_MS = 30 * 60_000;
const VERSION = "payment-return/v1";
const ACTION = "payment:return-view";
const OBSERVE_ACTION = "payment:return-observe";
const OBSERVE_CALLS_PER_MINUTE = 3;

export type ReturnCheck = "paid" | "charge-seen" | "pending" | "not-pending" | "unavailable";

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
  await c.db.auditLog.updateMany({ where: { id: returnCheckMarkerId(orderId), metaJson: JSON.stringify(marker) },
    data: { metaJson: JSON.stringify({ ...marker, lastEvidence: evidence }) } })
    .catch(() => { /* The marker only bounds the reads; a lost note changes nothing. */ });
}

export async function checkReturnedPayment(c: Container, gameId: string, opts: { now?: number } = {}): Promise<ReturnCheck> {
  const now = opts.now ?? Date.now();
  if (c.payment.id !== "payplus" || !c.payment.lookupCheckoutCharge) return "unavailable";
  const game = await c.db.game.findUnique({ where: { id: gameId }, select: { status: true, deletedAt: true } });
  if (!game || game.deletedAt) return "not-pending";
  if (game.status !== "CHECKOUT_PENDING") return isGameStatus(game.status) && isAfterPayment(game.status) ? "paid" : "not-pending";
  const order = await c.db.order.findFirst({ where: { gameId, provider: "payplus", createdAt: { gte: new Date(now - RETURN_WINDOW_MS) } },
    orderBy: { createdAt: "desc" } });
  if (!order || !canCheckPayPlusCharge(order) || order.paymentStatus !== "PENDING") return "not-pending";
  if (await payPlusDashboardRefundHeld(c.db, order.id)) return "not-pending";
  const marker = await claim(c, order.id, now);
  if (!marker) return "pending";
  const evidence = await checkPayPlusCharge(c, { gameId, orderId: order.id }).catch(() => "unavailable" as const);
  await remember(c, order.id, marker, evidence);
  if (evidence === "matching-charge") return "charge-seen";
  if (evidence === "not-pending") {
    const current = await c.db.game.findUnique({ where: { id: gameId }, select: { status: true, deletedAt: true } });
    return current && !current.deletedAt && isGameStatus(current.status) && isAfterPayment(current.status) ? "paid" : "not-pending";
  }
  return evidence === "unavailable" ? "unavailable" : "pending";
}

/** Reserve both limits in the database before calling PayPlus. A failed or uncertain claim is never used. */
async function claimObservation(c: Container, orderId: string): Promise<boolean> {
  try {
    await c.db.$transaction(async tx => {
      // Reuse the base return-check key. A prior View check or another observer owns the order permanently.
      const marker = await tx.auditLog.create({ data: {
        id: returnCheckMarkerId(orderId), actorType: "SYSTEM", action: OBSERVE_ACTION, entityType: "Order", entityId: orderId,
      }, select: { createdAt: true } });
      // Use the database's clock across instances. Serializable isolation makes concurrent inserts and this count
      // atomic, including for different orders. Over budget, roll back the new marker so a later visit can try again.
      const count = await tx.auditLog.count({ where: {
        entityType: "Order", action: OBSERVE_ACTION, createdAt: { gt: new Date(marker.createdAt.getTime() - 60_000) },
      } });
      if (count > OBSERVE_CALLS_PER_MINUTE) throw new Error("Payment observation budget exhausted");
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 1_000, timeout: 2_000 });
    return true;
  } catch {
    return false;
  }
}

/** Observe a recent checkout. Only a committed AuditLog marker survives the call. */
export async function observeReturnedPayment(c: Container, gameId: string): Promise<void> {
  if (c.payment.id !== "payplus" || !c.payment.observeCheckoutReturn) return;
  const order = await c.db.order.findFirst({
    where: { gameId, game: { deletedAt: null }, provider: "payplus", checkoutUrl: { not: null },
      providerPaymentId: { not: null }, paymentStatus: { in: ["PENDING", "FAILED", "PAID", "REFUNDED"] },
      createdAt: { gte: new Date(Date.now() - RETURN_WINDOW_MS) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, amountAgorot: true, currency: true, paidAt: true, providerPaymentId: true },
  });
  if (!order || !await claimObservation(c, order.id)) return;
  // The webhook replaces the page identifier with the charge identifier. Use View if that already happened.
  const observation = await c.payment.observeCheckoutReturn({ orderId: order.id, amountAgorot: order.amountAgorot,
    currency: order.currency, checkoutSessionId: order.paidAt ? undefined : order.providerPaymentId ?? undefined });
  console.info(`[${OBSERVE_ACTION}]`, { orderId: order.id, gameId,
    source: observation.source, shape: observation.shape, decision: observation.decision });
}

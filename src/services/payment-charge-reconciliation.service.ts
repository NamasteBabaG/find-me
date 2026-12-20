import { withTransactionRetry } from "../infra/db/retry-write-conflict";
import { Prisma, type Order } from "@prisma/client";
import type { CheckoutChargeEvidence } from "@/infra/payment/types";
import type { Container } from "./container";
import { checkoutCloseReceiptId, closeReceiptState } from "./checkout-close.service";
import { recordConfirmedOrderRefund } from "./payment-refund.service";
import { audit } from "./audit.service";

export type PayPlusChargeCheck = CheckoutChargeEvidence | "not-pending";
type OrderReference = { gameId: string; orderId: string };
const DASHBOARD_REFUND_HOLD = "payplus_dashboard_refund_hold";
const pendingOrderFields = { id: true, provider: true, paymentStatus: true, paidAt: true, refundedAt: true,
  checkoutUrl: true, providerPaymentId: true, amountAgorot: true, currency: true } as const;

export function canCheckPayPlusCharge(order: Pick<Order, "provider" | "paymentStatus" | "paidAt" | "refundedAt" | "checkoutUrl" | "providerPaymentId">): boolean {
  return order.provider === "payplus" && (order.paymentStatus === "PENDING" || order.paymentStatus === "FAILED")
    && !order.paidAt && !order.refundedAt && !!order.checkoutUrl && !!order.providerPaymentId;
}

/** An admin can search for one saved checkout whose webhook did not arrive. */
export async function checkPayPlusCharge(c: Container, input: OrderReference): Promise<PayPlusChargeCheck> {
  if (c.payment.id !== "payplus" || !c.payment.lookupCheckoutCharge) return "unavailable";
  const where = { id: input.orderId, gameId: input.gameId };
  const order = await c.db.order.findFirst({ where, select: pendingOrderFields });
  if (!order || !canCheckPayPlusCharge(order)) return "not-pending";
  const evidence = await c.payment.lookupCheckoutCharge({ orderId: order.id, amountAgorot: order.amountAgorot, currency: order.currency });
  // Report on the same checkout only. A genuine callback could have settled it while the read was in flight.
  const current = await c.db.order.findFirst({ where, select: pendingOrderFields });
  return current && canCheckPayPlusCharge(current) && current.providerPaymentId === order.providerPaymentId
    && current.checkoutUrl === order.checkoutUrl && current.amountAgorot === order.amountAgorot && current.currency === order.currency
    ? evidence : "not-pending";
}

export async function payPlusDashboardRefundHeld(db: Pick<Prisma.TransactionClient, "auditLog">, orderId: string): Promise<boolean> {
  const receipt = await db.auditLog.findUnique({ where: { id: checkoutCloseReceiptId(orderId) }, select: { metaJson: true } });
  return closeReceiptState(receipt?.metaJson ?? null) === DASHBOARD_REFUND_HOLD;
}

/** Before an out-of-band refund, fence fulfillment against a late signed charge. */
export async function holdForPayPlusDashboardRefund(c: Container, input: OrderReference, adminId: string): Promise<boolean> {
  if (c.payment.id !== "payplus") return false;
  return withTransactionRetry(c.db, async tx => {
    const game = await tx.game.findUnique({ where: { id: input.gameId }, select: { status: true, updatedAt: true, deletedAt: true } });
    if (!game || game.deletedAt || !["CHECKOUT_PENDING", "PAYMENT_FAILED"].includes(game.status)) return false;
    const order = await tx.order.findFirst({ where: { id: input.orderId, gameId: input.gameId }, select: pendingOrderFields });
    if (!order || !canCheckPayPlusCharge(order)) return false;
    const id = checkoutCloseReceiptId(order.id);
    const existing = await tx.auditLog.findUnique({ where: { id }, select: { metaJson: true } });
    if (existing) return closeReceiptState(existing.metaJson) === DASHBOARD_REFUND_HOLD;
    const fence = await tx.game.updateMany({ where: { id: input.gameId, status: game.status, updatedAt: game.updatedAt, deletedAt: null },
      data: { updatedAt: new Date(Math.max(Date.now(), game.updatedAt.getTime() + 1)) } });
    if (fence.count !== 1) return false;
    await tx.auditLog.create({ data: { id, actorType: "ADMIN", actorId: adminId, action: "checkout:close", entityType: "Order", entityId: order.id,
      metaJson: JSON.stringify({ version: "checkout-close/v1", state: DASHBOARD_REFUND_HOLD, orderId: order.id }) } });
    return true;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
}

/** Record a confirmed out-of-band void. An absent or ambiguous provider result never closes the order. */
export async function recordPayPlusDashboardRefund(c: Container, input: OrderReference, actor: { type: "ADMIN"; id: string }): Promise<boolean> {
  if (c.payment.id !== "payplus" || !c.payment.confirmCheckoutCancellation) return false;
  const where = { id: input.orderId, gameId: input.gameId, provider: "payplus" };
  const order = await c.db.order.findFirst({ where, select: pendingOrderFields });
  if (!order || !await payPlusDashboardRefundHeld(c.db, order.id)) return false;
  if (order.paymentStatus === "REFUNDED") return true;
  if (!canCheckPayPlusCharge(order)) return false;
  if (!await c.payment.confirmCheckoutCancellation({ orderId: order.id, amountAgorot: order.amountAgorot, currency: order.currency })) return false;

  return withTransactionRetry(c.db, async tx => {
    const current = await tx.order.findFirst({ where, select: { ...pendingOrderFields, gameId: true } });
    if (!current || !await payPlusDashboardRefundHeld(tx, current.id)) return false;
    if (current.paymentStatus === "REFUNDED") return true;
    if (!canCheckPayPlusCharge(current) || current.checkoutUrl !== order.checkoutUrl
      || current.providerPaymentId !== order.providerPaymentId || current.amountAgorot !== order.amountAgorot || current.currency !== order.currency) return false;
    const game = await tx.game.findUnique({ where: { id: input.gameId }, select: { status: true, updatedAt: true, deletedAt: true } });
    if (!game || game.deletedAt || !["CHECKOUT_PENDING", "PAYMENT_FAILED"].includes(game.status)) return false;
    const fence = await tx.game.updateMany({ where: { id: input.gameId, status: game.status, updatedAt: game.updatedAt, deletedAt: null },
      data: { updatedAt: new Date(Math.max(Date.now(), game.updatedAt.getTime() + 1)) } });
    if (fence.count !== 1) return false;
    await recordConfirmedOrderRefund(c, tx, current, actor);
    await audit(c, actor, "payment:dashboard-refund-recorded", "Order", current.id, { proof: "payplus-full-charge-void" }, tx);
    return true;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
}

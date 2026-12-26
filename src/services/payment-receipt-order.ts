import type { Prisma } from "@prisma/client";
import { productionPaidOrder } from "@/domain/spend-policy";
import { env } from "@/lib/env";
import { receiptOrderId } from "@/lib/receipt-url";
import { payPlusReceiptUrl } from "@/infra/payment/payplus-receipt";
import { payPlusPaymentEventId } from "@/infra/payment/payplus";
import type { PaymentReceiptLookup } from "@/infra/payment/types";
import type { Container } from "./container";
import { noticeDigest } from "./email/durable-notice";

export function paymentReceiptsEnabled() {
  const settings = env();
  return settings.PAYMENT_RECEIPT_EMAIL === "on" && settings.APP_ENV === "production" &&
    settings.PAYMENT_PROVIDER === "payplus" && settings.PAYPLUS_ENVIRONMENT === "live";
}

export const receiptChargeDigest = (userId: string, transactionId: string) => noticeDigest(userId, transactionId);

const settledOrder = {
  id: true, userId: true, gameId: true, provider: true, paymentStatus: true, paidAt: true,
  refundedAt: true, providerPaymentId: true, amountAgorot: true, currency: true, packageTier: true,
  events: { select: { provider: true, providerEventId: true, kind: true } },
} satisfies Prisma.OrderSelect;

/** Financial status for localized feedback. The order ID alone carries no access. */
export async function receiptOrderStatusForOwner(c: Container, orderId: string, userId: string) {
  if (!receiptOrderId(orderId) || c.payment.id !== "payplus" || !paymentReceiptsEnabled()) return null;
  const order = await c.db.order.findFirst({ where: { id: orderId, userId, provider: "payplus", paidAt: { not: null } },
    select: { paymentStatus: true, refundedAt: true } });
  if (order?.paymentStatus === "REFUNDED" && order.refundedAt) return "refunded";
  if (order?.paymentStatus === "PAID" && !order.refundedAt) return "paid";
  return null;
}

export async function findSettledReceiptOrder(c: Container, orderId: string, userId?: string) {
  if (!receiptOrderId(orderId) || c.payment.id !== "payplus" || !c.payment.lookupReceipt || !paymentReceiptsEnabled()) return null;
  const order = await c.db.order.findFirst({ where: { id: orderId, ...(userId === undefined ? {} : { userId }),
    paymentStatus: "PAID", provider: "payplus", refundedAt: null }, select: settledOrder });
  // This is financial access to one specific order. A declined or separately paid sibling order is not its receipt.
  const transactionId = order?.providerPaymentId;
  if (!order?.paidAt || !transactionId || !productionPaidOrder([order], order.userId) ||
      !order.events.some(event => event.kind === "PAID" && event.providerEventId === payPlusPaymentEventId("charge", transactionId))) return null;
  return { ...order, paidAt: order.paidAt, transactionId, chargeSha256: receiptChargeDigest(order.userId, transactionId) };
}

export type SettledReceiptOrder = NonNullable<Awaited<ReturnType<typeof findSettledReceiptOrder>>>;

export async function lookupSettledReceipt(c: Container, order: SettledReceiptOrder, deadlineAt?: number): Promise<PaymentReceiptLookup> {
  try {
    const result = await c.payment.lookupReceipt?.({ transactionId: order.transactionId, paidAt: order.paidAt, deadlineAt });
    if (result?.state === "pending") return result;
    const url = result?.state === "available" ? payPlusReceiptUrl(result.url) : null;
    return url ? { state: "available", url } : { state: "failed" };
  } catch { return { state: "failed" }; }
}

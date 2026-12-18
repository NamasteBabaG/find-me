/**
 * Who may cause the image model to be paid, and how much per day.
 *
 * A QA box is a production build with a pretend till and a real painter: it
 * takes no money and spends real money, at a public URL. Anyone who found it
 * could open a draft, "pay" with the sandbox, and put renders on the project's
 * account. So on a box like that, spend is allowed only for the listed
 * testers — checked where the money would start (checkout, the sandbox till,
 * the pipeline), not on a button. Development and the real shop are not gated
 * here: the first pays nothing, the second is paid.
 */
export interface SpendGuard {
  appEnv: "development" | "qa" | "production";
  /** The painter is a real, billed model. */
  realGeneration: boolean;
  /** Lower-cased emails allowed to cause spend on a QA box. */
  testers: readonly string[];
}

export function spendAllowedFor(guard: SpendGuard, email: string | null | undefined): boolean {
  if (guard.appEnv !== "qa" || !guard.realGeneration) return true;
  if (!email) return false;
  return guard.testers.includes(email.trim().toLowerCase());
}

/** The order facts the launched engine's spend rule reads (engine-launch/v1). */
export interface SpendOrder {
  userId: string | null;
  provider: string;
  providerPaymentId: string | null;
  paymentStatus: string;
  paidAt: Date | null;
  refundedAt: Date | null;
}

/** Automatic replacement of a missing paid output requires the verified event of this order. */
export function verifiedRetryOrder(orders: (SpendOrder & { events: { kind: string; provider: string; providerEventId: string }[] })[],
  ownerId: string | null, provider: string | null) {
  const order = orders[0];
  // The verified webhook can record an earlier declined checkout, or a
  // late failure after a completed sale. Neither is a second sale. Reject
  // every ambiguous event history, including refunds and mixed providers.
  return !!ownerId && !!provider && orders.length === 1 && order?.provider === provider && order.userId === ownerId
    && !!order.paidAt && !order.refundedAt && order.paymentStatus === "PAID"
    && order.events.filter(event => event.kind === "PAID").length === 1
    && order.events.every(event => event.provider === provider && !!event.providerEventId.trim()
      && (event.kind === "PAID" || event.kind === "FAILED"))
    && new Set(order.events.map(event => event.providerEventId)).size === order.events.length
    && (provider === "mock" || !!order.providerPaymentId);
}

/**
 * The real shop's spend rule for a world, once the engine is launched there (engine-launch/v1): the world's owner
 * paid for it, the payment is confirmed, and nothing on it was refunded. There is no tester list in production; the
 * order is the permission. Any refund on the world ends it, as everywhere else in the engine.
 */
export function paidOrderPermitsSpend(ownerId: string | null | undefined, orders: readonly SpendOrder[]): boolean {
  if (!ownerId) return false;
  return orders.some(o => o.userId === ownerId && o.provider && o.provider !== "mock" && o.providerPaymentId
    && o.paymentStatus === "PAID" && !!o.paidAt && !o.refundedAt)
    && !orders.some(o => o.paymentStatus === "REFUNDED" || !!o.refundedAt);
}

/** Zero or unset means no ceiling. */
export function underDailyCeiling(spentCents: number, ceilingCents: number | null | undefined): boolean {
  if (!ceilingCents || ceilingCents <= 0) return true;
  return spentCents < ceilingCents;
}

export interface CheckoutRequest {
  orderId: string;
  /** Immutable attempt identity. An adapter advertising support must dedupe it. */
  idempotencyKey?: string;
  amountAgorot: number;
  currency: string;
  description: string;
  customerEmail: string;
  successUrl: string;
  cancelUrl: string;
  /** The language the parent bought in; a hosted page that can show it does (payment-return/v1: an English buyer saw Hebrew). */
  locale?: "he" | "en";
}

export interface CheckoutSession {
  checkoutUrl: string;
  providerPaymentId?: string;
}

export interface CloseCheckoutRequest {
  orderId: string;
  providerPaymentId: string | null;
  /** Retried closure requests must refer to the same complete provider attempt. */
  idempotencyKey: string;
}

export type CloseCheckoutResult =
  /** The provider confirms this attempt was never paid and cannot accept payment. */
  | { state: "closed_unpaid"; providerCloseId?: string }
  | { state: "paid" }
  | { state: "unknown" };

export type PaymentEventKind = "PAID" | "FAILED" | "REFUNDED";

export type CheckoutChargeQuery = Pick<CheckoutRequest, "orderId" | "amountAgorot" | "currency">;
/**
 * A provider lookup is evidence. It settles a checkout only on "matching-charge" with the charge's own transaction id:
 * as corroboration of a signed callback, or when the parent returns from the hosted page (payment-return/v1, Guy, 2026-12-08).
 * A redirect alone never settles anything.
 */
export type CheckoutChargeEvidence = "matching-charge" | "unconfirmed" | "review" | "unavailable";

export interface PaymentWebhookEvent {
  providerEventId: string;
  orderId: string;
  kind: PaymentEventKind;
  providerPaymentId: string;
  /** The hosted checkout session that led to the charge, when the provider identifies it. */
  checkoutSessionId?: string;
  amountAgorot: number;
  /** Minor-unit currency code, when the provider says. A payment in the wrong currency is not a payment. */
  currency?: string;
  raw: unknown;
}

/**
 * `acknowledge`: the provider's own, verified delivery that is simply not an order event (a failed attempt, a refund
 * made by a person in the provider's dashboard). It is answered 200 so the provider stops resending it; an unverified
 * or unreadable delivery is rejected (400).
 */
export type WebhookParseResult = { ok: true; event: PaymentWebhookEvent } | { ok: false; reason: string; acknowledge?: true };

/**
 * Every payment provider hides behind this. The webhook — not the redirect —
 * is the only thing that moves an order to PAID.
 */
export interface PaymentProvider {
  readonly id: string;
  /** Explicit contract needed before retrying an uncertain checkout response. */
  readonly supportsCheckoutIdempotency?: boolean;
  /**
   * The other contract that admits that retry, for a hosted payment page without idempotency: a sale can be
   * paid only by someone holding its address, and the order stores only the address a create returned. A create
   * retried after an unknown answer can therefore leave at most a sale nobody was given, which cannot be paid. It is
   * NOT idempotency: an adapter that can charge without the buyer (a saved token) must never declare it.
   */
  readonly checkoutRetryLeavesUnreachableSale?: boolean;
  createCheckout(req: CheckoutRequest): Promise<CheckoutSession>;
  /** Optional: only a confirmed terminal unpaid result permits replacement. */
  closeCheckout?(req: CloseCheckoutRequest): Promise<CloseCheckoutResult>;
  /** Optional, read-only lookup for a missing callback. It grants no payment or generation authority. */
  lookupCheckoutCharge?(query: CheckoutChargeQuery): Promise<CheckoutChargeEvidence>;
  /**
   * Optional, read-only: a match means the provider's own API shows this order has exactly one approved, uncancelled
   * charge of this amount and currency, and that charge is `providerPaymentId`. Asked only for a SIGNED callback whose
   * checkout session reference does not match the stored one; it corroborates that callback and settles nothing alone.
   */
  confirmCallbackCharge?(query: CheckoutChargeQuery & { providerPaymentId: string }): Promise<CheckoutChargeEvidence>;
  /**
   * Optional, read-only: the same lookup with the matching charge's transaction id. payment-return/v1 asks it while a
   * parent who came back from the hosted page waits, and settles only on "matching-charge" with that id.
   */
  findCheckoutCharge?(query: CheckoutChargeQuery): Promise<{ evidence: CheckoutChargeEvidence; transactionUid?: string }>;
  parseWebhook(rawBody: string, headers: Record<string, string | undefined>): Promise<WebhookParseResult>;
  /** An adapter bounds this call well inside a minute: the ceiling refund's attempt window assumes it (kingdom-ceiling-refund/v1). */
  refund(providerPaymentId: string, amountAgorot: number): Promise<{ ok: boolean; providerRefundId?: string }>;
  /**
   * Optional: the provider's own statement about refunds of this payment, asked BEFORE any repeated refund after an
   * uncertain outcome.
   * Only "no-transfer" can authorize another attempt; "in-progress" and "unknown" never do. An adapter without this
   * method leaves every uncertain refund to a person.
   */
  refundStatus?(providerPaymentId: string): Promise<RefundStatus>;
}

/**
 * - "refunded": positive proof that the money went back.
 * - "no-transfer": TERMINAL proof that no refund of this payment happened and none can still complete; for example the
 *   provider records every earlier refund request as failed or rejected. An adapter returns it only where the
 *   provider's documented semantics make it final. A "not refunded yet" snapshot is NOT this (QAV6-04).
 * - "in-progress": a refund may be pending, queued or processing, or the provider cannot rule out a later completion.
 * - "unknown": the question could not be answered.
 */
export type RefundStatus = "refunded" | "no-transfer" | "in-progress" | "unknown";

import { createHmac, timingSafeEqual } from "node:crypto";
import { paymentReturnUrl } from "@/lib/payment-return-url";
import type { CheckoutChargeEvidence, CheckoutChargeQuery, CheckoutRequest, CheckoutReturnObservation, CheckoutSession, PaymentProvider,
  PaymentReceiptLookup, PaymentReceiptQuery, PaymentWebhookEvent, WebhookParseResult } from "./types";
import { parsePayPlusReceipt, payPlusReceiptFilter } from "./payplus-receipt";

/**
 * PayPlus adapter (Guy, 2026-11-30: PayPlus as the gateway; the acquirer is a setting of the terminal, not of this
 * code). Built from PayPlus's documentation
 * (docs.payplus.co.il, read 2026-11-30) and its official WooCommerce plugin where the docs are silent; sources and open
 * questions in docs/PAYPLUS_ADAPTER.md. PayPlus-specific parsing stays here, and the service receives normalized evidence.
 *
 * Contract facts this adapter is built on:
 * - JSON POSTs to https://restapi.payplus.co.il/api/v1.0/ (live) or https://restapidev.payplus.co.il/api/v1.0/
 *   (sandbox), authenticated by the `api-key` and `secret-key` headers.
 * - Amounts are decimal major units (shekels, dollars); the app keeps integer minor units and converts at the edge.
 * - `PaymentPages/generateLink` returns `data.payment_page_link` and `data.page_request_uid`. The link is the only way to
 *   pay; no saved token is ever charged, so a create retried after a lost answer leaves at most a page nobody was given.
 * - The callback to `refURL_callback` is signed: the `hash` header is base64(HMAC-SHA256(body, secret key)). The docs
 *   hash the re-serialised JSON body and the official plugin the raw bytes; both are accepted, compared in constant
 *   time. A signed callback is PayPlus's own statement: its order reference (`more_info`), amount and currency are used.
 * - `status_code` "000" is approved. Refund callbacks arrive too and are told apart by `transaction_type`. A verified
 *   callback that is not an order event is acknowledged (200), so PayPlus does not resend it.
 * - `Transactions/RefundByTransactionUID` answers inline and has no idempotency key. A transport failure, timeout or
 *   unreadable answer is an UNKNOWN outcome: the call throws, and nothing sends the refund again automatically.
 */
export type PayPlusEnvironment = "sandbox" | "live";

export interface PayPlusOptions {
  apiKey: string;
  secretKey: string;
  /** The hosted payment page of the terminal (PAYPLUS_PAYMENT_PAGE_UID). */
  paymentPageUid: string;
  environment: PayPlusEnvironment;
  /** Where PayPlus posts callbacks: the app's /api/webhooks/payment. Must be a public https URL. */
  callbackUrl: string;
  /** PAYPLUS_VAT. "exempt" (an עוסק פטור): every item vat_type 2, in any currency. "included": ₪ items vat_type 0 (VAT
   * inside the price). generateLink docs: 0 included, 1 not included, 2 exempt. Default exempt. */
  vat?: "exempt" | "included";
  /** Every call is bounded well inside a minute (the ceiling refund's attempt window assumes it). */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

type Answer = { results?: { status?: unknown; code?: unknown; description?: unknown }; data?: unknown; invoices?: unknown };
type CallbackTransaction = { uid?: unknown; payment_request_uid?: unknown; status_code?: unknown; amount?: unknown; currency?: unknown; more_info?: unknown };

/** An answer whose outcome is unknown: PayPlus may or may not have acted. Never a reason to repeat money movement. */
export class PayPlusUnknownOutcome extends Error {
  constructor(readonly operation: string, readonly detail: string) { super(`PAYPLUS_UNKNOWN_OUTCOME: ${operation}: ${detail}`); }
}

const APPROVED = "000";
export const payPlusPaymentEventId = (type: "charge" | "refund", uid: string) => `payplus:${type}:${uid}`;
const CALLBACK_DIAGNOSTIC_FIELDS = new Set([
  "amount", "approval_number", "currency", "more_info", "page_request_uid", "payment_page_request_uid", "payment_request_uid",
  "status_code", "transaction_uid", "type", "uid",
]);
/** Integer minor units to the decimal major units PayPlus takes: 2990 -> 29.9. */
export const toMajor = (minor: number) => Math.round(minor) / 100;
/** Convert exactly to agorot/cents. Amounts with a fractional minor unit are unusable. */
export const toMinor = (major: unknown): number | null => {
  if (typeof major !== "number" && typeof major !== "string") return null;
  const decimal = String(major).trim();
  if (!/^\d+(?:\.\d{1,2}0*)?$/.test(decimal)) return null;
  const [whole, fraction = ""] = decimal.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
};
/** The per-item VAT field of a payment page request (generateLink: 0 included, 1 not included, 2 exempt). An exempt
 * dealer's items carry no VAT in any currency. The top-level `paying_vat` is not sent: its effect on the request and on
 * the Invoice+ document is undocumented (Codex review, 2026-12-02); the live run checks the receipt instead. */
export const vatOf = (vat: "exempt" | "included", currency: string): { vat_type?: 0 | 2 } =>
  vat === "exempt" ? { vat_type: 2 } : currency === "ILS" ? { vat_type: 0 } : {};
const sameSecret = (expected: string, received: string) => {
  const a = Buffer.from(expected), b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
};
const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

type ObservedCheckout = CheckoutChargeQuery & { checkoutSessionId?: string };
const textField = (value: unknown) => typeof value === "string" ? value.trim() : "";
function isCharge(row: Record<string, unknown>): boolean {
  const types = [row.type, row.transaction_type].filter(type => type != null);
  return types.length > 0 && types.every(type => textField(type).toLowerCase() === "charge");
}

function reversalKind(row: Record<string, unknown>): "refund" | "cancel" | null {
  if (row.transaction_is_cancelled === true) return "cancel";
  if (row.status_code !== APPROVED) return null;
  const types = [row.type, row.transaction_type].map(type => textField(type).toLowerCase());
  if (types.includes("refund")) return "refund";
  return types.some(type => ["cancel", "cancellation", "void"].includes(type)) ? "cancel" : null;
}

function chargeDecision(charge: Record<string, unknown>, query: ObservedCheckout): CheckoutChargeEvidence {
  if (!isCharge(charge) || !textField(charge.transaction_uid) || charge.more_info !== query.orderId
    || toMinor(charge.amount) !== query.amountAgorot || (charge.currency ?? charge.currency_code) !== query.currency
    || (charge.currency_code != null && charge.currency_code !== query.currency)
    || (query.checkoutSessionId && charge.payment_request_uid != null && charge.payment_request_uid !== query.checkoutSessionId)
    || (query.checkoutSessionId ? charge.transaction_is_cancelled != null && charge.transaction_is_cancelled !== false
      : charge.transaction_is_cancelled !== false)) return "review";
  if (charge.status_code !== APPROVED) return typeof charge.status_code === "string" && /^\d{3}$/.test(charge.status_code) ? "unconfirmed" : "review";
  return charge.status == null || charge.status === "approved" ? "matching-charge" : "review";
}

function repeatsCharge(row: Record<string, unknown>, charge: Record<string, unknown>, query: ObservedCheckout): boolean {
  return isCharge(row) && textField(row.transaction_uid) === textField(charge.transaction_uid)
    && row.status_code === APPROVED && (row.status == null || row.status === "approved")
    && (row.amount == null || toMinor(row.amount) === query.amountAgorot)
    && (row.currency == null || row.currency === query.currency) && (row.currency_code == null || row.currency_code === query.currency)
    && (row.more_info == null || row.more_info === query.orderId)
    && (row.payment_request_uid == null || row.payment_request_uid === query.checkoutSessionId)
    && (row.transaction_is_cancelled == null || row.transaction_is_cancelled === false);
}

/** Interpret a simulated decision and retain only counts and booleans, even for an unexpected response. */
function describeReturn(answer: Answer, query: ObservedCheckout, source: CheckoutReturnObservation["source"], available: boolean): CheckoutReturnObservation {
  const data = answer.data;
  const ipnCharge = source === "ipn" ? record(data) : null;
  const primaryRows = ipnCharge ? [ipnCharge]
    : Array.isArray(data) ? data.map(row => source === "ipn" ? record(row) : record(record(row)?.transaction)) : null;
  const rows = (primaryRows ?? []).filter(row => row !== null);
  const relatedLists = rows.filter(row => Object.hasOwn(row, "related_transactions")).map(row => row.related_transactions);
  const related = relatedLists.length > 0 && relatedLists.every(Array.isArray) ? relatedLists.flat().map(record) : null;
  const allRows = [...rows, ...(related ?? [])].filter(row => row !== null);
  const reversals = allRows.map(reversalKind);
  const shape = {
    transactionCount: primaryRows?.length ?? (data == null ? 0 : null),
    relatedTransactionsPresent: relatedLists.length > 0,
    relatedTransactionsCount: related?.length ?? null,
    refundRows: reversals.filter(kind => kind === "refund").length,
    cancellationRows: reversals.filter(kind => kind === "cancel").length,
    originalReferencePresent: allRows.some(row => !!textField(row.original_transaction_uid)),
  };
  const charge = rows[0];
  let decision: CheckoutReturnObservation["decision"] = "review";
  if (!available || (source === "view" && !Array.isArray(data))) decision = "unavailable";
  else if (shape.refundRows || shape.cancellationRows) decision = "reversed-charge";
  else if (shape.transactionCount === 0) decision = "unconfirmed";
  else if (shape.transactionCount === 1 && charge && (source === "view" || ipnCharge)) {
    decision = chargeDecision(charge, query);
    if (decision === "matching-charge" && source === "ipn"
      && !related?.every(row => row && repeatsCharge(row, charge, query))) decision = "review";
  }
  return { source, shape, decision };
}

export class PayPlusProvider implements PaymentProvider {
  readonly id = "payplus" as const;
  /** Hosted page only: a page is payable only through the link the order stored (see the contract facts above). */
  readonly checkoutRetryLeavesUnreachableSale = true;
  private readonly base: string;
  private readonly timeoutMs: number;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: PayPlusOptions) {
    if (!options.apiKey?.trim() || !options.secretKey?.trim()) throw new Error("PayPlus provider requires PAYPLUS_API_KEY and PAYPLUS_SECRET_KEY");
    if (!options.paymentPageUid?.trim()) throw new Error("PayPlus provider requires PAYPLUS_PAYMENT_PAGE_UID");
    if (options.environment !== "sandbox" && options.environment !== "live") throw new Error("PayPlus provider requires PAYPLUS_ENVIRONMENT sandbox or live");
    let callback: URL;
    try { callback = new URL(options.callbackUrl); } catch { throw new Error("PayPlus provider requires a public https callback URL"); }
    if (callback.protocol !== "https:" || !callback.hostname.includes(".")) throw new Error("PayPlus provider requires a public https callback URL");
    this.base = options.environment === "live" ? "https://restapi.payplus.co.il/api/v1.0" : "https://restapidev.payplus.co.il/api/v1.0";
    this.timeoutMs = Math.min(options.timeoutMs ?? 20_000, 30_000);
    this.fetcher = options.fetch ?? fetch;
  }

  /** POST one documented endpoint. A transport failure, timeout or non-JSON body is an unknown outcome. */
  private async post(endpoint: "PaymentPages/generateLink" | "Transactions/RefundByTransactionUID" | "Transactions/View" | "PaymentPages/ipn" | "Invoice/GetDocuments",
    body: Record<string, unknown>, timeoutMs = this.timeoutMs): Promise<{ http: number; answer: Answer }> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.base}/${endpoint}`, { method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "api-key": this.options.apiKey, "secret-key": this.options.secretKey },
        body: JSON.stringify(body), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new PayPlusUnknownOutcome(endpoint, error instanceof Error && error.name === "TimeoutError" ? "timeout" : "transport");
    }
    let answer: unknown;
    try { answer = await response.json(); } catch { throw new PayPlusUnknownOutcome(endpoint, `non-JSON answer (HTTP ${response.status})`); }
    if (!answer || typeof answer !== "object" || Array.isArray(answer)) throw new PayPlusUnknownOutcome(endpoint, `unexpected answer (HTTP ${response.status})`);
    return { http: response.status, answer: answer as Answer };
  }

  async lookupReceipt(query: PaymentReceiptQuery): Promise<PaymentReceiptLookup> {
    const now = Date.now();
    const timeoutMs = Math.min(this.timeoutMs, 5_000, (query.deadlineAt ?? Infinity) - now);
    if (timeoutMs < 1 || !/^[A-Za-z0-9_-]{1,160}$/.test(query.transactionId) || !Number.isFinite(+query.paidAt))
      return { state: "failed" };
    try {
      const { http, answer } = await this.post("Invoice/GetDocuments", {
        transaction_uid: query.transactionId, filter: payPlusReceiptFilter(query.paidAt, now),
      }, timeoutMs);
      if (http !== 200 || (answer.results != null && answer.results.status !== "success")) return { state: "failed" };
      return parsePayPlusReceipt(answer.invoices);
    } catch { return { state: "failed" }; }
  }

  async createCheckout(req: CheckoutRequest): Promise<CheckoutSession> {
    if (!Number.isSafeInteger(req.amountAgorot) || req.amountAgorot <= 0) throw new Error("PayPlus checkout requires a positive integer minor-unit price");
    const currency = req.currency.toUpperCase(), amount = toMajor(req.amountAgorot);
    // A declined card returns to the same checkout page, marked declined rather than cancelled.
    const failureUrl = req.cancelUrl.replace(/([?&])cancelled=1\b/, (_match, separator: string) => `${separator}declined=1`);
    const { http, answer } = await this.post("PaymentPages/generateLink", {
      payment_page_uid: this.options.paymentPageUid, amount, currency_code: currency,
      // 1 = Charge (J4): an immediate charge, never an approval held for later.
      charge_method: 1,
      // The app sends its own mail; PayPlus's receipt email follows the page's own settings.
      sendEmailApproval: false, sendEmailFailure: false,
      // Our order id is the reference every callback carries back.
      more_info: req.orderId,
      customer: { customer_name: req.customerEmail, email: req.customerEmail },
      items: [{ name: req.description.slice(0, 200), quantity: 1, price: amount, ...vatOf(this.options.vat ?? "exempt", currency) }],
      // payment-return-url/v1: PayPlus attaches the buyer's ID, contact and card details to these browser returns, so
      // each one goes through a route that drops them and answers 303 with the clean page.
      refURL_success: paymentReturnUrl(req.successUrl), refURL_failure: paymentReturnUrl(failureUrl),
      refURL_cancel: paymentReturnUrl(req.cancelUrl), refURL_callback: this.options.callbackUrl,
      send_failure_callback: false, language_code: req.locale === "en" ? "en" : "he",
    });
    const data = record(answer.data) ?? {}, link = typeof data.payment_page_link === "string" ? data.payment_page_link : "";
    const pageRequestUid = typeof data.page_request_uid === "string" ? data.page_request_uid : "";
    if (http >= 500) throw new PayPlusUnknownOutcome("PaymentPages/generateLink", `HTTP ${http}`);
    if (answer.results?.status !== "success" || !link.startsWith("https://") || !pageRequestUid)
      throw new Error(`PAYPLUS_CHECKOUT_REFUSED: ${String(answer.results?.code ?? answer.results?.description ?? `HTTP ${http}`)}`);
    return { checkoutUrl: link, providerPaymentId: pageRequestUid };
  }

  /** True when `hash` is PayPlus's signature of this body: over the raw bytes (the plugin) or the re-serialised JSON (the docs). */
  private signed(rawBody: string, parsed: unknown, hash: string | undefined): boolean {
    if (!hash) return false;
    const sign = (text: string) => createHmac("sha256", this.options.secretKey).update(text).digest("base64");
    return sameSecret(sign(rawBody), hash) || sameSecret(sign(JSON.stringify(parsed)), hash);
  }

  async parseWebhook(rawBody: string, headers: Record<string, string | undefined>): Promise<WebhookParseResult> {
    let body: { transaction_type?: unknown; transaction?: CallbackTransaction };
    try { body = JSON.parse(rawBody); } catch { return { ok: false, reason: "invalid json" }; }
    if (!body || typeof body !== "object") return { ok: false, reason: "invalid json" };
    if (!this.signed(rawBody, body, headers["hash"])) return { ok: false, reason: "bad signature" };
    // From here on the delivery is PayPlus's own: what is not an order event is acknowledged, so it is not resent.
    const ignore = (reason: string): WebhookParseResult => ({ ok: false, reason, acknowledge: true });
    const type = typeof body.transaction_type === "string" ? body.transaction_type.toLowerCase() : "";
    const kind = type === "charge" ? "PAID" : type === "refund" ? "REFUNDED" : null;
    if (!kind) return ignore(`ignored transaction_type ${type || "(none)"}`);
    const t = body.transaction ?? {};
    const uid = typeof t.uid === "string" ? t.uid : "", orderId = typeof t.more_info === "string" ? t.more_info.trim() : "";
    // A refund made in the PayPlus dashboard may carry no order reference: it is a person's, not an order event.
    if (!uid || !orderId) return ignore("callback without transaction or order reference");
    if (t.status_code !== APPROVED) return ignore(`transaction ${String(t.status_code ?? "without status")} is not approved`);
    const amount = toMinor(t.amount), currency = typeof t.currency === "string" ? t.currency.toUpperCase() : "";
    if (amount === null || !currency) return ignore("callback without amount or currency");
    const checkoutSessionId = typeof t.payment_request_uid === "string" && t.payment_request_uid ? t.payment_request_uid : undefined;
    const event: PaymentWebhookEvent = {
      providerEventId: payPlusPaymentEventId(kind === "PAID" ? "charge" : "refund", uid), orderId, kind,
      // A charge's uid is what a refund is made against; it replaces the page request uid stored at checkout. A refund
      // callback's uid is the refund's own transaction (no documented field names the original charge), so the order
      // service records it as a refund of another sale and the order's refund is recorded from the refund answer itself.
      providerPaymentId: uid, amountAgorot: amount, currency,
      ...(kind === "PAID" && checkoutSessionId ? { checkoutSessionId } : {}),
      // The event log retains the transaction and order references and the names of known fields.
      // The checkout reference is used for validation above the adapter and can identify a hosted payment page.
      raw: { transaction_type: type, uid, status_code: t.status_code, more_info: orderId,
        transactionKeys: Object.keys(t).filter(key => CALLBACK_DIAGNOSTIC_FIELDS.has(key)).sort() },
    };
    return { ok: true, event };
  }

  /** The order's charge as PayPlus's transaction view reports it, with the charge's transaction uid when it matches. */
  private async viewOrderCharge(query: CheckoutChargeQuery): Promise<{ evidence: CheckoutChargeEvidence; transactionUid?: string; cancelled?: true }> {
    try {
      // The provider's transaction view documents exact order references, charge type and cancellation state.
      // It does not prove the absence of a refund, and its result never becomes a webhook event.
      const { http, answer } = await this.post("Transactions/View", { more_info: query.orderId });
      if (http < 200 || http >= 300 || answer.results?.status !== "success" || answer.results.code !== 0 || !Array.isArray(answer.data)) return { evidence: "unavailable" };
      if (answer.data.length === 0) return { evidence: "unconfirmed" };
      if (answer.data.length !== 1) return { evidence: "review" };
      const transaction = record(record(answer.data[0])?.transaction);
      if (!transaction || transaction.more_info !== query.orderId || transaction.transaction_type !== "Charge"
        || typeof transaction.transaction_is_cancelled !== "boolean" || typeof transaction.transaction_uid !== "string" || !transaction.transaction_uid.trim()
        || toMinor(transaction.amount) !== query.amountAgorot || transaction.currency !== query.currency) return { evidence: "review" };
      if (transaction.transaction_is_cancelled) return transaction.status_code === APPROVED
        ? { evidence: "review", cancelled: true } : { evidence: "review" };
      if (transaction.status_code === APPROVED) return { evidence: "matching-charge", transactionUid: transaction.transaction_uid.trim() };
      return { evidence: typeof transaction.status_code === "string" && /^\d{3}$/.test(transaction.status_code) ? "unconfirmed" : "review" };
    } catch (error) {
      if (error instanceof PayPlusUnknownOutcome) return { evidence: "unavailable" };
      throw error;
    }
  }

  async lookupCheckoutCharge(query: CheckoutChargeQuery): Promise<CheckoutChargeEvidence> {
    return (await this.viewOrderCharge(query)).evidence;
  }

  async observeCheckoutReturn(query: ObservedCheckout): Promise<CheckoutReturnObservation> {
    const source = query.checkoutSessionId ? "ipn" : "view";
    const timeoutMs = Math.min(this.timeoutMs, 4_000);
    try {
      const { http, answer } = query.checkoutSessionId
        ? await this.post("PaymentPages/ipn", { payment_request_uid: query.checkoutSessionId, related_transaction: true }, timeoutMs)
        : await this.post("Transactions/View", { more_info: query.orderId }, timeoutMs);
      return describeReturn(answer, query, source, http >= 200 && http < 300 && answer.results?.status === "success" && answer.results.code === 0);
    } catch (error) {
      if (error instanceof PayPlusUnknownOutcome) return { source, shape: null, decision: "unavailable" };
      throw error;
    }
  }

  async confirmCheckoutCancellation(query: CheckoutChargeQuery): Promise<boolean> {
    return (await this.viewOrderCharge(query)).cancelled === true;
  }

  /** Corroborate the exact charge named in a signed callback with the provider's transaction view. */
  async confirmCallbackCharge(query: CheckoutChargeQuery & { providerPaymentId: string }): Promise<CheckoutChargeEvidence> {
    const { evidence, transactionUid } = await this.viewOrderCharge(query);
    return evidence === "matching-charge" && transactionUid !== query.providerPaymentId ? "review" : evidence;
  }

  async refund(providerPaymentId: string, amountAgorot: number): Promise<{ ok: boolean; providerRefundId?: string }> {
    if (!providerPaymentId || !Number.isSafeInteger(amountAgorot) || amountAgorot <= 0) return { ok: false };
    const { http, answer } = await this.post("Transactions/RefundByTransactionUID", { transaction_uid: providerPaymentId, amount: toMajor(amountAgorot) });
    const transaction = record(record(answer.data)?.transaction) ?? {};
    // Evidence for gap 3 (docs/PAYPLUS_ADAPTER.md): the shape of the real answer, allow-listed fields only (no card,
    // holder or customer data).
    console.info("[payplus] refund answer", { http, status: answer.results?.status, code: answer.results?.code, transactionKeys: Object.keys(transaction),
      transactionType: transaction.type, statusCode: transaction.status_code, amount: transaction.amount, currency: transaction.currency });
    // ok closes the whole order, so it needs a clean HTTP answer, an approved refund and an amount equal to what was
    // asked, to the agora (Codex, 2026-12-02: an approved-looking 502, a ₪1 answer to a ₪29.90 refund, or 29.899
    // rounding to 29.90 must not close it). The documented answer carries data.transaction.amount.
    const approved = transaction.status_code === APPROVED;
    const refunded = toMinor(transaction.amount);
    if (http >= 200 && http < 300 && answer.results?.status === "success" && approved && refunded === amountAgorot)
      return { ok: true, ...(typeof transaction.uid === "string" ? { providerRefundId: transaction.uid } : {}) };
    // A definite answer from PayPlus that it did not refund: nothing moved. An error envelope around an approved
    // transaction contradicts itself, so it is unknown, never a refusal that would invite a second refund.
    if (http < 500 && answer.results?.status === "error" && !approved) return { ok: false };
    // Anything else (5xx, an unexpected shape, an approval without the full amount): unknown, and a person checks the
    // PayPlus dashboard. The manual refund stays in review and nothing is sent again.
    throw new PayPlusUnknownOutcome("Transactions/RefundByTransactionUID",
      `HTTP ${http} / ${String(answer.results?.status)} / ${String(transaction.status_code)} / refunded ${String(refunded)} of ${amountAgorot}`);
  }
}

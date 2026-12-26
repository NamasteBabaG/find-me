import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { PAYMENT_RETURN_PREFIX, paymentReturnDestination } from "@/lib/payment-return-url";
import { PayPlusProvider, PayPlusUnknownOutcome, toMajor, toMinor } from "../payplus";
import type { PaymentProvider } from "../types";

// PayPlus REST API shapes as documented at docs.payplus.co.il (generateLink, callbacks, RefundByTransactionUID), read
// 2026-11-30. No network and no real keys: every call goes to a controlled fetch, every value is synthetic.
type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
const SECRET = "synthetic-secret-not-real";
function provider(answer: (endpoint: string, body: Record<string, unknown>) => unknown, status = 200) {
  const calls: Call[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body });
    const value = answer(String(url).split("/api/v1.0/").at(-1)!, body);
    if (value instanceof Error) throw value;
    return new Response(typeof value === "string" ? value : JSON.stringify(value), { status });
  });
  const payplus = new PayPlusProvider({ apiKey: "synthetic-api-key", secretKey: SECRET, paymentPageUid: "page-uid-synthetic", environment: "sandbox",
    callbackUrl: "https://shop.example/api/webhooks/payment", fetch: fetcher as unknown as typeof fetch });
  return { payplus, calls, fetcher };
}

describe("issued PayPlus receipts", () => {
  const copy = "https://documents.payplus.co.il/synthetic/receipt-copy.pdf?reference=fixture";
  const doc = { type: "Invoice Receipt", status: "success", date: "24/12/2026 23:50",
    copy_doc_url: copy, original_doc_url: "https://documents.payplus.co.il/synthetic/receipt.pdf" };
  const query = { transactionId: "trx-synthetic", paidAt: new Date("2026-12-24T22:01:00Z") };

  it("POSTs the signed charge reference and both date filters, and returns only the chosen document link", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T22:01:00Z"));
    try {
      const { payplus, calls, fetcher } = provider(() => ({ invoices: [doc] }));
      await expect(payplus.lookupReceipt(query)).resolves.toEqual({ state: "available", url: copy });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ url: "https://restapidev.payplus.co.il/api/v1.0/Invoice/GetDocuments",
        body: { transaction_uid: "trx-synthetic", filter: { fromDate: "2026-12-24", untilDate: "2026-12-27" } } });
      expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    } finally { vi.useRealTimers(); }
  });

  it.each([
    { invoices: [] },
    { invoices: [{ ...doc, type: "Invoice" }] },
    { invoices: [{ ...doc, status: "pending" }] },
  ])("recognizes a valid response without an issued sale receipt", async answer => {
    await expect(provider(() => answer).payplus.lookupReceipt(query)).resolves.toEqual({ state: "pending" });
  });

  it.each([
    undefined,
    { data: { invoices: [] } },
    { invoices: [null] },
    { invoices: [{ ...doc, type: "Unexpected document type" }] },
    { invoices: [{ ...doc, type: "Credit Invoice" }, doc] },
    { invoices: [doc, { ...doc, copy_doc_url: copy + "-second" }] },
    { invoices: [], results: { status: "error" } },
    new TypeError("synthetic link failure"),
  ])("fails closed for an unproven receipt", async answer => {
    await expect(provider(() => answer).payplus.lookupReceipt(query)).resolves.toEqual({ state: "failed" });
  });

  it.each([
    "https://sandbox.d.greeninvoice.co.il/synthetic/receipt",
    "http://documents.payplus.co.il/synthetic/receipt",
    "https://payplus.co.il.outside.invalid/synthetic/receipt",
    "https://user@documents.payplus.co.il/synthetic/receipt",
    "https://documents.payplus.co.il:444/synthetic/receipt",
  ])("refuses a document link outside the PayPlus HTTPS policy", async url => {
    const { payplus } = provider(() => ({ invoices: [{ ...doc, copy_doc_url: url, original_doc_url: url }] }));
    await expect(payplus.lookupReceipt(query)).resolves.toEqual({ state: "failed" });
  });

  it("refuses an invalid transaction or expired deadline before the transport", async () => {
    const { payplus, fetcher } = provider(() => ({ invoices: [doc] }));
    await expect(payplus.lookupReceipt({ ...query, transactionId: "" })).resolves.toEqual({ state: "failed" });
    await expect(payplus.lookupReceipt({ ...query, deadlineAt: Date.now() - 1 })).resolves.toEqual({ state: "failed" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

const checkout = { orderId: "ord_1", amountAgorot: 2990, currency: "ils", description: "איפה נועה? — הרפתקה ראשונה",
  customerEmail: "parent@example.invalid", successUrl: "https://shop.example/creating/game_1", cancelUrl: "https://shop.example/checkout?game=game_1&cancelled=1" };
const linkAnswer = { results: { status: "success", code: 0, description: "payment page link is been generated" },
  data: { page_request_uid: "page-req-1", payment_page_link: "https://paymentsdev.payplus.co.il/page-req-1" } };
const callback = (transaction: Record<string, unknown> = {}, type = "Charge") => JSON.stringify({ transaction_type: type,
  transaction: { uid: "trx-1", payment_request_uid: "page-req-1", status_code: "000", amount: 29.9, currency: "ILS", more_info: "ord_1",
    approval_number: "002341", ...transaction },
  data: { card_information: { four_digits: "9844", card_holder_name: "Synthetic Parent" }, customer_uid: "cust-1" } });
const sign = (text: string) => createHmac("sha256", SECRET).update(text).digest("base64");
const checkoutCharge = { more_info: "ord_1", transaction_uid: "trx-1", transaction_type: "Charge", transaction_is_cancelled: false,
  status_code: "000", amount: 29.9, currency: "ILS" };
const transactionView = (...transactions: unknown[]) => ({ results: { status: "success", code: 0 },
  data: transactions.map(transaction => ({ transaction, data: { card_information: { card_holder_name: "Synthetic Parent" } } })) });
const lookup = { orderId: "ord_1", amountAgorot: 2990, currency: "ILS" };

describe("PayPlus adapter", () => {
  it("creates a hosted page with the documented fields, in major units, and returns the link as given", async () => {
    const { payplus, calls } = provider(() => linkAnswer);
    expect(await payplus.createCheckout(checkout)).toEqual({ checkoutUrl: "https://paymentsdev.payplus.co.il/page-req-1", providerPaymentId: "page-req-1" });
    expect(calls[0]!.url).toBe("https://restapidev.payplus.co.il/api/v1.0/PaymentPages/generateLink");
    expect(calls[0]!.headers).toMatchObject({ "api-key": "synthetic-api-key", "secret-key": SECRET, "content-type": "application/json" });
    expect(calls[0]!.body).toMatchObject({ payment_page_uid: "page-uid-synthetic", amount: 29.9, currency_code: "ILS", charge_method: 1,
      more_info: "ord_1", refURL_callback: "https://shop.example/api/webhooks/payment",
      sendEmailApproval: false, sendEmailFailure: false, customer: { email: "parent@example.invalid" } });
    // payment-return-url/v1: each browser return goes through the route that drops PayPlus's buyer details, and lands
    // on the page the app asked for (a declined card on the same checkout, marked declined).
    const lands = (key: string) => {
      const url = new URL(String(calls[0]!.body[key]));
      expect(url.origin).toBe("https://shop.example"); expect(url.pathname.startsWith(PAYMENT_RETURN_PREFIX)).toBe(true); expect(url.search).toBe("");
      return paymentReturnDestination(url.pathname.slice(PAYMENT_RETURN_PREFIX.length));
    };
    expect(lands("refURL_success")).toBe("/creating/game_1");
    expect(lands("refURL_cancel")).toBe("/checkout?game=game_1&cancelled=1");
    expect(lands("refURL_failure")).toBe("/checkout?game=game_1&declined=1");
    // Hosted page only: never a saved-card token, which would charge without the buyer (and void the retry contract).
    expect(calls[0]!.body).not.toHaveProperty("create_token"); expect(calls[0]!.body).not.toHaveProperty("token");
    expect(payplus.checkoutRetryLeavesUnreachableSale).toBe(true); expect((payplus as PaymentProvider).supportsCheckoutIdempotency).toBeUndefined();
  });

  it("marks every item VAT-exempt for an עוסק פטור by default, in shekels and in dollars (Guy, 2026-12-02)", async () => {
    for (const currency of ["ils", "usd"]) {
      const { payplus, calls } = provider(() => linkAnswer);
      await payplus.createCheckout({ ...checkout, currency });
      expect(calls[0]!.body).toMatchObject({ items: [{ quantity: 1, price: 29.9, vat_type: 2 }] });
      // Undocumented in effect: not sent until PayPlus confirms it (Codex review, 2026-12-02).
      expect(calls[0]!.body).not.toHaveProperty("paying_vat");
    }
  });

  it("puts VAT inside the shekel price for a licensed dealer, and says nothing about VAT in dollars", async () => {
    for (const [currency, expected] of [["ils", { vat_type: 0 }], ["usd", {}]] as const) {
      const calls: Call[] = [];
      const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: "", headers: {}, body: JSON.parse(String(init?.body ?? "{}")) });
        return new Response(JSON.stringify(linkAnswer), { status: 200 });
      });
      const payplus = new PayPlusProvider({ apiKey: "synthetic-api-key", secretKey: SECRET, paymentPageUid: "page-uid-synthetic", environment: "sandbox",
        callbackUrl: "https://shop.example/api/webhooks/payment", vat: "included", fetch: fetcher as unknown as typeof fetch });
      await payplus.createCheckout({ ...checkout, currency });
      const item = (calls[0]!.body.items as Record<string, unknown>[])[0]!;
      expect(item.vat_type).toBe((expected as { vat_type?: number }).vat_type);
      expect(calls[0]!.body).not.toHaveProperty("paying_vat");
    }
  });

  it("uses the live host only for the live environment, and refuses an unusable configuration", () => {
    const base = { apiKey: "k", secretKey: "s", paymentPageUid: "p", callbackUrl: "https://shop.example/api/webhooks/payment" };
    expect(() => new PayPlusProvider({ ...base, environment: "live" })).not.toThrow();
    expect(() => new PayPlusProvider({ ...base, environment: "sandbox", apiKey: "" })).toThrow(/PAYPLUS_API_KEY/);
    expect(() => new PayPlusProvider({ ...base, environment: "sandbox", paymentPageUid: " " })).toThrow(/PAYPLUS_PAYMENT_PAGE_UID/);
    expect(() => new PayPlusProvider({ ...base, environment: "sandbox", callbackUrl: "http://localhost:3000/api/webhooks/payment" })).toThrow(/https/);
    expect(() => new PayPlusProvider({ ...base, environment: "production" as "live" })).toThrow(/sandbox or live/);
  });

  it("refuses a page PayPlus did not create, and treats a lost or broken answer as unknown", async () => {
    await expect(provider(() => ({ results: { status: "error", code: 1, description: "can-not-find-payment-page" } }), 422).payplus.createCheckout(checkout))
      .rejects.toThrow(/PAYPLUS_CHECKOUT_REFUSED/);
    await expect(provider(() => ({ results: { status: "success" }, data: { payment_page_link: "http://insecure.example" } })).payplus.createCheckout(checkout))
      .rejects.toThrow(/PAYPLUS_CHECKOUT_REFUSED/);
    await expect(provider(() => new TypeError("network down")).payplus.createCheckout(checkout)).rejects.toBeInstanceOf(PayPlusUnknownOutcome);
    await expect(provider(() => "<html>gateway</html>").payplus.createCheckout(checkout)).rejects.toBeInstanceOf(PayPlusUnknownOutcome);
    await expect(provider(() => ({ results: { status: "error" } }), 503).payplus.createCheckout(checkout)).rejects.toBeInstanceOf(PayPlusUnknownOutcome);
  });

  it("turns a signed approved charge into a PAID event, and keeps no buyer or card details", async () => {
    const { payplus } = provider(() => { throw new Error("no call expected"); });
    const body = callback({ "parent@example.invalid": "unexpected metadata" });
    const parsed = await payplus.parseWebhook(body, { hash: sign(body), "user-agent": "PayPlus" });
    expect(parsed).toEqual({ ok: true, event: { providerEventId: "payplus:charge:trx-1", orderId: "ord_1", kind: "PAID", providerPaymentId: "trx-1", checkoutSessionId: "page-req-1",
      amountAgorot: 2990, currency: "ILS", raw: { transaction_type: "charge", uid: "trx-1", status_code: "000", more_info: "ord_1",
        transactionKeys: ["amount", "approval_number", "currency", "more_info", "payment_request_uid", "status_code", "uid"] } } });
    expect(JSON.stringify(parsed)).not.toContain("Synthetic Parent"); expect(JSON.stringify(parsed)).not.toContain("9844");
  });

  it("names payment_page_request_uid among the callback's keys, never its value (2026-12-07)", async () => {
    const { payplus } = provider(() => { throw new Error("no call expected"); });
    const body = callback({ payment_request_uid: undefined, payment_page_request_uid: "page-req-secret-1" });
    const parsed = await payplus.parseWebhook(body, { hash: sign(body) });
    if (!parsed.ok) throw new Error("expected a parsed charge");
    // Not read as the checkout reference until PayPlus documents it: settlement then needs the transaction view.
    expect(parsed.event.checkoutSessionId).toBeUndefined();
    expect((parsed.event.raw as { transactionKeys: string[] }).transactionKeys).toContain("payment_page_request_uid");
    expect(JSON.stringify(parsed)).not.toContain("page-req-secret-1");
  });

  it("accepts the signature over the re-serialised body too (the documented form), and nothing else", async () => {
    const { payplus } = provider(() => null);
    const spaced = callback().replace("{", "{ ");
    expect((await payplus.parseWebhook(spaced, { hash: sign(JSON.stringify(JSON.parse(spaced))) })).ok).toBe(true);
    expect(await payplus.parseWebhook(callback(), {})).toEqual({ ok: false, reason: "bad signature" });
    expect(await payplus.parseWebhook(callback(), { hash: createHmac("sha256", "another-secret").update(callback()).digest("base64") })).toEqual({ ok: false, reason: "bad signature" });
    // A signed body that was changed afterwards no longer matches.
    const tampered = callback({ amount: 0.01 });
    expect(await payplus.parseWebhook(tampered, { hash: sign(callback()) })).toEqual({ ok: false, reason: "bad signature" });
    expect(await payplus.parseWebhook("not json", { hash: sign("not json") })).toEqual({ ok: false, reason: "invalid json" });
  });

  it("acknowledges, without acting on, a signed callback that is not an approved charge or refund of one of our orders", async () => {
    const { payplus } = provider(() => null);
    const signed = (body: string) => payplus.parseWebhook(body, { hash: sign(body) });
    expect(await signed(callback({ status_code: "003" }))).toMatchObject({ ok: false, acknowledge: true, reason: expect.stringContaining("not approved") });
    expect(await signed(callback({ more_info: "" }, "Refund"))).toMatchObject({ ok: false, acknowledge: true, reason: expect.stringContaining("order reference") });
    expect(await signed(callback({ amount: "free" }))).toMatchObject({ ok: false, acknowledge: true, reason: expect.stringContaining("amount") });
    expect(await signed(callback({ amount: 29.899 }))).toMatchObject({ ok: false, acknowledge: true, reason: expect.stringContaining("amount") });
    expect(await signed(callback({}, "Approval"))).toMatchObject({ ok: false, acknowledge: true, reason: expect.stringContaining("ignored transaction_type") });
    // What is not PayPlus's own is never acknowledged.
    expect(await payplus.parseWebhook(callback({}, "Approval"), { hash: "forged" })).toEqual({ ok: false, reason: "bad signature" });
  });

  it("turns a signed refund of our order into a REFUNDED event against the refund's own transaction", async () => {
    const { payplus } = provider(() => null);
    const body = callback({ uid: "trx-refund-1" }, "Refund");
    expect(await payplus.parseWebhook(body, { hash: sign(body) })).toMatchObject({ ok: true,
      event: { kind: "REFUNDED", providerEventId: "payplus:refund:trx-refund-1", orderId: "ord_1", amountAgorot: 2990 } });
  });

  it("refunds by transaction uid in major units, and reads the answer conservatively", async () => {
    const done = provider(() => ({ results: { status: "success", code: 0 }, data: { transaction: { uid: "trx-refund-1", status_code: "000", amount: 29.9 } } }));
    expect(await done.payplus.refund("trx-1", 2990)).toEqual({ ok: true, providerRefundId: "trx-refund-1" });
    expect(done.calls[0]!.url).toBe("https://restapidev.payplus.co.il/api/v1.0/Transactions/RefundByTransactionUID");
    expect(done.calls[0]!.body).toEqual({ transaction_uid: "trx-1", amount: 29.9 });
    // A definite refusal moved nothing.
    expect(await provider(() => ({ results: { status: "error", code: 1, description: "refused" } })).payplus.refund("trx-1", 2990)).toEqual({ ok: false });
    // Lost, broken or ambiguous answers are unknown: never a reason to send the refund again.
    for (const answer of [new TypeError("network down"), "<html/>", { results: { status: "success" }, data: { transaction: { status_code: "003" } } }])
      await expect(provider(() => answer).payplus.refund("trx-1", 2990)).rejects.toBeInstanceOf(PayPlusUnknownOutcome);
    await expect(provider(() => ({ results: { status: "error" } }), 502).payplus.refund("trx-1", 2990)).rejects.toBeInstanceOf(PayPlusUnknownOutcome);
    // Nothing to refund is a refusal before any call.
    const none = provider(() => { throw new Error("no call expected"); });
    expect(await none.payplus.refund("", 2990)).toEqual({ ok: false }); expect(await none.payplus.refund("trx-1", 0)).toEqual({ ok: false });
    expect(none.fetcher).not.toHaveBeenCalled();
  });

  it("never closes an order on an approval that is not a clean, full refund (Codex review, 2026-12-02)", async () => {
    const approved = (amount: unknown) => ({ results: { status: "success", code: 0 }, data: { transaction: { uid: "trx-refund-1", status_code: "000", amount } } });
    // An approved-looking body on a gateway error.
    await expect(provider(() => approved(29.9), 502).payplus.refund("trx-1", 2990)).rejects.toBeInstanceOf(PayPlusUnknownOutcome);
    // An approval for less, for more, or without saying how much.
    for (const amount of [1, 39.9, undefined, "", "abc"])
      await expect(provider(() => approved(amount)).payplus.refund("trx-1", 2990)).rejects.toBeInstanceOf(PayPlusUnknownOutcome);
    // The amount may come back as a string.
    expect(await provider(() => approved("29.90")).payplus.refund("trx-1", 2990)).toEqual({ ok: true, providerRefundId: "trx-refund-1" });
    // Exact to the agora: 29.899 does not round its way into a full refund (Codex re-review, 2026-12-02).
    for (const amount of [29.899, "29.899", 29.901])
      await expect(provider(() => approved(amount)).payplus.refund("trx-1", 2990)).rejects.toBeInstanceOf(PayPlusUnknownOutcome);
    // An error envelope around an approved refund contradicts itself: unknown, never a refusal that invites a retry.
    await expect(provider(() => ({ results: { status: "error", code: 1 }, data: { transaction: { uid: "trx-r", status_code: "000", amount: 29.9 } } })).payplus.refund("trx-1", 2990))
      .rejects.toBeInstanceOf(PayPlusUnknownOutcome);
    // A plain refusal, or one with a declined transaction, is still a refusal.
    expect(await provider(() => ({ results: { status: "error", code: 1 }, data: { transaction: { status_code: "003" } } })).payplus.refund("trx-1", 2990)).toEqual({ ok: false });
  });

  it("converts between agorot and PayPlus's decimal amounts exactly", () => {
    for (const minor of [990, 1490, 2990, 3990, 7980, 11970, 1]) expect(toMinor(toMajor(minor))).toBe(minor);
    expect(toMinor("29.90")).toBe(2990);
    expect(toMinor("29.9000")).toBe(2990);
    for (const bad of [0, -1, "", "abc", null, undefined, Infinity, 29.899999999, "2.995e1"]) expect(toMinor(bad)).toBeNull();
  });

  it("looks up one exact charge through the read-only view, without exposing PayPlus's returned card or customer data", async () => {
    const { payplus, calls, fetcher } = provider(() => transactionView(checkoutCharge));
    expect(await payplus.lookupCheckoutCharge(lookup)).toBe("matching-charge");
    expect(calls).toEqual([expect.objectContaining({ url: "https://restapidev.payplus.co.il/api/v1.0/Transactions/View", body: { more_info: "ord_1" } })]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
  });

  it.each([
    { more_info: "ord_2" }, { transaction_uid: "" }, { transaction_type: "Refund" }, { transaction_is_cancelled: true },
    { transaction_is_cancelled: undefined }, { amount: 29.899 }, { amount: 39.9 }, { currency: "USD" }, { status_code: undefined },
  ])("requires an exact approved, uncancelled charge to report a match (%j)", async change => {
    expect(await provider(() => transactionView({ ...checkoutCharge, ...change })).payplus.lookupCheckoutCharge(lookup)).toBe("review");
  });

  it("keeps absent or ambiguous evidence separate from a transport or response failure", async () => {
    expect(await provider(() => transactionView()).payplus.lookupCheckoutCharge(lookup)).toBe("unconfirmed");
    expect(await provider(() => transactionView({ ...checkoutCharge, status_code: "003" })).payplus.lookupCheckoutCharge(lookup)).toBe("unconfirmed");
    expect(await provider(() => transactionView(checkoutCharge, { ...checkoutCharge, transaction_type: "Refund" })).payplus.lookupCheckoutCharge(lookup)).toBe("review");
    expect(await provider(() => transactionView(checkoutCharge), 502).payplus.lookupCheckoutCharge(lookup)).toBe("unavailable");
    expect(await provider(() => "<html />").payplus.lookupCheckoutCharge(lookup)).toBe("unavailable");
  });

  it("confirms a callback's charge only when the view shows it as the order's one exact approved charge", async () => {
    const confirm = { ...lookup, providerPaymentId: "trx-1" };
    expect(await provider(() => transactionView(checkoutCharge)).payplus.confirmCallbackCharge(confirm)).toBe("matching-charge");
    expect(await provider(() => transactionView({ ...checkoutCharge, transaction_uid: " trx-1 " })).payplus.confirmCallbackCharge(confirm)).toBe("matching-charge");
    expect(await provider(() => transactionView(checkoutCharge)).payplus.confirmCallbackCharge({ ...confirm, providerPaymentId: "trx-2" })).toBe("review");
    expect(await provider(() => transactionView(checkoutCharge)).payplus.confirmCallbackCharge({ ...confirm, providerPaymentId: "" })).toBe("review");
    expect(await provider(() => transactionView()).payplus.confirmCallbackCharge(confirm)).toBe("unconfirmed");
    expect(await provider(() => transactionView(checkoutCharge, checkoutCharge)).payplus.confirmCallbackCharge(confirm)).toBe("review");
    expect(await provider(() => transactionView({ ...checkoutCharge, status_code: "003" })).payplus.confirmCallbackCharge(confirm)).toBe("unconfirmed");
    expect(await provider(() => transactionView({ ...checkoutCharge, transaction_is_cancelled: true })).payplus.confirmCallbackCharge(confirm)).toBe("review");
    expect(await provider(() => transactionView(checkoutCharge)).payplus.confirmCallbackCharge({ ...confirm, amountAgorot: 3990 })).toBe("review");
    expect(await provider(() => transactionView(checkoutCharge), 502).payplus.confirmCallbackCharge(confirm)).toBe("unavailable");
    expect(await provider(() => "<html />").payplus.confirmCallbackCharge(confirm)).toBe("unavailable");
  });
});

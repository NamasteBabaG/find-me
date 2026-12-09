/** Log a fixed outcome for each delivery without recording provider-supplied text. */
const PAYMENT_CALLBACK_OUTCOMES = new Set([
  "ok", "denied by access gate", "rate limited", "rejected: bad signature", "rejected: invalid json",
  "unknown order", "provider mismatch", "duplicate event ignored", "amount mismatch", "checkout session mismatch",
  "checkout charge verification pending", "payment held for dashboard refund", "payment recorded for another sale",
  "refund recorded for another sale", "partial refund recorded for a person",
]);

export function webhookLogLine(endpoint: string, status: number, body: string) {
  const summary = PAYMENT_CALLBACK_OUTCOMES.has(body) ? body : body.startsWith("ignored: ") ? "ignored callback" : "other callback outcome";
  return { endpoint, status, body: summary };
}

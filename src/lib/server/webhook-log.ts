/**
 * One log line per payment-provider callback (2026-12-07). Without it a delivery left no trace in the runtime logs:
 * ten PayPlus callbacks were rejected and only the audit table showed it.
 *
 * The line carries the endpoint, the answer's HTTP status and the answer's short text. Nothing from the request is
 * logged. The text is reduced further: any word with a digit in it, or longer than 24 characters, becomes "#", so no
 * transaction uid, checkout reference, order id or amount can reach the log, even inside a provider-supplied reason.
 */
export function webhookLogLine(endpoint: string, status: number, body: string) {
  const summary = body.split(/\s+/).filter(Boolean).map(word => /\d/.test(word) || word.length > 24 ? "#" : word).join(" ").slice(0, 80);
  return { endpoint, status, body: summary };
}

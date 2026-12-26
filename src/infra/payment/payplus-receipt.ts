import type { PaymentReceiptLookup } from "./types";

const DAY = 24 * 60 * 60_000;
const dateInIsrael = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jerusalem",
  year: "numeric", month: "2-digit", day: "2-digit" });

/** Include the day before the callback in case it arrived after midnight, and today in case issuing was delayed.
 * The GetDocuments reference requires both filters and leaves their format unspecified. Verify this against an
 * actual issued document before enabling the feature. */
export function payPlusReceiptFilter(paidAt: Date, now: number) {
  return { fromDate: dateInIsrael.format(+paidAt - DAY), untilDate: dateInIsrael.format(Math.max(+paidAt, now) + DAY) };
}

export function payPlusReceiptUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 4_096 || !/^https:\/\//i.test(raw) || /[\\\s]/.test(raw)) return null;
  const url = URL.parse(raw);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
      (url.hostname !== "payplus.co.il" && !url.hostname.endsWith(".payplus.co.il"))) return null;
  return url.href;
}

const receipts = new Set(["invoice receipt", "receipt"]);
const otherDocuments = new Set(["credit invoice", "invoice", "tax invoice"]);
const unfinished = new Set(["pending", "processing"]);
const text = (value: unknown) => typeof value === "string" ? value.trim().toLowerCase() : "";

/** GetDocuments documents a root invoices array. Treat an unknown shape or ambiguous receipt as failed. */
export function parsePayPlusReceipt(invoices: unknown): PaymentReceiptLookup {
  if (!Array.isArray(invoices)) return { state: "failed" };
  const urls = new Set<string>();
  for (const invoice of invoices) {
    if (!invoice || typeof invoice !== "object" || Array.isArray(invoice) ||
        typeof invoice.date !== "string" || !invoice.date.trim()) return { state: "failed" };
    const type = text(invoice.type), status = text(invoice.status);
    // A credit on this transaction makes an original receipt unsafe to send until the payment is reconciled.
    if (type === "credit invoice" && status === "success") return { state: "failed" };
    if (otherDocuments.has(type)) continue;
    if (!receipts.has(type)) return { state: "failed" };
    if (unfinished.has(status)) continue;
    if (status !== "success") return { state: "failed" };
    const url = payPlusReceiptUrl(invoice.copy_doc_url) ?? payPlusReceiptUrl(invoice.original_doc_url);
    if (!url) return { state: "failed" };
    urls.add(url);
  }
  if (urls.size === 1) return { state: "available", url: urls.values().next().value! };
  return { state: urls.size === 0 ? "pending" : "failed" };
}

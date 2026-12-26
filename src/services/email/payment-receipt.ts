import type { EmailMessage } from "@/infra/email/types";
import { formatMoney, type Currency } from "@/domain/package";
import { dirOf, getDict, tf, type Locale } from "@/i18n";
import { escapeHtml } from "./html";
import { EMAIL_FONT, EMAIL_PALETTE as P, layout, paragraph } from "./templates";

export interface PaymentReceiptEmailInput {
  to: string;
  locale: Locale;
  worldTitle: string;
  amountMinor: number;
  currency: Currency;
  paidAt: Date;
  orderId: string;
  /** The owner-only page that opens the document. Never the payment provider's own address. */
  receiptLink: string;
  /** A receipt that was issued late can follow the ready mail. */
  gameReady: boolean;
  /** One key per settled charge, reused by every retry. */
  idempotencyKey: string;
}

/** The receipt is an Israeli document, so its day is the day in Israel wherever the server runs. */
const receiptDate = (date: Date, locale: Locale) => new Intl.DateTimeFormat(locale === "he" ? "he-IL" : "en-GB",
  { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jerusalem" }).format(date);

/** The payment is confirmed and its receipt can be opened. The official document is issued by the payment provider. */
export function paymentReceiptEmail(input: PaymentReceiptEmailInput): EmailMessage {
  const m = getDict(input.locale).email.receipt;
  const start = dirOf(input.locale) === "rtl" ? "right" : "left", end = start === "right" ? "left" : "right";
  const rows: Array<[label: string, value: string]> = [
    [m.world, input.worldTitle],
    [m.date, receiptDate(input.paidAt, input.locale)],
    [m.amount, formatMoney(input.amountMinor, input.currency, input.locale)],
  ];
  const cells = rows.map(([label, value], index) => {
    const total = index === rows.length - 1, rim = total ? `border-top:1px solid ${P.line};` : "";
    const space = total ? "14px 0 2px" : "0 0 10px";
    return `<tr>
        <td style="${rim}padding:${space};font-family:${EMAIL_FONT};font-size:15px;line-height:24px;color:${P.text};text-align:${start};vertical-align:top;">${escapeHtml(label)}</td>
        <td style="${rim}padding:${space};padding-${start}:16px;font-family:${EMAIL_FONT};font-size:${total ? 20 : 15}px;line-height:24px;font-weight:700;color:${P.ink};text-align:${end};vertical-align:top;word-break:break-word;"><bdi>${escapeHtml(value)}</bdi></td>
      </tr>`;
  }).join("");
  const summary = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 0;"><tr><td bgcolor="${P.panel}" style="background:${P.panel};border-radius:18px;padding:20px;">
      <table width="100%" cellpadding="0" cellspacing="0" border="0">${cells}</table>
    </td></tr></table>`;
  const note = `<p style="margin:12px auto 0;max-width:400px;font-family:${EMAIL_FONT};font-size:14px;line-height:22px;color:${P.quiet};">${escapeHtml(m.signIn)}</p>`;
  // Keep the ink outline and yellow cell in Outlook even without border radius or shadow.
  const open = `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:24px auto 8px;">
    <tr><td align="center" bgcolor="${P.sun}" style="background:${P.sun};border:2px solid ${P.ink};border-radius:999px;box-shadow:3px 4px 0 ${P.ink};mso-padding-alt:16px 32px;">
      <a href="${escapeHtml(input.receiptLink)}" style="display:inline-block;padding:16px 32px;font-family:${EMAIL_FONT};font-size:18px;line-height:24px;font-weight:700;color:${P.ink};text-decoration:none;">${escapeHtml(m.button)}</a>
    </td></tr></table>`;
  const reference = `<p style="margin:24px 0 0;font-family:${EMAIL_FONT};font-size:13px;line-height:20px;color:${P.quiet};word-break:break-all;">${escapeHtml(m.order)} <bdi dir="ltr">${escapeHtml(input.orderId)}</bdi></p>`;
  const next = input.gameReady ? "" : `<div style="margin-top:22px;">${paragraph(m.next, 16)}</div>`;
  return {
    to: input.to,
    tag: "payment-receipt",
    idempotencyKey: input.idempotencyKey,
    subject: m.subject,
    html: layout(input.locale, m.title, paragraph(m.body) + summary + open + note + next + reference,
      { brandMark: new URL("/og/logo.png", input.receiptLink).href, preheader: tf(m.preheader, { world: input.worldTitle }), align: "center" }),
    text: [m.title, m.body, rows.map(([label, value]) => `${label}: ${value}`).join("\n"), `${m.button}\n${input.receiptLink}`,
      m.signIn, ...(input.gameReady ? [] : [m.next]), m.order + " " + input.orderId].join("\n\n"),
  };
}

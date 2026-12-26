import { describe, expect, it } from "vitest";
import { escapeHtml } from "../html";
import { paymentReceiptEmail } from "../payment-receipt";

const input = {
  to: "parent@example.invalid", worldTitle: "Synthetic world", amountMinor: 2900, currency: "ILS" as const,
  // 23:30 UTC on 24 December is already the 25th in Israel, where the receipt is issued.
  paidAt: new Date("2026-12-24T23:30:00.000Z"), orderId: "ord_synthetic123",
  receiptLink: "https://example.invalid/family/receipt?order=ord_synthetic123&from=mail",
  gameReady: false, idempotencyKey: "payment-receipt:ord_synthetic123",
};

describe("the parent's receipt email", () => {
  it.each([
    ["he", "29 ₪", "25 בדצמבר 2026", "הציור כבר התחיל"],
    ["en", "₪29", "25 December 2026", "The drawing has already begun"],
  ] as const)("shows the order in %s, in the HTML and in the plain text", (locale, amount, date, next) => {
    const mail = paymentReceiptEmail({ ...input, locale });
    expect(mail).toMatchObject({ to: input.to, tag: "payment-receipt", idempotencyKey: input.idempotencyKey });
    for (const part of [mail.html, mail.text]) {
      for (const value of [amount, date, input.worldTitle, input.orderId, next]) expect(part).toContain(value);
    }
    expect(mail.html).toContain(`href="${escapeHtml(input.receiptLink)}"`);
    expect(mail.text).toContain(input.receiptLink);
    expect(mail.html).toContain(`dir="${locale === "he" ? "rtl" : "ltr"}"`);
  });

  it.each(["he", "en"] as const)("does not promise a drawing that has already finished when a late receipt arrives in %s", locale => {
    const late = paymentReceiptEmail({ ...input, locale, gameReady: true });
    for (const part of [late.html, late.text]) expect(part).not.toMatch(/הציור כבר התחיל|drawing has already begun/);
  });

  it("escapes what it is given and reads with pictures blocked", () => {
    const worldTitle = '<img src="//x.invalid">';
    const mail = paymentReceiptEmail({ ...input, locale: "en", worldTitle });
    expect(mail.html).not.toContain(worldTitle);
    expect(mail.html).toContain(escapeHtml(worldTitle));
    expect(mail.html.match(/<img[^>]+>/gi)).toEqual([expect.stringContaining('src="https://example.invalid/og/logo.png"')]);
    expect(mail.html).toContain("mso-padding-alt:");
    expect(mail.html.indexOf(input.orderId + "</bdi>")).toBeGreaterThan(mail.html.indexOf("mso-padding-alt:"));
    expect(mail.text).toContain(input.orderId);
  });

  it("keeps dollars and agorot exact", () => {
    expect(paymentReceiptEmail({ ...input, locale: "en", currency: "USD", amountMinor: 999 }).text).toContain("$9.99");
    expect(paymentReceiptEmail({ ...input, locale: "he", amountMinor: 3990 }).text).toContain("39.90 ₪");
  });
});

import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { EmailMessage } from "../src/infra/email/types";
import { extraGamesEmail } from "../src/services/email/extra-games";
import { paymentReceiptEmail } from "../src/services/email/payment-receipt";
import { firstPlayFeedbackEmail, gameDelayedEmail } from "../src/services/email/templates";

/** Sample names only, one per language (never a real child's name). Writes files; sends nothing. */
const SAMPLE = { he: { name: "נועם", world: "מסע בזמן" }, en: { name: "Noam", world: "Journey Through Time" } } as const;

async function preview() {
  const output = resolve("work/parent-email-preview"), site = "https://example.invalid", to = "parent@example.invalid";
  await mkdir(output, { recursive: true });
  for (const locale of ["he", "en"] as const) {
    const { name: childName, world: worldTitle } = SAMPLE[locale], unsubscribe = `${site}/feedback/preview-optout`;
    const answer = (choice: string) => `${site}/feedback/preview-${choice}`;
    const mails: Record<string, EmailMessage> = {
      receipt: paymentReceiptEmail({ to, locale, worldTitle, amountMinor: 2900, currency: "ILS", paidAt: new Date("2026-12-31T10:00:00Z"),
        orderId: "ord_sample000000000001", receiptLink: `${site}/receipt/sample`, gameReady: false, idempotencyKey: "preview" }),
      delayed: gameDelayedEmail(to, locale),
      feedback: firstPlayFeedbackEmail({ to, locale, childName, unsubscribe,
        links: { choices: { very: answer("very"), somewhat: answer("somewhat"), no: answer("no") } } }),
      "gift-opened": firstPlayFeedbackEmail({ to, locale, childName, unsubscribe, links: { gift: answer("gift") } }),
      "extra-games": extraGamesEmail({ to, locale, childName, gamesLink: `${site}/family/sample/play/sample?games=1`, unsubscribe }),
    };
    for (const [name, mail] of Object.entries(mails)) {
      await writeFile(join(output, `${name}-${locale}.html`), mail.html);
      await writeFile(join(output, `${name}-${locale}.txt`), `${mail.subject}\n\n${mail.text}`);
    }
  }
  console.log(output);
}

preview().catch(error => {
  console.error("Could not write the email previews.", error instanceof Error ? error.name : "Error");
  process.exitCode = 1;
});

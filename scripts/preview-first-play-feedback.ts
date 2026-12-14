import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { firstPlayFeedbackEmail } from "../src/services/email/templates";

/** Sample names only, one per language (never a real child's name). */
const SAMPLE_NAME = { he: "נועם", en: "Noam" } as const;

async function preview() {
  const output = resolve("work/first-play-feedback-preview");
  await mkdir(output, { recursive: true });
  for (const locale of ["he", "en"] as const) {
    const fields = {
      to: "parent@example.invalid", locale, childName: SAMPLE_NAME[locale],
      unsubscribe: "https://example.invalid/feedback/preview-optout",
    };
    const regular = firstPlayFeedbackEmail({
      ...fields,
      links: { choices: {
        very: "https://example.invalid/feedback/preview-very",
        somewhat: "https://example.invalid/feedback/preview-somewhat",
        no: "https://example.invalid/feedback/preview-no",
      } },
    });
    const gift = firstPlayFeedbackEmail({ ...fields, links: { gift: "https://example.invalid/feedback/preview-gift" } });
    await writeFile(join(output, `feedback-${locale}.html`), regular.html);
    await writeFile(join(output, `gift-opened-${locale}.html`), gift.html);
    await writeFile(join(output, `feedback-${locale}.txt`), `${regular.subject}\n\n${regular.text}`);
    await writeFile(join(output, `gift-opened-${locale}.txt`), `${gift.subject}\n\n${gift.text}`);
  }
  console.log(output);
}

preview().catch(error => {
  console.error("Could not write the feedback previews.", error instanceof Error ? error.name : "Error");
  process.exitCode = 1;
});

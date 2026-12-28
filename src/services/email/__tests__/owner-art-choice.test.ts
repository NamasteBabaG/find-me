import { afterEach, expect, it, vi } from "vitest";
import { ResendEmailProvider } from "@/infra/email/resend";
import { OWNER_ART_CONCERNS } from "@/domain/generation/owner-art-open";
import { getDict } from "@/i18n";
import { ownerArtBlockedEmail, ownerArtChoiceEmail } from "../owner-art-choice";

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lfsAAAAASUVORK5CYII=", "base64");
const origin = "https://qa.example.invalid/api/ops/art-choice";
const stopLink = `${origin}?token=synthetic-stop`;
afterEach(() => vi.unstubAllGlobals());

it('gives an unapprovable checkpoint one explicit operator stop without sending a picture', () => {
  const mail = ownerArtBlockedEmail({ to: 'ops@example.invalid', locale: 'he', gameId: 'synthetic-game', boardTitle: 'Synthetic board', stopLink });
  expect(mail.attachments).toBeUndefined();
  expect(mail.html).toContain(`href="${stopLink}"`);
  expect(mail.html).not.toContain('cid:');
  expect(mail.html.match(/href=/g)).toHaveLength(1);
});

it.each(["he", "en"] as const)("keeps the existing illustrations and matching approval links in the %s email", async locale => {
  const candidates = ([2, 3] as const).map(attempt => ({ attempt, image: pixel, mediaType: "image/png" as const,
    reason: "composition", link: `${origin}?token=synthetic-choice-${attempt}` }));
  const email = ownerArtChoiceEmail({ to: "ops@example.invalid", locale, gameId: "synthetic-game", boardTitle: "Synthetic board", candidates, stopLink });
  expect(email.attachments).toHaveLength(2);
  for (const candidate of candidates) {
    expect(email.html).toContain(`src="cid:owner-art-choice-${candidate.attempt}"`);
    expect(email.html).toContain(`href="${candidate.link}"`);
  }
  expect(email.html.indexOf(candidates[1]!.link)).toBeLessThan(email.html.indexOf(stopLink));
  expect(email.html).not.toContain("/admin/");
  const send = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ id: "synthetic-receipt" }));
  vi.stubGlobal("fetch", send);
  await new ResendEmailProvider("synthetic-key", "test@example.invalid").send({ ...email, idempotencyKey: "synthetic-notice" });
  const payload = JSON.parse(send.mock.calls[0]![1].body as string);
  expect(payload.to).toEqual(["ops@example.invalid"]);
  expect(payload.attachments.map((item: { content_id: string }) => item.content_id)).toEqual(["owner-art-choice-2", "owner-art-choice-3"]);
});

const retryLink = `${origin}?token=synthetic-retry`;
const five = ([1, 2, 3, 4, 5] as const).map(attempt => ({ attempt, image: pixel, mediaType: "image/png" as const,
  reason: OWNER_ART_CONCERNS[attempt]!, link: `${origin}?token=synthetic-choice-${attempt}` }));

it("offers one more try after every picture, and leaves stopping as the last small link", () => {
  const mail = ownerArtChoiceEmail({ to: "ops@example.invalid", locale: "he", gameId: "synthetic-game", boardTitle: "Synthetic board", candidates: five, retryLink, stopLink });
  expect(mail.attachments).toHaveLength(5);
  const links = [...mail.html.matchAll(/href="([^"]+)"/g)].map(match => match[1]);
  expect(links).toEqual([...five.map(candidate => candidate.link), retryLink, stopLink]);
  expect(mail.text).toContain(retryLink);
  expect(mail.text).toContain("לפתוח באדמין");
  expect(mail.html + mail.text + mail.subject).not.toMatch(/איור|לוח/);
});

it("offers one more try when no picture can be approved", () => {
  const mail = ownerArtBlockedEmail({ to: "ops@example.invalid", locale: "he", gameId: "synthetic-game", boardTitle: "Synthetic board", retryLink, stopLink });
  expect([...mail.html.matchAll(/href="([^"]+)"/g)].map(match => match[1])).toEqual([retryLink, stopLink]);
  expect(mail.text).toContain("לפתוח באדמין");
});

it.each(["he", "en"] as const)("explains every concern in its own words in %s", locale => {
  const reasons: Partial<Record<string, string>> = getDict(locale).email.ownerArtChoice.reasons;
  const words = OWNER_ART_CONCERNS.map(concern => reasons[concern]);
  expect(words.every(Boolean)).toBe(true);
  expect(new Set(words).size).toBe(words.length);
});

it("asks about the base character in its own words, with every sheet painted so far", () => {
  const candidates = [...five, { ...five[0]!, attempt: 6, link: `${origin}?token=synthetic-choice-6` }];
  const mail = ownerArtChoiceEmail({ to: "ops@example.invalid", locale: "he", gameId: "synthetic-game", sheet: true,
    boardTitle: getDict("he").email.ownerArtChoice.sheet.name, candidates, retryLink, stopLink });
  expect(mail.attachments).toHaveLength(6);
  expect(mail.subject).toContain("דמות הבסיס");
  expect(mail.text).toContain(getDict("he").email.ownerArtChoice.sheet.body);
  expect(mail.text).toContain("לפתוח באדמין");
  expect(mail.text).not.toContain("מחבוא");
});

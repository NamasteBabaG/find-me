import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { firstPlayFeedbackWindow, tappedFeedbackLink } from "@/domain/feedback";
import type { EmailMessage } from "@/infra/email/types";
import { applyTestSchema } from "@/lib/test-schema";
import { deleteAdventureAlbum } from "../adventure-album.service";
import { firstPlayFeedbackEmail } from "../email/templates";
import type { Container } from "../container";
import { feedbackActivation, feedbackToken, readFeedbackToken, saveFeedback, sweepFirstPlayFeedback, unsubscribeFeedback } from "../first-play-feedback.service";

let db: PrismaClient;
let scratch: string;
const now = new Date("2026-12-14T10:00:00Z");
const earliestPlay = new Date("2026-12-11T00:00:00Z");
const minute = 60_000;
const day = 24 * 60;
const secret = "test-only-feedback-secret";
const send = vi.fn(async (_mail: EmailMessage) => ({ id: "synthetic-mail" }));
const track = vi.fn();

beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-feedback-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
});
beforeEach(async () => {
  vi.clearAllMocks();
  await db.order.deleteMany();
  await db.game.deleteMany();
  await db.childProfile.deleteMany();
  await db.user.deleteMany();
});
afterAll(async () => {
  await db?.$disconnect();
  const dir = path.resolve(scratch);
  if (path.dirname(dir) === realpathSync(tmpdir()) && path.basename(dir).startsWith("findme-feedback-")) rmSync(dir, { recursive: true, force: true });
});

const container = () => ({
  db, email: { send, id: "resend" }, analytics: { track }, appUrl: "https://fixture.example.invalid", secret,
}) as unknown as Container;

async function game(id: string, firstMinutesAgo: number, options: {
  lastMinutesAgo?: number; gift?: boolean; provider?: string; optOut?: boolean; deleted?: boolean; played?: boolean;
} = {}) {
  const owner = await db.user.create({ data: { id: `usr_${id}`, email: `${id}@example.invalid`, feedbackOptOutAt: options.optOut ? now : null } });
  const child = await db.childProfile.create({ data: { id: `child-${id}`, displayName: "Synthetic & safe" } });
  await db.game.create({ data: { id, ownerId: owner.id, childProfileId: child.id, status: "DELIVERED", paidAt: earliestPlay,
    giftJson: options.gift ? '{"message":"Synthetic gift"}' : null, deletedAt: options.deleted ? now : null } });
  await db.order.create({ data: { id: `order-${id}`, gameId: id, userId: owner.id, amountAgorot: 3990,
    paidAt: earliestPlay, paymentStatus: "PAID", provider: options.provider ?? "payplus", packageTier: "ONE_WORLD" } });
  const session = await db.playSession.create({ data: { id: `session-${id}`, gameId: id, anonymousSessionId: id } });
  // An unplayed game may still have a session (the link was opened), but never a scene_started.
  if (options.played !== false) {
    await db.progressEvent.create({ data: { id: `first-${id}`, sessionId: session.id, eventType: "scene_started", createdAt: new Date(+now - firstMinutesAgo * minute) } });
  }
  if (options.lastMinutesAgo !== undefined) {
    const second = await db.playSession.create({ data: { id: `second-session-${id}`, gameId: id, anonymousSessionId: "new-device" } });
    await db.progressEvent.create({ data: { id: `last-${id}`, sessionId: second.id, eventType: "target_found", createdAt: new Date(+now - options.lastMinutesAgo * minute) } });
  }
}

const sweep = (at = now, excludedEmails: string[] = []) =>
  sweepFirstPlayFeedback(container(), { earliestPlay, excludedEmails, deadlineAt: +at + 30_000, now: () => at });

function messageToken(mail: EmailMessage, position = 0) {
  const links = Array.from(mail.text.matchAll(/\/feedback\/([^.\s]+\.[A-Za-z0-9_-]+)/g));
  return links[position]![1]!;
}

describe("first-play feedback", () => {
  it("waits a full day after the first play and requires 30 quiet minutes across sessions", async () => {
    await game("not-yet", day - 1);
    await game("gift-not-yet", day - 1, { gift: true });
    await game("another-device", day + 5, { lastMinutesAgo: 29 });
    await game("eligible", day, { lastMinutesAgo: 30 });
    await sweep();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({ to: "eligible@example.invalid", tag: "first-play-feedback" });
    expect(await db.feedbackResponse.count()).toBe(1);
  });

  it("sends nothing, feedback or gift, for a game that was never played", async () => {
    await game("unplayed", 3 * day, { played: false });
    await game("unplayed-gift", 3 * day, { played: false, gift: true });
    await sweep();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the gift notice a day after the first play, like the feedback mail", async () => {
    await game("gift-day", day, { gift: true });
    await sweep();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({ to: "gift-day@example.invalid", subject: "Your gift was opened 🎁" });
  });

  it("checks Israel's quiet hours through the winter and summer", () => {
    expect(firstPlayFeedbackWindow(new Date("2026-12-14T06:59:00Z"))).toBe(false);
    expect(firstPlayFeedbackWindow(new Date("2026-12-14T07:00:00Z"))).toBe(true);
    expect(firstPlayFeedbackWindow(new Date("2026-12-14T18:30:00Z"))).toBe(true);
    expect(firstPlayFeedbackWindow(new Date("2026-12-14T18:31:00Z"))).toBe(false);
    expect(firstPlayFeedbackWindow(new Date("2026-07-14T06:00:00Z"))).toBe(true);
  });

  it("holds a day mark that falls at night until the next 09:00, and claims it once under concurrency", async () => {
    // First played 13.12 at 22:00 Israel: the day mark is 14.12 at 22:00, outside the window.
    await game("overnight", 14 * 60);
    await sweep(new Date("2026-12-14T19:59:00Z"));
    await sweep(new Date("2026-12-14T20:00:00Z"));
    await sweep(new Date("2026-12-15T06:59:00Z"));
    expect(send).not.toHaveBeenCalled();
    const morning = new Date("2026-12-15T07:00:00Z");
    await Promise.all([sweep(morning), sweep(morning)]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await db.feedbackResponse.findUnique({ where: { gameId: "overnight" } })).toMatchObject({ sentAt: morning });
  });

  it("excludes opted-out, deleted, mock, pre-activation and admin games", async () => {
    await game("mock", day + 120, { provider: "mock" });
    await game("opted", day + 120, { optOut: true });
    await game("deleted", day + 120, { deleted: true });
    await game("test-admin", day + 120);
    await game("older", 4 * day);
    await sweep(now, ["test-admin@example.invalid"]);
    expect(send).not.toHaveBeenCalled();
  });

  it("enables scheduling only with live payment and the qualified production schema", () => {
    const production = { APP_ENV: "production", PAYPLUS_ENVIRONMENT: "live", PAYMENT_PROVIDER: "payplus",
      FIRST_PLAY_FEEDBACK_FROM: earliestPlay.toISOString(), DATABASE_URL: "postgresql://database.example.invalid/game?schema=app",
    } as Parameters<typeof feedbackActivation>[0];
    expect(feedbackActivation(production, "resend")).toEqual(earliestPlay);
    expect(feedbackActivation({ ...production, APP_ENV: "qa" }, "resend")).toBeNull();
    expect(feedbackActivation({ ...production, DATABASE_URL: production.DATABASE_URL.replace("schema=app", "schema=qa") }, "resend")).toBeNull();
    expect(feedbackActivation(production, "console")).toBeNull();
  });

  it("sends the gift notice with a forwardable link that has no preselected answer", async () => {
    await game("gift", day + 120, { gift: true });
    await sweep();
    const mail = send.mock.calls[0]![0];
    expect(mail.subject).toBe("Your gift was opened 🎁");
    expect(readFeedbackToken(secret, messageToken(mail), +now)).toMatchObject({ kind: "reply", gameId: "gift" });
    expect(readFeedbackToken(secret, messageToken(mail), +now)).not.toHaveProperty("choice");
    expect(mail.html).toContain("Synthetic &amp; safe");
  });

  it("rejects forged and expired links, updates one response and never tracks free text", async () => {
    await game("feedback", day + 120);
    await sweep();
    const mail = send.mock.calls[0]![0], first = messageToken(mail), second = messageToken(mail, 1);
    expect(await saveFeedback(container(), first + "broken")).toBe(false);
    const expired = feedbackToken(secret, { kind: "reply", gameId: "feedback", choice: "no", expires: 0 });
    expect(await saveFeedback(container(), expired)).toBe(false);
    expect(await saveFeedback(container(), first)).toBe(true);
    expect(await saveFeedback(container(), second)).toBe(true);
    const input = { likeness: "somewhat", difficulty: "just_right", change: "Synthetic private free text", contact: true } as const;
    expect(await saveFeedback(container(), second, input)).toBe(true);
    expect(await saveFeedback(container(), second, input)).toBe(true);
    expect(await db.feedbackResponse.count()).toBe(1);
    expect(await db.feedbackResponse.findUnique({ where: { gameId: "feedback" } })).toMatchObject(input);
    expect(track.mock.calls.map(call => call[0])).toEqual(["feedback_email_sent", "feedback_answered", "feedback_completed"]);
    expect(JSON.stringify(track.mock.calls)).not.toContain(input.change);
    expect(JSON.stringify(track.mock.calls)).not.toContain("@example");
  });

  it("removes feedback with the game while its separate unsubscribe remains usable", async () => {
    await game("erase", day + 120);
    await sweep();
    const mail = send.mock.calls[0]![0];
    await db.$transaction(async tx => {
      await tx.game.update({ where: { id: "erase" }, data: { deletedAt: now } });
      await deleteAdventureAlbum(tx, "erase");
    });
    expect(await db.feedbackResponse.count()).toBe(0);
    expect(await saveFeedback(container(), messageToken(mail))).toBe(false);
    expect(await unsubscribeFeedback(container(), messageToken(mail, 3))).toBe(true);
    expect(await db.user.findUnique({ where: { id: "usr_erase" } })).toMatchObject({ feedbackOptOutAt: expect.any(Date) });
  });

  it("does not repeat a delivery after an ambiguous transport error", async () => {
    await game("unknown", day + 120);
    send.mockRejectedValueOnce(new Error("synthetic timeout"));
    await sweep();
    await sweep();
    expect(send).toHaveBeenCalledOnce();
    expect(await db.feedbackResponse.findUnique({ where: { gameId: "unknown" } })).toMatchObject({ sentAt: null, failedAt: now });
  });

  it("draws one question with three answers, only the warm one in sun, and a quiet unsubscribe", () => {
    const links = { choices: { very: "https://x.invalid/v", somewhat: "https://x.invalid/s", no: "https://x.invalid/n" } };
    for (const locale of ["he", "en"] as const) {
      const mail = firstPlayFeedbackEmail({ to: "a@example.invalid", locale, childName: "Synthetic", links, unsubscribe: "https://x.invalid/o" });
      expect(mail.html).toContain(`dir="${locale === "he" ? "rtl" : "ltr"}"`);
      for (const href of Object.values(links.choices)) expect(mail.html.split(`href="${href}"`)).toHaveLength(2);
      expect(mail.html.match(/background:#FFC53D;border:2px solid/g)).toHaveLength(1);
      expect(mail.html).toMatch(/<a href="https:\/\/x\.invalid\/o" style="[^"]*color:#6E6C81;/);
      expect(mail.html).not.toMatch(/\p{Extended_Pictographic}/u);
      const gift = firstPlayFeedbackEmail({ to: "a@example.invalid", locale, childName: "Synthetic", links: { gift: "https://x.invalid/g" }, unsubscribe: "https://x.invalid/o" });
      expect(gift.html).toMatch(/background:#17162B;[^>]*>\s*<a href="https:\/\/x\.invalid\/g"/);
      expect(gift.html).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });

  it("lets a deliberate navigation record immediately, and leaves link previews read-only", () => {
    expect(tappedFeedbackLink(new Headers({ "sec-fetch-mode": "navigate" }))).toBe(false);
    expect(tappedFeedbackLink(new Headers({ "sec-fetch-mode": "navigate", "sec-fetch-user": "?1" }))).toBe(true);
  });
});

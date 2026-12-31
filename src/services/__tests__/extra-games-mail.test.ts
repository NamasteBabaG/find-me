import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { publicBeachDemo } from "../../../content/demo/beach-v1";
import { findWorld } from "../../../content/worlds";
import { composeWorld } from "@/domain/game/compose";
import { emptyAdventureProgress, recordAdventureEvent } from "@/domain/adventure/progress";
import { GameConfigSchema } from "@/domain/game/config";
import type { EmailMessage } from "@/infra/email/types";
import { applyTestSchema } from "@/lib/test-schema";
import type { Container } from "../container";
import { sweepExtraGamesMail } from "../extra-games-mail.service";
import { readFeedbackToken, unsubscribeFeedback } from "../first-play-feedback.service";

let db: PrismaClient, scratch: string;
const hour = 60 * 60_000, now = Date.parse("2026-12-14T10:05:00Z"), deliveredFrom = new Date("2026-12-10T00:00:00Z");
const secret = "test-only-extra-games-secret";
const send = vi.fn(async (_mail: EmailMessage) => ({ id: "synthetic-mail" }));
const c = () => ({ db, secret, appUrl: "https://fixture.example.invalid", email: { id: "resend", send } }) as unknown as Container;
const sweep = (excludedEmails: string[] = []) => sweepExtraGamesMail(c(), { deliveredFrom, excludedEmails, deadlineAt: Date.now() + 60_000 });

beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-extra-games-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
}, 30_000);
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  send.mockClear();
  for (const table of [db.auditLog, db.order, db.game, db.childProfile, db.familyChild, db.user] as Array<{ deleteMany(): Promise<unknown> }>) await table.deleteMany();
});
afterEach(() => vi.useRealTimers());
afterAll(async () => { await db?.$disconnect(); rmSync(scratch, { recursive: true, force: true }); });

/** Nine copies of the public demo picture on the real nine-stop route. */
function finished(id: string, missing: number) {
  const config = publicBeachDemo("en"), board = config.adventure!.boards[0]!, scene = config.scenes[0]!;
  const world = composeWorld(findWorld("journey")!, config.child, "en");
  config.gameId = id;
  config.scenes = world.nodes.map(node => ({ ...structuredClone(scene), slug: node.boardSlug, worldSlug: world.slug, version: 12 }));
  config.adventure!.boards = config.scenes.map(row => ({ ...structuredClone(board), boardSlug: row.slug, worldSlug: world.slug, sceneVersion: 12 }));
  config.worlds = [world]; config.world = world;
  const parsed = GameConfigSchema.parse(config);
  const finds = config.scenes.flatMap(row => row.targets.map(target => ({ boardSlug: row.slug, targetId: target.id, variant: "A" as const })));
  let progress = emptyAdventureProgress(id, parsed.adventure!);
  for (const find of finds.slice(0, finds.length - missing)) progress = recordAdventureEvent(progress, id, parsed.adventure!, { kind: "target-found", ...find }).progress;
  return { configJson: JSON.stringify(parsed), snapshotJson: JSON.stringify(progress), revision: 27 };
}

async function game(id: string, options: { owner?: string; missing?: number; playedHoursAgo?: number; optOut?: boolean; refunded?: boolean;
  deliveredAt?: Date; feedbackHoursAgo?: number; locale?: string } = {}) {
  const ownerId = options.owner ?? `usr_${id}`, { configJson, ...album } = finished(id, options.missing ?? 0);
  await db.user.upsert({ where: { id: ownerId }, update: {}, create: { id: ownerId, email: `${ownerId}@example.invalid`, feedbackOptOutAt: options.optOut ? new Date(now) : null } });
  await db.familyChild.create({ data: { id: `fam_${id}`, ownerId, displayName: "Sample" } });
  await db.childProfile.create({ data: { id: `child_${id}`, displayName: "Sample & safe" } });
  await db.game.create({ data: { id, ownerId, familyChildId: `fam_${id}`, childProfileId: `child_${id}`, status: "DELIVERED", locale: options.locale ?? "he",
    paidAt: deliveredFrom, deliveredAt: options.deliveredAt ?? deliveredFrom, configJson, adventureAlbum: { create: album },
    ...(options.feedbackHoursAgo === undefined ? {} : { feedback: { create: { claimedAt: new Date(now - options.feedbackHoursAgo * hour) } } }),
    orders: { create: { id: `order_${id}`, userId: ownerId, provider: "payplus", packageTier: "ONE_WORLD", amountAgorot: 2900, paymentStatus: "PAID",
      paidAt: deliveredFrom, refundedAt: options.refunded ? new Date(now) : null } },
    playSessions: { create: { id: `session_${id}`, anonymousSessionId: id, events: { create: { id: `event_${id}`, eventType: "target_found",
      createdAt: new Date(now - (options.playedHoursAgo ?? 25) * hour) } } } } } });
}

describe("the mail about the three extra games", () => {
  it("goes once per family, a day after the last play, with a link that opens the finished world's games", async () => {
    await game("game_first", { owner: "usr_family" });
    await game("game_second", { owner: "usr_family" });
    await Promise.all([sweep(), sweep()]);
    await sweep();
    expect(send).toHaveBeenCalledTimes(1);
    const mail = send.mock.calls[0]![0];
    expect(mail).toMatchObject({ to: "usr_family@example.invalid", tag: "extra-games", subject: "נפתחו עוד שלושה משחקים עם Sample & safe" });
    expect(mail.text).toContain("https://fixture.example.invalid/family/fam_game_first/play/game_first?world=journey&games=1");
    expect(mail.html).toContain("Sample &amp; safe");
    // The games are part of the game already bought: nothing in the mail offers or prices anything.
    expect(mail.text).not.toMatch(/₪|\$|מחיר|מבצע|לקנ|לרכ|purchase|\/create/);
  });

  it("stays silent for an unfinished world, a recent play, a refund, an earlier delivery, a tester and an opted-out parent", async () => {
    await game("game_unfinished", { missing: 1 });
    await game("game_recent", { playedHoursAgo: 23 });
    await game("game_refunded", { refunded: true });
    await game("game_earlier", { deliveredAt: new Date(+deliveredFrom - 1) });
    await game("game_tester");
    await game("game_opted", { optOut: true });
    await sweep(["usr_game_tester@example.invalid"]);
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves two days after the feedback mail", async () => {
    await game("game_feedback", { feedbackHoursAgo: 47 });
    await sweep();
    expect(send).not.toHaveBeenCalled();
    vi.setSystemTime(now + hour);
    await sweep();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("waits for daytime in Israel and for the start of the hour", async () => {
    await game("game_clock");
    for (const time of ["2026-12-14T21:05:00Z", "2026-12-15T06:05:00Z", "2026-12-15T10:10:00Z"]) { vi.setSystemTime(Date.parse(time)); await sweep(); }
    expect(send).not.toHaveBeenCalled();
    vi.setSystemTime(Date.parse("2026-12-15T11:05:00Z"));
    await sweep();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("retries a lost answer with the same key and body, also on the next day", async () => {
    await game("game_retry", { locale: "en" });
    vi.setSystemTime(Date.parse("2026-12-14T18:05:00Z"));
    send.mockRejectedValueOnce(new Error("synthetic lost answer"));
    await sweep();
    // The database stamps rows by the real clock, which this test replaces.
    await db.auditLog.updateMany({ where: { id: { startsWith: "aud_extra_games_" } }, data: { createdAt: new Date() } });
    vi.setSystemTime(Date.parse("2026-12-15T07:05:00Z"));
    await sweep();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0]).toEqual(send.mock.calls[0]![0]);
    await sweep();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("carries an opt-out that stops the family's next mails", async () => {
    await game("game_optout");
    await sweep();
    const mail = send.mock.calls[0]![0], token = /\/feedback\/(\S+)$/.exec(mail.text)![1]!;
    expect(mail.headers).toEqual({ "List-Unsubscribe": `<https://fixture.example.invalid/feedback/${token}>` });
    expect(readFeedbackToken(secret, token)).toMatchObject({ kind: "optout", ownerId: "usr_game_optout" });
    expect(await unsubscribeFeedback(c(), token)).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: "usr_game_optout" } })).feedbackOptOutAt).not.toBeNull();
  });
});

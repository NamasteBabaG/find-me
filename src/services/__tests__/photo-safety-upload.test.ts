import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DbStorage } from "@/infra/storage/db";
import { LocalDiskStorage } from "@/infra/storage/local";
import type { MockPhotoVerdict, PhotoFace, PhotoSafetyVerdict } from "@/infra/photo-safety/types";
import { MOCK_PHOTO_VERDICTS, mockPhotoSafetyWith } from "@/infra/photo-safety/types";
import { applyTestSchema } from "@/lib/test-schema";
import { attachPhoto, createDraft, replacePhotoForPaidGame, selectPackage, setChildName } from "../create-flow.service";
import { faceRefusal } from "../photo-safety.service";
import { firstIdentityAttempt } from "../generation/paid-photo-restart";
import { boardWizardBudgetOf, boardWizardWorldId } from "../generation/board-conditioned-wizard";
import { DETECTIVES_SCENE_VERSION } from "@/domain/scene/local-patch-versions";
import { boardsOfWorlds } from "../world-catalog.service";

import { deleteGame } from "../game.service";
import * as assets from "../asset.service";
import { runRetention, runRetentionIfDue } from "../retention.service";
import type { Container } from "../container";

vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "qa" }) }));

let db: PrismaClient, scratch: string, image: Buffer, other: Buffer;
const input = () => ({ buffer: image, mimeType: "image/png", crop: null });
const clear: PhotoSafetyVerdict = { kind: "content-clear", face: { faceCount: 1, realPhoto: true, faceClear: true, apparentAdult: "no" } };
const down: PhotoSafetyVerdict = { kind: "content-unavailable" };
const face = (over: Partial<PhotoFace>): PhotoSafetyVerdict => ({ kind: "content-clear",
  face: { faceCount: 1, realPhoto: true, faceClear: true, apparentAdult: "no", ...over } });

beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-photo-safety-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  image = await sharp({ create: { width: 400, height: 420, channels: 3, background: "#446688" } }).png().toBuffer();
  other = await sharp({ create: { width: 400, height: 420, channels: 3, background: "#886644" } }).png().toBuffer();
});
beforeEach(async () => { await db.auditLog.deleteMany(); });
afterAll(async () => {
  await db.$disconnect();
  const dir = path.resolve(scratch);
  if (path.dirname(dir) === realpathSync(tmpdir()) && path.basename(dir).startsWith("findme-photo-safety-")) rmSync(dir, { recursive: true, force: true });
});

async function fixture(verdict: PhotoSafetyVerdict) {
  const storage = new DbStorage(db);
  // The photo's bytes are written by a DbStorage bound to the step's transaction, so the class is watched.
  const put = vi.spyOn(DbStorage.prototype, "put");
  put.mockReset();
  const send = vi.fn(async (..._: unknown[]) => ({ id: "fixture-mail" }));
  const track = vi.fn();
  // Decoding happens before anything waits on the database; the call is what is paid for.
  const prepare = vi.fn(async (buffer: Buffer, request?: unknown) => ({ kind: "prepared-photo", buffer, request }));
  const check = vi.fn(async (..._: unknown[]) => verdict);
  const c = { db, storage, photoSafety: { prepare, check }, analytics: { track }, email: { send },
    alertEmails: ["team@example.invalid"], appUrl: "https://example.invalid" } as unknown as Container;
  const { gameId } = await createDraft(c, null, "he");
  await setChildName(c, gameId, "Synthetic", 7);
  return { c, gameId, put, send, track, check, prepare };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

type Call = { model: string; op: string; args: unknown };
/**
 * A client that lets a test act at a chosen moment: `before` a model call (inside transactions too, and may throw),
 * `after` a call made outside a transaction, and `afterCommit` once a transaction has committed, with its calls.
 */
function tapped<T extends object>(client: T, tap: {
  before?: (model: string, op: string, args: unknown) => void | Promise<void>;
  after?: (model: string, op: string, args: unknown, result: unknown) => void | Promise<void>;
  afterCommit?: (calls: Call[]) => void | Promise<void>;
}, inTransaction?: Call[]): T {
  return new Proxy(client, { get(target, key) {
    const value = Reflect.get(target, key, target);
    if (key === "$transaction" && typeof value === "function") {
      return async (work: unknown, options: unknown) => {
        if (typeof work !== "function") return value.call(target, work, options);
        const calls: Call[] = [];
        const result = await value.call(target, (tx: object) => (work as (tx: object) => unknown)(tapped(tx, tap, calls)), options);
        await tap.afterCommit?.(calls);
        return result;
      };
    }
    if (typeof key === "string" && value && typeof value === "object" && "findMany" in value) {
      return new Proxy(value as object, { get(model, op) {
        const method = Reflect.get(model, op, model);
        if (typeof method !== "function") return method;
        return async (args: unknown) => {
          inTransaction?.push({ model: key, op: String(op), args });
          await tap.before?.(key, String(op), args);
          const result = await method.call(model, args);
          if (!inTransaction) await tap.after?.(key, String(op), args, result);
          return result;
        };
      } });
    }
    return typeof value === "function" ? value.bind(target) : value;
  } });
}
const writes = (calls: Call[], action: string) => calls.some(call => call.op === "create" && (call.args as { data?: { action?: string } }).data?.action === action);
const failure = () => Object.assign(Error("synthetic write failure"), { code: "P1001" });

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Start `work` and go on once it is done or `ms` have passed: work that must wait for a check under way cannot hang the test. */
const startAndWait = (work: Promise<unknown>, ms = 300) => Promise.race([work.then(() => undefined, () => undefined), sleep(ms)]);
const isDeleted = async (gameId: string) => {
  const game = await db.game.findUnique({ where: { id: gameId }, select: { deletedAt: true, status: true } });
  return !game || !!game.deletedAt || game.status === "DELETED";
};
const later = () => new Date(Date.now() + 400 * 24 * 60 * 60_000);
const profileOf = (gameId: string) => db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
const livePhotos = () => db.asset.count({ where: { type: "ORIGINAL_PHOTO", status: { not: "DELETED" } } });
const trailOf = (gameId: string) => db.auditLog.findMany({ where: { entityId: gameId } });
/** The child photos still kept that were stored since `t0`: the tests in a file run one at a time. */
const photosSince = async (t0: Date) => (await db.asset.findMany({ where: { type: "ORIGINAL_PHOTO", status: { not: "DELETED" }, createdAt: { gte: t0 } }, select: { id: true } })).map(row => row.id);

/** Give the draft an owner, who may delete it from the library. */
async function own(f: Fixture) {
  const owner = await db.user.create({ data: { id: `${f.gameId}-owner`, email: `${f.gameId}@example.invalid` } });
  const game = await db.game.update({ where: { id: f.gameId }, data: { ownerId: owner.id } });
  if (game.childProfileId) await db.childProfile.update({ where: { id: game.childProfileId }, data: { ownerId: owner.id } });
  return (c: Container = f.c) => deleteGame(c, f.gameId, { type: "USER", id: owner.id }, owner.id);
}

/** An accepted photo, then the game waits for a new one (QA's "needs a new photo"), on the engine that allows it. */
async function waitingForNewPhoto(f: Fixture) {
  expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
  await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1", status: "NEEDS_NEW_PHOTO" } });
  return (await profileOf(f.gameId)).childProfile!.originalPhotoAssetId!;
}

describe("replace a paid Detective source before painting hides", () => {
  async function paidDetectiveFixture() {
    const f = await fixture(clear);
    await own(f);
    const oldPhoto = await waitingForNewPhoto(f);
    const { ownerId } = await db.game.update({ where: { id: f.gameId }, data: {
      status: "NEEDS_NEW_PHOTO", styleVersion: "local-patch-world-v1", searchLevel: "detectives", paidAt: new Date(), sceneCount: 9,
    } });
    const boardIds = boardsOfWorlds(["kingdom"]);
    await db.gameScene.createMany({ data: boardIds.map((sceneSlug, orderIndex) => ({
      id: `${f.gameId}:${sceneSlug}`, sceneSlug, orderIndex, sceneVersion: DETECTIVES_SCENE_VERSION, gameId: f.gameId,
    })) });
    await db.order.create({ data: { id: `order_${f.gameId}`, gameId: f.gameId, userId: ownerId!, paidAt: new Date(),
      provider: "payplus", providerPaymentId: "synthetic-paid-provider-id", paymentStatus: "PAID", amountAgorot: 2900, packageTier: "ONE_WORLD",
      events: { create: { id: `event_${f.gameId}`, provider: "payplus", providerEventId: `paid_${f.gameId}`, kind: "PAID", payloadJson: "{}" } },
    } });
    await db.generationJob.create({ data: { id: `job_${f.gameId}`, gameId: f.gameId, attempts: 17,
      stepsJson: JSON.stringify({ avatar: { status: "running" }, identityBestOfTwo: { first: "previous-sheet" }, other: "keep" }),
    } });
    const budget = boardWizardBudgetOf(f.c), worldId = boardWizardWorldId(f.gameId);
    for (const attempt of [1, 13]) {
      const key = `wizard:identity:${attempt}`;
      await budget.reserve(worldId, { requestKey: key, scope: "identity", operationFingerprint: `source-${attempt}`, reserveMicroUsd: 500_000 });
      await budget.settle(worldId, key, { providerNamespace: "test", providerRequestId: `fixture-request-${attempt}`, usageId: `usage-${attempt}`,
        rawUsage: { total_tokens: 1 }, model: "simulated-image", amountMicroUsd: 82_000, costBasis: "provider-billed" });
    }
    return { ...f, oldPhoto, budget, worldId };
  }

  it("resumes the one paid order with a new private photo and a fresh identity attempt", async () => {
    const f = await paidDetectiveFixture();
    const ledgerBefore = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: f.worldId } });
    expect(await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other })).toEqual({ ok: true });
    const game = await profileOf(f.gameId);
    const photoId = game.childProfile?.originalPhotoAssetId;
    expect(game.status).toBe("AVATAR_GENERATING");
    expect(photoId).toBeTruthy();
    expect(photoId).not.toBe(f.oldPhoto);
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: `job_${f.gameId}` } });
    const steps = JSON.parse(job.stepsJson);
    expect(job).toMatchObject({ status: "QUEUED", attempts: 18 });
    expect(steps.other).toBe("keep");
    expect(steps.identityBestOfTwo).toBeUndefined();
    expect(firstIdentityAttempt(steps, photoId!)).toBe(14);
    expect(() => firstIdentityAttempt(steps, f.oldPhoto)).toThrow("original photograph");
    expect(await db.worldBudgetLedger.findUnique({ where: { worldId: f.worldId } })).toEqual(ledgerBefore);
    expect(await db.order.findMany({ where: { gameId: f.gameId }, select: { paymentStatus: true, amountAgorot: true } }))
      .toEqual([{ paymentStatus: "PAID", amountAgorot: 2900 }]);
    expect(await db.asset.findUniqueOrThrow({ where: { id: photoId! } })).toMatchObject({ visibility: "PRIVATE", type: "ORIGINAL_PHOTO" });
    expect(await db.asset.findUniqueOrThrow({ where: { id: f.oldPhoto } })).toMatchObject({ status: "DELETED" });
    expect(await replacePhotoForPaidGame(f.c, f.gameId, input())).toMatchObject({ code: "DRAFT_LOCKED" });
  });

  it("keeps the current source and the exact bill while an old request is unresolved", async () => {
    const f = await paidDetectiveFixture();
    await f.budget.reserve(f.worldId, { requestKey: "wizard:identity:14", scope: "identity", operationFingerprint: "pending-source", reserveMicroUsd: 500_000 });
    const ledgerBefore = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: f.worldId } });
    const callsBefore = f.check.mock.calls.length;
    expect(await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other })).toMatchObject({ code: "DRAFT_LOCKED" });
    expect(f.check).toHaveBeenCalledTimes(callsBefore);
    expect(await profileOf(f.gameId)).toMatchObject({ status: "NEEDS_NEW_PHOTO", childProfile: { originalPhotoAssetId: f.oldPhoto } });
    expect(await db.worldBudgetLedger.findUnique({ where: { worldId: f.worldId } })).toEqual(ledgerBefore);
  });
});

describe("photo upload safety", () => {
  const invalid: [PhotoSafetyVerdict, string][] = [
    [face({ faceCount: 0, faceClear: false }), "NO_FACE"],
    [face({ realPhoto: false }), "NOT_A_PHOTO"],
    [face({ faceCount: 2 }), "MULTIPLE_FACES"],
    [face({ faceCount: 1, faceClear: false }), "UNCLEAR_FACE"],
    [face({ apparentAdult: "yes" }), "ADULT_FACE"],
    [{ kind: "blocked", category: "violence/graphic" }, "PHOTO_NOT_ALLOWED"],
    [down, "PHOTO_CHECK_UNAVAILABLE"],
  ];
  it.each(invalid)("stores no photo on %j and returns %s", async (verdict, code) => {
    const f = await fixture(verdict);
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ ok: false, code });
    expect(f.put).not.toHaveBeenCalled();
    expect(await profileOf(f.gameId)).toMatchObject({ status: "PHOTO_REJECTED", lastError: code, childProfile: { originalPhotoAssetId: null } });
    expect(await db.order.count({ where: { gameId: f.gameId } })).toBe(0);
    expect(f.track).toHaveBeenCalledWith("photo_rejected", { reason: code });
  });

  it("checks the file format before the provider, and approves when just the face check is down", async () => {
    const f = await fixture({ kind: "content-clear", face: null });
    expect(await attachPhoto(f.c, f.gameId, { ...input(), buffer: Buffer.from("invalid") })).toMatchObject({ code: "UNREADABLE" });
    expect(f.check).not.toHaveBeenCalled();
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    expect(f.put).toHaveBeenCalledOnce();
    expect(await profileOf(f.gameId)).toMatchObject({ status: "PHOTO_APPROVED" });
  });

  it("refuses a photo the provider cannot decode without paying for a call", async () => {
    const f = await fixture(clear);
    f.prepare.mockResolvedValueOnce(null as never);
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "UNREADABLE" });
    expect(f.check).not.toHaveBeenCalled();
    expect(await db.auditLog.count({ where: { entityId: f.gameId, action: "photo_paid" } })).toBe(0);
  });

  it.each(["sexual/minors", "sexual"] as const)("alerts for %s with category data only", async category => {
    const f = await fixture({ kind: "blocked", category });
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "PHOTO_NOT_ALLOWED" });
    expect(f.put).not.toHaveBeenCalled();
    // The stored event keeps no category (Keren, 15.12); the team's alert carries it.
    const blocked = await db.auditLog.findFirstOrThrow({ where: { action: "photo_blocked", entityId: f.gameId } });
    expect(blocked.metaJson).toBeNull();
    const message = (f.send.mock.calls as unknown as [{ to: string; text: string; html: string }][])[0]?.[0]!;
    expect(message.to).toBe("team@example.invalid");
    const [gameId, at, reason] = message.text.split("\n");
    expect(gameId).toBe(f.gameId);
    expect(new Date(at!).toISOString()).toBe(at);
    expect(reason).toBe(category);
    expect(message.html).not.toMatch(/<img|data:image|example\.invalid|Synthetic/);
  });

  it("alerts on the sixth recent content-check failure and suppresses another alert in the window", async () => {
    // Two drafts: one game pays for at most five screenings a day.
    const f = await fixture(down);
    const { gameId: second } = await createDraft(f.c, null, "he");
    await setChildName(f.c, second, "Synthetic", 7);
    for (let i = 0; i < 5; i++) await attachPhoto(f.c, f.gameId, input());
    expect(f.send).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) await attachPhoto(f.c, second, input());
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.put).not.toHaveBeenCalled();
  });

  it("refuses an unsafe replacement for a paid game without overwriting the stored photo", async () => {
    const f = await fixture(clear);
    await waitingForNewPhoto(f);
    f.check.mockResolvedValueOnce({ kind: "blocked", category: "violence/graphic" });
    expect(await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other })).toMatchObject({ code: "PHOTO_NOT_ALLOWED" });
    expect(f.put).toHaveBeenCalledOnce();
    expect(await profileOf(f.gameId)).toMatchObject({ status: "NEEDS_NEW_PHOTO", childProfile: { originalPhotoAssetId: expect.any(String) } });
  });
});

describe("the region the game will draw", () => {
  // A tall phone photo with a grown-up beside the child.
  const circle = { x: 0.1, y: 0.2, w: 0.5, h: 0.4 };

  it("judges the circle the parent confirmed, with the age the game will draw", async () => {
    const f = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: circle })).toEqual({ ok: true });
    expect(f.prepare).toHaveBeenCalledExactlyOnceWith(image, { crop: circle });
    expect(f.check).toHaveBeenCalledOnce();
    const saved = await profileOf(f.gameId);
    expect(JSON.parse(saved.childProfile!.photoCropJson!)).toEqual(circle);
  });

  it("refuses a clear grown-up in the circle: nothing stored, no order, no way on to the worlds", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: circle })).toMatchObject({ ok: false, code: "ADULT_FACE" });
    expect(f.put).not.toHaveBeenCalled();
    expect(await profileOf(f.gameId))
      .toMatchObject({ status: "PHOTO_REJECTED", lastError: "ADULT_FACE", childProfile: { originalPhotoAssetId: null, photoCropJson: null } });
    expect(await db.order.count({ where: { gameId: f.gameId } })).toBe(0);
    expect(await selectPackage(f.c, f.gameId, "ONE_WORLD")).toMatchObject({ ok: false, code: "PHOTO_FIRST" });
    expect(f.track).toHaveBeenCalledWith("photo_rejected", { reason: "ADULT_FACE" });
  });

  it("keeps the earlier accepted photo but holds the draft at the photo step after a refused replacement", async () => {
    const f = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    const accepted = (await profileOf(f.gameId)).childProfile!.originalPhotoAssetId;
    f.check.mockResolvedValueOnce(face({ faceCount: 2 }));
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: circle })).toMatchObject({ ok: false, code: "MULTIPLE_FACES" });
    expect(f.put).toHaveBeenCalledOnce();
    expect(await profileOf(f.gameId)).toMatchObject({ status: "PHOTO_REJECTED", childProfile: { originalPhotoAssetId: accepted } });
    expect(await selectPackage(f.c, f.gameId, "ONE_WORLD")).toMatchObject({ ok: false, code: "PHOTO_FIRST" });
  });

  it.each<[string, Partial<PhotoFace>]>([
    ["an unsure age", { apparentAdult: "unsure" }],
    ["a child", { apparentAdult: "no" }],
  ])("lets %s through", async (_, over) => {
    const f = await fixture(face(over));
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: circle })).toEqual({ ok: true });
    expect(f.put).toHaveBeenCalledOnce();
    expect(await profileOf(f.gameId)).toMatchObject({ status: "PHOTO_APPROVED" });
  });

  it("lets a photo through when the face check is down, and refuses it when the content check is", async () => {
    const open = await fixture({ kind: "content-clear", face: null });
    expect(await attachPhoto(open.c, open.gameId, { ...input(), crop: circle })).toEqual({ ok: true });
    const closed = await fixture(down);
    closed.check.mockRejectedValueOnce(Error("synthetic outage"));
    expect(await attachPhoto(closed.c, closed.gameId, { ...input(), crop: circle })).toMatchObject({ code: "PHOTO_CHECK_UNAVAILABLE" });
    expect(closed.put).not.toHaveBeenCalled();
    expect(await db.order.count({ where: { gameId: closed.gameId } })).toBe(0);
  });

  it("refuses a grown-up as the new photo of a paid game, judged on its circle", async () => {
    const f = await fixture(clear);
    await waitingForNewPhoto(f);
    f.check.mockResolvedValueOnce(face({ apparentAdult: "yes" }));
    expect(await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), crop: circle })).toMatchObject({ code: "ADULT_FACE" });
    expect(f.prepare).toHaveBeenLastCalledWith(image, { crop: circle });
    expect(f.put).toHaveBeenCalledOnce();
  });
});

/**
 * Keren, 15.12 (round 4): no screening result is kept, and uploads of one game are screened one at a time, under the
 * game's photo lock. A photo sent again pays again, within the day's five.
 */
describe("one screening at a time, and nothing kept from it", () => {
  it("runs two uploads of one game one at a time, and one photo stands", async () => {
    const f = await fixture(clear);
    let started!: () => void, release!: () => void;
    const checking = new Promise<void>(resolve => { started = resolve; });
    const canFinish = new Promise<void>(resolve => { release = resolve; });
    let inFlight = 0, most = 0;
    f.check.mockImplementation(async () => { most = Math.max(most, ++inFlight); started(); await canFinish; inFlight--; return clear; });
    const t0 = new Date();
    const first = attachPhoto(f.c, f.gameId, input());
    await checking;
    const second = attachPhoto(f.c, f.gameId, { ...input(), buffer: other });
    await sleep(300);
    release();
    const results = await Promise.all([first, second]);
    // Which one wins depends on the database's locking; one does, the other is told the draft moved on.
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.find(result => !result.ok)).toMatchObject({ code: "DRAFT_LOCKED" });
    expect(most).toBe(1);
    // One photo is kept, the one the draft points at; the other is never left behind.
    const game = await profileOf(f.gameId);
    expect(game).toMatchObject({ status: "PHOTO_APPROVED", lastError: null });
    expect(await photosSince(t0)).toEqual([game.childProfile!.originalPhotoAssetId]);
  });

  it("pays again for the same photo sent again, within the day's five", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    expect(f.check).toHaveBeenCalledTimes(2);
    expect(f.put).not.toHaveBeenCalled();
  });

  it("screens again after a content-check outage, which answered nothing", async () => {
    const f = await fixture(clear);
    f.check.mockResolvedValueOnce(down);
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "PHOTO_CHECK_UNAVAILABLE" });
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    expect(f.check).toHaveBeenCalledTimes(2);
  });

  it.each<[PhotoSafetyVerdict, string]>([
    [clear, "OK"],
    [face({ apparentAdult: "yes" }), "ADULT_FACE"],
    [face({ faceCount: 2 }), "MULTIPLE_FACES"],
    [{ kind: "blocked", category: "sexual" }, "PHOTO_NOT_ALLOWED"],
  ])("keeps nothing the provider read for %j (%s)", async verdict => {
    const f = await fixture(verdict);
    await attachPhoto(f.c, f.gameId, input());
    const trail = await trailOf(f.gameId);
    expect(trail.filter(row => row.action.startsWith("photo_screen"))).toEqual([]);
    for (const row of trail) expect(`${row.id} ${row.metaJson ?? ""}`).not.toMatch(/faceCount|faceClear|apparentAdult|realPhoto|category|sexual|kind|data:image|base64/);
  });
});

/**
 * Codex, 15.12, second review (d302edb4 NO-GO): once a game is deleted or its photo purged, an answer still on its way
 * wrote screening rows, a block category, an alert, a refusal code and even a new photo. Keren's rule: nothing about
 * the photo is written once the game or its photo is gone.
 */
describe("nothing about the photo after its game is deleted or its photo purged", () => {
  it("keeps no category, and alerts only while the game is there, for a blocked answer when a deletion is asked for", async () => {
    const f = await fixture(clear);
    const remove = await own(f);
    const liveAtSend: boolean[] = [];
    f.send.mockImplementation(async () => { liveAtSend.push(!await isDeleted(f.gameId)); return { id: "fixture-mail" }; });
    let deletion: Promise<boolean> | undefined;
    f.check.mockImplementationOnce(async () => { await startAndWait(deletion = remove()); return { kind: "blocked", category: "sexual" }; });
    await attachPhoto(f.c, f.gameId, input()).catch(() => undefined);
    expect(await deletion).toBe(true);
    expect(liveAtSend.every(Boolean)).toBe(true);
    for (const row of await trailOf(f.gameId)) expect(row.metaJson ?? "").not.toMatch(/sexual|category/);
    expect(await isDeleted(f.gameId)).toBe(true);
  });

  it.each(["the draft's own engine", "the legacy engine"])("clears the refusal code from the game and its trail on deletion by %s", async engine => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    const remove = await own(f);
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    if (engine === "the legacy engine") await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1" } });
    expect(await remove()).toBe(true);
    expect((await profileOf(f.gameId)).lastError).toBeNull();
    const trail = await trailOf(f.gameId);
    expect(trail.filter(row => /ADULT_FACE/.test(row.metaJson ?? "")).map(row => row.action)).toEqual([]);
    // The bare events stay.
    expect(trail.some(row => row.action.endsWith("->PHOTO_REJECTED"))).toBe(true);
  });

  it("leaves nothing of a paid game's new photo approved while a deletion was asked for", async () => {
    const f = await fixture(clear);
    await waitingForNewPhoto(f);
    const remove = await own(f);
    const before = await livePhotos();
    let deletion: Promise<boolean> | undefined;
    f.check.mockImplementationOnce(async () => { await startAndWait(deletion = remove()); return clear; });
    await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other }).catch(() => undefined);
    expect(await deletion).toBe(true);
    const game = await profileOf(f.gameId);
    expect(game.status).toBe("DELETED");
    expect(game.childProfile?.originalPhotoAssetId ?? null).toBeNull();
    expect(await livePhotos()).toBe(before - 1);
  });

  it("keeps nothing from a check under way when retention closes the abandoned draft", async () => {
    const f = await fixture(clear);
    let retention: Promise<unknown> | undefined;
    f.check.mockImplementationOnce(async () => { await startAndWait(retention = runRetention(f.c, later())); return face({ apparentAdult: "yes" }); });
    await attachPhoto(f.c, f.gameId, input()).catch(() => undefined);
    await retention;
    expect(await profileOf(f.gameId)).toMatchObject({ status: "CANCELLED", lastError: null, childProfile: { originalPhotoAssetId: null } });
    for (const row of await trailOf(f.gameId)) expect(row.metaJson ?? "").not.toMatch(/ADULT_FACE/);
    expect(f.put).not.toHaveBeenCalled();
  });

  it("lets a paid game's new photo checked while retention runs stand, and retention leaves it alone", async () => {
    const f = await fixture(clear);
    await waitingForNewPhoto(f);
    let retention: Promise<unknown> | undefined;
    f.check.mockImplementationOnce(async () => { await startAndWait(retention = runRetention(f.c, later())); return clear; });
    expect(await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other })).toEqual({ ok: true });
    await retention;
    const game = await profileOf(f.gameId);
    expect(game.status).toBe("AVATAR_GENERATING");
    expect(await db.asset.findUniqueOrThrow({ where: { id: game.childProfile!.originalPhotoAssetId! } })).toMatchObject({ status: "READY" });
  });

  it("purges again on the next run when purging a waiting game's photo failed", async () => {
    const f = await fixture(clear);
    const photo = await waitingForNewPhoto(f);
    let failures = 1;
    const c = { ...f.c, db: tapped(db, { before: (model, op) => { if (model === "fileBlob" && op === "deleteMany" && failures-- > 0) throw failure(); } }) } as unknown as Container;
    await runRetention(c, later());
    // Nothing went: the photo is still there, still pointed at, for the next run.
    expect((await profileOf(f.gameId)).childProfile?.originalPhotoAssetId).toBe(photo);
    await runRetention(c, later());
    expect((await profileOf(f.gameId)).childProfile?.originalPhotoAssetId).toBeNull();
    expect(await db.asset.findUniqueOrThrow({ where: { id: photo } })).toMatchObject({ status: "DELETED" });
  });

  it("pays for at most five screenings a game a day, whatever the photos", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    for (let i = 0; i < 5; i++) {
      expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: { x: i / 10, y: 0, w: 0.5, h: 0.5 } })).toMatchObject({ code: "ADULT_FACE" });
    }
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: { x: 0.9, y: 0, w: 0.1, h: 0.5 } })).toMatchObject({ code: "PHOTO_CHECK_UNAVAILABLE" });
    expect(f.check).toHaveBeenCalledTimes(5);
  });

  it("pays at most five times a day even when nothing after the call can ever be written", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    const c = { ...f.c, db: tapped(db, { before: (model, op, args) => {
      if (model === "game" && op === "update" && JSON.stringify(args).includes("ADULT_FACE")) throw failure();
    } }) } as unknown as Container;
    for (let i = 0; i < 6; i++) await attachPhoto(c, f.gameId, input()).catch(() => undefined);
    expect(f.check).toHaveBeenCalledTimes(5);
  });
});

/**
 * Codex, 15.12, third review (700baa28 NO-GO). Each case is the order of events Codex reproduced; Keren's shape: the
 * check, its writes, the alert and the refusal's analytics all happen under the game's photo lock, which deletion and
 * retention take first; nothing about a pass is kept; the photo is written in the same step.
 */
describe("Codex's third review", () => {
  // 1a
  it("starts no provider call once a deletion asked for after the paid slot has finished", async () => {
    const f = await fixture(clear);
    const remove = await own(f);
    const events: string[] = [];
    f.check.mockImplementationOnce(async () => { events.push("call"); return clear; });
    let deletion: Promise<boolean> | undefined;
    // The slot is committed and nothing holds the game: the deletion runs to its end before the upload goes on.
    const c = { ...f.c, db: tapped(db, { afterCommit: async calls => {
      if (deletion || !writes(calls, "photo_paid")) return;
      await (deletion = remove().then(done => { events.push("deleted"); return done; }));
    } }) } as unknown as Container;
    await attachPhoto(c, f.gameId, input()).catch(() => undefined);
    expect(await deletion).toBe(true);
    // Either the call came first and the deletion waited for it, or no call was made.
    expect(!events.includes("call") || events.indexOf("call") < events.indexOf("deleted")).toBe(true);
    expect(await isDeleted(f.gameId)).toBe(true);
  });

  // 1b
  it("sends a block alert only while the game is there, even when a deletion comes straight after the block", async () => {
    const f = await fixture({ kind: "blocked", category: "sexual" });
    const remove = await own(f);
    const liveAtSend: boolean[] = [];
    f.send.mockImplementation(async () => { liveAtSend.push(!await isDeleted(f.gameId)); return { id: "fixture-mail" }; });
    let deletion: Promise<boolean> | undefined;
    // The block is committed and nothing holds the game: the deletion runs to its end before the upload goes on.
    const c = { ...f.c, db: tapped(db, { afterCommit: async calls => {
      if (deletion || !writes(calls, "photo_blocked")) return;
      await (deletion = remove());
    } }) } as unknown as Container;
    await attachPhoto(c, f.gameId, input()).catch(() => undefined);
    expect(await deletion).toBe(true);
    expect(liveAtSend).toEqual([true]);
  });

  // 1c
  it("writes nothing and mails nothing for an outage answer once the game's deletion has finished", async () => {
    const f = await fixture(down);
    const remove = await own(f);
    // Five recent failures elsewhere: this one is the sixth, which alerts.
    for (let i = 0; i < 5; i++) await db.auditLog.create({ data: { id: `aud_seed_outage_${i}`, actorType: "SYSTEM", action: "photo_content_check_unavailable", entityType: "Game", entityId: `other-${i}` } });
    const liveAtSend: boolean[] = [];
    f.send.mockImplementation(async () => { liveAtSend.push(!await isDeleted(f.gameId)); return { id: "fixture-mail" }; });
    const rows = () => db.auditLog.count({ where: { entityId: f.gameId, action: { in: ["photo_content_check_unavailable", "photo_content_outage_alert"] } } });
    let atDeletion = -1, deletion: Promise<unknown> | undefined;
    f.check.mockImplementationOnce(async () => {
      await startAndWait(deletion = remove().then(async () => { atDeletion = await rows(); }));
      return down;
    });
    await attachPhoto(f.c, f.gameId, input()).catch(() => undefined);
    await deletion;
    expect(atDeletion).toBeGreaterThanOrEqual(0);
    expect(await rows()).toBe(atDeletion);
    expect(liveAtSend.every(Boolean)).toBe(true);
  });

  // 1d
  it("sends no block alert when the block could not be written", async () => {
    const f = await fixture({ kind: "blocked", category: "sexual" });
    const c = { ...f.c, db: tapped(db, { before: (model, op, args) => {
      if (model === "auditLog" && op === "create" && (args as { data?: { action?: string } }).data?.action === "photo_blocked") throw failure();
    } }) } as unknown as Container;
    await attachPhoto(c, f.gameId, input()).catch(() => undefined);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.put).not.toHaveBeenCalled();
  });

  // 2a
  it("never has two provider calls for one game at once, even across retention's purge", async () => {
    const f = await fixture(clear);
    await waitingForNewPhoto(f);
    let inFlight = 0, most = 0, entered!: () => void, release!: () => void;
    const firstIn = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    f.check.mockImplementation(async () => { most = Math.max(most, ++inFlight); entered(); await held; inFlight--; return clear; });
    const t0 = new Date();
    const first = replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other });
    await firstIn;
    const retention = runRetention(f.c, later());
    await startAndWait(retention);
    const second = replacePhotoForPaidGame(f.c, f.gameId, input());
    const third = replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other });
    await sleep(300);
    release();
    await Promise.all([first, second, third, retention].map(p => p.catch(() => undefined)));
    expect(most).toBe(1);
    // Only the photo the game points at is left of the three uploads.
    const pointer = (await profileOf(f.gameId)).childProfile!.originalPhotoAssetId;
    expect(await photosSince(t0)).toEqual(pointer ? [pointer] : []);
  });

  // 2b
  it("writes no refusal for a storage failure once the game's uploads were closed", async () => {
    const f = await fixture(clear);
    const remove = await own(f);
    // A deletion whose engine fails after the uploads were closed: the game is still there, still mid-check.
    const failing = { ...f.c, db: tapped(db, { before: (model, op, args) => {
      if (model === "game" && /update/.test(op) && JSON.stringify(args).includes("\"deletedAt\":\"")) throw failure();
    } }) } as unknown as Container;
    let deletion: Promise<unknown> | undefined;
    f.put.mockImplementationOnce(async () => {
      await startAndWait(deletion = remove(failing).catch(() => undefined));
      throw Error("synthetic storage outage at /private/synthetic-path");
    });
    await attachPhoto(f.c, f.gameId, input()).catch(() => undefined);
    await deletion;
    const game = await profileOf(f.gameId);
    expect(game.lastError ?? "").not.toMatch(/synthetic|private/);
    for (const row of await trailOf(f.gameId)) expect(row.metaJson ?? "").not.toMatch(/UPLOAD_FAILED|synthetic/);
  });

  // 3a
  it("leaves no copy of the losing photo when two new photos for a paid game race", async () => {
    const f = await fixture(clear);
    await waitingForNewPhoto(f);
    const [blobs, photos] = [await db.fileBlob.count(), await livePhotos()];
    const results = await Promise.all([
      replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other }),
      replacePhotoForPaidGame(f.c, f.gameId, input()),
    ]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.find(result => !result.ok)).toMatchObject({ code: "DRAFT_LOCKED" });
    // The old photo went, the winner came: as many as before.
    expect(await db.fileBlob.count()).toBe(blobs);
    expect(await livePhotos()).toBe(photos);
  });

  // 3b, production's storage: the photo is written in the step itself.
  it.each(["a paid game's new photo", "a draft's photo"])("leaves no copy of %s when its step fails and nothing cleans up", async which => {
    const f = await fixture(clear);
    if (which === "a paid game's new photo") await waitingForNewPhoto(f);
    const [blobs, photos] = [await db.fileBlob.count(), await livePhotos()];
    const pointer = (await profileOf(f.gameId)).childProfile?.originalPhotoAssetId ?? null;
    const dies = (args: unknown) => /->(AVATAR_GENERATING|PHOTO_APPROVED)/.test(JSON.stringify(args));
    // The cleanup after the failure never runs: as if the process had died there.
    const storage = Object.assign(Object.create(f.c.storage), { delete: async () => { throw Error("synthetic: process gone"); } });
    const c = { ...f.c, db: tapped(db, { before: (_, op, args) => { if (op === "create" && dies(args)) throw failure(); } }), storage } as unknown as Container;
    const upload = which === "a paid game's new photo" ? replacePhotoForPaidGame(c, f.gameId, { ...input(), buffer: other }) : attachPhoto(c, f.gameId, input());
    await upload.catch(() => undefined);
    expect(await db.fileBlob.count()).toBe(blobs);
    expect(await livePhotos()).toBe(photos);
    expect((await profileOf(f.gameId)).childProfile?.originalPhotoAssetId ?? null).toBe(pointer);
  });

  // 3b, a developer's disk, which cannot join a transaction.
  describe("on storage that cannot join a transaction", () => {
    const disk = () => new LocalDiskStorage(mkdtempSync(path.join(scratch, "disk-")));

    it("sweeps an uncommitted sprite only at the key that belongs to its pending note", async () => {
      const f = await fixture(clear);
      const storage = disk(), c = { ...f.c, storage } as unknown as Container;
      const abandoned = await assets.reservePendingPhoto(c, "GAME", "image/webp");
      const other = await assets.reservePendingPhoto(c, "GAME", "image/webp");
      const live = await assets.reservePendingPhoto(c, "GAME", "image/webp");
      await db.auditLog.updateMany({ where: { entityId: other.id }, data: { metaJson: JSON.stringify({ key: live.key }) } });
      await db.$transaction(async tx => { expect(await assets.settlePendingPhoto(tx, live.id)).toBe(true); });
      for (const note of [abandoned, live]) await c.storage.put(note.key, Buffer.from("test"), "image/webp");
      expect(await assets.sweepPendingPhotos(c, new Date(Date.now() + assets.pendingPhotoMs + 60_000))).toBe(2);
      expect(await storage.exists(abandoned.key)).toBe(false);
      expect(await storage.exists(live.key)).toBe(true);
    });

    it("deletes the copy of an upload that died, on the next maintenance tick", async () => {
      const f = await fixture(clear);
      const storage = disk(), put = vi.spyOn(storage, "put"), remove = vi.spyOn(storage, "delete").mockRejectedValueOnce(Error("synthetic: process gone"));
      const c = { ...f.c, storage, db: tapped(db, { before: (_, op, args) => { if (op === "create" && /->PHOTO_APPROVED/.test(JSON.stringify(args))) throw failure(); } }) } as unknown as Container;
      await attachPhoto(c, f.gameId, input()).catch(() => undefined);
      const key = put.mock.calls[0]![0];
      expect(await storage.exists(key)).toBe(true);
      // Not while an upload could still be running; then on the next tick, whether or not retention is due.
      expect(await assets.sweepPendingPhotos({ ...f.c, storage }, new Date(Date.now() + 5 * 60_000))).toBe(0);
      await runRetentionIfDue({ ...f.c, storage }, new Date(Date.now() + assets.pendingPhotoMs + 60_000));
      expect(await storage.exists(key)).toBe(false);
      expect(remove).toHaveBeenCalled();
    });

    it("writes no bytes for an upload whose note retention already swept", async () => {
      const f = await fixture(clear);
      const storage = disk(), put = vi.spyOn(storage, "put");
      const c = { ...f.c, storage } as unknown as Container;
      f.prepare.mockImplementationOnce(async (buffer: Buffer, request?: unknown) => {
        await assets.sweepPendingPhotos(c, new Date(Date.now() + assets.pendingPhotoMs + 60_000));
        return { kind: "prepared-photo", buffer, request };
      });
      expect(await attachPhoto(c, f.gameId, input())).toMatchObject({ ok: false });
      expect(put).not.toHaveBeenCalled();
    });
  });

  // 3c
  it("sweeps a dead upload's photo on every maintenance tick, not once an hour", async () => {
    const f = await fixture(clear);
    expect(assets.pendingPhotoMs).toBeLessThanOrEqual(15 * 60_000);
    const storage = new LocalDiskStorage(mkdtempSync(path.join(scratch, "disk-")));
    const c = { ...f.c, storage } as unknown as Container;
    const t0 = Date.now();
    await runRetentionIfDue(c, new Date(t0));
    const note = await assets.reservePendingPhoto(c, "PRIVATE", "image/png");
    await storage.put(note.key, image);
    // Retention ran a minute ago: it is not due, but the sweep still runs.
    expect(await runRetentionIfDue(c, new Date(t0 + assets.pendingPhotoMs + 60_000))).toBeNull();
    expect(await storage.exists(note.key)).toBe(false);
  });

  // 4a
  it("keeps a new photo that arrives straight after retention purged the old one", async () => {
    const f = await fixture(clear);
    await waitingForNewPhoto(f);
    let replaced: Promise<unknown> | undefined;
    const c = { ...f.c, db: tapped(db, { afterCommit: async calls => {
      if (replaced || !calls.some(call => call.model === "auditLog" && /^update/.test(call.op) && JSON.stringify(call.args).includes(`aud_photo_guard_${f.gameId}`))) return;
      await (replaced = replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other }));
    } }) } as unknown as Container;
    await runRetention(c, later());
    expect(await replaced).toEqual({ ok: true });
    const game = await profileOf(f.gameId);
    expect(game.status).toBe("AVATAR_GENERATING");
    const pointer = game.childProfile!.originalPhotoAssetId;
    expect(pointer).not.toBeNull();
    expect(await db.asset.findUniqueOrThrow({ where: { id: pointer! } })).toMatchObject({ status: "READY" });
  });

  // 4b
  it("does not delete the photo of a draft that was paid for after retention picked it", async () => {
    const f = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    const photo = (await profileOf(f.gameId)).childProfile!.originalPhotoAssetId!;
    let paid = false;
    const c = { ...f.c, db: tapped(db, { after: async (model, op, _, result) => {
      if (paid || model !== "game" || op !== "findMany" || !(result as { id: string }[]).some(game => game.id === f.gameId)) return;
      paid = true;
      await db.game.update({ where: { id: f.gameId }, data: { status: "PAID", paidAt: new Date() } });
    } }) } as unknown as Container;
    await runRetention(c, later());
    expect(paid).toBe(true);
    expect(await profileOf(f.gameId)).toMatchObject({ status: "PAID", childProfile: { originalPhotoAssetId: photo } });
    expect(await db.asset.findUniqueOrThrow({ where: { id: photo } })).toMatchObject({ status: "READY" });
  });

  // 4c
  it("does not finish a deletion whose photo cleanup failed", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    const remove = await own(f);
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1" } });
    let failures = 1;
    const c = { ...f.c, db: tapped(db, { before: (model, op, args) => {
      if (model === "game" && op === "updateMany" && JSON.stringify(args).includes("lastError") && failures-- > 0) throw failure();
    } }) } as unknown as Container;
    await remove(c).catch(() => undefined);
    const codes = async () => (await trailOf(f.gameId)).filter(row => /ADULT_FACE/.test(row.metaJson ?? "")).length + ((await profileOf(f.gameId)).lastError ? 1 : 0);
    // Either the game still stands, for the parent to delete again, or nothing of the photo is left.
    if (await isDeleted(f.gameId)) expect(await codes()).toBe(0);
    else {
      expect(await remove()).toBe(true);
      expect(await codes()).toBe(0);
    }
  });

  // 4d
  it("keeps no refusal code once a photo is accepted, so a published game carries none", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    f.check.mockResolvedValue(clear);
    expect(await attachPhoto(f.c, f.gameId, { ...input(), buffer: other })).toEqual({ ok: true });
    expect((await profileOf(f.gameId)).lastError).toBeNull();
    expect((await trailOf(f.gameId)).filter(row => /ADULT_FACE|code/.test(row.metaJson ?? ""))).toEqual([]);
  });

  // 4e
  it.each(["the draft's own engine", "the legacy engine"])("clears a local refusal like TOO_SMALL when the game is deleted by %s", async engine => {
    const f = await fixture(clear);
    const remove = await own(f);
    const tiny = await sharp({ create: { width: 120, height: 120, channels: 3, background: "#446688" } }).png().toBuffer();
    expect(await attachPhoto(f.c, f.gameId, { ...input(), buffer: tiny })).toMatchObject({ code: "TOO_SMALL" });
    expect((await profileOf(f.gameId)).lastError).toBe("TOO_SMALL");
    if (engine === "the legacy engine") await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1" } });
    expect(await remove()).toBe(true);
    expect((await profileOf(f.gameId)).lastError).toBeNull();
    for (const row of await trailOf(f.gameId)) expect(row.metaJson ?? "").not.toMatch(/TOO_SMALL/);
  });

  // 5
  it("lets the provider start no request after the end of the UTC day its paid slot was taken on", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-15T23:59:59.999Z"));
      const f = await fixture(clear);
      expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
      expect(f.check).toHaveBeenCalledExactlyOnceWith(expect.anything(), { notAfter: Date.parse("2026-12-16T00:00:00.000Z") });
    } finally { vi.useRealTimers(); }
  });

  // Data minimisation: the refusal's analytics.
  it("tracks no refusal for a paid game deleted while its new photo was checked", async () => {
    const f = await fixture(clear);
    await waitingForNewPhoto(f);
    const remove = await own(f);
    const liveAtTrack: Promise<boolean>[] = [];
    f.track.mockImplementation((event: string) => { if (event === "photo_rejected") liveAtTrack.push(isDeleted(f.gameId).then(gone => !gone)); });
    let deletion: Promise<boolean> | undefined;
    f.check.mockImplementationOnce(async () => { await startAndWait(deletion = remove()); return face({ apparentAdult: "yes" }); });
    await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other }).catch(() => undefined);
    expect(await deletion).toBe(true);
    expect((await Promise.all(liveAtTrack)).every(Boolean)).toBe(true);
  });

  // Data minimisation: the guard row.
  it("creates nothing for a deletion the caller may not make", async () => {
    const f = await fixture(clear);
    await deleteGame(f.c, f.gameId, { type: "USER", id: "synthetic-stranger" }, "synthetic-stranger").catch(() => undefined);
    expect(await db.auditLog.findUnique({ where: { id: `aud_photo_guard_${f.gameId}` } })).toBeNull();
    expect(await isDeleted(f.gameId)).toBe(false);
  });

  // Keren: Prisma's interactive transactions default to five seconds.
  it("keeps a check whose provider takes longer than a default transaction allows", async () => {
    const f = await fixture(clear);
    f.check.mockImplementationOnce(async () => { await sleep(5_500); return clear; });
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
  }, 20_000);

  // Keren: production has one shared connection per instance; the screening has its own.
  it.each<[string, PhotoSafetyVerdict]>([["a pass", clear], ["a refusal", face({ apparentAdult: "yes" })], ["a block", { kind: "blocked", category: "sexual" }]])(
    "does everything inside the screening on the screening connection, for %s", async (_, verdict) => {
      const f = await fixture(verdict);
      let screening = false;
      const strays: string[] = [];
      const screeningDb = new Proxy(db, { get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key === "$transaction") return async (work: (tx: unknown) => Promise<unknown>, options: unknown) =>
          (value as typeof db.$transaction).call(target, async (tx: unknown) => { screening = true; try { return await work(tx); } finally { screening = false; } }, options as never);
        return typeof value === "function" ? value.bind(target) : value;
      } });
      const shared = tapped(db, { before: (model, op) => { if (screening) strays.push(`${model}.${op}`); } });
      const c = { ...f.c, db: shared, screeningDb: () => screeningDb } as unknown as Container;
      await attachPhoto(c, f.gameId, input());
      expect(f.check).toHaveBeenCalledOnce();
      expect(strays).toEqual([]);
    });
});

describe("forced mock verdicts for local previews", () => {
  it.each<[MockPhotoVerdict, string | null]>([
    ["clear", null], ["face-down", null], ["adult", "ADULT_FACE"], ["multiple", "MULTIPLE_FACES"], ["no-face", "NO_FACE"],
    ["unclear", "UNCLEAR_FACE"], ["not-photo", "NOT_A_PHOTO"], ["blocked", "PHOTO_NOT_ALLOWED"], ["content-down", "PHOTO_CHECK_UNAVAILABLE"],
  ])("%s answers %s", async (name, code) => {
    const f = await fixture(MOCK_PHOTO_VERDICTS[name]);
    f.c.photoSafety = mockPhotoSafetyWith(name);
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject(code ? { ok: false, code } : { ok: true });
  });
});

describe("faceRefusal", () => {
  const one: PhotoFace = { faceCount: 1, realPhoto: true, faceClear: true, apparentAdult: "no" };
  it("refuses a grown-up only for a child's game, and only on a clear verdict", () => {
    expect(faceRefusal({ ...one, apparentAdult: "yes" }, 8)).toBe("ADULT_FACE");
    expect(faceRefusal({ ...one, apparentAdult: "yes" }, null)).toBe("ADULT_FACE");
    expect(faceRefusal({ ...one, apparentAdult: "yes" }, 18)).toBeNull();
    expect(faceRefusal({ ...one, apparentAdult: "unsure" }, 8)).toBeNull();
    expect(faceRefusal(one, 8)).toBeNull();
  });
  it("reads two people in the circle before the age, and a blurred face before either", () => {
    expect(faceRefusal({ ...one, faceCount: 2, apparentAdult: "yes" }, 8)).toBe("MULTIPLE_FACES");
    expect(faceRefusal({ ...one, faceClear: false, apparentAdult: "yes" }, 8)).toBe("UNCLEAR_FACE");
    expect(faceRefusal({ ...one, realPhoto: false, faceCount: 2 }, 8)).toBe("NOT_A_PHOTO");
    expect(faceRefusal({ ...one, realPhoto: false, faceCount: 0 }, 8)).toBe("NO_FACE");
  });
});

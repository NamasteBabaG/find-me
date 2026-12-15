import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DbStorage } from "@/infra/storage/db";
import type { MockPhotoVerdict, PhotoFace, PhotoSafetyVerdict } from "@/infra/photo-safety/types";
import { MOCK_PHOTO_VERDICTS, mockPhotoSafetyWith } from "@/infra/photo-safety/types";
import { applyTestSchema } from "@/lib/test-schema";
import { attachPhoto, createDraft, replacePhotoForPaidGame, selectPackage, setChildName } from "../create-flow.service";
import { faceRefusal, photoScreeningId } from "../photo-safety.service";
import { deleteGame } from "../game.service";
import { settlePendingPhoto, storePendingPhoto, sweepPendingPhotos } from "../asset.service";
import { runRetention } from "../retention.service";
import type { Container } from "../container";

vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "qa" }) }));

let db: PrismaClient, scratch: string, image: Buffer, other: Buffer;
const input = () => ({ buffer: image, mimeType: "image/png", crop: null });
const clear: PhotoSafetyVerdict = { kind: "content-clear", face: { faceCount: 1, realPhoto: true, faceClear: true, apparentAdult: "no", photoFaceCount: 1 } };
const down: PhotoSafetyVerdict = { kind: "content-unavailable" };
const face = (over: Partial<PhotoFace>): PhotoSafetyVerdict => ({ kind: "content-clear",
  face: { faceCount: 1, realPhoto: true, faceClear: true, apparentAdult: "no", photoFaceCount: 1, ...over } });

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
  put.mockClear();
  const send = vi.fn(async () => ({ id: "fixture-mail" }));
  const track = vi.fn();
  const check = vi.fn(async () => verdict);
  const c = { db, storage, photoSafety: { check }, analytics: { track }, email: { send },
    alertEmails: ["team@example.invalid"], appUrl: "https://example.invalid" } as unknown as Container;
  const { gameId } = await createDraft(c, null, "he");
  await setChildName(c, gameId, "Synthetic", 7);
  return { c, gameId, put, send, track, check };
}

/** A client whose audit writes fail when `fail` says so, inside transactions too. */
function flaky<T extends object>(client: T, fail: (op: string, args: unknown) => boolean): T {
  return new Proxy(client, { get(target, key) {
    const value = Reflect.get(target, key, target);
    if (key === "$transaction" && typeof value === "function") {
      return (work: unknown, options: unknown) => typeof work === "function"
        ? value.call(target, (tx: object) => (work as (tx: object) => unknown)(flaky(tx, fail)), options)
        : value.call(target, work, options);
    }
    if (key === "auditLog") return new Proxy(value as object, { get(model, op) {
      const method = Reflect.get(model, op, model);
      if (typeof method !== "function") return method;
      return (args: unknown) => fail(String(op), args)
        ? Promise.reject(Object.assign(Error("synthetic write failure"), { code: "P1001" }))
        : method.call(model, args);
    } });
    return typeof value === "function" ? value.bind(target) : value;
  } });
}
const savesAnswer = (args: unknown) => String((args as { data?: { id?: string } }).data?.id ?? "").endsWith("_done");

/** Give the draft an owner, who may delete it from the library. */
async function own(f: Awaited<ReturnType<typeof fixture>>) {
  const owner = await db.user.create({ data: { id: `${f.gameId}-owner`, email: `${f.gameId}@example.invalid` } });
  const game = await db.game.update({ where: { id: f.gameId }, data: { ownerId: owner.id } });
  if (game.childProfileId) await db.childProfile.update({ where: { id: game.childProfileId }, data: { ownerId: owner.id } });
  return () => deleteGame(f.c, f.gameId, { type: "USER", id: owner.id }, owner.id);
}

describe("photo upload safety", () => {
  const invalid: [PhotoSafetyVerdict, string][] = [
    [face({ faceCount: 0, faceClear: false }), "NO_FACE"],
    [face({ realPhoto: false }), "NOT_A_PHOTO"],
    [face({ faceCount: 2, photoFaceCount: 2 }), "MULTIPLE_FACES"],
    [face({ faceCount: 1, faceClear: false }), "UNCLEAR_FACE"],
    [face({ apparentAdult: "yes" }), "ADULT_FACE"],
    [{ kind: "blocked", category: "violence/graphic" }, "PHOTO_NOT_ALLOWED"],
    [down, "PHOTO_CHECK_UNAVAILABLE"],
  ];
  it.each(invalid)("stores no photo on %j and returns %s", async (verdict, code) => {
    const f = await fixture(verdict);
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ ok: false, code });
    expect(f.put).not.toHaveBeenCalled();
    expect(await db.game.findUnique({ where: { id: f.gameId }, include: { childProfile: true } }))
      .toMatchObject({ status: "PHOTO_REJECTED", lastError: code, childProfile: { originalPhotoAssetId: null } });
    expect(await db.order.count({ where: { gameId: f.gameId } })).toBe(0);
    expect(f.track).toHaveBeenCalledWith("photo_rejected", { reason: code });
  });

  it("checks the file format before the provider, and approves when just the face check is down", async () => {
    const f = await fixture({ kind: "content-clear", face: null });
    expect(await attachPhoto(f.c, f.gameId, { ...input(), buffer: Buffer.from("invalid") })).toMatchObject({ code: "UNREADABLE" });
    expect(f.check).not.toHaveBeenCalled();
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    expect(f.put).toHaveBeenCalledOnce();
    expect(await db.game.findUnique({ where: { id: f.gameId } })).toMatchObject({ status: "PHOTO_APPROVED" });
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

  it("lets a newer approved upload win without storing an older rejected upload", async () => {
    const f = await fixture(clear);
    let started!: () => void, release!: () => void;
    const checking = new Promise<void>(resolve => { started = resolve; });
    const canFinish = new Promise<void>(resolve => { release = resolve; });
    f.check.mockImplementationOnce(async () => {
      started();
      await canFinish;
      return { kind: "blocked", category: "violence/graphic" };
    });
    const first = attachPhoto(f.c, f.gameId, input());
    await checking;
    try {
      expect(await attachPhoto(f.c, f.gameId, { ...input(), buffer: other })).toEqual({ ok: true });
      expect(f.put).toHaveBeenCalledOnce();
    } finally { release(); }
    expect(await first).toMatchObject({ code: "DRAFT_LOCKED" });
    expect(f.put).toHaveBeenCalledOnce();
    expect(f.check).toHaveBeenCalledTimes(2);
    expect(await db.game.findUnique({ where: { id: f.gameId } })).toMatchObject({ status: "PHOTO_APPROVED", lastError: null });
  });

  it("refuses an unsafe replacement for a paid game without overwriting the stored photo", async () => {
    const f = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1", status: "NEEDS_NEW_PHOTO" } });
    f.check.mockResolvedValueOnce({ kind: "blocked", category: "violence/graphic" });
    expect(await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other })).toMatchObject({ code: "PHOTO_NOT_ALLOWED" });
    expect(f.put).toHaveBeenCalledOnce();
    expect(await db.game.findUnique({ where: { id: f.gameId }, include: { childProfile: true } }))
      .toMatchObject({ status: "NEEDS_NEW_PHOTO", childProfile: { originalPhotoAssetId: expect.any(String) } });
  });
});

describe("the region the game will draw", () => {
  // A tall phone photo with a grown-up beside the child.
  const circle = { x: 0.1, y: 0.2, w: 0.5, h: 0.4 };

  it("judges the circle the parent confirmed, with the age the game will draw", async () => {
    const f = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: circle })).toEqual({ ok: true });
    expect(f.check).toHaveBeenCalledExactlyOnceWith(image, { crop: circle });
    const saved = await db.game.findUniqueOrThrow({ where: { id: f.gameId }, include: { childProfile: true } });
    expect(JSON.parse(saved.childProfile!.photoCropJson!)).toEqual(circle);
  });

  it("refuses a clear grown-up in the circle: nothing stored, no order, no way on to the worlds", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: circle })).toMatchObject({ ok: false, code: "ADULT_FACE" });
    expect(f.put).not.toHaveBeenCalled();
    expect(await db.game.findUnique({ where: { id: f.gameId }, include: { childProfile: true } }))
      .toMatchObject({ status: "PHOTO_REJECTED", lastError: "ADULT_FACE", childProfile: { originalPhotoAssetId: null, photoCropJson: null } });
    expect(await db.order.count({ where: { gameId: f.gameId } })).toBe(0);
    expect(await selectPackage(f.c, f.gameId, "ONE_WORLD")).toMatchObject({ ok: false, code: "PHOTO_FIRST" });
    expect(f.track).toHaveBeenCalledWith("photo_rejected", { reason: "ADULT_FACE" });
  });

  it("keeps the earlier accepted photo but holds the draft at the photo step after a refused replacement", async () => {
    const f = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    const accepted = (await db.game.findUniqueOrThrow({ where: { id: f.gameId }, include: { childProfile: true } })).childProfile!.originalPhotoAssetId;
    f.check.mockResolvedValueOnce(face({ faceCount: 2, photoFaceCount: 2 }));
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: circle })).toMatchObject({ ok: false, code: "MULTIPLE_FACES" });
    expect(f.put).toHaveBeenCalledOnce();
    expect(await db.game.findUnique({ where: { id: f.gameId }, include: { childProfile: true } }))
      .toMatchObject({ status: "PHOTO_REJECTED", childProfile: { originalPhotoAssetId: accepted } });
    expect(await selectPackage(f.c, f.gameId, "ONE_WORLD")).toMatchObject({ ok: false, code: "PHOTO_FIRST" });
  });

  it.each<[string, Partial<PhotoFace>]>([
    ["an unsure age", { apparentAdult: "unsure" }],
    ["a second person outside the circle", { faceCount: 1, photoFaceCount: 2 }],
    ["a child", { apparentAdult: "no" }],
  ])("lets %s through", async (_, over) => {
    const f = await fixture(face(over));
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: circle })).toEqual({ ok: true });
    expect(f.put).toHaveBeenCalledOnce();
    expect(await db.game.findUnique({ where: { id: f.gameId } })).toMatchObject({ status: "PHOTO_APPROVED" });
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
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1", status: "NEEDS_NEW_PHOTO" } });
    f.check.mockResolvedValueOnce(face({ apparentAdult: "yes" }));
    expect(await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), crop: circle })).toMatchObject({ code: "ADULT_FACE" });
    expect(f.check).toHaveBeenLastCalledWith(image, { crop: circle });
    expect(f.put).toHaveBeenCalledOnce();
  });
});

describe("one paid screening per photo", () => {
  // Codex, 14.12: two identical uploads at once both paid for the screening, though only one could be stored.
  it("screens two identical uploads at once only once, and the newer one wins", async () => {
    const f = await fixture(clear);
    let started!: () => void, release!: () => void;
    const checking = new Promise<void>(resolve => { started = resolve; });
    const canFinish = new Promise<void>(resolve => { release = resolve; });
    f.check.mockImplementationOnce(async () => { started(); await canFinish; return clear; });
    const first = attachPhoto(f.c, f.gameId, input());
    await checking;
    const second = attachPhoto(f.c, f.gameId, input());
    await new Promise(resolve => setTimeout(resolve, 200));
    release();
    expect(await second).toEqual({ ok: true });
    expect(await first).toMatchObject({ code: "DRAFT_LOCKED" });
    expect(f.check).toHaveBeenCalledOnce();
    // The older request may still write its copy before the draft fence turns it away; swapDraftPhoto removes it.
    expect(await db.game.findUnique({ where: { id: f.gameId }, include: { childProfile: true } }))
      .toMatchObject({ status: "PHOTO_APPROVED", lastError: null, childProfile: { originalPhotoAssetId: expect.any(String) } });
  });

  it("refuses the same photo sent again without paying again", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    expect(f.check).toHaveBeenCalledOnce();
    expect(f.put).not.toHaveBeenCalled();
  });

  it("alerts once for a blocked photo sent twice", async () => {
    const f = await fixture({ kind: "blocked", category: "sexual" });
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "PHOTO_NOT_ALLOWED" });
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "PHOTO_NOT_ALLOWED" });
    expect(f.check).toHaveBeenCalledOnce();
    expect(f.send).toHaveBeenCalledOnce();
    expect(await db.auditLog.count({ where: { action: "photo_blocked", entityId: f.gameId } })).toBe(1);
  });

  it("screens again after a content-check outage, which answered nothing", async () => {
    const f = await fixture(clear);
    f.check.mockResolvedValueOnce(down);
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "PHOTO_CHECK_UNAVAILABLE" });
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    expect(f.check).toHaveBeenCalledTimes(2);
  });

  it("screens a photo whose earlier screening never finished", async () => {
    const f = await fixture(clear);
    await db.auditLog.create({ data: { id: photoScreeningId(f.gameId, image, null, 7), actorType: "SYSTEM", action: "photo_screening",
      entityType: "Game", entityId: f.gameId, createdAt: new Date(Date.now() - 5 * 60_000) } });
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    expect(f.check).toHaveBeenCalledOnce();
  });

  it("screens the same photo again for another circle or another game", async () => {
    const f = await fixture(clear);
    const g = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: { x: 0, y: 0, w: 0.5, h: 0.5 } })).toEqual({ ok: true });
    expect(await attachPhoto(g.c, g.gameId, input())).toEqual({ ok: true });
    expect(f.check).toHaveBeenCalledTimes(2);
    expect(g.check).toHaveBeenCalledOnce();
  });

  it("keeps no picture and no photo hash in the screening record", async () => {
    const f = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    const rows = await db.auditLog.findMany({ where: { entityId: f.gameId, action: { startsWith: "photo_screen" } } });
    expect(rows).toHaveLength(2);
    const digest = createHash("sha256").update(image).digest("hex");
    for (const row of rows) expect(`${row.id} ${row.metaJson ?? ""}`).not.toMatch(new RegExp(`${digest}|data:image|base64`));
  });
});

/**
 * Codex, 15.12 (R3 stopped): a deleted game kept its screening result, with the face count and the adult estimate
 * the provider read from the child's photo. Only the answer that saves a second payment is kept, and it goes with
 * the game.
 */
describe("what the screening keeps, and for how long", () => {
  const screenings = (gameId: string) => db.auditLog.findMany({ where: { entityId: gameId, action: { startsWith: "photo_screen" } } });

  it.each<[PhotoSafetyVerdict, string]>([
    [clear, "OK"],
    [face({ apparentAdult: "yes" }), "ADULT_FACE"],
    [face({ faceCount: 2, photoFaceCount: 2 }), "MULTIPLE_FACES"],
    [{ kind: "blocked", category: "sexual" }, "PHOTO_NOT_ALLOWED"],
  ])("keeps only the answer's code for %j", async (verdict, code) => {
    const f = await fixture(verdict);
    await attachPhoto(f.c, f.gameId, input());
    const rows = await screenings(f.gameId);
    expect(rows.map(row => row.metaJson ? JSON.parse(row.metaJson) : null).sort()).toEqual([null, { code }].sort());
    for (const row of rows) expect(row.metaJson ?? "").not.toMatch(/faceCount|faceClear|apparentAdult|realPhoto|photoFaceCount|category|sexual|kind/);
  });

  it("removes the screening records when the game is deleted", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    expect(await screenings(f.gameId)).toHaveLength(2);
    // A parent deleting their own game from the library.
    expect(await (await own(f))()).toBe(true);
    expect(await screenings(f.gameId)).toHaveLength(0);
  });

  it("removes the screening records when retention closes an abandoned draft", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    await runRetention(f.c, new Date(Date.now() + 400 * 24 * 60 * 60_000));
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).status).toBe("CANCELLED");
    expect(await screenings(f.gameId)).toHaveLength(0);
  });

  it("discards an answer that comes back after the game was deleted", async () => {
    const f = await fixture(clear);
    f.check.mockImplementationOnce(async () => {
      await db.game.update({ where: { id: f.gameId }, data: { status: "DELETED", deletedAt: new Date() } });
      return face({ apparentAdult: "yes" });
    });
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ ok: false });
    expect(await screenings(f.gameId)).toHaveLength(0);
    expect(f.put).not.toHaveBeenCalled();
  });

  it("does not pay again when saving a paid answer failed once", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    let failures = 1;
    const c = { ...f.c, db: flaky(db, (op, args) => op === "create" && savesAnswer(args) && failures-- > 0) } as unknown as Container;
    expect(await attachPhoto(c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    expect(await attachPhoto(c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    expect(f.check).toHaveBeenCalledOnce();
  });
});

/**
 * Codex, 15.12 (d302edb4 NO-GO): once a game is deleted or its photo purged, an answer still on its way wrote
 * screening rows, a block category, an alert, a refusal code and even a new photo. Keren's rule: nothing about the
 * photo is written again, under one guard that deletion and the retention purges take too; and at most five paid
 * screenings a game a day, whatever the races.
 */
describe("nothing about the photo after its game is deleted or its photo purged", () => {
  const later = () => new Date(Date.now() + 400 * 24 * 60 * 60_000);
  const photoRows = (gameId: string) => db.auditLog.count({ where: { entityId: gameId, action: { in: ["photo_screening", "photo_screened", "photo_blocked"] } } });
  const profileOf = async (gameId: string) => (await db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } }));
  const livePhotos = () => db.asset.count({ where: { type: "ORIGINAL_PHOTO", status: { not: "DELETED" } } });

  it("sends no alert and keeps no block for a blocked answer that arrives after the game was deleted", async () => {
    const f = await fixture(clear);
    const remove = await own(f);
    f.check.mockImplementationOnce(async () => { expect(await remove()).toBe(true); return { kind: "blocked", category: "sexual" }; });
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ ok: false });
    expect(f.send).not.toHaveBeenCalled();
    expect(await photoRows(f.gameId)).toBe(0);
    expect(f.put).not.toHaveBeenCalled();
  });

  it.each(["the draft's own engine", "the legacy engine"])("clears the refusal code from the game and its trail on deletion by %s", async engine => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    const remove = await own(f);
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ code: "ADULT_FACE" });
    if (engine === "the legacy engine") await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1" } });
    expect(await remove()).toBe(true);
    expect((await profileOf(f.gameId)).lastError).toBeNull();
    const trail = await db.auditLog.findMany({ where: { entityId: f.gameId } });
    expect(trail.filter(row => /ADULT_FACE/.test(row.metaJson ?? "")).map(row => row.action)).toEqual([]);
    // The bare events stay.
    expect(trail.some(row => row.action.endsWith("->PHOTO_REJECTED"))).toBe(true);
  });

  it("stores and points at nothing when a paid game's new photo is approved after the game was deleted", async () => {
    const f = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    const remove = await own(f);
    await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1", status: "NEEDS_NEW_PHOTO" } });
    const before = await livePhotos();
    f.check.mockImplementationOnce(async () => { expect(await remove()).toBe(true); return clear; });
    expect(await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other })).toMatchObject({ ok: false });
    expect(f.put).toHaveBeenCalledOnce();
    const game = await profileOf(f.gameId);
    expect(game.status).toBe("DELETED");
    expect(game.childProfile?.originalPhotoAssetId ?? null).toBeNull();
    expect(await livePhotos()).toBe(before - 1);
    expect(await photoRows(f.gameId)).toBe(0);
  });

  it("keeps nothing from a check that finishes after retention closed the abandoned draft", async () => {
    const f = await fixture(clear);
    f.check.mockImplementationOnce(async () => { await runRetention(f.c, later()); return face({ apparentAdult: "yes" }); });
    expect(await attachPhoto(f.c, f.gameId, input())).toMatchObject({ ok: false });
    const game = await profileOf(f.gameId);
    expect(game).toMatchObject({ status: "CANCELLED", lastError: null, childProfile: { originalPhotoAssetId: null } });
    expect(await photoRows(f.gameId)).toBe(0);
    expect(f.put).not.toHaveBeenCalled();
  });

  it("keeps nothing from a paid game's new photo checked while retention purged its photo", async () => {
    const f = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1", status: "NEEDS_NEW_PHOTO" } });
    f.check.mockImplementationOnce(async () => { await runRetention(f.c, later()); return clear; });
    expect(await replacePhotoForPaidGame(f.c, f.gameId, { ...input(), buffer: other })).toMatchObject({ ok: false });
    expect(await profileOf(f.gameId)).toMatchObject({ status: "NEEDS_NEW_PHOTO", childProfile: { originalPhotoAssetId: null } });
    expect(f.put).toHaveBeenCalledOnce();
    expect(await photoRows(f.gameId)).toBe(0);
  });

  it("purges again on the next run when purging a waiting game's photo failed", async () => {
    const f = await fixture(clear);
    expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
    await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1", status: "NEEDS_NEW_PHOTO" } });
    let failures = 1;
    const c = { ...f.c, db: flaky(db, (op, args) => op === "deleteMany" && JSON.stringify(args).includes("photo_screening") && failures-- > 0) } as unknown as Container;
    await runRetention(c, later());
    await runRetention(c, later());
    expect(await photoRows(f.gameId)).toBe(0);
    expect((await profileOf(f.gameId)).childProfile?.originalPhotoAssetId).toBeNull();
  });

  // Keren, 15.12: a process that dies between storing the bytes and cleaning up a refused step left a child's photo.
  it.each(["a paid game's new photo", "a draft's photo"])("leaves no copy of %s when its step fails and nothing cleans up", async which => {
    const f = await fixture(clear);
    if (which === "a paid game's new photo") {
      expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
      await db.game.update({ where: { id: f.gameId }, data: { styleVersion: "collage-v1", status: "NEEDS_NEW_PHOTO" } });
    }
    const [blobs, photos] = [await db.fileBlob.count(), await livePhotos()];
    const pointer = (await profileOf(f.gameId)).childProfile?.originalPhotoAssetId ?? null;
    const dies = (_: string, args: unknown) => /->(AVATAR_GENERATING|PHOTO_APPROVED)/.test(JSON.stringify(args));
    // The cleanup after the failure never runs: as if the process had died there.
    const storage = Object.assign(Object.create(f.c.storage), { delete: async () => { throw Error("synthetic: process gone") } });
    const c = { ...f.c, db: flaky(db, (op, args) => op === "create" && dies(op, args)), storage } as unknown as Container;
    const upload = which === "a paid game's new photo" ? replacePhotoForPaidGame(c, f.gameId, { ...input(), buffer: other }) : attachPhoto(c, f.gameId, input());
    await upload.catch(() => undefined);
    // A paid game's photo is written inside its step and went with it. A draft's is written before its step, under a
    // note: retention deletes it once the upload is plainly dead.
    if (which === "a draft's photo") {
      expect(await db.fileBlob.count()).toBe(blobs + 1);
      await runRetention(f.c, new Date(Date.now() + 10 * 60_000));
      expect(await db.fileBlob.count()).toBe(blobs + 1);
      await runRetention(f.c, new Date(Date.now() + 60 * 60_000));
    }
    expect(await db.fileBlob.count()).toBe(blobs);
    expect(await livePhotos()).toBe(photos);
    expect((await profileOf(f.gameId)).childProfile?.originalPhotoAssetId ?? null).toBe(pointer);
  });

  it("refuses the step of an upload whose photo retention already swept", async () => {
    const f = await fixture(clear);
    const asset = await storePendingPhoto(f.c, { ownerId: null, type: "ORIGINAL_PHOTO", visibility: "PRIVATE", buffer: image, mimeType: "image/png" });
    expect(await sweepPendingPhotos(f.c, new Date(Date.now() + 60 * 60_000))).toBe(1);
    expect(await db.asset.findUniqueOrThrow({ where: { id: asset.id } })).toMatchObject({ status: "DELETED" });
    expect(await settlePendingPhoto(db, asset.id)).toBe(false);
  });

  it("pays for at most five screenings a game a day, whatever the photos", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    for (let i = 0; i < 5; i++) {
      expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: { x: i / 10, y: 0, w: 0.5, h: 0.5 } })).toMatchObject({ code: "ADULT_FACE" });
    }
    expect(await attachPhoto(f.c, f.gameId, { ...input(), crop: { x: 0.9, y: 0, w: 0.1, h: 0.5 } })).toMatchObject({ code: "PHOTO_CHECK_UNAVAILABLE" });
    expect(f.check).toHaveBeenCalledTimes(5);
  });

  it("pays at most five times for one photo whose answers can never be saved", async () => {
    const f = await fixture(face({ apparentAdult: "yes" }));
    const c = { ...f.c, db: flaky(db, (op, args) => op === "create" && savesAnswer(args)) } as unknown as Container;
    for (let i = 0; i < 6; i++) {
      await attachPhoto(c, f.gameId, input());
      // The claim of a request whose save failed goes stale.
      await db.auditLog.updateMany({ where: { entityId: f.gameId, action: "photo_screening" }, data: { createdAt: new Date(Date.now() - 5 * 60_000) } });
    }
    expect(f.check).toHaveBeenCalledTimes(5);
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
  const one: PhotoFace = { faceCount: 1, realPhoto: true, faceClear: true, apparentAdult: "no", photoFaceCount: 1 };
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
    expect(faceRefusal({ ...one, photoFaceCount: 2 }, 8)).toBeNull();
    expect(faceRefusal({ ...one, realPhoto: false, faceCount: 2 }, 8)).toBe("NOT_A_PHOTO");
    expect(faceRefusal({ ...one, realPhoto: false, faceCount: 0 }, 8)).toBe("NO_FACE");
  });
});

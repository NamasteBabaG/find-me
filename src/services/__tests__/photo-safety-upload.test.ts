import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DbStorage } from "@/infra/storage/db";
import type { PhotoSafetyVerdict } from "@/infra/photo-safety/types";
import { applyTestSchema } from "@/lib/test-schema";
import { attachPhoto, createDraft, replacePhotoForPaidGame, setChildName } from "../create-flow.service";
import type { Container } from "../container";

vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "qa" }) }));

let db: PrismaClient, scratch: string, image: Buffer;
const input = () => ({ buffer: image, mimeType: "image/png", crop: null });
const clear: PhotoSafetyVerdict = { kind: "content-clear", face: { faceCount: 1, realPhoto: true, faceClear: true } };
const down: PhotoSafetyVerdict = { kind: "content-unavailable" };

beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-photo-safety-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  image = await sharp({ create: { width: 400, height: 420, channels: 3, background: "#446688" } }).png().toBuffer();
});
beforeEach(async () => { await db.auditLog.deleteMany(); });
afterAll(async () => {
  await db.$disconnect();
  const dir = path.resolve(scratch);
  if (path.dirname(dir) === realpathSync(tmpdir()) && path.basename(dir).startsWith("findme-photo-safety-")) rmSync(dir, { recursive: true, force: true });
});

async function fixture(verdict: PhotoSafetyVerdict) {
  const storage = new DbStorage(db);
  const put = vi.spyOn(storage, "put");
  const send = vi.fn(async () => ({ id: "fixture-mail" }));
  const track = vi.fn();
  const check = vi.fn(async () => verdict);
  const c = { db, storage, photoSafety: { check }, analytics: { track }, email: { send },
    alertEmails: ["team@example.invalid"], appUrl: "https://example.invalid" } as unknown as Container;
  const { gameId } = await createDraft(c, null, "he");
  await setChildName(c, gameId, "Synthetic", 7);
  return { c, gameId, put, send, track, check };
}

describe("photo upload safety", () => {
  const invalid: [PhotoSafetyVerdict, string][] = [
    [{ kind: "content-clear", face: { faceCount: 0, realPhoto: true, faceClear: false } }, "NO_FACE"],
    [{ kind: "content-clear", face: { faceCount: 1, realPhoto: false, faceClear: true } }, "NO_FACE"],
    [{ kind: "content-clear", face: { faceCount: 2, realPhoto: true, faceClear: true } }, "MULTIPLE_FACES"],
    [{ kind: "content-clear", face: { faceCount: 1, realPhoto: true, faceClear: false } }, "UNCLEAR_FACE"],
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
    const blocked = await db.auditLog.findFirstOrThrow({ where: { action: "photo_blocked", entityId: f.gameId } });
    expect(JSON.parse(blocked.metaJson!)).toEqual({ category });
    const message = (f.send.mock.calls as unknown as [{ to: string; text: string; html: string }][])[0]?.[0]!;
    expect(message.to).toBe("team@example.invalid");
    const [gameId, at, reason] = message.text.split("\n");
    expect(gameId).toBe(f.gameId);
    expect(new Date(at!).toISOString()).toBe(at);
    expect(reason).toBe(category);
    expect(message.html).not.toMatch(/<img|data:image|example\.invalid|Synthetic/);
  });

  it("alerts on the sixth recent content-check failure and suppresses another alert in the window", async () => {
    const f = await fixture(down);
    for (let i = 0; i < 5; i++) await attachPhoto(f.c, f.gameId, input());
    expect(f.send).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) await attachPhoto(f.c, f.gameId, input());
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
      expect(await attachPhoto(f.c, f.gameId, input())).toEqual({ ok: true });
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
    expect(await replacePhotoForPaidGame(f.c, f.gameId, input())).toMatchObject({ code: "PHOTO_NOT_ALLOWED" });
    expect(f.put).toHaveBeenCalledOnce();
    expect(await db.game.findUnique({ where: { id: f.gameId }, include: { childProfile: true } }))
      .toMatchObject({ status: "NEEDS_NEW_PHOTO", childProfile: { originalPhotoAssetId: expect.any(String) } });
  });
});

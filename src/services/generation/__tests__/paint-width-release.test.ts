import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../../lib/test-schema";
import { fairPaintShares, paintOverloadBackoffMs, paintOverloadNote, paintOverloadStreak, providerOverloaded, slicePaintWidth } from "../../../domain/generation/paint-width";
import { paintShareForSlice, paintWidthAuditId, pinPaintWidth, readPaintWidth } from "../paint-width-release";

const settings = vi.hoisted(() => ({ LOCAL_PATCH_PAINT_WIDTH: "1" }));
vi.mock("../../../lib/env", () => ({ env: () => ({ APP_ENV: "qa", LOCAL_PATCH_PAINT_WIDTH: settings.LOCAL_PATCH_PAINT_WIDTH }) }));

describe("paint-width/v1 fair share", () => {
  const shares = (caps: number[]) => [...fairPaintShares(caps.map((cap, i) => ({ id: "w" + i, cap }))).values()];
  it("gives one world all three slots, two worlds 2+1 and three worlds one each", () => {
    expect(shares([3])).toEqual([3]);
    expect(shares([3, 3])).toEqual([2, 1]);
    expect(shares([3, 3, 3])).toEqual([1, 1, 1]);
    // More worlds than slots: each still paints one, exactly as before this release.
    expect(shares([3, 3, 3, 3])).toEqual([1, 1, 1, 1]);
  });
  it("never gives a width-1 world more than one, and passes its slot on", () => {
    expect(shares([1])).toEqual([1]);
    expect(shares([1, 3])).toEqual([1, 2]);
    expect(shares([1, 1, 3])).toEqual([1, 1, 1]);
  });
  it("refuses duplicate or invalid competitors", () => {
    expect(() => fairPaintShares([{ id: "a", cap: 3 }, { id: "a", cap: 3 }])).toThrow();
    expect(() => fairPaintShares([{ id: "a", cap: 0 }])).toThrow();
  });
});

describe("paint-width/v1 overload", () => {
  it("recognizes load, never quota, credentials or a content refusal", () => {
    for (const text of ["429 Too Many Requests", "rate_limit_exceeded", "server_is_overloaded", "HTTP 503 from provider", "rate limit"])
      expect(providerOverloaded(text)).toBe(true);
    for (const text of ["insufficient_quota 429", "invalid_api_key", "content_policy_violation", "Reservation exceeds the world ceiling", null])
      expect(providerOverloaded(text)).toBe(false);
  });
  it("backs off exponentially to five minutes and narrows the next slice to one probe", () => {
    expect([1, 2, 3, 4, 5, 9].map(paintOverloadBackoffMs)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
    expect(paintOverloadStreak(paintOverloadNote(2, "rate limit"))).toBe(2);
    expect(paintOverloadStreak("local-patch: something else n=4:")).toBe(0);
    expect(paintOverloadStreak(null)).toBe(0);
    expect(slicePaintWidth(3, 0)).toBe(3);
    expect(slicePaintWidth(3, 1)).toBe(1);
  });
});

let directory: string, db: PrismaClient;
beforeAll(async () => {
  directory = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-paint-width-pin-")));
  db = new PrismaClient({ datasources: { db: { url: "file:" + path.join(directory, "test.db").replaceAll("\\", "/") } } });
  await applyTestSchema(db);
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
  if (path.basename(directory).startsWith("findme-paint-width-pin-")) rmSync(directory, { recursive: true });
});
const draft = (id: string, data: Record<string, unknown> = {}) =>
  db.game.create({ data: { id, status: "DRAFT", styleVersion: "local-patch-world-v1", ...data } });

describe("paint-width/v1 pin", () => {
  it("pins width 3 only on a fresh draft while the switch says 3, and reads 1 for every unpinned game", async () => {
    await draft("game-pin-off");
    await db.$transaction(tx => pinPaintWidth(tx, "game-pin-off"));
    expect(await readPaintWidth(db, "game-pin-off")).toBe(1);
    settings.LOCAL_PATCH_PAINT_WIDTH = "3";
    try {
      await draft("game-pin-on");
      await db.$transaction(tx => pinPaintWidth(tx, "game-pin-on"));
      expect(await readPaintWidth(db, "game-pin-on")).toBe(3);
      // The flag never reaches an existing or in-flight game.
      await draft("game-started", { status: "TARGETS_GENERATING", paidAt: new Date() });
      await expect(db.$transaction(tx => pinPaintWidth(tx, "game-started"))).rejects.toThrow("unstarted");
      expect(await readPaintWidth(db, "game-started")).toBe(1);
    } finally { settings.LOCAL_PATCH_PAINT_WIDTH = "1"; }
    // Turning the switch back to 1 does not narrow a game already pinned.
    expect(await readPaintWidth(db, "game-pin-on")).toBe(3);
  });
  it("refuses an altered receipt instead of guessing a width", async () => {
    await draft("game-pin-altered");
    await db.auditLog.create({ data: { id: paintWidthAuditId("game-pin-altered"), actorType: "SYSTEM", action: "generation:paint-width",
      entityType: "Game", entityId: "game-pin-altered", metaJson: JSON.stringify({ version: "paint-width/v1", gameId: "game-pin-altered", width: 9 }) } });
    await expect(readPaintWidth(db, "game-pin-altered")).rejects.toThrow("invalid");
  });
  it("shares the slots between the worlds that are generating, oldest job first", async () => {
    const now = Date.now();
    const generating = async (id: string, width: 1 | 3, createdAt: Date, data: Record<string, unknown> = {}) => {
      await draft(id);
      if (width === 3) {
        settings.LOCAL_PATCH_PAINT_WIDTH = "3";
        try { await db.$transaction(tx => pinPaintWidth(tx, id)); } finally { settings.LOCAL_PATCH_PAINT_WIDTH = "1"; }
      }
      await db.game.update({ where: { id }, data: { status: "TARGETS_GENERATING", paidAt: new Date() } });
      await db.generationJob.create({ data: { id: "job_" + id, gameId: id, status: "RUNNING", currentStep: "local-patch", createdAt, ...data } });
    };
    await generating("game-share-a", 3, new Date(now - 30_000));
    expect(await paintShareForSlice(db, "game-share-a", now)).toEqual({ width: 3, competitors: 1 });
    await generating("game-share-b", 3, new Date(now - 20_000));
    expect((await paintShareForSlice(db, "game-share-a", now)).width).toBe(2);
    expect((await paintShareForSlice(db, "game-share-b", now)).width).toBe(1);
    await generating("game-share-old", 1, new Date(now - 10_000));
    expect((await paintShareForSlice(db, "game-share-a", now)).width).toBe(1);
    // A world waiting an hour for its reviews and an abandoned claim do not hold a slot.
    await db.generationJob.update({ where: { id: "job_game-share-old" }, data: { status: "QUEUED", nextEligibleAt: new Date(now + 3_600_000) } });
    await db.generationJob.update({ where: { id: "job_game-share-b" }, data: { updatedAt: new Date(now - 3_600_000) } });
    expect(await paintShareForSlice(db, "game-share-a", now)).toEqual({ width: 3, competitors: 1 });
  });
});

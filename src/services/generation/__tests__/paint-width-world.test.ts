import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../../lib/test-schema";
import { DbStorage } from "../../../infra/storage/db";
import type { Container } from "../../container";
import { LOCAL_PATCH_LEASE_MS, LOCAL_PATCH_STYLE, localPatchPrivateInventory, runLocalPatchWorldSlice } from "../local-patch-world";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import type { LocalPatchHideDeps } from "../local-patch-hide";
import { WORLD_LOCAL_PATCH_HIDES, cropOf, maskOf } from "../../../domain/scene/local-patch-hides";
import { LOCAL_PATCH_SCENE_VERSION } from "../../../../content/scenes/local-patch-release";
import { PAINT_OVERLOAD_MARKER, paintWidthReceipt } from "../../../domain/generation/paint-width";
import { PAINT_WIDTH_ACTION, paintWidthAuditId } from "../paint-width-release";
import { bill, boardPng, clearWorld, paintedCrop, paintedOk, reply, seedApprovedGame } from "./local-patch-fixtures";

/**
 * paint-width/v1 in the real slice: real ledger, retained store, fence and SQLite rows;
 * only the painter and the judge are fakes, with latency the test controls.
 */
const fakes = vi.hoisted(() => ({ testers: [] as string[] }));
vi.mock("../../../lib/env", () => ({
  env: () => ({ APP_ENV: "qa", GENERATION_ENABLED: "on", GENERATION_DAILY_CENTS: 0,
    GENERATION_PROVIDER: "openai", GENERATION_MODEL: "gpt-image-2", GENERATION_QUALITY: "medium", OPENAI_API_KEY: "synthetic-never-live" }),
  spendGuard: () => ({ appEnv: "qa", realGeneration: true, testers: fakes.testers }),
  flag: () => false,
  adminEmails: () => [],
}));

let scratch: string, db: PrismaClient, c: Container;
beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-paint-width-world-")));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "world.sqlite").split(path.sep).join("/")}` } } });
  await applyTestSchema(db);
  c = { db, storage: new DbStorage(db), secret: "test-secret", appUrl: "http://localhost:3000" } as unknown as Container;
}, 180_000);
afterAll(async () => {
  await db.$disconnect();
  if (path.basename(scratch).startsWith("findme-paint-width-world-")) rmSync(scratch, { recursive: true, force: true });
});
beforeEach(async () => { fakes.testers = []; process.env.QA_BOARD_CONDITIONED_WIZARD = "true"; await clearWorld(db); });
afterEach(() => { delete process.env.QA_BOARD_CONDITIONED_WIZARD; });

async function seed(gameId: string, width: 1 | 3, createdAt = new Date()) {
  const seeded = await seedApprovedGame(c, db, { gameId, scenes: [{ slug: "sydney", version: LOCAL_PATCH_SCENE_VERSION }],
    styleVersion: LOCAL_PATCH_STYLE, status: "TARGETS_GENERATING", withJob: true });
  fakes.testers.push(seeded.email);
  await db.generationJob.update({ where: { id: `job_${gameId}` }, data: { createdAt } });
  if (width === 3) await db.auditLog.create({ data: { id: paintWidthAuditId(gameId), actorType: "SYSTEM", action: PAINT_WIDTH_ACTION,
    entityType: "Game", entityId: gameId, metaJson: JSON.stringify(paintWidthReceipt(gameId, 3)) } });
  return seeded;
}

/** Paints with a latency gate: a call waits (bounded) until `together` calls are in flight, so a
 * serial world still finishes and a wide one proves its paintings really overlap. */
function painter(options: { together?: number; hang?: boolean; readBoardArt?: LocalPatchHideDeps["readBoardArt"] } = {}) {
  const state = { inFlight: 0, maxInFlight: 0, renders: [] as string[], judged: 0, byGame: new Map<string, number>(), maxByGame: new Map<string, number>() };
  const waiters: (() => void)[] = [];
  const deps: LocalPatchHideDeps = {
    renderPolicySha256: "p".repeat(64),
    readBoardArt: options.readBoardArt ?? (async () => boardPng()),
    render: async ({ requestKey, stylePng }) => {
      state.renders.push(requestKey);
      state.inFlight++; state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      if (options.hang) await new Promise(() => {});
      if (state.inFlight >= (options.together ?? 1)) waiters.splice(0).forEach(wake => wake());
      else await new Promise<void>(resolve => { waiters.push(resolve); setTimeout(resolve, 1_500); });
      const hide = WORLD_LOCAL_PATCH_HIDES.flatMap(board => board.hides).find(h => requestKey.startsWith(`${h.id}:`))!;
      const mask = maskOf(hide), crop = cropOf(hide);
      const png = await sharp(await paintedCrop(stylePng, hide)).composite([{
        input: { create: { width: 8, height: 8, channels: 4, background: { r: 40, g: 40, b: 180, alpha: 1 } } },
        left: mask.left - crop.left + Math.floor(mask.width / 2), top: mask.top - crop.top + Math.floor(mask.height / 2),
      }]).png().toBuffer();
      state.inFlight--;
      return paintedOk(png, bill(`req-render-${requestKey}-${state.renders.length}`));
    },
    judge: async () => ({ ...reply(), requestId: `req-judge-${++judgeCount}` }),
  };
  return { state, deps };
}
let judgeCount = 0;
const jobOf = (gameId: string) => db.generationJob.findUniqueOrThrow({ where: { id: `job_${gameId}` } });
const generated = (gameId: string) => db.targetVariantAsset.count({ where: { status: "GENERATED", targetInstance: { gameScene: { gameId } } } });

describe("paint-width/v1 in one world", () => {
  it("a world pinned to width 3 paints its three hides at the same time, each bought once", async () => {
    const { gameId } = await seed("game-wide", 3);
    const paint = painter({ together: 3 });
    const slice = await runLocalPatchWorldSlice(c, paint.deps, gameId);
    expect(paint.state.maxInFlight).toBe(3);
    expect(slice.outcomes.map(outcome => outcome.state)).toEqual(["generated", "generated", "generated"]);
    expect(await generated(gameId)).toBe(3);
    expect(new Set(paint.state.renders).size).toBe(3);
    const audit = await boardWizardBudgetOf(c).audit(boardWizardWorldId(gameId));
    expect(audit).toMatchObject({ held: false, reservedMicroUsd: 0, pendingRequestKeys: [], unknownRequestKeys: [] });
    expect(audit.committedMicroUsd).toBeLessThanOrEqual(audit.capMicroUsd);
    // Board bookkeeping runs after the batch has settled, exactly as after one painting.
    expect((await db.gameScene.findFirstOrThrow({ where: { gameId } })).generationStatus).toBe("GENERATED");
    expect((await jobOf(gameId)).status).toBe("DONE");
    // Deletion still finds every picture and every retained purchase a parallel batch wrote.
    const inventory = await localPatchPrivateInventory(c, gameId);
    const sprites = await db.asset.findMany({ where: { type: "TARGET_SPRITE", ownerId: `usr-${gameId}` } });
    expect(sprites).toHaveLength(3);
    for (const sprite of sprites) { expect(inventory.assetIds).toContain(sprite.id); expect(inventory.storagePaths).toContain(sprite.storagePath); }
    const retained = await db.fileBlob.findMany({ where: { key: { startsWith: "private:retained-purchase:" } }, select: { key: true } });
    expect(retained.length).toBeGreaterThanOrEqual(6);
    for (const row of retained) expect(inventory.retainedPurchaseKeys).toContain(row.key);
  }, 180_000);

  it("an unpinned world is unchanged: one painting per slice, never two in flight", async () => {
    const { gameId } = await seed("game-serial", 1);
    const paint = painter({ together: 3 });
    const hides: string[][] = [];
    for (let i = 0; i < 3; i++) hides.push((await runLocalPatchWorldSlice(c, paint.deps, gameId)).outcomes.map(outcome => outcome.hideId));
    expect(hides).toEqual([["sydney-1"], ["sydney-2"], ["sydney-3"]]);
    expect(paint.state.maxInFlight).toBe(1);
    expect(await generated(gameId)).toBe(3);
  }, 180_000);

  it("a worker lost mid-batch is resumed without buying any of its three paintings again", async () => {
    const { gameId } = await seed("game-crash", 3);
    const lost = painter({ hang: true });
    void runLocalPatchWorldSlice(c, lost.deps, gameId);
    for (let i = 0; i < 300 && lost.state.renders.length < 3; i++) await new Promise(resolve => setTimeout(resolve, 50));
    expect(lost.state.renders).toHaveLength(3);
    const worldId = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(c);
    expect((await budget.audit(worldId)).pendingRequestKeys.sort()).toEqual([...lost.state.renders].sort());
    // The process is gone: its lease runs out with three paid paintings reserved.
    await db.generationJob.update({ where: { id: `job_${gameId}` }, data: { updatedAt: new Date(Date.now() - LOCAL_PATCH_LEASE_MS - 1_000) } });
    const resumed = painter({ together: 3 });
    await runLocalPatchWorldSlice(c, resumed.deps, gameId);
    expect(resumed.state.renders.filter(key => lost.state.renders.includes(key))).toEqual([]);
    const snapshot = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } });
    const keys = (JSON.parse(snapshot.snapshotJson) as { requests: { requestKey: string }[] }).requests.map(request => request.requestKey);
    for (const key of lost.state.renders) expect(keys.filter(k => k === key)).toHaveLength(1);
    // Nothing was lost either: every reservation is still on the ledger, and no hide was marked failed.
    expect(await db.targetVariantAsset.count({ where: { status: "FAILED", targetInstance: { gameScene: { gameId } } } })).toBe(0);
  }, 180_000);

  it("provider overload backs off without failing a hide or parking, then probes with one painting", async () => {
    const { gameId } = await seed("game-overload", 3);
    let overload = true;
    const art = async () => { if (overload) throw Error("429 Too Many Requests: rate_limit_exceeded"); return boardPng(); };
    const before = Date.now();
    const first = await runLocalPatchWorldSlice(c, painter({ together: 3, readBoardArt: art }).deps, gameId);
    expect(first).toMatchObject({ claimed: true, pending: true, attention: null });
    const job = await jobOf(gameId);
    expect(job.status).toBe("QUEUED");
    expect(job.lastError).toMatch(new RegExp("^" + PAINT_OVERLOAD_MARKER.replaceAll("/", "\\/") + " n=1: "));
    expect(job.nextEligibleAt!.getTime()).toBeGreaterThanOrEqual(before + 30_000);
    expect(await db.targetVariantAsset.count({ where: { status: "FAILED", targetInstance: { gameScene: { gameId } } } })).toBe(0);
    // Twice in a row waits longer, and still neither fails nor parks.
    await db.generationJob.update({ where: { id: job.id }, data: { nextEligibleAt: null } });
    await runLocalPatchWorldSlice(c, painter({ readBoardArt: art }).deps, gameId);
    const again = await jobOf(gameId);
    expect(again).toMatchObject({ status: "QUEUED" });
    expect(again.lastError).toContain(" n=2: ");
    expect(again.nextEligibleAt!.getTime() - Date.now()).toBeGreaterThan(50_000);
    // The provider recovers: the next slice is a single probe, then the world widens again.
    overload = false;
    await db.generationJob.update({ where: { id: job.id }, data: { nextEligibleAt: null } });
    const probe = painter({ together: 3, readBoardArt: art });
    expect((await runLocalPatchWorldSlice(c, probe.deps, gameId)).outcomes).toHaveLength(1);
    expect(probe.state.maxInFlight).toBe(1);
    const wide = painter({ together: 2, readBoardArt: art });
    expect((await runLocalPatchWorldSlice(c, wide.deps, gameId)).outcomes).toHaveLength(2);
    expect(wide.state.maxInFlight).toBe(2);
    expect(await generated(gameId)).toBe(3);
  }, 240_000);
});

describe("paint-width/v1 across worlds", () => {
  it("three generating worlds share three slots: one painting each, never more than three in flight", async () => {
    const ids = ["game-share-1", "game-share-2", "game-share-3"];
    for (const [index, id] of ids.entries()) await seed(id, 3, new Date(Date.now() - (3 - index) * 60_000));
    const paint = painter({ together: 3 });
    const results = await Promise.all(ids.map(id => runLocalPatchWorldSlice(c, paint.deps, id)));
    expect(results.map(result => result.outcomes.length)).toEqual([1, 1, 1]);
    expect(paint.state.maxInFlight).toBe(3);
  }, 240_000);

  it("of two generating worlds the older takes two slots and the newer one", async () => {
    await seed("game-older", 3, new Date(Date.now() - 120_000));
    await seed("game-newer", 3, new Date(Date.now() - 60_000));
    const older = painter({ together: 2 }), newer = painter({ together: 1 });
    const [a, b] = await Promise.all([runLocalPatchWorldSlice(c, older.deps, "game-older"), runLocalPatchWorldSlice(c, newer.deps, "game-newer")]);
    expect(a.outcomes).toHaveLength(2); expect(older.state.maxInFlight).toBe(2);
    expect(b.outcomes).toHaveLength(1); expect(newer.state.maxInFlight).toBe(1);
  }, 240_000);
});

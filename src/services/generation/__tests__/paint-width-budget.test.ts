import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../../lib/test-schema";
import { DbStorage } from "../../../infra/storage/db";
import type { Container } from "../../container";
import { auditWorldBudget, WorldBudgetError } from "../../../domain/generation/world-budget";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD, SUNBURST_REVIEW_COVERAGE_MICRO_USD } from "../../../domain/generation/sunburst-painter";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { trialFirstPaintFloor } from "../../../domain/generation/image26-rolling-floor";
import { GenerationPaused, boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { sunburstRequiredPaintCapacity, sunburstReservationHeadroom } from "../sunburst-review-capacity";
import { dailyGenerationSpend } from "../daily-generation-spend";
import { bill } from "./local-patch-fixtures";

/** paint-width/v1 budget race: paints of one world started together, and paints of several worlds,
 * against the real ledger CAS on SQLite. The outer pre-check alone let every racer pass. */
const settings = vi.hoisted(() => ({ GENERATION_DAILY_CENTS: 0 }));
vi.mock("../../../lib/env", () => ({ env: () => ({ APP_ENV: "qa", GENERATION_ENABLED: "on", GENERATION_DAILY_CENTS: settings.GENERATION_DAILY_CENTS }),
  spendGuard: () => ({ appEnv: "qa", realGeneration: true, testers: [] }), flag: () => false, adminEmails: () => [] }));

let directory: string, db: PrismaClient, c: Container;
beforeAll(async () => {
  directory = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-paint-width-budget-")));
  db = new PrismaClient({ datasources: { db: { url: "file:" + path.join(directory, "test.db").replaceAll("\\", "/") } } });
  await applyTestSchema(db);
  c = { db, storage: new DbStorage(db) } as unknown as Container;
}, 60_000);
afterAll(async () => {
  await db.$disconnect();
  if (path.basename(directory).startsWith("findme-paint-width-budget-")) rmSync(directory, { recursive: true });
});

const CAP = 4_000_000;
const keyOf = (n: number, attempt = 1) => `hide-${n}:standing:render:${attempt}`;
const renderKeyOf = (row: { targetId: string; attempts: number }) => keyOf(Number(row.targetId.slice("target-".length)), row.attempts);

/** Nine painted, reviewed appearances elsewhere would not matter here; three appearances are pinned PENDING
 * at attempt 1, exactly as runLocalPatchHide leaves them before reserving their paint. */
async function world(gameId: string, spentMicroUsd: number) {
  await db.user.create({ data: { id: "usr-" + gameId, email: gameId + "@example.invalid" } });
  await db.game.create({ data: { id: gameId, ownerId: "usr-" + gameId, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" } });
  await db.gameScene.create({ data: { id: "scn-" + gameId, gameId, sceneSlug: "paris", sceneVersion: 13, orderIndex: 0 } });
  const rows: string[] = [];
  for (const n of [1, 2, 3]) {
    await db.targetInstance.create({ data: { id: `tgt-${gameId}-${n}`, gameSceneId: "scn-" + gameId, targetId: "target-" + n, targetType: "child", slotAId: "a", slotBId: "b" } });
    await db.targetVariantAsset.create({ data: { id: `tva-${gameId}-${n}`, targetInstanceId: `tgt-${gameId}-${n}`, variant: "A", slotId: "a", status: "PENDING", attempts: 1 } });
    rows.push(`tva-${gameId}-${n}`);
  }
  const worldId = boardWizardWorldId(gameId), plain = boardWizardBudgetOf(c);
  if (spentMicroUsd) {
    await plain.reserve(worldId, { requestKey: "identity", scope: "judge", reserveMicroUsd: spentMicroUsd, operationFingerprint: "f".repeat(64) });
    await plain.settle(worldId, "identity", bill("paid-identity-" + gameId, spentMicroUsd));
  } else {
    await db.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, worldId));
  }
  return { worldId, rows, plain };
}
const image = (n: number) => ({ requestKey: keyOf(n), scope: "image" as const, reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD, operationFingerprint: String(n).repeat(64) });

describe("paint-width/v1 budget race", () => {
  it("never lets paints started together eat the review money a sibling's picture already owes", async () => {
    // 1.0 USD left: room for two images and both their reviews (800k), never three (1.2M).
    const { worldId, rows, plain } = await world("game-race-one-world", CAP - 1_000_000);
    // The early check that ran before this release: each racer sees the same untouched remainder.
    const room = (await plain.audit(worldId)).remainingMicroUsd;
    for (const rowId of rows) expect(room >= await sunburstRequiredPaintCapacity(c, "game-race-one-world", rowId)).toBe(true);
    const racers = [1, 2, 3].map(n => boardWizardBudgetOf(c, 1, {}, undefined, {
      reservationHeadroom: sunburstReservationHeadroom(c, "game-race-one-world", { rowId: rows[n - 1]!, requestKey: keyOf(n) }, renderKeyOf) }));
    const results = await Promise.allSettled(racers.map((ledger, i) => ledger.reserve(worldId, image(i + 1))));
    const acquired = results.filter(r => r.status === "fulfilled" && r.value.acquired).length;
    const refused = results.filter(r => r.status === "rejected");
    expect(acquired).toBe(2);
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toBeInstanceOf(WorldBudgetError);
    expect(((refused[0] as PromiseRejectedResult).reason as WorldBudgetError).code).toBe("cap_exceeded");
    const audit = await plain.audit(worldId);
    // Both reserved paints still have their whole ordinary review covered, and nothing passed the cap.
    expect(audit.committedMicroUsd).toBeLessThanOrEqual(CAP);
    expect(audit.remainingMicroUsd).toBeGreaterThanOrEqual(acquired * SUNBURST_REVIEW_COVERAGE_MICRO_USD);
  });

  it("counts a sibling whose picture is settled while its row is still PENDING, and frees it once it is FAILED", async () => {
    const gameId = "game-race-settled";
    const { worldId, rows, plain } = await world(gameId, CAP - 700_000);
    await plain.reserve(worldId, image(1));
    await plain.settle(worldId, keyOf(1), bill("paid-first-" + gameId, SUNBURST_IMAGE_RESERVE_MICRO_USD));
    const second = () => boardWizardBudgetOf(c, 1, {}, undefined, {
      reservationHeadroom: sunburstReservationHeadroom(c, gameId, { rowId: rows[1]!, requestKey: keyOf(2) }, renderKeyOf) });
    // 550k left; the first picture still owes 250k and this one needs 150k + 250k.
    await expect(second().reserve(worldId, image(2))).rejects.toMatchObject({ code: "cap_exceeded" });
    await db.targetVariantAsset.update({ where: { id: rows[0] }, data: { status: "FAILED" } });
    await expect(second().reserve(worldId, image(2))).resolves.toMatchObject({ acquired: true });
  });

  it("does not count an appearance that was pinned but never reserved, nor a different request of the same world", async () => {
    const gameId = "game-race-unreserved";
    const { worldId, rows, plain } = await world(gameId, CAP - 400_000);
    const ledger = boardWizardBudgetOf(c, 1, {}, undefined, {
      reservationHeadroom: sunburstReservationHeadroom(c, gameId, { rowId: rows[0]!, requestKey: keyOf(1) }, renderKeyOf) });
    await expect(ledger.reserve(worldId, image(1))).resolves.toMatchObject({ acquired: true });
    // A judge request of the same budget carries no paint headroom.
    await expect(ledger.reserve(worldId, { requestKey: "judge-1", scope: "judge", reserveMicroUsd: 1, operationFingerprint: "9".repeat(64) })).resolves.toMatchObject({ acquired: true });
    expect((await plain.audit(worldId)).committedMicroUsd).toBe(CAP - 400_000 + SUNBURST_IMAGE_RESERVE_MICRO_USD + 1);
  });

  it("gives an optional trial question no floor at all while sibling first paints are reserved and unsettled", () => {
    // trialFirstPaintFloor is already evaluated inside the same-pixel reservation CAS; with paints in flight it fails closed.
    const firstKeys = new Set(Array.from({ length: 27 }, (_, i) => keyOf(i)));
    const pending = [1, 2, 3].map(n => ({ ...image(n), origin: "reserved" as const, state: "pending" as const, unknownReasons: [], conflicts: [] }));
    expect(trialFirstPaintFloor({ worldId: "synthetic", requests: pending }, firstKeys, 0)).toBeNull();
    expect(trialFirstPaintFloor({ worldId: "synthetic", requests: [] }, firstKeys, 0)).toBe(26 * SUNBURST_IMAGE_RESERVE_MICRO_USD + 400_000);
  });

  it("keeps concurrent new holds of several worlds under the daily ceiling", async () => {
    const worlds = await Promise.all(["game-daily-a", "game-daily-b"].map(id => world(id, 0)));
    // The other worlds of this file already spent today; the day has exactly 40 more cents.
    const before = (await dailyGenerationSpend(db)).totalCents;
    settings.GENERATION_DAILY_CENTS = before + 40;
    try {
      const ledgers = worlds.map(() => boardWizardBudgetOf(c, 1, {}, undefined, { guardDailyCeiling: true }));
      // Four 15-cent paints race against a 40-cent day; at most two fit.
      const results = await Promise.allSettled(worlds.flatMap((w, i) => [1, 2].map(n => ledgers[i]!.reserve(w.worldId, image(n)))));
      const acquired = results.filter(r => r.status === "fulfilled" && r.value.acquired).length;
      for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(GenerationPaused);
      expect(acquired).toBe(2);
      let total = 0;
      for (const w of worlds) total += auditWorldBudget((await new PrismaWorldBudgetStore(db).read(w.worldId))!.snapshot).committedMicroUsd;
      expect(total).toBeLessThanOrEqual(400_000);
      expect((await dailyGenerationSpend(db)).totalCents).toBeLessThanOrEqual(settings.GENERATION_DAILY_CENTS);
    } finally { settings.GENERATION_DAILY_CENTS = 0; }
  });
});

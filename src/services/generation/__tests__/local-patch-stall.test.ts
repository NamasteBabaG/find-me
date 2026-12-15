import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { applyTestSchema } from "@/lib/test-schema";
import type { Container } from "@/services/container";
import { DbStorage } from "@/infra/storage/db";
import { LOCAL_PATCH_RECOVERY_EXHAUSTED, runLocalPatchWorldSlice } from "../local-patch-world";
import { seedStalledLocalPatchGame } from "./local-patch-fixtures";
import * as continuity from "../continuity-background";

vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "qa", GENERATION_ENABLED: "on" }), flag: () => false }));

it.each(["no progress", "worker exception", "in-flight review"])(
  "gates automatic turns while preserving a pending purchase (%s)", async scenario => {
  const injectError = scenario === "worker exception";
  const hasInFlightReview = scenario === "in-flight review";
  const directory = await mkdtemp(path.join(tmpdir(), "findme-slice-stall-"));
  const db = new PrismaClient({ datasources: { db: { url: `file:${path.join(directory, "test.db").replaceAll("\\", "/")}` } } });
  const start = Date.now();
  let clock = start;
  const time = vi.spyOn(Date, "now").mockImplementation(() => clock);
  const originalFetch = globalThis.fetch;
  const forbidPurchase = vi.fn(async () => { throw Error("Unexpected provider dispatch"); });
  let failOnce = false;
  const claimedDb = db.$extends({ query: {
    generationJob: {
      async updateMany({ args, query }) {
        const result = await query(args);
        if (args.data.status === "RUNNING" && result.count === 1) {
          clock += 60_000;
          failOnce = injectError;
        }
        return result;
      },
    },
    targetVariantAsset: {
      async findMany({ args, query }) {
        if (failOnce) {
          failOnce = false;
          throw Error("Synthetic engine failure after a committed claim");
        }
        return query(args);
      },
    },
  } });
  const backgroundReview = hasInFlightReview
    ? { namespace: "synthetic", create: forbidPurchase, retrieve: forbidPurchase, cancel: forbidPurchase } : undefined;
  const c = { db: claimedDb, storage: new DbStorage(db), adminEmails: [], backgroundReview } as unknown as Container;
  let reviewInFlight = false;
  const readWaiting = continuity.backgroundReviewWaiting;
  const waiting = vi.spyOn(continuity, "backgroundReviewWaiting").mockImplementation(async (db, gameId, options) => {
    if (reviewInFlight && options?.withinDeadlineAt !== undefined) return new Set(["synthetic-known-review"]);
    return readWaiting(db, gameId, options);
  });
  globalThis.fetch = forbidPurchase;
  try {
    await applyTestSchema(db);
    const gameId = "synthetic-slice-stall";
    const { budget, worldId, budgetBefore } = await seedStalledLocalPatchGame(c, db, gameId);
    const run = () => runLocalPatchWorldSlice(c, { renderPolicySha256: "f".repeat(64), render: forbidPurchase, judge: forbidPurchase }, gameId,
      { hardDeadlineAt: clock + 200_000, respectSchedule: true, boardJudge: forbidPurchase, diagnose: forbidPurchase });
    const lastTurn = hasInFlightReview ? 5 : 4;
    for (let turn = 0; turn <= lastTurn; turn++) {
      clock = start + turn * 6 * 60_000;
      reviewInFlight = hasInFlightReview && turn === 4;
      if (injectError) {
        await expect(run()).rejects.toThrow("Synthetic engine failure after a committed claim");
        const job = await db.generationJob.findUniqueOrThrow({ where: { id: `job_${gameId}` } });
        expect(job).toMatchObject({ status: "FAILED", noProgressClaims: turn + 1 });
        expect(job.lastError).toContain("Synthetic engine failure after a committed claim");
        if (turn === lastTurn) expect(job.lastError).toContain("Repeated worker errors stopped automatic generation");
      } else {
        const result = await run();
        expect(result).toMatchObject({ claimed: true, pending: turn < lastTurn });
        if (turn === lastTurn) expect(result.attention).toContain("recorded no new usable image or review decision");
      }
      if (reviewInFlight) {
        expect(await db.generationJob.findUniqueOrThrow({ where: { id: `job_${gameId}` } }))
          .toMatchObject({ status: "QUEUED", noProgressClaims: turn + 1, nextEligibleAt: new Date(clock + 60_000) });
      } else if (turn === 2) expect(await run()).toMatchObject({ claimed: false, pending: true });
    }
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: `job_${gameId}` } });
    expect(job).toMatchObject({ status: "FAILED", currentStep: LOCAL_PATCH_RECOVERY_EXHAUSTED, attempts: lastTurn + 1, noProgressClaims: lastTurn + 1 });
    expect(await run()).toMatchObject({ claimed: false, pending: false });
    expect(await budget.audit(worldId)).toEqual(budgetBefore);
    expect(forbidPurchase).not.toHaveBeenCalled();
    expect(await db.targetVariantAsset.count({ where: { status: "FAILED" } })).toBe(3);
    expect(await db.targetVariantAsset.count({ where: { status: "PENDING" } })).toBe(1);
  } finally {
    globalThis.fetch = originalFetch;
    waiting.mockRestore();
    time.mockRestore();
    await db.$disconnect();
    if (path.dirname(directory) === tmpdir() && path.basename(directory).startsWith("findme-slice-stall-")) {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

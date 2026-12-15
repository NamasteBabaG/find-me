import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { env } from "../../lib/env";
import { bindListBatches } from "../../infra/db/bind-list-batches";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../infra/db/world-budget-repository";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD, SUNBURST_MIN_CAPACITY_MICRO_USD, SUNBURST_REVIEW_COVERAGE_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { localPatchReadyReviewOwed } from "../../domain/scene/local-patch-progress";
import type { Container } from "../container";
import { GenerationPaused } from "./board-conditioned-wizard";
import { boardWizardBudget } from "./board-wizard-budget";
import { dailyGenerationSpend } from "./daily-generation-spend";
import type { PurchaseLedger } from "./paid-operation";
import { WorldBudgetError } from "./world-budget";

const action = "local-patch:parallel-paint-reservation/v1";
const lockId = "parallel-paint-admission-lock-v1";
const markerId = (variantId: string, attempt: number) => `parallel-paint-${createHash("sha256")
  .update(JSON.stringify([variantId, attempt])).digest("hex")}`;

function refuseOverrun(amountMicroUsd: number) {
  if (amountMicroUsd > SUNBURST_IMAGE_RESERVE_MICRO_USD)
    throw new WorldBudgetError("world_held", "Parallel paint provider exceeded its charge bound; the actual charge and image are retained for review");
}

export interface ParallelHidePurchaseBinding {
  readonly gameId: string;
  readonly variantId: string;
  readonly hideId: string;
  readonly targetId: string;
  readonly pose: string;
  readonly attempt: number;
  readonly requestKey: string;
  readonly identitySha256: string;
  readonly beforeReserve?: (tx: Prisma.TransactionClient) => Promise<void>;
}

/** Track assessment room from the durable image admission until the same
 * attempt leaves PENDING, then from the GENERATED appearance until reviewed.
 * Counting per variant avoids charging both states at a transition. */
async function reviewCoverage(tx: Prisma.TransactionClient, gameId: string, includeDaily: boolean) {
  const active = await tx.targetVariantAsset.findMany({
    where: { variant: "A", status: { in: ["PENDING", "GENERATED"] }, targetInstance: { gameScene: includeDaily
      ? { game: { status: "TARGETS_GENERATING", deletedAt: null } } : { gameId } } },
    select: { id: true, attempts: true, status: true, judgeJson: true, targetInstance: { select: { gameScene: { select: { gameId: true } } } } },
  });
  const marked = new Map<string, string>();
  for (const ids of bindListBatches(active.filter(row => row.attempts > 0).map(row => markerId(row.id, row.attempts)))) {
    const markers = await tx.auditLog.findMany({ where: { id: { in: ids }, action, actorType: "SYSTEM", entityType: "Game" },
      select: { id: true, entityId: true } });
    for (const marker of markers) marked.set(marker.id, marker.entityId);
  }
  let world = 0, daily = 0;
  for (const row of active) {
    const id = row.targetInstance.gameScene.gameId, admitted = marked.get(markerId(row.id, row.attempts)) === id;
    const owed = row.status === "PENDING" ? admitted
      : (admitted || id === gameId) && localPatchReadyReviewOwed(row, { required: true });
    if (!owed) continue;
    daily += SUNBURST_REVIEW_COVERAGE_MICRO_USD;
    if (id === gameId) world += SUNBURST_REVIEW_COVERAGE_MICRO_USD;
  }
  return { world, daily };
}

/** Each bounded image dispatch gets one durable ticket. The lock is a short
 * database write shared by admitted worlds, including across separate workers.
 * No provider call runs inside the transaction or before its commit. */
export function parallelHidePurchaseLedger(c: Pick<Container, "db">, budget: PurchaseLedger,
  binding: ParallelHidePurchaseBinding): PurchaseLedger {
  const { gameId, variantId, hideId, targetId, pose, attempt, requestKey, identitySha256, beforeReserve } = binding;
  if (!gameId || !variantId || !hideId || !targetId || !pose || requestKey !== `${hideId}:${pose}:render:${attempt}`
    || !Number.isInteger(attempt) || attempt < 1 || !/^[0-9a-f]{64}$/.test(identitySha256))
    throw new WorldBudgetError("invalid_input", "Invalid parallel paint binding");
  const worldId = `${gameId}:board-wizard`, id = markerId(variantId, attempt);
  const bound = { worldId, gameId, variantId, hideId, targetId, pose, attempt, requestKey, identitySha256 };
  const requireAddress = (world: string, key: string) => {
    if (world !== worldId || key !== requestKey) throw new WorldBudgetError("invalid_input", "Parallel paint request does not match its binding");
  };
  const markerMeta = (operationFingerprint: string) => JSON.stringify({ ...bound, operationFingerprint });
  const verifyMarker = async (db: Pick<Prisma.TransactionClient, "auditLog">, fingerprint: string) => {
    const marker = await db.auditLog.findUnique({ where: { id }, select: { actorType: true, action: true, entityType: true, entityId: true, metaJson: true } });
    if (!marker || marker.actorType !== "SYSTEM" || marker.action !== action || marker.entityType !== "Game" || marker.entityId !== gameId
      || marker.metaJson !== markerMeta(fingerprint)) throw new WorldBudgetError("key_conflict", "Parallel paint reservation changed its binding");
  };

  return {
    async readRequest(world, key) {
      requireAddress(world, key);
      const existing = await budget.readRequest(world, key);
      if (existing) {
        await verifyMarker(c.db, existing.operationFingerprint);
        if (existing.state === "settled" || existing.state === "linked") refuseOverrun(existing.evidence.amountMicroUsd);
      }
      return existing;
    },
    async reserve(world, input) {
      requireAddress(world, input.requestKey);
      if (input.scope !== "image" || !/^[0-9a-f]{64}$/.test(input.operationFingerprint))
        throw new WorldBudgetError("invalid_input", "Parallel paint reservation is missing its image binding");
      if (!Number.isSafeInteger(input.reserveMicroUsd) || input.reserveMicroUsd <= 0 || input.reserveMicroUsd > SUNBURST_IMAGE_RESERVE_MICRO_USD)
        throw new WorldBudgetError("invalid_input", "Parallel paint has no provider charge bound within its allowance");
      const terms = { ...input, reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD };
      const dailyCeiling = (env().GENERATION_DAILY_CENTS ?? 0) * 10_000;
      if (!Number.isSafeInteger(dailyCeiling) || dailyCeiling < 0) throw new WorldBudgetError("invalid_input", "Invalid daily paint ceiling");
      return c.db.$transaction(async tx => {
        // A real UPDATE, even when it stores the same value, acquires a row
        // lock through commit on both Postgres and SQLite.
        await tx.auditLog.upsert({ where: { id: lockId }, update: { metaJson: "{}" },
          create: { id: lockId, actorType: "SYSTEM", action: "generation:parallel-paint-lock", entityType: "GenerationBudget", entityId: lockId, metaJson: "{}" } });
        const store = PrismaWorldBudgetStore.forImageReservationTransaction(tx, { worldId, ...terms });
        const local = boardWizardBudget(new CasWorldBudgetRepository(store));
        const existing = await local.readRequest(worldId, requestKey);
        if (existing) {
          await verifyMarker(tx, terms.operationFingerprint);
          return local.reserve(worldId, terms);
        }
        await beforeReserve?.(tx);
        const row = await tx.targetVariantAsset.findFirst({ where: { id: variantId, variant: "A", status: "PENDING", attempts: attempt,
          targetInstance: { targetId, gameScene: { gameId } } }, select: { judgeJson: true } });
        const pinned = JSON.parse(row?.judgeJson ?? "null")?.parallelPaint;
        if (pinned?.variantId !== variantId || pinned.hideId !== hideId || pinned.requestKey !== requestKey
          || pinned.attempt !== attempt || pinned.identitySha256 !== identitySha256)
          throw new WorldBudgetError("key_conflict", "Parallel paint target changed before reservation");

        const cover = await reviewCoverage(tx, gameId, dailyCeiling > 0);
        const audit = await local.audit(worldId);
        if (audit.remainingMicroUsd < cover.world + SUNBURST_MIN_CAPACITY_MICRO_USD) {
          throw new WorldBudgetError("cap_exceeded", "Parallel paint and its full assessment do not fit the world ceiling", { worldId, ...terms });
        }
        if (dailyCeiling > 0) {
          const { ledgerMicroUsd, legacyAssetCents, legacySpotCents } = await dailyGenerationSpend(tx);
          const projected = ledgerMicroUsd + (legacyAssetCents + legacySpotCents) * 10_000 + cover.daily + SUNBURST_MIN_CAPACITY_MICRO_USD;
          if (!Number.isSafeInteger(projected) || projected > dailyCeiling) throw new GenerationPaused("daily-ceiling");
        }
        const reservation = await local.reserve(worldId, terms);
        await tx.auditLog.create({ data: { id, actorType: "SYSTEM", action, entityType: "Game", entityId: gameId,
          metaJson: markerMeta(terms.operationFingerprint) } });
        return reservation;
      }, { maxWait: 10_000, timeout: 20_000 });
    },
    async settle(world, key, evidence) {
      requireAddress(world, key);
      // purchaseOnce has already retained the complete reply. Preserve the
      // actual bill before withholding the paid image from publication.
      const result = await budget.settle(world, key, evidence);
      refuseOverrun(evidence.amountMicroUsd);
      return result;
    },
    markUnknown(world, key, reason) { requireAddress(world, key); return budget.markUnknown(world, key, reason); },
  };
}

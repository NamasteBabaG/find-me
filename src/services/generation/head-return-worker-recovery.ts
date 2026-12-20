import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { exhaustedHeadReturnWorker, pendingSparsePublication, SPARSE_PUBLICATION_WORKER_EXHAUSTED } from "../../domain/generation/head-return-worker-recovery";
import { sourceBodyGapCandidate } from "../../domain/generation/source-body-gap";
import { seamRefusal } from "../../domain/generation/source-body-seam";
import { SUNBURST_REVIEW_COVERAGE_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { auditWorldBudget } from "../../domain/generation/world-budget";
import { verifiedRetryOrder } from "../../domain/spend-policy";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import type { Container } from "../container";
import { detectiveAutomaticRecoveryQualified } from "./detective-automatic-recovery";
import { identityRevisionPending } from "./identity-source-revision-state";
import { LOCAL_PATCH_PARTIAL_RELEASE_ACTION } from "./local-patch-partial-release";
import { localPatchOwnerMaySpend, paidRetryProvider } from "./local-patch-spend-pause";
import { LOCAL_PATCH_STYLE, localPatchPainterForGame } from "./local-patch-world";
import { LOCAL_PATCH_SUNBURST_PAINTER, localPatchPainterRelease } from "./painter-release";
import { WORLD_COST_RULE, WORLD_COST_RULE_CEILING_MICRO_USD, worldCostPolicyOf } from "./world-cost-rule";

export const HEAD_RETURN_RESUME_ACTION = "generation:sparse-body-seam-resume/v1";
export const SPARSE_PUBLICATION_RESUME_ACTION = "generation:sparse-publication-resume/v1";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const marker = (gameId: string, action: string) => "aud_sparse_seam_" + digest([action, gameId]);

type Observed = { id: string; lastError: string | null; attempts: number; updatedAt: Date; noProgressSince: Date | null; noProgressClaims: number };

/** Bind the read-only pixel diagnosis to an unchanged paid world, candidate inventory,
 * ledger revision and exhausted job. Store only digests and counters in its receipt. */
export async function headReturnRecoveryIntent(c: Container, db: Prisma.TransactionClient, gameId: string, observed: Observed) {
  const provider = paidRetryProvider(c);
  if (!provider || observed.id !== "job_" + gameId) return null;
  const job = await db.generationJob.findUnique({ where: { id: observed.id }, select: {
    id: true, gameId: true, status: true, currentStep: true, attempts: true, updatedAt: true, lastError: true,
    stepsJson: true, noProgressSince: true, noProgressClaims: true, nextEligibleAt: true,
  } });
  if (!job || job.gameId !== gameId || job.lastError !== observed.lastError || !exhaustedHeadReturnWorker(job)
    || job.attempts !== observed.attempts || job.updatedAt.getTime() !== observed.updatedAt.getTime()
    || job.noProgressClaims !== observed.noProgressClaims || job.noProgressSince?.getTime() !== observed.noProgressSince?.getTime()) return null;
  const publication = job.lastError === SPARSE_PUBLICATION_WORKER_EXHAUSTED;
  const action = publication ? SPARSE_PUBLICATION_RESUME_ACTION : HEAD_RETURN_RESUME_ACTION;
  if (await db.auditLog.findUnique({ where: { id: marker(gameId, action) } })) return null;
  const game = await db.game.findFirst({ where: { id: gameId, deletedAt: null, configJson: null, readyAt: null, deliveredAt: null,
    status: "TARGETS_GENERATING", styleVersion: LOCAL_PATCH_STYLE, paidAt: { not: null }, packageTier: "ONE_WORLD", searchLevel: "detectives" },
    select: { updatedAt: true, ownerId: true, paidAt: true, childProfile: { select: { id: true, ownerId: true, deletedAt: true, identityAssetId: true } },
      scenes: { orderBy: { id: "asc" }, select: { id: true, sceneSlug: true, sceneVersion: true } },
      orders: { orderBy: { id: "asc" }, select: { id: true, userId: true, provider: true, paymentStatus: true, providerPaymentId: true, paidAt: true, refundedAt: true,
        events: { orderBy: { id: "asc" }, select: { kind: true, provider: true, providerEventId: true } } } } } });
  if (!game?.ownerId || !game.childProfile?.identityAssetId || game.childProfile.deletedAt || game.childProfile.ownerId !== game.ownerId
    || game.scenes.length !== 9 || !game.scenes.every(scene => scene.sceneVersion === 13)
    || !verifiedRetryOrder(game.orders, game.ownerId, provider)
    || !await localPatchOwnerMaySpend({ db: db as Container["db"], storage: c.storage }, game.ownerId, gameId)
    || await identityRevisionPending(db, gameId)
    || await db.auditLog.findFirst({ where: { entityType: "Game", entityId: gameId, action: LOCAL_PATCH_PARTIAL_RELEASE_ACTION } })
    || await localPatchPainterRelease(db, gameId) !== LOCAL_PATCH_SUNBURST_PAINTER
    || !await detectiveAutomaticRecoveryQualified(db, gameId)) return null;
  const policy = await worldCostPolicyOf(db, gameId);
  if (policy?.version !== WORLD_COST_RULE || policy.ceilingMicroUsd !== WORLD_COST_RULE_CEILING_MICRO_USD) return null;
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(gameId + ":board-wizard");
  if (!ledger) return null;
  const budget = auditWorldBudget(ledger.snapshot, WORLD_COST_RULE_CEILING_MICRO_USD);
  if (budget.held || budget.pendingRequestKeys.length || budget.remainingMicroUsd < SUNBURST_REVIEW_COVERAGE_MICRO_USD) return null;
  const rows = await db.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } },
    orderBy: { id: "asc" }, select: { id: true, status: true, provider: true, attempts: true, assetId: true, judgeJson: true,
      rejectedAssetIdsJson: true, updatedAt: true, targetInstance: { select: { targetId: true, gameSceneId: true } } } });
  if (rows.length !== 27 || !game.scenes.every(s => rows.filter(r => r.targetInstance.gameSceneId === s.id).length === 3)
    || !rows.some(row => publication ? pendingSparsePublication(gameId, row)
      : row.provider === "local-patch" && row.attempts === 3 && sourceBodyGapCandidate(row)
        && seamRefusal(JSON.parse(row.judgeJson!).verdict))) return null;
  return { action, job, gameUpdatedAt: game.updatedAt, revision: ledger.revision, binding: digest([job, game, rows, ledger.revision]) };
}

/** Give each independently diagnosed failure one ordinary turn per game. The
 * expensive image verification makes no writes and holds no transaction open.
 * The normal worker alone may spend, change images or reset stall evidence. */
export async function resumeHeadReturnWorker(c: Container, gameId: string, observed: Observed): Promise<boolean> {
  const plan = await headReturnRecoveryIntent(c, c.db, gameId, observed);
  if (!plan || !await localPatchPainterForGame(c, gameId, 13)) return false;
  const proven = plan.action === SPARSE_PUBLICATION_RESUME_ACTION
    ? await (await import("./sparse-publication-replay")).canResumeSparsePublication(c, gameId)
    : await (await import("./source-body-gap")).canResumeSparseBodySeam(c.db, gameId);
  if (proven !== true) return false;
  try {
    return await withTransactionRetry(c.db, async tx => {
      const live = await tx.game.updateMany({ where: { id: gameId, updatedAt: plan.gameUpdatedAt,
        status: "TARGETS_GENERATING", styleVersion: LOCAL_PATCH_STYLE, deletedAt: null }, data: { updatedAt: plan.gameUpdatedAt } });
      if (live.count !== 1) return false;
      const fresh = await headReturnRecoveryIntent(c, tx, gameId, observed);
      if (fresh?.binding !== plan.binding) return false;
      const changed = await tx.generationJob.updateMany({ where: fresh.job,
        data: { status: "QUEUED", currentStep: "local-patch", lastError: null } });
      if (changed.count !== 1) return false;
      await tx.auditLog.create({ data: { id: marker(gameId, plan.action), actorType: "SYSTEM", action: plan.action, entityType: "Game", entityId: gameId,
        metaJson: JSON.stringify({ binding: plan.binding, revision: plan.revision, attempts: observed.attempts,
          noProgressSince: observed.noProgressSince, noProgressClaims: observed.noProgressClaims, providerCalls: 0 }) } });
      return true;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 45_000 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) return false;
    throw error;
  }
}

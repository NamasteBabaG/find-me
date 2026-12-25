import type { GenerationJob, Prisma } from "@prisma/client";
import { QA_PLANNER_NO_PATH } from "../../domain/generation/qa-generation-watch";
import { PLAYER_ART_FINAL_FABRIC } from "../../domain/generation/player-art-faults";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import { productionPaidOrder } from "../../domain/spend-policy";
import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { env } from "../../lib/env";
import type { Container } from "../container";
import { image26EnrollmentOf } from "./image26-enrollment";
import { deliverFinalArt, readPlayerArtFinalQuality } from "./player-art-final-choice";
import { readFinalArtShot } from "./player-art-final-receipt";
import { resolveLocalPatchBoardsForGame } from "./source-placement-release";
import { verifiedClosedSpareReview } from "./spare-choice";
import { subjectUpgradeOf } from "./subject-enrollment";
import type { DualReviewProof } from "./local-patch-dual-evidence";

const prefix = "NO_PATH SPARE_ALREADY_REJECTED ";
const action = "generation:parked-final-fabric/v1";
const gameFilter = {
  status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1", deletedAt: null, paidAt: { not: null },
  readyAt: null, deliveredAt: null, configJson: null,
} satisfies Prisma.GameWhereInput;
type Hold = Pick<GenerationJob, "id" | "gameId" | "status" | "currentStep" | "lastError" | "updatedAt" | "attempts">;

export function parkedFinalArtHide(job: Pick<Hold, "status" | "currentStep" | "lastError"> | undefined) {
  if (job?.status !== "FAILED" || job.currentStep !== QA_PLANNER_NO_PATH || !job.lastError?.startsWith(prefix)) return null;
  const hideId = job.lastError.slice(prefix.length);
  return /^[a-z0-9-]+$/.test(hideId) ? hideId : null;
}

const receiptId = (hold: Hold) => "aud_parked_fabric_" + hash([hold.id, hold.attempts, hold.updatedAt.toISOString(), hold.lastError]);
const enabled = () => env().APP_ENV === "production" && !env().QA_IMAGE26_TRIAL && env().GENERATION_ENABLED === "on";

async function candidate(db: Prisma.TransactionClient, hold: Hold) {
  const hideId = parkedFinalArtHide(hold);
  if (!hideId || hold.id !== "job_" + hold.gameId || await db.auditLog.findUnique({ where: { id: receiptId(hold) }, select: { id: true } })) return null;
  const gameId = hold.gameId;
  const game = await db.game.findFirst({ where: { id: gameId, ...gameFilter },
    select: { ownerId: true, updatedAt: true, childProfile: { select: { identityAssetId: true, ownerId: true, deletedAt: true } },
      scenes: { select: { sceneVersion: true } }, orders: { include: { events: true } } } });
  const sceneVersion = game?.scenes[0]?.sceneVersion;
  if (!game?.ownerId || game.childProfile?.deletedAt !== null || game.childProfile.ownerId !== game.ownerId ||
      sceneVersion !== 12 && sceneVersion !== 13 || game.scenes.length !== 9 || !game.scenes.every(s => s.sceneVersion === sceneVersion) ||
      !productionPaidOrder(game.orders, game.ownerId) || (await image26EnrollmentOf(db, gameId))?.authority.kind !== "production") return null;
  const identity = await subjectUpgradeOf(db, gameId);
  if (!identity || identity.ownerId !== game.ownerId || game.childProfile.identityAssetId !== identity.identityAssetId) return null;
  const board = await resolveLocalPatchBoardsForGame(db, gameId, sceneVersion);
  const spare = board.spares?.find(entry => entry.release.profile.hideId === hideId && !entry.restoredPrimary)?.choice;
  if (!spare || spare.second.identitySha256 !== identity.identitySha256) return null;
  const rows = await db.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } },
    select: { id: true, status: true, assetId: true, targetInstance: { select: { gameSceneId: true } } } });
  if (rows.length !== 27 || new Set(rows.map(row => row.targetInstance.gameSceneId)).size !== 9 ||
      rows.filter(row => row.status === "FAILED" && row.id === spare.second.rowId && row.assetId).length !== 1 ||
      !rows.filter(row => row.id !== spare.second.rowId).every(row => ["APPROVED", "GENERATED"].includes(row.status) && row.assetId)) return null;
  const scope = { gameId, hideId, sceneVersion, variantId: spare.second.rowId, identitySha256: identity.identitySha256 };
  const shots = await Promise.all(([1, 2, 3] as const).map(a => readFinalArtShot(db, scope, a)));
  if (shots.some(shot => !shot)) return null;
  const containsFabric = shots.some(shot => {
    const prior = JSON.parse(shot!.judgeJson);
    const proof = prior.boardReview?.dual as DualReviewProof | undefined;
    return prior.wireFault === null && prior.qualityDisposition?.state === "retry" && proof &&
      readPlayerArtFinalQuality(proof, hideId, sceneVersion, PLAYER_ART_FINAL_FABRIC);
  });
  return containsFabric ? { scope, gameUpdatedAt: game.updatedAt, identityAssetId: identity.identityAssetId, spare } : null;
}

export async function scheduledParkedFinalArtGames(c: Container): Promise<string[]> {
  if (!enabled() || c.storage.id !== "db") return [];
  const holds = await c.db.generationJob.findMany({ where: {
    currentStep: QA_PLANNER_NO_PATH, status: "FAILED", lastError: { startsWith: prefix }, game: gameFilter,
  } });
  const eligible = await Promise.allSettled(holds.map(async hold => await candidate(c.db, hold) ? hold.gameId : null));
  return eligible.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []);
}

/** Recover the exact parked last hide using saved evidence. The ordinary
 * generation turn will assemble it and send the ready mail. */
export async function resumeParkedFinalArt(c: Container, hold: Hold, deadlineAt: number): Promise<boolean> {
  if (!enabled() || c.storage.id !== "db" || deadlineAt - Date.now() < 20_000) return false;
  const plan = await candidate(c.db, hold);
  if (!plan || deadlineAt - Date.now() < 20_000) return false;
  const observed = { id: hold.id, gameId: hold.gameId, status: hold.status, currentStep: hold.currentStep,
    lastError: hold.lastError, attempts: hold.attempts, updatedAt: hold.updatedAt };
  return withTransactionRetry(c.db, async tx => {
    const locked = await tx.game.updateMany({ where: { id: hold.gameId, ...gameFilter, updatedAt: plan.gameUpdatedAt },
      data: { updatedAt: plan.gameUpdatedAt } });
    if (locked.count !== 1) return false;
    const current = await tx.generationJob.findFirst({ where: observed, select: { id: true } });
    if (!current) return false;
    const fresh = await candidate(tx, hold);
    if (!fresh || fresh.scope.variantId !== plan.scope.variantId || fresh.scope.identitySha256 !== plan.scope.identitySha256 ||
        fresh.spare.choiceSha256 !== plan.spare.choiceSha256) return false;
    const row = await tx.targetVariantAsset.findUnique({ where: { id: fresh.scope.variantId } });
    const saved = row && JSON.parse(row.judgeJson ?? "null");
    if (!row || row.status !== "FAILED" || row.attempts !== 3 || saved?.hide !== fresh.scope.hideId ||
        saved.spareChoiceSha256 !== fresh.spare.choiceSha256 || saved.qualityDisposition?.state !== "retry" ||
        !await verifiedClosedSpareReview(tx, hold.gameId, row)) return false;
    const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(hold.gameId + ":board-wizard");
    if (!ledger || ledger.snapshot.requests.some(r => r.state === "pending" || r.state === "unknown" || r.conflicts.length)) return false;
    const restored = await deliverFinalArt(tx, { ...fresh.scope, identityAssetId: fresh.identityAssetId }, row, "spare-failed", fresh.spare);
    await tx.auditLog.create({ data: { id: receiptId(hold), actorType: "SYSTEM", action, entityType: "Game",
      entityId: hold.gameId, metaJson: JSON.stringify({ hideId: fresh.scope.hideId, restored, providerCalls: 0 }) } });
    if (!restored) return false;
    const requeued = await tx.generationJob.updateMany({ where: observed,
      data: { status: "QUEUED", currentStep: "local-patch", lastError: null, nextEligibleAt: null } });
    if (requeued.count !== 1) throw Error("PLAYER_ART: parked job changed during selection");
    return true;
  }, { timeout: Math.min(45_000, deadlineAt - Date.now() - 5_000) }, { deadlineAt });
}

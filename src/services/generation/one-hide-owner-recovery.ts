import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { env } from "../../lib/env";
import { DbStorage } from "../../infra/storage/db";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { cropOf } from "../../domain/scene/local-patch-hides";
import { NO_LOCAL_PATCH_STALL } from "../../domain/generation/local-patch-stall";
import { selectExhaustedHide, oneHideRoom } from "../../domain/generation/one-hide-owner-recovery";
import { SUNBURST_MIN_CAPACITY_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { paidOrderPermitsSpend } from "../../domain/spend-policy";
import { boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { backgroundReviewWaiting } from "./continuity-background";
import { sha256Bytes } from "./fixed-sprite";
import { identityRevisionPending } from "./identity-source-revision-state";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import { localPatchGeometry } from "./local-patch-geometry";
import { readShippedBoardArt } from "./local-patch-hide";
import { readLocalPatchPartialRelease } from "./local-patch-partial-release";
import { localPatchPublicationGeometryHash } from "./local-patch-publication-policy";
import { resolveLocalPatchBoardsForGame } from "./source-placement-release";
import { sceneBySlug } from "../scene-catalog.service";
import { singleLowReviewAuthorization } from "./single-low-policy";
import { sameChargeEvidence } from "./world-budget";
import { ONE_HIDE_ACTION, ONE_HIDE_HOLD, ONE_HIDE_STEP, oneHideDigest, oneHideKey, oneHideRecord, readOneHideRecord, type OneHideRecord } from "./one-hide-owner-record";

const transactionContainer = (c: Container, tx: Prisma.TransactionClient): Container =>
  ({ ...c, db: tx as Container["db"], storage: new DbStorage(tx) });
export function requireOneHide(value: unknown, code: string): asserts value {
  if (!value) throw Error("ONE_HIDE: " + code);
}

export async function isOneHideOperator(c: Container, operatorId: string) {
  const configured = env().GENERATION_RECOVERY_OWNER_EMAIL.trim().toLowerCase();
  if (!configured || (env().APP_ENV !== "production" && env().APP_ENV !== "qa") || c.storage.id !== "db") return false;
  const user = await c.db.user.findUnique({ where: { id: operatorId }, select: { email: true } });
  return user?.email.toLowerCase() === configured && !!c.adminEmails?.some(email => email.trim().toLowerCase() === configured);
}

export async function oneHideState(c: Container, gameId: string) {
  const [game, job, rows] = await Promise.all([
    c.db.game.findUnique({ where: { id: gameId }, include: { orders: { orderBy: { id: "asc" } }, childProfile: true,
      scenes: { orderBy: { id: "asc" } } } }),
    c.db.generationJob.findUnique({ where: { id: `job_${gameId}` } }),
    c.db.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } },
      orderBy: { id: "asc" }, include: { targetInstance: { select: { gameSceneId: true, targetId: true } } } }),
  ]);
  requireOneHide(game?.ownerId && game.styleVersion === "local-patch-world-v1" && game.packageTier === "ONE_WORLD"
    && game.status === "TARGETS_GENERATING" && !game.deletedAt && !game.configJson && !game.readyAt && !game.deliveredAt
    && game.paidAt && game.childProfile?.identityAssetId && !game.childProfile.deletedAt && game.childProfile.ownerId === game.ownerId
    && job?.gameId === gameId && game.scenes.length === 9 && new Set(game.scenes.map(s => s.sceneSlug)).size === 9
    && game.scenes.every(scene => scene.sceneVersion === 13 && rows.filter(row => row.targetInstance.gameSceneId === scene.id).length === 3),
  "world-ineligible");
  requireOneHide(env().APP_ENV === "production" ? paidOrderPermitsSpend(game.ownerId, game.orders)
    : game.orders.some(o => o.userId === game.ownerId && o.paymentStatus === "PAID" && o.paidAt && !o.refundedAt)
      && !game.orders.some(o => o.paymentStatus === "REFUNDED" || o.refundedAt), "order-ineligible");
  requireOneHide(!await readLocalPatchPartialRelease(c, gameId) && !await identityRevisionPending(c.db, gameId), "other-recovery-active");
  const child = game.childProfile;
  const authoritySha256 = oneHideDigest([
    game.ownerId, child.id, child.identityAssetId, child.originalPhotoAssetId, child.avatarAssetId,
    child.photoCropJson, child.ageYears, child.retainOriginalPhoto,
    game.scenes.map(scene => [scene.id, scene.sceneSlug, scene.sceneVersion]),
    game.orders.map(order => [order.id, order.userId, order.paymentStatus, order.paidAt, order.refundedAt, order.providerPaymentId]),
  ]);
  return { game, job, rows, authoritySha256 };
}

export function oneHideSiblings(rows: Awaited<ReturnType<typeof oneHideState>>["rows"], rowId: string) {
  return oneHideDigest(rows.filter(row => row.id !== rowId));
}

async function selectedHide(c: Container, state: Awaited<ReturnType<typeof oneHideState>>) {
  const row = selectExhaustedHide(state.rows);
  requireOneHide(row && row.provider === "local-patch" && row.attempts >= 1 && row.attempts <= 4
    && state.job.status === "FAILED" && state.job.currentStep === ONE_HIDE_HOLD, "hold-changed");
  const scene = state.game.scenes.find(s => s.id === row.targetInstance.gameSceneId);
  const placement = await resolveLocalPatchBoardsForGame(c.db, state.game.id, 13);
  const board = placement.boards.find(b => b.board === scene?.sceneSlug), hide = board?.hides.find(h => h.targetId === row.targetInstance.targetId);
  requireOneHide(scene && board && hide, "authored-placement-missing");
  return { row, scene, board, hide };
}

function candidateIds(row: { assetId: string | null; rejectedAssetIdsJson: string | null }) {
  const rejected: unknown = JSON.parse(row.rejectedAssetIdsJson ?? "[]");
  requireOneHide(Array.isArray(rejected) && rejected.every(id => typeof id === "string"), "invalid-inventory");
  return [...new Set([...rejected as string[], ...(row.assetId ? [row.assetId] : [])])];
}

export async function oneHideOwnerOptions(c: Container, gameId: string, operatorId: string) {
  if (!await isOneHideOperator(c, operatorId)) return null;
  try {
    const state = await oneHideState(c, gameId), { row, hide } = await selectedHide(c, state);
    const assets = await c.db.asset.findMany({ where: {
      id: { in: candidateIds(row) }, ownerId: state.game.ownerId, provider: "local-patch", providerRequestId: gameId,
      status: "READY", deletedAt: null, type: "TARGET_SPRITE", visibility: "GAME", costCents: { gt: 0 },
    }, select: { id: true, createdAt: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const worldId = boardWizardWorldId(gameId), audit = await boardWizardBudgetOf(c).audit(worldId);
    if (audit.held || audit.reservedMicroUsd || audit.overCapMicroUsd) return null;
    const canRepair = row.attempts === 3 && audit.remainingMicroUsd >= SUNBURST_MIN_CAPACITY_MICRO_USD
      && !await readOneHideRecord(c.db, gameId, "repair") && !!await singleLowReviewAuthorization(c.db, gameId);
    return { hideId: hide.id, candidates: assets.map(asset => asset.id), canRepair };
  } catch { return null; }
}

export type OneHideSelection = { mode: "saved"; assetId: string; reason: string } | { mode: "repair"; capMicroUsd: number };

export async function stageOneHideOwnerRecovery(c: Container, gameId: string, operatorId: string, selection: OneHideSelection) {
  requireOneHide(await isOneHideOperator(c, operatorId), "owner-required");
  const state = await oneHideState(c, gameId), { game, job, rows } = state;
  const { row, scene, board, hide } = await selectedHide(c, state);
  const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c), audit = await ledger.audit(worldId);
  requireOneHide(game.ownerId && !audit.held && !audit.reservedMicroUsd && !audit.overCapMicroUsd
    && !(await backgroundReviewWaiting(c.db, gameId, { inFlightOnly: true })).size, "ledger-unresolved");
  const identity = await c.db.asset.findUnique({ where: { id: game.childProfile!.identityAssetId! } });
  requireOneHide(identity?.ownerId === game.ownerId && identity.visibility === "PRIVATE" && identity.type === "IDENTITY_SHEET"
    && identity.status === "READY" && !identity.deletedAt, "identity-unavailable");
  const identitySha256 = sha256Bytes(await c.storage.get(identity.storagePath));
  let choice: OneHideRecord["choice"];
  if (selection.mode === "saved") {
    requireOneHide(selection.reason.trim().length >= 10 && selection.reason.trim().length <= 500, "visual-reason-required");
    requireOneHide(candidateIds(row).includes(selection.assetId), "candidate-not-in-inventory");
    const asset = await c.db.asset.findUnique({ where: { id: selection.assetId } });
    requireOneHide(asset?.ownerId === game.ownerId && asset.provider === "local-patch" && asset.providerRequestId === gameId
      && asset.visibility === "GAME" && asset.type === "TARGET_SPRITE" && asset.status === "READY" && !asset.deletedAt
      && asset.costCents > 0 && asset.mimeType === "image/png", "candidate-ineligible");
    const bytes = await c.storage.get(asset.storagePath), imageSha256 = sha256Bytes(bytes);
    requireOneHide(asset.id === `ast_lp_${oneHideDigest([gameId, hide.id, imageSha256]).slice(0, 24)}`, "candidate-bytes-changed");
    const existing = await Promise.all(Array.from({ length: Math.min(row.attempts, 3) }, async (_, i) => {
      const key = `${hide.id}:${hide.pose}:render:${i + 1}`, purchase = await ledger.readRequest(worldId, key);
      if (!purchase || purchase.scope !== "image" || !["settled", "linked"].includes(purchase.state) || purchase.conflicts.length
        || !("evidence" in purchase) || !purchase.evidence || purchase.evidence.amountMicroUsd <= 0) return false;
      const retained = await new PrismaRetainedPurchaseStore(c.db).get(worldId, key);
      return !!retained?.evidence && retained.scope === "image" && retained.operationFingerprint === purchase.operationFingerprint
        && sameChargeEvidence(retained.evidence, purchase.evidence);
    }));
    requireOneHide(existing.some(Boolean), "no-settled-image-proof");
    const definition = sceneBySlug(scene.sceneSlug, scene.sceneVersion), crop = cropOf(hide);
    requireOneHide(asset.width === crop.width && asset.height === crop.height, "invalid-candidate-raster");
    const boardPng = await readShippedBoardArt(board.art, definition.art.sha256 ?? "");
    const measured = await localPatchGeometry({ hide, boardPng, patchPng: bytes, board: definition.art, contentVersion: 13 });
    choice = { mode: "saved", assetId: asset.id, imageSha256, geometrySha256: localPatchPublicationGeometryHash({
      rectJson: JSON.stringify(measured.geometry.rect), hitRectJson: JSON.stringify(measured.geometry.hitRect),
      headAnchorJson: JSON.stringify(measured.geometry.anchor),
    }), reason: selection.reason.trim() };
  } else {
    requireOneHide(row.attempts === 3, "normal-attempts-required");
    const review = await singleLowReviewAuthorization(c.db, gameId);
    requireOneHide(review?.sceneVersion === 13 && review.identitySha256 === identitySha256, "one-judgment-policy-required");
    requireOneHide(Number.isSafeInteger(selection.capMicroUsd)
      && oneHideRoom(audit, audit.committedMicroUsd, selection.capMicroUsd, SUNBURST_MIN_CAPACITY_MICRO_USD), "cap-too-low");
    const imageRequestKey = `${hide.id}:${hide.pose}:render:${row.attempts + 1}`;
    requireOneHide(!await ledger.readRequest(worldId, imageRequestKey)
      && !await new PrismaRetainedPurchaseStore(c.db).get(worldId, imageRequestKey), "repair-already-purchased");
    choice = { mode: "repair", extraCapMicroUsd: selection.capMicroUsd, imageRequestKey };
  }
  const pin = oneHideRecord.parse({
    version: "owner-one-hide/v1", gameId, jobId: job.id, operatorId, ownerId: game.ownerId,
    sceneId: scene.id, hideId: hide.id, variantId: row.id, targetId: row.targetInstanceId,
    identityAssetId: identity.id, identitySha256, authoritySha256: state.authoritySha256,
    initialRowSha256: oneHideDigest(row), siblingsSha256: oneHideSiblings(rows, row.id), attemptsBefore: row.attempts,
    baselineMicroUsd: audit.committedMicroUsd, worldCapMicroUsd: audit.capMicroUsd, createdAtMs: Date.now(), choice,
  });
  await c.db.$transaction(async tx => {
    await fenceLocalPatchImages(tx, gameId);
    const scoped = transactionContainer(c, tx);
    const fresh = await oneHideState(scoped, gameId);
    const budget = await boardWizardBudgetOf(scoped).audit(worldId);
    requireOneHide(fresh.authoritySha256 === pin.authoritySha256 && oneHideSiblings(fresh.rows, row.id) === pin.siblingsSha256
      && oneHideDigest(fresh.rows.find(r => r.id === row.id)) === pin.initialRowSha256
      && budget.committedMicroUsd === pin.baselineMicroUsd && budget.capMicroUsd === pin.worldCapMicroUsd && !budget.held,
    "state-changed");
    const queued = await tx.generationJob.updateMany({ where: { id: job.id, status: "FAILED", currentStep: ONE_HIDE_HOLD,
      attempts: job.attempts, updatedAt: job.updatedAt }, data: { ...NO_LOCAL_PATCH_STALL, nextEligibleAt: null,
      status: "QUEUED", currentStep: ONE_HIDE_STEP, lastError: pin.choice.mode, attempts: { increment: 1 } } });
    requireOneHide(queued.count === 1 && !await readOneHideRecord(tx, gameId, choice.mode), "already-queued");
    await tx.auditLog.create({ data: { id: oneHideKey(gameId, choice.mode), action: ONE_HIDE_ACTION, actorType: "ADMIN", actorId: operatorId,
      entityType: "Game", entityId: gameId, metaJson: JSON.stringify(pin) } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}

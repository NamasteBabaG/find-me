import type { Prisma } from "@prisma/client";
import { laterPaintingKey, OWNER_IMAGE_INTERRUPTION_POLICY } from "../../domain/generation/owner-image-interruption";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { WorldBudgetError, type WorldAutomaticImageRecovery, type WorldBudgetRequest, type WorldBudgetSnapshot,
  getMatchingUnknownContinuationApproval } from "../../domain/generation/world-budget";
import { paidRetryOrder } from "../../domain/spend-policy";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { fixedSourceFailureReceiptSchema } from "../../infra/generation/fixed-source-diagnostics";
import type { Container } from "../container";
import { boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { sha256Bytes } from "./fixed-sprite";
import { image26EnrollmentOf } from "./image26-enrollment";
import { verifiedEmptyImage } from "./local-patch-empty-image";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import { paidRetryProvider } from "./local-patch-spend-pause";
import { ownerArtSettings } from "./owner-art-choice";
import { LOCAL_PATCH_SUNBURST_PAINTER, localPatchPainterRelease } from "./painter-release";
import { worldCeilingMicroUsdOf } from "./world-cost-rule";

type Db = Prisma.TransactionClient;

/** The immutable facts of one lost painting, rebuilt from the original request and its retained empty answer. */
async function lostPainting(db: Db, gameId: string, request: WorldBudgetRequest | undefined) {
  const key = request && laterPaintingKey(request.requestKey);
  if (!key || request.scope !== "image" || request.state !== "unknown" || request.origin !== "reserved" ||
      request.reserveMicroUsd !== SUNBURST_IMAGE_RESERVE_MICRO_USD || request.conflicts.length ||
      request.unknownReasons.length !== 1 || "evidence" in request) return null;
  const enrollment = await image26EnrollmentOf(db, gameId);
  if (enrollment?.version !== key.sceneVersion || await localPatchPainterRelease(db, gameId) !== LOCAL_PATCH_SUNBURST_PAINTER ||
      await worldCeilingMicroUsdOf(db, gameId) !== 6_000_000) return null;
  const game = await db.game.findUnique({ where: { id: gameId }, select: { ownerId: true, paidAt: true, deletedAt: true,
    scenes: { where: { sceneSlug: key.board, sceneVersion: key.sceneVersion }, select: { id: true } } } });
  if (!game?.ownerId || !game.paidAt || game.deletedAt || game.scenes.length !== 1) return null;
  const sceneId = game.scenes[0]!.id;
  const row = await db.targetVariantAsset.findFirst({ where: { variant: "A", provider: "local-patch",
    targetInstance: { gameSceneId: sceneId, targetId: key.targetId } } });
  const retained = await new PrismaRetainedPurchaseStore(db).get(boardWizardWorldId(gameId), request.requestKey);
  if (!row || !retained || !verifiedEmptyImage(request, retained)) return null;
  const diagnostic = fixedSourceFailureReceiptSchema.parse(JSON.parse(retained.bytes.toString()).failureReceipt);
  return { ...key, row, proof: { policyId: OWNER_IMAGE_INTERRUPTION_POLICY, gameId, ownerId: game.ownerId, sceneId, variantId: row.id,
    requestKey: request.requestKey, operationFingerprint: request.operationFingerprint, unknownReasons: request.unknownReasons,
    attempt: key.attempt, diagnostic } };
}

/** Historical proof only, like `confirmedImageReservation` for a first painting: the reserve stays counted in full.
 * `other` is a picture about to be bought or reviewed: another hide's, or a later painting of this same hide. */
export async function confirmedLaterReservation(db: Db, gameId: string, snapshot: WorldBudgetSnapshot, key: string,
    other?: { hideId: string; variantId: string }): Promise<boolean> {
  if (snapshot.worldId !== boardWizardWorldId(gameId)) return false;
  const approval = getMatchingUnknownContinuationApproval(snapshot, key);
  if (approval?.version !== "world-automatic-image-recovery/v1" || approval.policyId !== OWNER_IMAGE_INTERRUPTION_POLICY ||
      approval.approvalId !== "auto-image-" + approval.authorizationSha256) return false;
  const lost = await lostPainting(db, gameId, snapshot.requests.find(r => r.requestKey === key));
  if (!lost) return false;
  if (other && (lost.hideId === other.hideId || lost.row.id === other.variantId) &&
      !(lost.hideId === other.hideId && lost.row.id === other.variantId && lost.row.attempts > lost.attempt)) return false;
  const record = await db.auditLog.findUnique({ where: { id: approval.approvalId } });
  return record?.actorType === "SYSTEM" && record.actorId === null && record.entityType === "Game" && record.entityId === gameId &&
    record.action === OWNER_IMAGE_INTERRUPTION_POLICY && record.metaJson === JSON.stringify(lost.proof) &&
    sha256Bytes(Buffer.from(record.metaJson)) === approval.authorizationSha256;
}

/** Let the world go on past one lost later painting. Buys nothing and approves nothing: the painting is closed as spent
 * without a picture, and the ordinary route asks the owner. Only while the owner can be asked (the open rule). */
export async function closeLostLaterPainting(c: Container, gameId: string, requestKey: string,
    fence: (tx: Db) => Promise<void>): Promise<string | null> {
  if (!laterPaintingKey(requestKey) || !ownerArtSettings(c)?.open) return null;
  const worldId = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(c);
  const request = await budget.readRequest(worldId, requestKey);
  const lost = await lostPainting(c.db, gameId, request ?? undefined);
  if (!lost || lost.row.status !== "PENDING" || lost.row.attempts !== lost.attempt) return null;
  // The row still points at the painting before this one. It must already be kept as a refused picture.
  const kept: unknown = JSON.parse(lost.row.rejectedAssetIdsJson ?? "[]");
  if (lost.row.assetId && !(Array.isArray(kept) && kept.includes(lost.row.assetId))) return null;
  const metaJson = JSON.stringify(lost.proof), authorizationSha256 = sha256Bytes(Buffer.from(metaJson));
  const approvalId = "auto-image-" + authorizationSha256;
  const recovery: WorldAutomaticImageRecovery = { version: "world-automatic-image-recovery/v1", worldId, approvalId, requestKey,
    scope: "image", operationFingerprint: request!.operationFingerprint, reserveMicroUsd: request!.reserveMicroUsd,
    unknownReasons: request!.unknownReasons, policyId: OWNER_IMAGE_INTERRUPTION_POLICY, authorizationSha256,
    // Set by the lost dispatch, so a turn that died between the two writes below repeats exactly the same record.
    authorizedAt: lost.row.updatedAt.toISOString() };
  try {
    await boardWizardBudgetOf(c, 1, { authorizeAutomaticImageRecovery: async captured => JSON.stringify(captured) === JSON.stringify(recovery) })
      .authorizeAutomaticImageRecovery(worldId, recovery);
  } catch (error) {
    if (error instanceof WorldBudgetError && ["invalid_snapshot", "world_held", "invalid_input"].includes(error.code)) return null;
    throw error;
  }
  const closed = await withTransactionRetry(c.db, async tx => {
    await fenceLocalPatchImages(tx, gameId); await fence(tx);
    const live = await tx.game.findUnique({ where: { id: gameId }, include: { orders: { include: { events: true } } } });
    if (!live?.ownerId || live.ownerId !== lost.proof.ownerId || live.status !== "TARGETS_GENERATING" || !live.paidAt || live.deletedAt ||
        live.configJson || live.readyAt || live.deliveredAt || !paidRetryOrder(live.orders, live.ownerId, paidRetryProvider(c))) return false;
    // The earlier painting's review never speaks for this one: only what this painting was started with is kept.
    const { ownerArtRetry, spareChoiceSha256, placementGuide } = JSON.parse(lost.row.judgeJson ?? "{}");
    const changed = await tx.targetVariantAsset.updateMany({
      where: { id: lost.row.id, status: "PENDING", attempts: lost.attempt, assetId: lost.row.assetId, judgeJson: lost.row.judgeJson },
      data: { status: "FAILED", lastError: "image-interruption: no image returned; unknown charge remains fully reserved; the owner is asked",
        judgeJson: JSON.stringify({ ownerArtRetry, spareChoiceSha256, placementGuide, hide: lost.hideId, pose: lost.pose, verdict: null, wireFault: null, renderFault: "image-interruption: no image returned; this painting is spent",
          imageInterruption: { ...lost.proof, recoveryId: approvalId, reservedMicroUsd: request!.reserveMicroUsd } }) } });
    if (changed.count !== 1) return false;
    await tx.targetInstance.update({ where: { id: lost.row.targetInstanceId }, data: { status: "FAILED" } });
    await tx.auditLog.upsert({ where: { id: approvalId }, update: {}, create: { id: approvalId, actorType: "SYSTEM",
      action: OWNER_IMAGE_INTERRUPTION_POLICY, entityType: "Game", entityId: gameId, metaJson } });
    return true;
  });
  return closed ? lost.hideId : null;
}

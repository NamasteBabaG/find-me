import type { Prisma } from "@prisma/client";
import { getMatchingUnknownContinuationApproval, type WorldBudgetSnapshot } from "../../domain/generation/world-budget";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { laterPaintingKey } from "../../domain/generation/owner-image-interruption";
import { confirmedLaterReservation } from "./owner-image-interruption";
import { KINGDOM_IMAGE_INTERRUPTION_POLICY } from "../../domain/generation/kingdom-image-interruption";
import { fixedSourceFailureReceiptSchema } from "../../infra/generation/fixed-source-diagnostics";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { sha256Bytes } from "./fixed-sprite";
import { pinnedImageRequest } from "./pinned-image-request";
import { localPatchPainterRelease, LOCAL_PATCH_SUNBURST_PAINTER } from "./painter-release";
import { worldCeilingMicroUsdOf } from "./world-cost-rule";
import { kingdomV6RecoveryOf } from "./kingdom-generation-release";
import { verifiedEmptyImage } from "./local-patch-empty-image";
import { abandonedLocalPatchImageProof } from "./local-patch-pending-image";

/** Historical proof only. No dispatch or write. Rebuild the exact recovery
 * record from the original failed request and independent evidence, even
 * after a replacement has changed the variant's pixels and attempt count. */
export async function confirmedImageReservation(db: Prisma.TransactionClient, gameId: string,
  snapshot: WorldBudgetSnapshot, key: string, other?: { hideId: string; variantId: string }): Promise<boolean> {
  if (snapshot.worldId !== gameId + ":board-wizard") return false;
  if (laterPaintingKey(key)) return confirmedLaterReservation(db, gameId, snapshot, key, other);
  const request = snapshot.requests.find(r => r.requestKey === key);
  if (request?.scope !== "image" || request.state !== "unknown" || request.origin !== "reserved" ||
      request.reserveMicroUsd !== SUNBURST_IMAGE_RESERVE_MICRO_USD || request.conflicts.length ||
      request.unknownReasons.length !== 1 || "evidence" in request) return false;
  const approval = getMatchingUnknownContinuationApproval(snapshot, key);
  if (approval?.version !== "world-automatic-image-recovery/v1" ||
      approval.approvalId !== "auto-image-" + approval.authorizationSha256) return false;
  const image = await pinnedImageRequest(db, gameId, key);
  if (image?.attempt !== 1 || await localPatchPainterRelease(db, gameId) !== LOCAL_PATCH_SUNBURST_PAINTER ||
      await worldCeilingMicroUsdOf(db, gameId) !== 6_000_000) return false;
  const policyId = await kingdomV6RecoveryOf(db, gameId) ? KINGDOM_IMAGE_INTERRUPTION_POLICY : "local-patch-image-interruption/v1";
  if (approval.policyId !== policyId) return false;
  const record = await db.auditLog.findUnique({ where: { id: approval.approvalId } });
  if (record?.actorType !== "SYSTEM" || record.actorId !== null || record.action !== policyId ||
      record.entityType !== "Game" || record.entityId !== gameId || !record.metaJson ||
      sha256Bytes(Buffer.from(record.metaJson)) !== approval.authorizationSha256) return false;
  const game = await db.game.findUnique({ where: { id: gameId }, select: {
    ownerId: true, paidAt: true, deletedAt: true, scenes: { where: {
      sceneSlug: image.board.board, sceneVersion: image.sceneVersion ?? 12 }, select: { id: true } },
  } });
  if (!game?.ownerId || !game.paidAt || game.deletedAt || game.scenes.length !== 1) return false;
  const sceneId = game.scenes[0]!.id;
  const variant = await db.targetVariantAsset.findFirst({ where: { variant: "A", provider: "local-patch",
    targetInstance: { gameSceneId: sceneId, targetId: image.hide.targetId } }, select: { id: true } });
  if (!variant || other && (image.hide.id === other.hideId || variant.id === other.variantId)) return false;
  const retained = await new PrismaRetainedPurchaseStore(db).get(snapshot.worldId, key);
  let diagnostic;
  if (retained) {
    if (!verifiedEmptyImage(request, retained)) return false;
    diagnostic = fixedSourceFailureReceiptSchema.parse(JSON.parse(retained.bytes.toString()).failureReceipt);
  } else {
    diagnostic = await abandonedLocalPatchImageProof({ db }, gameId, request, variant.id);
    if (!diagnostic) return false;
  }
  return record.metaJson === JSON.stringify({ policyId, gameId, ownerId: game.ownerId, sceneId, variantId: variant.id,
    requestKey: key, operationFingerprint: request.operationFingerprint, unknownReasons: request.unknownReasons, diagnostic });
}

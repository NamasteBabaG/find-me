import { propagateWriteConflict } from "../../infra/db/retry-write-conflict";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { sourceBodyBirthMarkerSchema } from "../../domain/generation/detectives-operational-policy";
import { missingSunburstImage } from "../../domain/generation/sunburst-painter";
import { interruptedLocalPatchImageRequest } from "../../domain/scene/local-patch-image-request";
import { verifiedRetryOrder } from "../../domain/spend-policy";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { fixedSourceFailureReceiptSchema } from "../../infra/generation/fixed-source-diagnostics";
import { RETAINED_RENDER_VERSION } from "./local-patch-render";
import { LOCAL_PATCH_SUNBURST_PAINTER, localPatchPainterRelease } from "./painter-release";
import { worldCeilingMicroUsdOf } from "./world-cost-rule";

/** Reproduce the SYSTEM proof made by recoverLocalPatchImageInterruptions.
 * A historical grant can explain an absent first painting, never replace the
 * paid RAW of a real candidate, authorize spending or transfer a verdict. */
export async function authorizedMissingPaint(db: Prisma.TransactionClient, gameId: string,
  rowId: string, requestKey: string): Promise<string | null> {
  const authored = interruptedLocalPatchImageRequest(requestKey);
  if (!authored || authored.attempt !== 1) return null;
  const worldId = gameId + ":board-wizard";
  try {
    // This store authenticates the full approval history, including immutable
    // grants on a request whose billing was later reconciled.
    const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
    const request = ledger?.snapshot.requests.find(r => r.requestKey === requestKey);
    const grants = ledger?.snapshot.unknownContinuationApprovals?.filter(a => a.requestKey === requestKey);
    const grant = grants?.[0];
    if (!request || request.origin !== "reserved" || request.scope !== "image" || request.conflicts.length
      || request.state === "pending" || grants?.length !== 1 || grant?.version !== "world-automatic-image-recovery/v1"
      || grant.policyId !== "local-patch-image-interruption/v1" || grant.worldId !== worldId
      || grant.operationFingerprint !== request.operationFingerprint || grant.reserveMicroUsd !== request.reserveMicroUsd
      || JSON.stringify(grant.unknownReasons) !== JSON.stringify(request.unknownReasons)) return null;

    const retained = await new PrismaRetainedPurchaseStore(db).get(worldId, requestKey);
    if (!retained || retained.scope !== "image" || retained.evidence !== null
      || retained.operationFingerprint !== request.operationFingerprint) return null;
    const wire = JSON.parse(retained.bytes.toString("utf8"));
    const diagnostic = fixedSourceFailureReceiptSchema.parse(wire.failureReceipt);
    if (wire.version !== RETAINED_RENDER_VERSION || diagnostic.worldId !== worldId || diagnostic.requestKey !== requestKey
      || !missingSunburstImage(diagnostic, { ...request, unknownReason: retained.unknownReason,
        rejected: wire.rejected, bytesBase64: wire.bytesBase64 })) return null;
    if (wire.sourceBodyBirth !== undefined) {
      const birth = sourceBodyBirthMarkerSchema.parse(wire.sourceBodyBirth);
      if (birth.rowId !== rowId || birth.hideId !== authored.hide.id || birth.attempt !== authored.attempt) return null;
    }
    // Settlement must be for this same provider request. It cannot turn a
    // later image, an unrelated bill or an ordinary paid picture into a gap.
    if ("evidence" in request && (request.evidence.model !== diagnostic.requestedModel
      || request.evidence.providerNamespace !== "openai:find-me-existing"
      || request.evidence.providerRequestId !== diagnostic.requestId
      || request.evidence.amountMicroUsd > request.reserveMicroUsd)) return null;

    const row = await db.targetVariantAsset.findUnique({ where: { id: rowId }, select: {
      id: true, variant: true, provider: true, attempts: true, targetInstance: { select: {
        targetId: true, gameScene: { select: { id: true, gameId: true, sceneSlug: true, sceneVersion: true,
          game: { select: { ownerId: true, paidAt: true, deletedAt: true, styleVersion: true, orders: { select: {
            userId: true, provider: true, providerPaymentId: true, paymentStatus: true, paidAt: true, refundedAt: true,
            events: { select: { kind: true, provider: true, providerEventId: true } },
          } } } },
        } },
      } },
    } });
    const scene = row?.targetInstance.gameScene, game = scene?.game;
    const provider = game?.orders[0]?.provider;
    if (!row || row.id !== rowId || row.variant !== "A" || row.provider !== "local-patch" || row.attempts <= authored.attempt
      || row.targetInstance.targetId !== authored.hide.targetId || !scene || scene.gameId !== gameId
      || scene.sceneSlug !== authored.board.board || scene.sceneVersion !== (authored.sceneVersion ?? 12)
      || !game?.ownerId || !game.paidAt || game.deletedAt || game.styleVersion !== "local-patch-world-v1"
      || (provider !== "mock" && provider !== "payplus") || !verifiedRetryOrder(game.orders, game.ownerId, provider)) return null;

    const proof = JSON.stringify({ policyId: grant.policyId, gameId, ownerId: game.ownerId,
      sceneId: scene.id, variantId: rowId, requestKey, operationFingerprint: request.operationFingerprint,
      unknownReasons: request.unknownReasons, diagnostic });
    const digest = createHash("sha256").update(proof).digest("hex");
    if (grant.authorizationSha256 !== digest || grant.approvalId !== "auto-image-" + digest) return null;
    const audit = await db.auditLog.findUnique({ where: { id: grant.approvalId } });
    if (!audit || audit.actorType !== "SYSTEM" || audit.actorId !== null || audit.entityType !== "Game"
      || audit.entityId !== gameId || audit.action !== grant.policyId || audit.metaJson !== proof
      || await localPatchPainterRelease(db, gameId) !== LOCAL_PATCH_SUNBURST_PAINTER
      || await worldCeilingMicroUsdOf(db, gameId) !== 6_000_000) return null;
    return digest;
  } catch (error) {
    propagateWriteConflict(error);
    // Missing or corrupt proof cannot relax the caller's settled-painting gate.
    return null;
  }
}

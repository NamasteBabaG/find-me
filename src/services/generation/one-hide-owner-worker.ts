import type { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { oneHideRoom } from "../../domain/generation/one-hide-owner-recovery";
import { PENDING_IMAGE_LEASE_MS } from "../../domain/generation/pending-image-lease";
import { SUNBURST_MIN_CAPACITY_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { paidOrderPermitsSpend } from "../../domain/spend-policy";
import { env } from "../../lib/env";
import { boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { sha256Bytes } from "./fixed-sprite";
import { reviewLocalPatchBoard } from "./local-patch-board-review";
import { localPatchGeometry } from "./local-patch-geometry";
import { runLocalPatchHide, readShippedBoardArt, type LocalPatchHideDeps } from "./local-patch-hide";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import { finishLocalPatchGame } from "./local-patch-player";
import { hasLocalPatchPublicationPolicy, localPatchPublicationGeometryHash } from "./local-patch-publication-policy";
import { sceneBySlug } from "../scene-catalog.service";
import { resolveLocalPatchBoardsForGame } from "./source-placement-release";
import { isOneHideOperator, oneHideSiblings, oneHideState, requireOneHide } from "./one-hide-owner-recovery";
import { ONE_HIDE_HOLD, ONE_HIDE_REVIEW_ACTION, ONE_HIDE_STEP, oneHideDigest, oneHideReviewId, readOneHideRecord } from "./one-hide-owner-record";

export const ONE_HIDE_FINAL_HOLD = "Owner-authorized one-hide recovery stopped. The world is still held.";

export async function tickOneHideOwnerRecovery(c: Container, gameId: string, hardDeadlineAt: number,
  painter: () => Promise<LocalPatchHideDeps | null>) {
  const jobId = `job_${gameId}`, job = await c.db.generationJob.findUnique({ where: { id: jobId } });
  if (!job || job.currentStep !== ONE_HIDE_STEP || !["QUEUED", "RUNNING"].includes(job.status)) return { pending: false };
  if (hardDeadlineAt - Date.now() < 45_000) return { pending: true };
  if (job.status === "RUNNING" && Date.now() - job.updatedAt.getTime() <= PENDING_IMAGE_LEASE_MS) return { pending: true };
  const mode = job.lastError;
  const claim = job.attempts + 1;
  const claimed = await c.db.generationJob.updateMany({ where: { id: job.id, status: job.status, currentStep: ONE_HIDE_STEP,
    attempts: job.attempts, updatedAt: job.updatedAt }, data: { status: "RUNNING", attempts: claim } });
  if (!claimed.count) return { pending: true };
  const where = { id: job.id, status: "RUNNING", currentStep: ONE_HIDE_STEP, attempts: claim };
  const wait = async () => {
    await c.db.generationJob.updateMany({ where, data: { status: "QUEUED" } });
    return { pending: true };
  };
  try {
    requireOneHide(mode === "saved" || mode === "repair", "invalid-queued-mode");
    const plan = await readOneHideRecord(c.db, gameId, mode);
    requireOneHide(plan && await isOneHideOperator(c, plan.operatorId), "owner-missing");
    requireOneHide(Date.now() - plan.createdAtMs < 60 * 60_000, "authorization-expired");
    const choice = plan.choice, fresh = await oneHideState(c, gameId);
    const row = fresh.rows.find(r => r.id === plan.variantId), scene = fresh.game.scenes.find(s => s.id === plan.sceneId);
    requireOneHide(row && scene && row.targetInstanceId === plan.targetId && row.targetInstance.gameSceneId === scene.id
      && fresh.authoritySha256 === plan.authoritySha256 && fresh.game.ownerId === plan.ownerId
      && oneHideSiblings(fresh.rows, row.id) === plan.siblingsSha256, "inventory-changed");
    const placements = await resolveLocalPatchBoardsForGame(c.db, gameId, scene.sceneVersion);
    const board = placements.boards.find(b => b.board === scene.sceneSlug), hide = board?.hides.find(h => h.id === plan.hideId);
    requireOneHide(board && hide && hide.targetId === row.targetInstance.targetId, "placement-changed");
    const identity = await c.db.asset.findUniqueOrThrow({ where: { id: plan.identityAssetId } });
    requireOneHide(identity.ownerId === plan.ownerId && identity.type === "IDENTITY_SHEET" && identity.visibility === "PRIVATE"
      && identity.status === "READY" && !identity.deletedAt
      && sha256Bytes(await c.storage.get(identity.storagePath)) === plan.identitySha256, "identity-changed");
    const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c);
    const fence = async (tx: Prisma.TransactionClient) => {
      await fenceLocalPatchImages(tx, gameId);
      const order = await tx.game.findUnique({ where: { id: gameId }, include: { orders: true, childProfile: true } });
      requireOneHide(order?.ownerId === plan.ownerId && order.status === "TARGETS_GENERATING" && !order.configJson && !order.readyAt
        && order.childProfile?.identityAssetId === plan.identityAssetId && !order.childProfile.deletedAt
        && (env().APP_ENV === "production" ? paidOrderPermitsSpend(order.ownerId, order.orders)
          : order.orders.some(o => o.userId === order.ownerId && o.paymentStatus === "PAID" && o.paidAt)
            && !order.orders.some(o => o.paymentStatus === "REFUNDED" || o.refundedAt)), "paid-world-changed");
      const locked = await tx.generationJob.updateMany({ where, data: { status: "RUNNING" } });
      requireOneHide(locked.count === 1, "lost-claim");
    };

    // The first dispatch (or approval) verifies all 26 old decisions against their
    // own pixels and published proof. A later turn also compares their snapshot.
    if (row.status === "FAILED" && oneHideDigest(row) === plan.initialRowSha256) {
      for (const siblingScene of fresh.game.scenes) {
        await Promise.all(fresh.rows.filter(r => r.id !== row.id && r.targetInstance.gameSceneId === siblingScene.id).map(async sibling => {
          const peer = placements.boards.find(b => b.board === siblingScene.sceneSlug)?.hides.find(h => h.targetId === sibling.targetInstance.targetId);
          const asset = sibling.assetId ? await c.db.asset.findUnique({ where: { id: sibling.assetId } }) : null;
          requireOneHide(peer && sibling.status === "GENERATED" && asset?.ownerId === plan.ownerId && asset.visibility === "GAME"
            && asset.type === "TARGET_SPRITE" && asset.status === "READY" && !asset.deletedAt && asset.providerRequestId === gameId,
          "sibling-image-unavailable");
          requireOneHide(await hasLocalPatchPublicationPolicy(c, { gameId, sceneVersion: 13, hideId: peer.id,
            variantId: sibling.id, attempts: sibling.attempts, identityAssetId: identity.id, identitySha256: plan.identitySha256,
            assetId: asset.id, imageSha256: sha256Bytes(await c.storage.get(asset.storagePath)),
            geometrySha256: localPatchPublicationGeometryHash(sibling), judgeJson: sibling.judgeJson }), "sibling-proof-invalid");
        }));
      }
    }
    let ownerSaved: { variantId: string; assetId: string; rectJson: string; hitRectJson: string; headAnchorJson: string } | undefined;
    if (choice.mode === "saved") {
      const audit = await ledger.audit(worldId);
      requireOneHide(!audit.held && audit.committedMicroUsd === plan.baselineMicroUsd && audit.capMicroUsd === plan.worldCapMicroUsd,
        "zero-cost-budget-changed");
      requireOneHide(row.status === "FAILED" && oneHideDigest(row) === plan.initialRowSha256, "failure-changed");
      const asset = await c.db.asset.findUniqueOrThrow({ where: { id: choice.assetId } });
      const bytes = await c.storage.get(asset.storagePath), definition = sceneBySlug(scene.sceneSlug, scene.sceneVersion);
      requireOneHide(asset.ownerId === plan.ownerId && asset.providerRequestId === gameId && asset.status === "READY" && !asset.deletedAt
        && sha256Bytes(bytes) === choice.imageSha256, "candidate-changed");
      const boardPng = await readShippedBoardArt(board.art, definition.art.sha256 ?? "");
      const result = await localPatchGeometry({ hide, boardPng, patchPng: bytes, board: definition.art, contentVersion: 13 });
      const geometry = {
        rectJson: JSON.stringify(result.geometry.rect), hitRectJson: JSON.stringify(result.geometry.hitRect),
        headAnchorJson: JSON.stringify(result.geometry.anchor),
      };
      requireOneHide(localPatchPublicationGeometryHash(geometry) === choice.geometrySha256, "geometry-changed");
      ownerSaved = { variantId: row.id, assetId: choice.assetId, ...geometry };
    } else {
      if (row.status === "FAILED") {
        requireOneHide(oneHideDigest(row) === plan.initialRowSha256 && !await ledger.readRequest(worldId, choice.imageRequestKey),
          "authorized-image-already-spent");
        const audit = await ledger.audit(worldId);
        requireOneHide(audit.capMicroUsd === plan.worldCapMicroUsd
          && oneHideRoom(audit, plan.baselineMicroUsd, choice.extraCapMicroUsd, SUNBURST_MIN_CAPACITY_MICRO_USD), "repair-cap-unavailable");
        if (hardDeadlineAt - Date.now() < 100_000) return wait();
        const deps = await painter();
        requireOneHide(deps, "painter-unavailable");
        const outcome = await runLocalPatchHide(c, { ...deps, fence }, {
          gameId, board, hide, finalRepair: true, ownerOneHideRepair: oneHideDigest(plan), deadlineAt: hardDeadlineAt,
        });
        requireOneHide(outcome.state === "generated", "one-image-refused");
        return wait();
      }
      requireOneHide(row.status === "GENERATED" && row.attempts === plan.attemptsBefore + 1 && row.assetId,
        "one-image-interrupted");
      const receipt = JSON.parse(row.judgeJson ?? "null");
      requireOneHide(receipt?.ownerOneHideRepair === oneHideDigest(plan), "wrong-repair-image");
      if (receipt.reviewState !== "board-review-complete") {
        const result = await reviewLocalPatchBoard(c, { gameId, sceneId: scene.id, deadlineAt: hardDeadlineAt }, {
          fence,
          beforeSingleQuestion: async (key, reserve) => {
            const data = JSON.stringify({ plan: oneHideDigest(plan), key });
            const old = await c.db.auditLog.findUnique({ where: { id: oneHideReviewId(gameId) } });
            requireOneHide(!old || old.metaJson === data, "second-judgment-forbidden");
            if (old) return;
            const audit = await ledger.audit(worldId);
            requireOneHide(audit.capMicroUsd === plan.worldCapMicroUsd
              && oneHideRoom(audit, plan.baselineMicroUsd, choice.extraCapMicroUsd, reserve), "judgment-cap-unavailable");
            await c.db.$transaction(async tx => {
              await fence(tx);
              const saved = await tx.auditLog.upsert({ where: { id: oneHideReviewId(gameId) }, update: {},
                create: { id: oneHideReviewId(gameId), action: ONE_HIDE_REVIEW_ACTION, entityType: "Game",
                  entityId: gameId, actorType: "SYSTEM", metaJson: data } });
              requireOneHide(saved.metaJson === data, "second-judgment-forbidden");
            });
          },
        }, { onlyHideId: plan.hideId });
        requireOneHide(result.state === "done" || result.state === "pending", "one-judgment-refused");
        // Incremental board review may say pending even when this selected hide
        // is now accepted. Use its stored proof on the next turn.
        return wait();
      }
      requireOneHide(receipt.qualityDisposition?.state === "acceptable", "one-judgment-failed");
      const audit = await ledger.audit(worldId);
      requireOneHide(audit.capMicroUsd === plan.worldCapMicroUsd
        && oneHideRoom(audit, plan.baselineMicroUsd, choice.extraCapMicroUsd, 0), "settlement-unresolved");
    }
    await finishLocalPatchGame(c, gameId, async tx => {
      await fence(tx);
      const liveRows = await tx.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } },
        orderBy: { id: "asc" }, include: { targetInstance: { select: { gameSceneId: true, targetId: true } } } });
      requireOneHide(liveRows.length === 27 && oneHideSiblings(liveRows, row.id) === plan.siblingsSha256
        && oneHideDigest(liveRows.find(item => item.id === row.id)) === oneHideDigest(row), "publication-inventory-changed");
      if (ownerSaved) {
        const asset = await tx.asset.findUniqueOrThrow({ where: { id: ownerSaved.assetId } });
        const blob = await tx.fileBlob.findUnique({ where: { key: asset.storagePath } });
        requireOneHide(choice.mode === "saved" && asset.ownerId === plan.ownerId && asset.status === "READY" && !asset.deletedAt
          && blob && sha256Bytes(blob.data) === choice.imageSha256, "publication-pixels-changed");
        const { variantId: _variantId, ...appearance } = ownerSaved;
        await tx.targetVariantAsset.update({ where: { id: row.id }, data: { ...appearance, status: "APPROVED", lastError: null } });
        await tx.targetInstance.update({ where: { id: row.targetInstanceId }, data: {
          status: "APPROVED", spriteAssetId: appearance.assetId, spriteKind: "image",
        } });
      }
    }, { ownerSaved });
    return { pending: false };
  } catch (error) {
    console.warn("[owner-one-hide] parked", { code: error instanceof Error && /^ONE_HIDE: [a-z-]+$/.test(error.message) ? error.message : "recovery-held" });
    await c.db.generationJob.updateMany({ where, data: { status: "FAILED", currentStep: ONE_HIDE_HOLD, lastError: ONE_HIDE_FINAL_HOLD } });
    return { pending: false, attention: ONE_HIDE_FINAL_HOLD };
  }
}

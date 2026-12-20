import { retryDatabaseWrite, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { DbStorage } from "../../infra/storage/db";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { ONE_HIDE_NEW_PAID_REPAIRS, oneHideRoom, ownerRepairAttemptAllowed } from "../../domain/generation/one-hide-owner-recovery";
import { PENDING_IMAGE_LEASE_MS } from "../../domain/generation/pending-image-lease";
import { SUNBURST_MIN_CAPACITY_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { paidOrderPermitsSpend } from "../../domain/spend-policy";
import { env } from "../../lib/env";
import { boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { backgroundRoundOfKey } from "./continuity-background";
import { sha256Bytes } from "./fixed-sprite";
import { reviewLocalPatchBoard } from "./local-patch-board-review";
import { localPatchGeometry } from "./local-patch-geometry";
import { runLocalPatchHide, readShippedBoardArt, type LocalPatchHideDeps } from "./local-patch-hide";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import { finishLocalPatchGame, type OwnerSavedAppearance } from "./local-patch-player";
import { hasLocalPatchPublicationPolicy, localPatchPublicationGeometryHash } from "./local-patch-publication-policy";
import { sceneBySlug } from "../scene-catalog.service";
import { resolveLocalPatchBoardsForGame, sourceBodyBirthForHide } from "./source-placement-release";
import { isOneHideOperator, oneHideCandidateIds, oneHideSiblings, oneHideState, requireOneHide } from "./one-hide-owner-recovery";
import { ONE_HIDE_HOLD, ONE_HIDE_REVIEW_ACTION, ONE_HIDE_STEP, OWNER_HIDE_SET, oneHideDigest, oneHideReviewId,
  ownerRepairCheckpoint, ownerRepairCost, readOneHideRecord, readOwnerHideSet, readOwnerReviewKey } from "./one-hide-owner-record";

export const ONE_HIDE_FINAL_HOLD = "Owner-authorized one-hide recovery stopped. The world is still held.";

export async function tickOneHideOwnerRecovery(c: Container, gameId: string, hardDeadlineAt: number,
  painter: () => Promise<LocalPatchHideDeps | null>) {
  const jobId = `job_${gameId}`, job = await c.db.generationJob.findUnique({ where: { id: jobId } });
  if (!job || job.currentStep !== ONE_HIDE_STEP || !["QUEUED", "RUNNING"].includes(job.status)) return { pending: false };
  if (hardDeadlineAt - Date.now() < 45_000) return { pending: true };
  if (job.status === "RUNNING" && Date.now() - job.updatedAt.getTime() <= PENDING_IMAGE_LEASE_MS) return { pending: true };
  const mode = job.lastError;
  const claim = job.attempts + 1;
  const claimed = await retryDatabaseWrite(() => c.db.generationJob.updateMany({ where: { id: job.id, status: job.status, currentStep: ONE_HIDE_STEP,
    attempts: job.attempts, updatedAt: job.updatedAt }, data: { status: "RUNNING", attempts: claim } }));
  if (!claimed.count) return { pending: true };
  const where = { id: job.id, status: "RUNNING", currentStep: ONE_HIDE_STEP, attempts: claim };
  const wait = async () => {
    await retryDatabaseWrite(() => c.db.generationJob.updateMany({ where, data: { status: "QUEUED" } }));
    return { pending: true };
  };
  try {
    requireOneHide(mode === "saved" || mode === "repair" || mode === OWNER_HIDE_SET, "invalid-queued-mode");
    const legacy = mode === OWNER_HIDE_SET ? null : await readOneHideRecord(c.db, gameId, mode);
    const plans = mode === OWNER_HIDE_SET ? await readOwnerHideSet(c.db, gameId) : legacy && [legacy];
    requireOneHide(plans?.length, "owner-plan-missing");
    const authority = plans[0]!;
    const ownerBudgetAuthorizationSha256 = "budgetAuthorization" in authority
      ? authority.budgetAuthorization?.authorizationSha256 : undefined;
    requireOneHide(authority.jobId === job.id && await isOneHideOperator(c, authority.operatorId), "owner-missing");
    requireOneHide(Date.now() - authority.createdAtMs < 60 * 60_000, "authorization-expired");

    const fresh = await oneHideState(c, gameId), selectedIds = new Set(plans.map(plan => plan.variantId));
    requireOneHide(fresh.authoritySha256 === authority.authoritySha256 && fresh.game.ownerId === authority.ownerId
      && oneHideSiblings(fresh.rows, selectedIds) === authority.siblingsSha256, "inventory-changed");
    const placements = await resolveLocalPatchBoardsForGame(c.db, gameId, 13);
    const selected = plans.map(plan => {
      const row = fresh.rows.find(r => r.id === plan.variantId), scene = fresh.game.scenes.find(s => s.id === plan.sceneId);
      requireOneHide(row && scene && row.targetInstanceId === plan.targetId && row.targetInstance.gameSceneId === scene.id, "inventory-changed");
      const board = placements.boards.find(b => b.board === scene.sceneSlug), hide = board?.hides.find(h => h.id === plan.hideId);
      requireOneHide(board && hide && hide.targetId === row.targetInstance.targetId, "placement-changed");
      const unchanged = row.status === "FAILED" && oneHideDigest(row) === plan.initialRowSha256;
      if (unchanged && plan.version === OWNER_HIDE_SET && plan.candidateAssetIds) requireOneHide(
        oneHideDigest(oneHideCandidateIds(row)) === oneHideDigest(plan.candidateAssetIds), "candidate-inventory-changed");
      const painting = ownerRepairCheckpoint(plan, row);
      const receipt = unchanged ? null : JSON.parse(row.judgeJson ?? "null");
      if (plan.choice.mode === "repair") requireOneHide(
        plan.choice.imageRequestKey === `${hide.id}:${hide.pose}:render:${plan.attemptsBefore + 1}`
        && ownerRepairAttemptAllowed(plan.attemptsBefore + 1, !!sourceBodyBirthForHide(placements, hide.id)), "repair-not-eligible");
      requireOneHide(unchanged || painting || plan.choice.mode === "repair" && row.status === "GENERATED" && row.attempts === plan.attemptsBefore + 1
        && row.assetId && receipt?.ownerOneHideRepair === oneHideDigest(plan), "authorized-image-changed");
      return { plan, row, scene, board, hide, unchanged, painting, receipt };
    });
    const identity = await c.db.asset.findUniqueOrThrow({ where: { id: authority.identityAssetId } });
    requireOneHide(identity.ownerId === authority.ownerId && identity.type === "IDENTITY_SHEET" && identity.visibility === "PRIVATE"
      && identity.status === "READY" && !identity.deletedAt
      && sha256Bytes(await c.storage.get(identity.storagePath)) === authority.identitySha256, "identity-changed");

    const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c, 1, {}, ownerBudgetAuthorizationSha256);
    const fence = async (tx: Prisma.TransactionClient) => {
      await fenceLocalPatchImages(tx, gameId);
      const order = await tx.game.findUnique({ where: { id: gameId }, include: { orders: true, childProfile: true } });
      requireOneHide(order?.ownerId === authority.ownerId && order.status === "TARGETS_GENERATING" && !order.configJson && !order.readyAt
        && !order.deliveredAt && order.childProfile?.identityAssetId === authority.identityAssetId && !order.childProfile.deletedAt
        && (env().APP_ENV === "production" ? paidOrderPermitsSpend(order.ownerId, order.orders)
          : order.orders.some(o => o.userId === order.ownerId && o.paymentStatus === "PAID" && o.paidAt)
            && !order.orders.some(o => o.paymentStatus === "REFUNDED" || o.refundedAt)), "paid-world-changed");
      const locked = await tx.generationJob.updateMany({ where, data: { status: "RUNNING" } });
      requireOneHide(locked.count === 1, "lost-claim");
    };

    // Verify all unchanged appearances before the first paid dispatch or approval.
    // Exact row snapshots are checked on every turn and again during publication.
    if (selected.every(item => item.unchanged)) {
      for (const siblingScene of fresh.game.scenes) {
        await Promise.all(fresh.rows.filter(r => !selectedIds.has(r.id) && r.targetInstance.gameSceneId === siblingScene.id).map(async sibling => {
          const peer = placements.boards.find(b => b.board === siblingScene.sceneSlug)?.hides.find(h => h.targetId === sibling.targetInstance.targetId);
          const asset = sibling.assetId ? await c.db.asset.findUnique({ where: { id: sibling.assetId } }) : null;
          requireOneHide(peer && sibling.status === "GENERATED" && asset?.ownerId === authority.ownerId && asset.visibility === "GAME"
            && asset.type === "TARGET_SPRITE" && asset.status === "READY" && !asset.deletedAt && asset.providerRequestId === gameId,
          "sibling-image-unavailable");
          requireOneHide(await hasLocalPatchPublicationPolicy(c, { gameId, sceneVersion: 13, hideId: peer.id,
            variantId: sibling.id, attempts: sibling.attempts, identityAssetId: identity.id, identitySha256: authority.identitySha256,
            assetId: asset.id, imageSha256: sha256Bytes(await c.storage.get(asset.storagePath)),
            geometrySha256: localPatchPublicationGeometryHash(sibling), judgeJson: sibling.judgeJson }), "sibling-proof-invalid");
        }));
      }
    }

    const ownerSaved: OwnerSavedAppearance[] = [];
    for (const { plan, row, scene, board, hide } of selected) {
      if (plan.choice.mode !== "saved") continue;
      const { choice } = plan;
      const asset = await c.db.asset.findUniqueOrThrow({ where: { id: choice.assetId } });
      const bytes = await c.storage.get(asset.storagePath), definition = sceneBySlug(scene.sceneSlug, scene.sceneVersion);
      requireOneHide(asset.ownerId === authority.ownerId && asset.provider === "local-patch" && asset.providerRequestId === gameId
        && asset.visibility === "GAME" && asset.type === "TARGET_SPRITE" && asset.status === "READY" && !asset.deletedAt
        && sha256Bytes(bytes) === choice.imageSha256, "candidate-changed");
      const boardPng = await readShippedBoardArt(board.art, definition.art.sha256 ?? "");
      const result = await localPatchGeometry({ hide, boardPng, patchPng: bytes, board: definition.art, contentVersion: 13 });
      const geometry = {
        rectJson: JSON.stringify(result.geometry.rect), hitRectJson: JSON.stringify(result.geometry.hitRect),
        headAnchorJson: JSON.stringify(result.geometry.anchor),
      };
      requireOneHide(localPatchPublicationGeometryHash(geometry) === choice.geometrySha256, "geometry-changed");
      ownerSaved.push({ variantId: row.id, assetId: choice.assetId, ...geometry });
    }

    const repair = selected.filter(item => item.plan.choice.mode === "repair");
    const retained = new PrismaRetainedPurchaseStore(c.db);
    const resumableKeys = new Set<string>();
    let expectedCommitted = authority.baselineMicroUsd;
    for (const { plan, unchanged, painting, receipt } of repair) {
      if (plan.choice.mode !== "repair") continue;
      const image = await ledger.readRequest(worldId, plan.choice.imageRequestKey);
      const reviewKey = await readOwnerReviewKey(c.db, plan);
      const review = reviewKey ? await ledger.readRequest(worldId, reviewKey) : null;
      const cost = ownerRepairCost(image) + ownerRepairCost(review);
      requireOneHide(cost <= plan.choice.extraCapMicroUsd, "repair-cap-unavailable");
      requireOneHide(unchanged || painting ? !reviewKey && (!image || painting && image.scope === "image")
        : (image?.state === "settled" || image?.state === "linked")
        && (receipt?.reviewState !== "board-review-complete"
          || receipt.qualityDisposition?.state === "acceptable" && (review?.state === "settled" || review?.state === "linked")),
        "repair-settlement-unresolved");
      if (painting && image) {
        const saved = await retained.get(worldId, plan.choice.imageRequestKey);
        if (!saved && image.state === "pending") {
          // Keep the claim until its lease expires so a delayed provider answer
          // can land. A reservation without a receipt never authorizes dispatch.
          return { pending: true };
        }
        requireOneHide(saved && saved.scope === image.scope && saved.operationFingerprint === image.operationFingerprint,
          "repair-settlement-unresolved");
        resumableKeys.add(plan.choice.imageRequestKey);
      }
      expectedCommitted += cost;
    }
    const audit = await ledger.audit(worldId);
    const mayReplayUnknown = audit.unknownRequestKeys.some(key => resumableKeys.has(key))
      && audit.conflictRequestKeys.length === 0 && audit.overrunRequestKeys.length === 0 && audit.overCapMicroUsd === 0;
    requireOneHide((!audit.held || mayReplayUnknown) && audit.committedMicroUsd === expectedCommitted && audit.capMicroUsd === authority.worldCapMicroUsd,
      "recovery-budget-changed");

    // Only one named operation is run per turn. Ready repairs are left unchanged
    // while the next hide is handled, and saved approvals wait for publication.
    for (const { plan, board, scene, hide, unchanged, painting, receipt } of repair) {
      if (plan.choice.mode !== "repair") continue;
      const { choice } = plan;
      if (unchanged || painting) {
        requireOneHide(ONE_HIDE_NEW_PAID_REPAIRS || resumableKeys.has(choice.imageRequestKey), "new-paid-repairs-disabled");
        if (!resumableKeys.has(choice.imageRequestKey)) requireOneHide(!audit.pendingRequestKeys.length
          && oneHideRoom(audit, audit.committedMicroUsd, choice.extraCapMicroUsd, SUNBURST_MIN_CAPACITY_MICRO_USD), "repair-cap-unavailable");
        if (hardDeadlineAt - Date.now() < 100_000) return wait();
        const deps = await painter();
        requireOneHide(deps, "painter-unavailable");
        const { prepareBoundedRender, ...replayDeps } = deps;
        const outcome = await runLocalPatchHide(c, {
          ...replayDeps, fence, ...(ONE_HIDE_NEW_PAID_REPAIRS && prepareBoundedRender ? { prepareBoundedRender } : {}),
        }, {
          gameId, board, hide, finalRepair: true, ownerOneHideRepair: oneHideDigest(plan), ownerBudgetAuthorizationSha256,
          deadlineAt: hardDeadlineAt,
        });
        if (outcome.state === "stopped" && outcome.waitingForPurchase) return wait();
        requireOneHide(outcome.state === "generated", "one-image-refused");
        return wait();
      }
      if (receipt.reviewState === "board-review-complete") continue;
      requireOneHide(ONE_HIDE_NEW_PAID_REPAIRS, "new-paid-repairs-disabled");
      const reviewId = oneHideReviewId(gameId, plan.version === OWNER_HIDE_SET ? plan.variantId : undefined);
      const result = await reviewLocalPatchBoard(c, { gameId, sceneId: scene.id, deadlineAt: hardDeadlineAt }, {
        fence, ownerBudgetAuthorizationSha256,
        beforeSingleQuestion: async (key, reserve) => {
          const recorded = await readOwnerReviewKey(c.db, plan);
          requireOneHide(!recorded || recorded === key, "second-judgment-forbidden");
          if (recorded) return;
          const budget = await ledger.audit(worldId);
          const imageCost = ownerRepairCost(await ledger.readRequest(worldId, choice.imageRequestKey));
          requireOneHide(!budget.pendingRequestKeys.length && budget.capMicroUsd === authority.worldCapMicroUsd
            && oneHideRoom(budget, budget.committedMicroUsd - imageCost, choice.extraCapMicroUsd, reserve), "judgment-cap-unavailable");
          await withTransactionRetry(c.db, async tx => {
            await fence(tx);
            const oldKey = await readOwnerReviewKey(tx, plan);
            requireOneHide(!oldKey || oldKey === key, "second-judgment-forbidden");
            if (!oldKey && ownerBudgetAuthorizationSha256) {
              const scoped = { ...c, db: tx as Container["db"] };
              requireOneHide(!await boardWizardBudgetOf(scoped).readRequest(worldId, key)
                && !await new PrismaRetainedPurchaseStore(tx).get(worldId, key)
                && !await backgroundRoundOfKey(tx, gameId, worldId, key), "judgment-already-requested");
            }
            if (!oldKey) await tx.auditLog.create({ data: {
              id: reviewId, action: ONE_HIDE_REVIEW_ACTION, entityType: "Game", entityId: gameId, actorType: "SYSTEM",
              metaJson: JSON.stringify({ plan: oneHideDigest(plan), key }),
            } });
          });
        },
      }, { onlyHideId: plan.hideId });
      requireOneHide(result.state === "done" || result.state === "pending", "one-judgment-refused");
      return wait();
    }

    requireOneHide(!audit.pendingRequestKeys.length, "settlement-unresolved");
    await finishLocalPatchGame(c, gameId, async tx => {
      await fence(tx);
      const scoped = { ...c, db: tx as Container["db"], storage: new DbStorage(tx) };
      const live = await oneHideState(scoped, gameId);
      const budget = await boardWizardBudgetOf(scoped, 1, {}, ownerBudgetAuthorizationSha256).audit(worldId);
      requireOneHide(live.authoritySha256 === authority.authoritySha256 && oneHideDigest(live.rows) === oneHideDigest(fresh.rows),
        "publication-inventory-changed");
      const livePlacements = await resolveLocalPatchBoardsForGame(tx, gameId, 13);
      requireOneHide(repair.every(({ plan }) => ownerRepairAttemptAllowed(plan.attemptsBefore + 1,
        !!sourceBodyBirthForHide(livePlacements, plan.hideId))), "repair-not-eligible");
      requireOneHide(!budget.held && !budget.pendingRequestKeys.length && budget.capMicroUsd === authority.worldCapMicroUsd
        && budget.committedMicroUsd === expectedCommitted, "publication-budget-changed");
      for (const approved of ownerSaved) {
        const selectedHide = selected.find(item => item.row.id === approved.variantId)!;
        const { choice } = selectedHide.plan;
        const asset = await tx.asset.findUniqueOrThrow({ where: { id: approved.assetId } });
        const blob = await tx.fileBlob.findUnique({ where: { key: asset.storagePath } });
        requireOneHide(choice.mode === "saved" && asset.ownerId === authority.ownerId && asset.status === "READY" && !asset.deletedAt
          && asset.provider === "local-patch" && asset.providerRequestId === gameId && asset.visibility === "GAME" && asset.type === "TARGET_SPRITE"
          && blob && sha256Bytes(blob.data) === choice.imageSha256, "publication-pixels-changed");
        const { variantId, ...appearance } = approved;
        const { plan, row } = selectedHide;
        // Old queued approvals have no immutable candidate inventory. Keep
        // their displaced picture on its original row before moving the pointer.
        const displaced = (plan.version !== OWNER_HIDE_SET || !plan.candidateAssetIds) && row.assetId && row.assetId !== approved.assetId;
        await tx.targetVariantAsset.update({ where: { id: variantId }, data: { ...appearance, status: "APPROVED", lastError: null,
          ...(displaced ? { rejectedAssetIdsJson: JSON.stringify(oneHideCandidateIds(row)) } : {}) } });
        await tx.targetInstance.update({ where: { id: selectedHide.row.targetInstanceId }, data: {
          status: "APPROVED", spriteAssetId: appearance.assetId, spriteKind: "image",
        } });
      }
    }, { ownerSaved, ownerBudgetAuthorizationSha256 });
    return { pending: false };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2024", "P2028", "P2034"].includes(error.code)) {
      // The commit may already have kept the answer. Let the claim expire and
      // recover the checkpoint instead of permanently parking its purchase.
      return { pending: true };
    }
    console.warn("[owner-one-hide] parked", { code: error instanceof Error && /^ONE_HIDE: [a-z-]+$/.test(error.message) ? error.message : "recovery-held" });
    await retryDatabaseWrite(() => c.db.generationJob.updateMany({ where, data: { status: "FAILED", currentStep: ONE_HIDE_HOLD, lastError: ONE_HIDE_FINAL_HOLD } }));
    return { pending: false, attention: ONE_HIDE_FINAL_HOLD };
  }
}

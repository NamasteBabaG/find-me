import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { abandonedLocalPatchImageProof } from "./local-patch-pending-image";
import { detectiveAutomaticRecoveryQualified } from "./detective-automatic-recovery";
import { hasLocalPatchCapability } from "../../domain/scene/local-patch-family";
import type { Container } from "../container";
import { fixedSourceFailureReceiptSchema } from "../../infra/generation/fixed-source-diagnostics";
import { boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { LocalPatchRetainedPurchaseStore, fenceLocalPatchImages } from "./local-patch-lifecycle";
import { RETAINED_RENDER_VERSION } from "./local-patch-render";
import { sha256Bytes } from "./fixed-sprite";
import { WorldBudgetError, type WorldAutomaticImageRecovery, type WorldBudget, type WorldUnknownContinuationApproval, type WorldAutomaticReviewRecoveryV4, type WorldAutomaticReviewRecoveryV5 } from "./world-budget";
import type { Prisma } from "@prisma/client";
import { pinnedImageRequest } from "./pinned-image-request";
import { KINGDOM_IMAGE_INTERRUPTION_MAX_ATTEMPT, KINGDOM_IMAGE_INTERRUPTION_POLICY, kingdomImageInterruptionBackoffMs } from "../../domain/generation/kingdom-image-interruption";
import { laterPaintingKey } from "../../domain/generation/owner-image-interruption";
import { closeLostLaterPainting } from "./owner-image-interruption";
import { kingdomV6RecoveryOf } from "./kingdom-generation-release";
import { verifiedEmptyImage } from "./local-patch-empty-image";
import { paidRetryOrder } from "../../domain/spend-policy";
import { paidRetryProvider } from "./local-patch-spend-pause";
import { LOCAL_PATCH_SUNBURST_PAINTER, localPatchPainterRelease } from "./painter-release";
import { worldCeilingMicroUsdOf } from "./world-cost-rule";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from "../../domain/generation/sunburst-painter";

export const IMAGE_INTERRUPTION_POLICY = "local-patch-image-interruption/v1" as const;
const hash = (value: unknown) => sha256Bytes(Buffer.from(JSON.stringify(value)));

/** Delivery may use a fully verified replacement while the missing attempt's
 * reserve remains open. A live request, ordinary operator grant, billing
 * conflict or an unapproved unknown never crosses this publication boundary.
 * A separate verified source-revision callback may admit only its exact consumed-reference grants, never an ordinary operator release. */
export async function localPatchBudgetReadyForPublication(budget: Pick<WorldBudget, "audit" | "readContinuationApproval">,
  worldId: string, contentVersion: number | undefined,
  /** Only a world enrolled in the subject upgrade may also carry v2 review continuations, and only a world pinned to
   * local-patch-lean-review-recovery/v1 v3 ones. */
  options: { singleLowContinuation?: (approval: WorldAutomaticReviewRecoveryV5) => Promise<boolean>; reviewRecoveryV2?: boolean; reviewRecoveryV3?: boolean; capacityContinuation?: (approval: WorldAutomaticReviewRecoveryV4) => Promise<boolean>; sourceReferenceContinuation?: (approval: WorldUnknownContinuationApproval) => Promise<boolean>; journeyProviderRetryContinuation?: (approval: WorldUnknownContinuationApproval) => Promise<boolean> } = {}): Promise<boolean> {
  const audit = await budget.audit(worldId);
  if (audit.held || audit.pendingRequestKeys.length) return false;
  if (audit.reservedMicroUsd === 0) return true;
  if (!hasLocalPatchCapability(contentVersion, "integratedQuality") || !audit.unknownRequestKeys.length
    || contentVersion === 13 && !options.reviewRecoveryV3) return false;
  for (const key of audit.unknownRequestKeys) {
    const approval = await budget.readContinuationApproval(worldId, key), version = approval?.version;
    // Both collection families now use the same independently authenticated
    // single-document LOW/MEDIUM transport recovery. Its full reserve remains
    // held; the callback still binds the original grant, image and SYSTEM proof.
    if ((contentVersion === 12 || contentVersion === 13) && approval?.version === "world-automatic-review-recovery/v5" && options.singleLowContinuation && await options.singleLowContinuation(approval)) continue;
    if (contentVersion === 12 && approval?.version === "world-unknown-continuation/v1" && options.sourceReferenceContinuation && await options.sourceReferenceContinuation(approval)) continue;
    if (contentVersion === 13 && approval?.version === "world-unknown-continuation/v1" && options.journeyProviderRetryContinuation && await options.journeyProviderRetryContinuation(approval)) continue;
    if (contentVersion === 12 && approval?.version === "world-automatic-review-recovery/v4" && options.capacityContinuation && await options.capacityContinuation(approval)) continue;
    if (version !== "world-automatic-image-recovery/v1" && version !== "world-automatic-review-recovery/v1"
      && !(options.reviewRecoveryV2 && version === "world-automatic-review-recovery/v2")
      && !(options.reviewRecoveryV3 && version === "world-automatic-review-recovery/v3")) return false;
  }
  return true;
}

/** One replacement for an interrupted first image, at most two different hides
 * per world. The missing charge stays UNKNOWN and fully reserved forever until
 * authentic evidence arrives. No retry of its key, budget increase or approval
 * of its pixels. Billing conflicts and available unpriced pictures stay held.
 * kingdom-generation/v6 (kingdom-image-interruption/v1): an interrupted first
 * attempt on ANY hide, while the ledger has room, each after its backoff;
 * a replacement still waiting reports its time through `onWait`. */
export async function recoverLocalPatchImageInterruptions(c: Container, gameId: string,
  fence?: (tx: Prisma.TransactionClient) => Promise<void>, options: {
    onWait?: (retryAt: number, hideId: string) => void;
    onRecovered?: (hideId: string) => void;
    /** A lost later painting was closed without a replacement (owner-image-interruption/v1). */
    onClosed?: (hideId: string) => void;
  } = {}): Promise<number> {
  const game = await c.db.game.findUnique({ where: { id: gameId }, include: { scenes: true, orders: true } });
  if (!game || game.styleVersion !== "local-patch-world-v1" || game.status !== "TARGETS_GENERATING" || game.deletedAt
    || game.configJson || !game.ownerId || game.scenes.length !== 9 || new Set(game.scenes.map(s => s.sceneVersion)).size !== 1 || game.scenes.some(s => !hasLocalPatchCapability(s.sceneVersion, "integratedQuality"))
    || !game.orders.some(o => o.userId === game.ownerId && o.paymentStatus === "PAID" && o.paidAt && !o.refundedAt)
    || game.orders.some(o => o.refundedAt || o.paymentStatus === "REFUNDED")) return 0;
  if (game.scenes[0]!.sceneVersion === 13 && !await detectiveAutomaticRecoveryQualified(c.db, gameId)) return 0;
  const worldId = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(c), audit = await budget.audit(worldId);
  if (audit.overCapMicroUsd || audit.conflictRequestKeys.length || audit.overrunRequestKeys.length) return 0;
  const store = new LocalPatchRetainedPurchaseStore(c, gameId, budget);
  const kingdom = await kingdomV6RecoveryOf(c.db, gameId);
  const policyId = kingdom ? KINGDOM_IMAGE_INTERRUPTION_POLICY : IMAGE_INTERRUPTION_POLICY;
  // A v6 world records only Kingdom-policy image recoveries, so every one it holds counts toward the backoff.
  let admitted = kingdom ? (await budget.countContinuationApprovals(worldId))["world-automatic-image-recovery/v1"] ?? 0 : 0;
  let recovered = 0, reconciled = 0;
  for (const requestKey of audit.unknownRequestKeys) {
    if (fence && laterPaintingKey(requestKey)) {
      // owner-image-interruption/v1: a lost later painting is never bought again. Its owner decides.
      const hideId = await closeLostLaterPainting(c, gameId, requestKey, fence);
      if (hideId) { recovered++; options.onRecovered?.(hideId); options.onClosed?.(hideId); }
      continue;
    }
    const authored = await pinnedImageRequest(c.db, gameId, requestKey);
    if (!authored || (kingdom ? authored.attempt < 1 || authored.attempt > KINGDOM_IMAGE_INTERRUPTION_MAX_ATTEMPT : authored.attempt !== 1)) continue;
    const scene = game.scenes.find(s => s.sceneSlug === authored.board.board);
    const hide = authored.hide;
    if (!scene || !hide || scene.sceneVersion !== (authored.sceneVersion ?? 12)) continue;
    const row = await c.db.targetVariantAsset.findFirst({ where: { variant: "A", targetInstance: { gameSceneId: scene.id, targetId: hide.targetId } } });
    if (!row || row.attempts !== authored.attempt || row.assetId || row.provider !== "local-patch") continue;
    const priorReceipt = JSON.parse(row.judgeJson ?? "{}");
    const unfinishedTransition = row.status === "FAILED" && row.lastError?.startsWith("image-interruption:")
      && priorReceipt.imageInterruption?.requestKey === requestKey && !priorReceipt.renderFault;
    if (row.status !== "PENDING" && !unfinishedTransition) continue;
    const request = await budget.readRequest(worldId, requestKey), retained = await store.get(worldId, requestKey);
    if (!request || request.state !== "unknown" || request.origin !== "reserved" || request.scope !== "image" || request.conflicts.length) continue;
    let diagnostic: unknown = null;
    const currentSunburst = audit.capMicroUsd === 6_000_000 && request.reserveMicroUsd === SUNBURST_IMAGE_RESERVE_MICRO_USD;
    let observedHold: { lastError: string | null; updatedAt: Date; attempts: number } | undefined;
    if (retained) {
      if (retained.operationFingerprint !== request.operationFingerprint) continue;
      if (retained.evidence) {
        // The answer can arrive after lease closure but before business adoption.
        // Reconcile that original bill; it authorizes no image or new opinion.
        if (await abandonedLocalPatchImageProof(c, gameId, request, row.id)) {
          await budget.settle(worldId, requestKey, retained.evidence); reconciled++;
        }
        continue;
      }
      let envelope: { version?: string; bytesBase64?: unknown; failureReceipt?: unknown };
      try { envelope = JSON.parse(retained.bytes.toString()); } catch { continue; }
      if (envelope.version !== RETAINED_RENDER_VERSION || envelope.bytesBase64 !== null) continue;
      const parsed = fixedSourceFailureReceiptSchema.safeParse(envelope.failureReceipt);
      if (!parsed.success || parsed.data.worldId !== worldId || parsed.data.requestKey !== requestKey || parsed.data.billing !== "unknown") continue;
      const d = parsed.data;
      // A retained picture or a parsed but incomplete answer cannot use this path.
      if (d.imageContentPresent || d.usage.present || d.usage.valid || d.usage.inconsistentTotals
        || d.returnedModel === "unexpected" || d.returnedModel === "invalid"
        || d.providerErrorCode && !["server_error", "rate_limit_exceeded"].includes(d.providerErrorCode)
        || d.providerErrorType && !["server_error", "api_error", "rate_limit_error"].includes(d.providerErrorType)
        || d.responseRead && (["html", "event-stream", "body-used", "too-large"].includes(d.responseRead.fault)
          || !["json", "absent"].includes(d.responseRead.type))) continue;
      // In a current six-dollar world a 429/5xx requires the same proof as
      // an empty 200. A quota denial, billing conflict or changed pin cannot
      // be reinterpreted as permission to start a second purchase.
      if (d.httpStatus === 200 || currentSunburst || audit.capMicroUsd === 6_000_000 && d.requestedModel === "gpt-image-2.6-sunburst") {
        if (!currentSunburst || !verifiedEmptyImage(request, retained)) continue;
        if (!fence) {
          const job = await c.db.generationJob.findFirst({ where: { id: "job_" + gameId, status: "FAILED", currentStep: "local-patch:needs-release" },
            select: { lastError: true, updatedAt: true, attempts: true } });
          if (!job || (await import("./local-patch-parked-wake")).parkedImageRequest(job.lastError) !== requestKey) continue;
          observedHold = job;
        }
      } else if (!(d.reason === "transport" && (d.transport === "timeout" || d.transport === "network-or-runtime")
        || d.httpStatus !== null && [408, 429, 500, 502, 503, 504].includes(d.httpStatus))) continue;
      diagnostic = d;
    } else {
      // Legacy adapter discarded the typed transport receipt. Only its exact
      // missing-result marker qualifies, not arbitrary unknown billing evidence.
      const legacy = `${requestKey} failed after dispatch: LOCAL_PATCH_PAINTER: ${requestKey} was dispatched and no usable image came back (cost_unknown: Request billing is unknown; reservation retained and no retry dispatched)`;
      if (request.unknownReasons.length !== 1 || request.unknownReasons[0] !== legacy) {
        diagnostic = await abandonedLocalPatchImageProof(c, gameId, request, row.id);
        if (!diagnostic) continue;
      }
    }
    // A confirmed abandoned dispatch has no retained body. Its replacement
    // still requires the same verified sale and release as an empty receipt.
    if (currentSunburst) {
      if (!game.paidAt || game.readyAt || game.deliveredAt
        || await localPatchPainterRelease(c.db, gameId) !== LOCAL_PATCH_SUNBURST_PAINTER
        || await worldCeilingMicroUsdOf(c.db, gameId) !== 6_000_000) continue;
      const orders = await c.db.order.findMany({ where: { gameId }, include: { events: true } });
      if (!paidRetryOrder(orders, game.ownerId, paidRetryProvider(c))) continue;
    }
    const proof = { policyId, gameId, ownerId: game.ownerId, sceneId: scene.id,
      variantId: row.id, requestKey, operationFingerprint: request.operationFingerprint, unknownReasons: request.unknownReasons, diagnostic };
    const proofHash = hash(proof), approvalId = `auto-image-${proofHash}`;
    const prior = await budget.readContinuationApproval(worldId, requestKey);
    if (unfinishedTransition && (prior?.version !== "world-automatic-image-recovery/v1" || prior.approvalId !== priorReceipt.imageInterruption.recoveryId)) continue;
    const authorizedAt = prior?.version === "world-automatic-image-recovery/v1" ? prior.authorizedAt : row.updatedAt.toISOString();
    if (kingdom && !prior) {
      // kingdom-image-interruption/v1: from the third interruption on, the replacement waits out its backoff.
      const retryAt = Date.parse(authorizedAt) + kingdomImageInterruptionBackoffMs(admitted + 1);
      if (Date.now() < retryAt) { options.onWait?.(retryAt, hide.id); continue; }
    }
    const recovery: WorldAutomaticImageRecovery = { version: "world-automatic-image-recovery/v1", worldId, approvalId,
      requestKey, scope: "image", operationFingerprint: request.operationFingerprint, reserveMicroUsd: request.reserveMicroUsd,
      unknownReasons: request.unknownReasons, policyId, authorizationSha256: proofHash, authorizedAt };
    const recoveringBudget = boardWizardBudgetOf(c, 1,
      { authorizeAutomaticImageRecovery: async captured => JSON.stringify(captured) === JSON.stringify(recovery) });
    try { if ((await recoveringBudget.authorizeAutomaticImageRecovery(worldId, recovery)).acquired) admitted++; }
    catch (error) {
      if (error instanceof WorldBudgetError && ["invalid_snapshot", "world_held", "invalid_input"].includes(error.code)) continue;
      throw error;
    }
    const replaced = await withTransactionRetry(c.db, async tx => {
      await fenceLocalPatchImages(tx, gameId); await fence?.(tx);
      const live = await tx.game.findUniqueOrThrow({ where: { id: gameId }, include: { orders: { include: { events: true } } } });
      if (live.status !== "TARGETS_GENERATING" || live.ownerId !== game.ownerId || live.configJson
        || currentSunburst && (!live.paidAt || live.deletedAt || live.readyAt || live.deliveredAt
          || !paidRetryOrder(live.orders, live.ownerId, paidRetryProvider(c))
          || await localPatchPainterRelease(tx, gameId) !== LOCAL_PATCH_SUNBURST_PAINTER
          || await worldCeilingMicroUsdOf(tx, gameId) !== 6_000_000)
        || live.orders.some(o => o.paymentStatus === "REFUNDED" || o.refundedAt)
        || scene.sceneVersion === 13 && !await detectiveAutomaticRecoveryQualified(tx, gameId)) throw Error("Interrupted game changed before recovery");
      const changed = await tx.targetVariantAsset.updateMany({ where: { id: row.id, status: row.status, attempts: authored.attempt, assetId: null, judgeJson: row.judgeJson },
        data: { status: "FAILED", lastError: "image-interruption: no image returned; unknown charge remains fully reserved; use the next attempt",
          judgeJson: JSON.stringify({ ...priorReceipt, renderFault: "image-interruption: no image returned; the next image requires a new request key",
            imageInterruption: { ...proof, recoveryId: approvalId, reservedMicroUsd: request.reserveMicroUsd } }) } });
      if (changed.count !== 1) return false;
      await tx.targetInstance.update({ where: { id: row.targetInstanceId }, data: { status: "FAILED" } });
      await tx.auditLog.upsert({ where: { id: approvalId }, update: {}, create: { id: approvalId, actorType: "SYSTEM",
        action: policyId, entityType: "Game", entityId: gameId, metaJson: JSON.stringify(proof) } });
      const released = await tx.generationJob.updateMany({ where: { id: `job_${gameId}`, status: "FAILED", currentStep: "local-patch:needs-release", ...observedHold },
        data: { status: "QUEUED", currentStep: "local-patch", lastError: null } });
      if (observedHold && released.count !== 1) throw Error("Interrupted image hold changed during recovery");
      return true;
    });
    if (replaced) { recovered++; options.onRecovered?.(hide.id); }
  }
  if (reconciled && !(await budget.audit(worldId)).held) {
    await withTransactionRetry(c.db, async tx => {
      await fenceLocalPatchImages(tx, gameId); await fence?.(tx);
      await tx.generationJob.updateMany({ where: { id: `job_${gameId}`, status: "FAILED", currentStep: "local-patch:needs-release",
        lastError: "local-patch: the world ledger is held; reconcile its unresolved charge before continuing" },
        data: { status: "QUEUED", currentStep: "local-patch", lastError: null } });
    });
  }
  return recovered;
}

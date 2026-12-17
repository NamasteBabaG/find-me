import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { env } from "../../lib/env";
import { DbStorage } from "../../infra/storage/db";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { cropOf } from "../../domain/scene/local-patch-hides";
import { NO_LOCAL_PATCH_STALL } from "../../domain/generation/local-patch-stall";
import { isOneHideWorldCeiling, oneHideRoom, ONE_HIDE_NEW_PAID_REPAIRS, ONE_HIDE_WORLD_CEILINGS, ownerRepairableHide, ownerRepairAttemptAllowed,
  type OneHideWorldCeiling } from "../../domain/generation/one-hide-owner-recovery";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD, SUNBURST_MIN_CAPACITY_MICRO_USD } from "../../domain/generation/sunburst-painter";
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
import { localPatchEvidenceRecovery } from "./local-patch-review-recovery";
import { resolveLocalPatchBoardsForGame, selectedSpare, sourceBodyBirthForHide } from "./source-placement-release";
import { sceneBySlug } from "../scene-catalog.service";
import { singleLowReviewAuthorization } from "./single-low-policy";
import { auditWorldBudget, sameChargeEvidence } from "./world-budget";
import { hasQaRecoveryPrecedence, ownerFailedHides } from "./one-hide-owner-hold";
import { isIsolatedParallelPilotWorld } from "./parallel-hide-release";
import { parallelResendsForHide } from "./parallel-hide-purchase-budget";
import { sameLocalPatchSubmission } from "../../infra/generation/bounded-local-patch-edit";
import type { LocalPatchSubmission } from "../../infra/generation/openai-local-patch";
import { isOneHideWaitStep, ONE_HIDE_AWAITING_OWNER, ONE_HIDE_STEP, OWNER_HIDE_SET, oneHideDigest, ownerHideSetKey, ownerHideSetRecord,
  ownerHideBudgetAuthorization, ownerHideLedgerSha256, readOneHideRecord, readOwnerHideSet, type OwnerHideDecisionRecord } from "./one-hide-owner-record";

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

function completeDetectiveInventory(scenes: readonly { id: string; sceneSlug: string; sceneVersion: number }[],
  rows: readonly { targetInstance: { gameSceneId: string } }[]) {
  return scenes.length === 9 && new Set(scenes.map(scene => scene.sceneSlug)).size === 9
    && scenes.every(scene => scene.sceneVersion === 13 && rows.filter(row => row.targetInstance.gameSceneId === scene.id).length === 3);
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
    && job?.gameId === gameId && completeDetectiveInventory(game.scenes, rows),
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

export function oneHideSiblings(rows: Awaited<ReturnType<typeof oneHideState>>["rows"], selected: ReadonlySet<string>) {
  return oneHideDigest(rows.filter(row => !selected.has(row.id)));
}

async function selectedHides(c: Container, state: Awaited<ReturnType<typeof oneHideState>>) {
  const rows = ownerFailedHides(state.rows);
  requireOneHide(rows && state.job.status === "FAILED" && isOneHideWaitStep(state.job.currentStep), "hold-changed");
  requireOneHide(!await hasQaRecoveryPrecedence(c, state.game.id), "other-recovery-active");
  const placement = await resolveLocalPatchBoardsForGame(c.db, state.game.id, 13);
  return rows.map(row => {
    const scene = state.game.scenes.find(s => s.id === row.targetInstance.gameSceneId);
    const board = placement.boards.find(b => b.board === scene?.sceneSlug), hide = board?.hides.find(h => h.targetId === row.targetInstance.targetId);
    requireOneHide(scene && board && hide, "authored-placement-missing");
    // A saved R4 candidate becomes APPROVED. A selected spare can only
    // publish its own GENERATED third paint with a verified MEDIUM review.
    requireOneHide(!selectedSpare(placement, hide.id), "spare-requires-medium");
    return { row, scene, board, hide, repairAttemptAllowed: ownerRepairAttemptAllowed(row.attempts + 1, !!sourceBodyBirthForHide(placement, hide.id)) };
  });
}

export function oneHideCandidateIds(row: { assetId: string | null; rejectedAssetIdsJson: string | null }) {
  const rejected: unknown = JSON.parse(row.rejectedAssetIdsJson ?? "[]");
  requireOneHide(Array.isArray(rejected) && rejected.every(id => typeof id === "string"), "invalid-inventory");
  return [...new Set([...rejected as string[], ...(row.assetId ? [row.assetId] : [])])];
}

/** Protected before submission by the eligible failed inventory, and afterward
 * by its exact owner-plan decisions even if the row's status has advanced. */
export async function isOneHideOwnerCandidateAsset(c: Container, gameId: string, assetId: string): Promise<boolean> {
  // A submit writes the plan and advances the job together. Read both sides
  // of the transition from one snapshot, including the failed inventory.
  return c.db.$transaction(tx => {
    const scoped = c.storage.id === "db" ? transactionContainer(c, tx) : { ...c, db: tx as Container["db"] };
    return classifyOwnerCandidate(scoped, gameId, assetId);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

async function classifyOwnerCandidate(c: Container, gameId: string, assetId: string) {
  const batch = await readOwnerHideSet(c.db, gameId);
  const legacySaved = await readOneHideRecord(c.db, gameId, "saved");
  const legacyRepair = await readOneHideRecord(c.db, gameId, "repair");
  const plans = [...(batch ?? []), ...[legacySaved, legacyRepair].filter(plan => plan !== null)];
  if (plans.some(plan => plan.version === OWNER_HIDE_SET && plan.candidateAssetIds?.includes(assetId)
    || plan.choice.mode === "saved" && plan.choice.assetId === assetId)) return true;
  const legacyPlans = plans.filter(plan => plan.version !== OWNER_HIDE_SET || !plan.candidateAssetIds);
  if (legacyPlans.length) {
    const plannedRows = await c.db.targetVariantAsset.findMany({ where: {
      id: { in: legacyPlans.map(plan => plan.variantId) }, variant: "A", targetInstance: { gameScene: { gameId } },
    }, select: { assetId: true, rejectedAssetIdsJson: true } });
    if (plannedRows.some(row => oneHideCandidateIds(row).includes(assetId))) return true;
  }
  const job = await c.db.generationJob.findUnique({ where: { id: `job_${gameId}` }, select: { status: true, currentStep: true } });
  if (job?.status !== "FAILED" || !isOneHideWaitStep(job.currentStep)) return false;
  if (await hasQaRecoveryPrecedence(c, gameId)) return false;
  // A written owner hold already records the classification. Its failed
  // inventory stays protected if payment or identity becomes ineligible later.
  if (job.currentStep === ONE_HIDE_AWAITING_OWNER) {
    const failedRows = await c.db.targetVariantAsset.findMany({ where: {
      status: "FAILED", provider: "local-patch", variant: "A", targetInstance: { gameScene: { gameId, sceneVersion: 13 } },
    }, select: { assetId: true, rejectedAssetIdsJson: true } });
    return failedRows.some(row => oneHideCandidateIds(row).includes(assetId));
  }
  // Older production holds lack the QA marker. Bind by their exact failed
  // inventory; losing payment or identity authority cannot expose its bytes.
  const game = await c.db.game.findUnique({ where: { id: gameId }, select: { styleVersion: true, packageTier: true,
    scenes: { select: { id: true, sceneSlug: true, sceneVersion: true } } } });
  if (game?.styleVersion !== "local-patch-world-v1" || game.packageTier !== "ONE_WORLD") return false;
  const rows = await c.db.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } }, select: {
    status: true, assetId: true, rejectedAssetIdsJson: true, judgeJson: true, provider: true, attempts: true,
    targetInstance: { select: { gameSceneId: true } },
  } });
  if (!completeDetectiveInventory(game.scenes, rows)) return false;
  return ownerFailedHides(rows)?.some(row => oneHideCandidateIds(row).includes(assetId)) ?? false;
}

export async function readOneHideOwnerCandidate(c: Container, input: { gameId: string; hideId: string; assetId: string; operatorId: string }) {
  if (!await isOneHideOperator(c, input.operatorId)) return null;
  const { gameId, hideId, assetId } = input;
  const state = await oneHideState(c, gameId);
  const selected = (await selectedHides(c, state)).find(item => item.hide.id === hideId);
  if (!selected || !oneHideCandidateIds(selected.row).includes(assetId)) return null;
  const asset = await c.db.asset.findFirst({ where: {
    id: assetId, ownerId: state.game.ownerId, provider: "local-patch", providerRequestId: gameId,
    status: "READY", deletedAt: null, type: "TARGET_SPRITE", visibility: "GAME", costCents: { gt: 0 }, mimeType: "image/png",
  }, select: { storagePath: true, mimeType: true } });
  if (!asset) return null;
  const bytes = await c.storage.get(asset.storagePath);
  if (assetId !== `ast_lp_${oneHideDigest([gameId, hideId, sha256Bytes(bytes)]).slice(0, 24)}`) return null;
  return { bytes, mimeType: asset.mimeType };
}

async function ownerRecoveryBudget(c: Container, gameId: string) {
  const worldId = boardWizardWorldId(gameId);
  const ledger = boardWizardBudgetOf(c);
  const { capMicroUsd } = await ledger.audit(worldId);
  const snapshot = (await PrismaWorldBudgetStore.forReadOnlyTransaction(c.db).read(worldId))?.snapshot ?? { worldId, requests: [] };
  const audit = auditWorldBudget(snapshot);
  const liveReview = await backgroundReviewWaiting(c.db, gameId, {
    inFlightOnly: true, ignoreUnknownRequestKeys: new Set(audit.unknownRequestKeys),
  });
  requireOneHide(!audit.pendingRequestKeys.length && !audit.overrunRequestKeys.length && !audit.conflictRequestKeys.length
    && !liveReview.size, "ledger-unresolved");
  return { ...audit, capMicroUsd, baselineLedgerSha256: ownerHideLedgerSha256(snapshot) };
}

async function supportsBoundedOwnerEdit(c: Container, gameId: string) {
  try {
    const { localPatchPainterForGame } = await import("./local-patch-world");
    return typeof (await localPatchPainterForGame(c, gameId, 13))?.prepareBoundedRender === "function";
  } catch {
    return false;
  }
}

export async function oneHideOwnerOptions(c: Container, gameId: string, operatorId: string) {
  if (!await isOneHideOperator(c, operatorId)) return null;
  try {
    if (await readOwnerHideSet(c.db, gameId)) return null;
    const state = await oneHideState(c, gameId), selected = await selectedHides(c, state);
    const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c), audit = await ownerRecoveryBudget(c, gameId);
    const pilot = await isIsolatedParallelPilotWorld(c.db, gameId);
    if (pilot && audit.committedMicroUsd > audit.capMicroUsd) return null;
    const maxCap = pilot ? audit.capMicroUsd : Math.max(audit.capMicroUsd, ...ONE_HIDE_WORLD_CEILINGS);
    const repairEnabled = ONE_HIDE_NEW_PAID_REPAIRS && audit.committedMicroUsd + SUNBURST_MIN_CAPACITY_MICRO_USD <= maxCap
      && !await readOneHideRecord(c.db, gameId, "repair")
      && (await singleLowReviewAuthorization(c.db, gameId))?.sceneVersion === 13
      && await supportsBoundedOwnerEdit(c, gameId);
    const savedUsed = !!await readOneHideRecord(c.db, gameId, "saved");
    const retained = new PrismaRetainedPurchaseStore(c.db);
    const hides = await Promise.all(selected.map(async ({ row, hide, repairAttemptAllowed }) => {
      const assets = savedUsed ? [] : await c.db.asset.findMany({ where: {
        id: { in: oneHideCandidateIds(row) }, ownerId: state.game.ownerId, provider: "local-patch", providerRequestId: gameId,
        status: "READY", deletedAt: null, type: "TARGET_SPRITE", visibility: "GAME", costCents: { gt: 0 }, mimeType: "image/png",
      }, select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
      const nextKey = `${hide.id}:${hide.pose}:render:${row.attempts + 1}`;
      const canRepair = repairEnabled && repairAttemptAllowed && ownerRepairableHide(row, !!localPatchEvidenceRecovery(row)?.exhausted)
        && !await ledger.readRequest(worldId, nextKey) && !await retained.get(worldId, nextKey);
      return { hideId: hide.id, candidates: assets.map(asset => asset.id), canRepair };
    }));
    const budget = { committedMicroUsd: audit.committedMicroUsd, capMicroUsd: audit.capMicroUsd };
    return hides.every(hide => hide.candidates.length || hide.canRepair) ? { hides, budget } : null;
  } catch { return null; }
}

export type OneHideSelection = { mode: "saved"; assetId: string; reason: string } | { mode: "repair"; capMicroUsd: number };
export type OneHideDecision = OneHideSelection & { hideId: string };

export async function stageOneHideOwnerRecovery(c: Container, gameId: string, operatorId: string,
  submission: OneHideSelection | OneHideDecision[], worldCeilingMicroUsd?: OneHideWorldCeiling) {
  requireOneHide(await isOneHideOperator(c, operatorId), "owner-required");
  const state = await oneHideState(c, gameId), { game, job, rows } = state;
  const selected = await selectedHides(c, state);
  const decisions = Array.isArray(submission) ? submission : [{ ...submission, hideId: selected.length === 1 ? selected[0]!.hide.id : "" }];
  const byHide = new Map(decisions.map(item => [item.hideId, item]));
  requireOneHide(decisions.length === selected.length && byHide.size === selected.length && selected.every(({ hide }) => byHide.has(hide.id)),
    "all-failed-hides-required");
  requireOneHide(selected.every(({ hide, repairAttemptAllowed }) => byHide.get(hide.id)!.mode !== "repair" || repairAttemptAllowed),
    "repair-not-eligible");
  const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c), audit = await ownerRecoveryBudget(c, gameId);
  requireOneHide(game.ownerId, "world-ineligible");
  const repairCount = decisions.filter(item => item.mode === "repair").length;
  requireOneHide(repairCount === 0 || ONE_HIDE_NEW_PAID_REPAIRS, "paid-repairs-disabled");
  const needed = audit.committedMicroUsd + repairCount * SUNBURST_MIN_CAPACITY_MICRO_USD;
  if (worldCeilingMicroUsd !== undefined) {
    requireOneHide(isOneHideWorldCeiling(worldCeilingMicroUsd) && needed > audit.capMicroUsd && !await isIsolatedParallelPilotWorld(c.db, gameId),
      "world-cap-unavailable");
  }
  const worldCapMicroUsd = worldCeilingMicroUsd ?? audit.capMicroUsd;
  requireOneHide(needed <= worldCapMicroUsd, "world-cap-unavailable");
  const identity = await c.db.asset.findUnique({ where: { id: game.childProfile!.identityAssetId! } });
  requireOneHide(identity?.ownerId === game.ownerId && identity.visibility === "PRIVATE" && identity.type === "IDENTITY_SHEET"
    && identity.status === "READY" && !identity.deletedAt, "identity-unavailable");
  const identitySha256 = sha256Bytes(await c.storage.get(identity.storagePath));
  const retainedStore = new PrismaRetainedPurchaseStore(c.db);
  const pins: OwnerHideDecisionRecord[] = [];
  let precedingRepairs = 0;
  for (const { row, scene, board, hide } of selected) {
    const selection = byHide.get(hide.id)!;
    const candidateAssetIds = oneHideCandidateIds(row);
    let choice: OwnerHideDecisionRecord["choice"];
    if (selection.mode === "saved") {
      requireOneHide(selection.reason.trim().length >= 10 && selection.reason.trim().length <= 500, "visual-reason-required");
      requireOneHide(candidateAssetIds.includes(selection.assetId), "candidate-not-in-inventory");
      const asset = await c.db.asset.findUnique({ where: { id: selection.assetId } });
      requireOneHide(asset?.ownerId === game.ownerId && asset.provider === "local-patch" && asset.providerRequestId === gameId
        && asset.visibility === "GAME" && asset.type === "TARGET_SPRITE" && asset.status === "READY" && !asset.deletedAt
        && asset.costCents > 0 && asset.mimeType === "image/png", "candidate-ineligible");
      const bytes = await c.storage.get(asset.storagePath), imageSha256 = sha256Bytes(bytes);
      requireOneHide(asset.id === `ast_lp_${oneHideDigest([gameId, hide.id, imageSha256]).slice(0, 24)}`, "candidate-bytes-changed");
      const attempts = Math.min(row.attempts, 3);
      const paidImage = async (key: string, resend?: LocalPatchSubmission) => {
        const purchase = await ledger.readRequest(worldId, key);
        if (!purchase || purchase.scope !== "image" || !["settled", "linked"].includes(purchase.state) || purchase.conflicts.length
          || !("evidence" in purchase) || !purchase.evidence || purchase.evidence.amountMicroUsd <= 0
          || purchase.evidence.costBasis === "verified-not-dispatched"
          || resend && purchase.operationFingerprint !== resend.operationFingerprint) return false;
        const retained = await retainedStore.get(worldId, key);
        if (!retained?.evidence || retained.scope !== "image" || retained.operationFingerprint !== purchase.operationFingerprint
          || !sameChargeEvidence(retained.evidence, purchase.evidence)) return false;
        if (!resend) return true;
        const reply = JSON.parse(retained.bytes.toString());
        return !!reply && !reply.unboundCharge && sameLocalPatchSubmission(resend, reply.submission);
      };
      const existing = await Promise.all(Array.from({ length: attempts }, (_, i) => paidImage(`${hide.id}:${hide.pose}:render:${i + 1}`)));
      let proven = existing.some(Boolean);
      if (!proven) {
        const resends = await parallelResendsForHide(c.db, gameId, { variantId: row.id, hideId: hide.id,
          targetId: hide.targetId, pose: hide.pose, identitySha256, attempts });
        for (const resend of resends) {
          if (await paidImage(resend.requestKey, resend)) { proven = true; break; }
        }
      }
      requireOneHide(proven, "no-settled-image-proof");
      const definition = sceneBySlug(scene.sceneSlug, scene.sceneVersion), crop = cropOf(hide);
      requireOneHide(asset.width === crop.width && asset.height === crop.height, "invalid-candidate-raster");
      const boardPng = await readShippedBoardArt(board.art, definition.art.sha256 ?? "");
      const measured = await localPatchGeometry({ hide, boardPng, patchPng: bytes, board: definition.art, contentVersion: 13 });
      choice = { mode: "saved", assetId: asset.id, imageSha256, geometrySha256: localPatchPublicationGeometryHash({
        rectJson: JSON.stringify(measured.geometry.rect), hitRectJson: JSON.stringify(measured.geometry.hitRect),
        headAnchorJson: JSON.stringify(measured.geometry.anchor),
      }), reason: selection.reason.trim() };
    } else {
      requireOneHide(ownerRepairableHide(row, !!localPatchEvidenceRecovery(row)?.exhausted), "repair-not-eligible");
      const review = await singleLowReviewAuthorization(c.db, gameId);
      requireOneHide(review?.sceneVersion === 13 && review.identitySha256 === identitySha256, "one-judgment-policy-required");
      requireOneHide(Number.isSafeInteger(selection.capMicroUsd)
        && oneHideRoom({ ...audit, held: false, capMicroUsd: worldCapMicroUsd }, audit.committedMicroUsd,
          selection.capMicroUsd, SUNBURST_MIN_CAPACITY_MICRO_USD), "cap-too-low");
      const imageRequestKey = `${hide.id}:${hide.pose}:render:${row.attempts + 1}`;
      requireOneHide(!await ledger.readRequest(worldId, imageRequestKey)
        && !await retainedStore.get(worldId, imageRequestKey), "repair-already-purchased");
      if (!worldCeilingMicroUsd && audit.unknownRequestKeys.length) {
        const imageCap = await ledger.existingReservationCap(worldId, {
          scope: "image", requestKey: imageRequestKey, reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD,
        });
        requireOneHide(audit.committedMicroUsd + precedingRepairs * SUNBURST_MIN_CAPACITY_MICRO_USD + SUNBURST_IMAGE_RESERVE_MICRO_USD
          <= imageCap, "world-cap-unavailable");
      }
      precedingRepairs++;
      choice = { mode: "repair", extraCapMicroUsd: selection.capMicroUsd, imageRequestKey };
    }
    pins.push({
      sceneId: scene.id, hideId: hide.id, variantId: row.id, targetId: row.targetInstanceId,
      initialRowSha256: oneHideDigest(row), attemptsBefore: row.attempts, choice, candidateAssetIds,
    });
  }
  if (repairCount) requireOneHide(await supportsBoundedOwnerEdit(c, gameId), "image-charge-bound-unavailable");
  const selectedIds = new Set(pins.map(pin => pin.variantId));
  const record = {
    version: OWNER_HIDE_SET, gameId, jobId: job.id, operatorId, ownerId: game.ownerId,
    identityAssetId: identity.id, identitySha256, authoritySha256: state.authoritySha256,
    siblingsSha256: oneHideSiblings(rows, selectedIds), decisions: pins,
    baselineMicroUsd: audit.committedMicroUsd, worldCapMicroUsd, createdAtMs: Date.now(),
  } as const;
  const pin = ownerHideSetRecord.parse(worldCeilingMicroUsd || audit.unknownRequestKeys.length ? {
    ...record, budgetAuthorization: ownerHideBudgetAuthorization(record, audit.baselineLedgerSha256, audit.capMicroUsd),
  } : record);
  await c.db.$transaction(async tx => {
    await fenceLocalPatchImages(tx, gameId);
    const scoped = transactionContainer(c, tx);
    const fresh = await oneHideState(scoped, gameId);
    requireOneHide(!await hasQaRecoveryPrecedence(scoped, gameId), "other-recovery-active");
    if (worldCeilingMicroUsd !== undefined)
      requireOneHide(!await isIsolatedParallelPilotWorld(tx, gameId), "world-cap-unavailable");
    const budget = await ownerRecoveryBudget(scoped, gameId);
    requireOneHide(fresh.authoritySha256 === pin.authoritySha256 && oneHideSiblings(fresh.rows, selectedIds) === pin.siblingsSha256
      && pins.every(item => oneHideDigest(fresh.rows.find(r => r.id === item.variantId) ?? null) === item.initialRowSha256)
      && budget.capMicroUsd === audit.capMicroUsd && budget.baselineLedgerSha256 === audit.baselineLedgerSha256,
    "state-changed");
    const queued = await tx.generationJob.updateMany({ where: { id: job.id, status: "FAILED", currentStep: job.currentStep,
      attempts: job.attempts, updatedAt: job.updatedAt }, data: { ...NO_LOCAL_PATCH_STALL, nextEligibleAt: null,
      status: "QUEUED", currentStep: ONE_HIDE_STEP, lastError: OWNER_HIDE_SET, attempts: { increment: 1 } } });
    requireOneHide(queued.count === 1 && !await readOwnerHideSet(tx, gameId), "already-queued");
    for (const mode of new Set(pins.map(item => item.choice.mode))) {
      requireOneHide(!await readOneHideRecord(tx, gameId, mode), "already-queued");
    }
    await tx.auditLog.create({ data: { id: ownerHideSetKey(gameId), action: OWNER_HIDE_SET, actorType: "ADMIN", actorId: operatorId,
      entityType: "Game", entityId: gameId, metaJson: JSON.stringify(pin) } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}

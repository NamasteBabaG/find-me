import { ownerArtRetryAuthorized, spentSpareAttempt } from "./owner-art-choice-record";
import { throwStorageError } from "../../infra/db/private-storage-error";
import { propagateWriteConflict } from "../../infra/db/retry-write-conflict";
import { hasLocalPatchCapability } from "../../domain/scene/local-patch-family";
import { localPatchHideForVersion } from "../../domain/scene/local-patch-family-hide";
import { isCollectionVersion } from "../../domain/scene/local-patch-versions";
import { createHash } from "node:crypto";
import { PLAYER_REVIEW_MODE, PLAYER_REVIEW_VERSION, LEGACY_PLAYER_REVIEW_MODE, LEGACY_PLAYER_REVIEW_VERSION } from "./local-patch-player-review";
import type { Prisma, TargetVariantAsset } from "@prisma/client";
import type { Container } from "../container";
import type { TrustedSourcePlacementContext } from "./source-placement-release";
import { isLocalPatchAdvisoryVersion, isLocalPatchAgeVersion, isLocalPatchStrictVersion, localPatchBoardForVersion } from "../../domain/scene/local-patch-catalog";
import { isTheModelWeAsked, localPatchOccludedAgeWarning, localPatchQualityDisposition, parseLocalPatchBoardVerdicts } from "./local-patch-judge";
import { LOCAL_PATCH_COMPOSITION_VERSION } from "./local-patch-seam";
import { AUTHORED_PATCH_COMPOSITION_VERSION } from "../../domain/scene/local-patch-return-region";
import { authoredLocalPatchPublicationMatches, authoredLocalPatchReviewBinding } from "./local-patch-authored-return";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { sameChargeEvidence } from "./world-budget";
import type { PaidRepairBatch } from "./local-patch-paid-repair";
import { SELF_REPAIR_COMPOSITION_VERSION, SELF_REPAIR_VERSION, selfRepairDecisionSchema } from "../../domain/scene/local-patch-self-repair";
import { NEIGHBOR_QUADRANTS, RETURN_EDGES } from "./local-patch-integration-evidence";
import { hasDualVisualReview, isDualVisualReviewVersion } from "./visual-review-release";
import { allowedDualPublication } from "./local-patch-dual-publication";
import { sourceNeighborPublicationMatches } from "./local-patch-dual-evidence";
import { authoredLocalPatchFixedScenery, authoredLocalPatchForeground } from "../../domain/scene/local-patch-foreground";
import { foregroundBound, foregroundForPinnedPrompt, foregroundPlanConflict } from "./local-patch-foreground";
import { TOKYO_SPARE_HIDE, TOKYO_SPARE_WINDOW_SHA256 } from "../../../content/detectives/tokyo-spare-window-v1";
import { registeredBoardSpares, REVISED_BOARD_SPARES } from "./board-spare-release";
import { SWEET_BAKER } from "../../../content/detectives/kingdom/sweet-workshop-v3";

export const LOCAL_PATCH_PUBLICATION_POLICY = "publish-with-visual-warnings/v1";
export const LOCAL_PATCH_STRICT_PUBLICATION_POLICY = "publish-with-severe-quality-guard/v2";
export const LOCAL_PATCH_AGE_PUBLICATION_POLICY = "publish-with-canonical-age-guard/v3";
export const LOCAL_PATCH_OCCLUDED_AGE_PUBLICATION_POLICY = "publish-canonical-peek-with-occluded-age-warning/v1";
export const LOCAL_PATCH_PUBLICATION_ACTION = "local-patch:published-by-policy";
export const LOCAL_PATCH_PAID_REPAIR_PUBLICATION_POLICY = "publish-paid-join-after-canonical-sol-review/v1";
const REPAIR_COMPOSITION = "paid-mask-join/v1", REPAIR_REVIEW = "paid-repair-canonical-face-sol-low/v1";
const equalJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const localPatchPublicationGeometryHash = (row: { rectJson: string | null; hitRectJson: string | null; headAnchorJson: string | null }) =>
  digest(JSON.stringify([row.rectJson, row.hitRectJson, row.headAnchorJson]));
/** A fresh review may change its receipt and update timestamp, but none of the
 * existing image, geometry, attempt, charge, inventory, or lifecycle fields. */
export const localPatchRepairSiblingInvariantHash = (row: TargetVariantAsset) =>
  digest(JSON.stringify(Object.fromEntries(Object.entries(row)
    .filter(([key]) => key !== "judgeJson" && key !== "updatedAt")
    .sort(([a], [b]) => a.localeCompare(b)))));
export type LocalPatchPublicationBinding = {
  gameId: string; sceneVersion: number; hideId: string; variantId: string; attempts: number;
  identityAssetId: string; identitySha256: string; assetId: string; imageSha256: string;
  geometrySha256: string; judgeJson: string | null;
};
const idOf = (input: LocalPatchPublicationBinding) => `aud_lpp_${digest(JSON.stringify([input.gameId, input.variantId, input.attempts, input.imageSha256,
  ...(isLocalPatchStrictVersion(input.sceneVersion) ? [digest(input.judgeJson ?? "")] : [])])).slice(0, 32)}`;
export function localPatchPublicationOccludedAgeWarning(input: LocalPatchPublicationBinding) {
  try { return localPatchOccludedAgeWarning(JSON.parse(input.judgeJson ?? "null")?.verdict, input.sceneVersion, { hideId: input.hideId }); }
  catch { return null; }
}
const recordOf = (input: LocalPatchPublicationBinding) => ({
  policy: isRepair(input) ? LOCAL_PATCH_PAID_REPAIR_PUBLICATION_POLICY
    : localPatchPublicationOccludedAgeWarning(input) ? LOCAL_PATCH_OCCLUDED_AGE_PUBLICATION_POLICY
    : isLocalPatchAgeVersion(input.sceneVersion) ? LOCAL_PATCH_AGE_PUBLICATION_POLICY
    : isLocalPatchStrictVersion(input.sceneVersion) ? LOCAL_PATCH_STRICT_PUBLICATION_POLICY : LOCAL_PATCH_PUBLICATION_POLICY,
  decision: "allowed-by-policy", gameId: input.gameId,
  sceneVersion: input.sceneVersion, hideId: input.hideId, variantId: input.variantId, attempts: input.attempts,
  identityAssetId: input.identityAssetId, identitySha256: input.identitySha256,
  assetId: input.assetId, imageSha256: input.imageSha256, geometrySha256: input.geometrySha256,
  judgeSha256: digest(input.judgeJson ?? ""),
  ...(localPatchPublicationOccludedAgeWarning(input) ? { contextualWarning: localPatchPublicationOccludedAgeWarning(input) } : {}),
});

function isRepair(input: LocalPatchPublicationBinding): boolean {
  try {
    const receipt = JSON.parse(input.judgeJson ?? "null");
    return receipt?.compositionVersion === REPAIR_COMPOSITION || !!receipt?.paidRepair;
  } catch { return false; }
}

/** A separate machine decision, never an operator visual approval. Verify the
 * committed batch, both full paid replies, and this exact candidate on EVERY
 * read; an old policy row alone cannot outlive its repair evidence. No writes. */
async function allowedRepair(db: Prisma.TransactionClient, input: LocalPatchPublicationBinding): Promise<boolean> {
  try {
    if (![8, 10].includes(input.sceneVersion) || !Number.isInteger(input.attempts) || input.attempts < 1 || input.attempts > 3) return false;
    const collection = input.sceneVersion === 10, expectedCount = collection ? 27 : 45;
    const repairReview = collection ? "paid-repair-canonical-age-sol-low/v2" : REPAIR_REVIEW;
    const receipt = JSON.parse(input.judgeJson ?? "null"), repair = receipt?.paidRepair, review = receipt?.boardReview;
    const unchangedSibling = repair?.kind === "reviewed-unchanged-sibling";
    const compositionVersion = unchangedSibling ? LOCAL_PATCH_COMPOSITION_VERSION : REPAIR_COMPOSITION;
    const batchId = `aud_lpmr_${digest(JSON.stringify(input.gameId)).slice(0, 32)}`;
    if (repair?.batchId !== batchId || receipt?.hide !== input.hideId || receipt.reviewState !== "board-review-complete"
      || receipt.wireFault !== null || receipt.renderFault !== null || receipt.judgedSha256 !== input.imageSha256
      || receipt.geometrySha256 !== input.geometrySha256 || review?.version !== repairReview
      || receipt.compositionVersion !== compositionVersion || review?.compositionVersion !== compositionVersion || review.effort !== "low"
      || !isTheModelWeAsked(review.model ?? null, "gpt-5.6-sol")) return false;
    const audit = await db.auditLog.findUnique({ where: { id: batchId } });
    if (!audit || audit.actorType !== "ADMIN" || !audit.actorId || audit.action !== "local-patch:paid-mask-repair"
      || audit.entityType !== "Game" || audit.entityId !== input.gameId) return false;
    const batch = JSON.parse(audit.metaJson ?? "null") as PaidRepairBatch | null;
    if (!batch || (collection ? batch.version !== 2 || batch.contentVersion !== 10 : batch.version !== 1 || batch.contentVersion !== undefined)
      || batch.state !== "committed" || batch.gameId !== input.gameId
      || batch.operatorId !== audit.actorId || batch.inputSha256 !== repair.batchSha256
      || batch.identityAssetId !== input.identityAssetId || batch.identitySha256 !== input.identitySha256
      || batch.baseline.length !== expectedCount || new Set(batch.baseline.map(row => row.id)).size !== expectedCount
      || batch.candidates.length !== 2 || new Set(batch.candidates.map(c => c.rowId)).size !== 2
      || batch.reviews.length !== 2 || new Set(batch.reviews.map(r => r.boardId)).size !== 2) return false;
    const candidate = batch.candidates.find(c => c.rowId === input.variantId);
    const siblings = batch.reviewedSiblings ?? [], sibling = siblings.find(s => s.rowId === input.variantId);
    if (siblings.length > (collection ? 4 : 8) || new Set(siblings.map(s => s.rowId)).size !== siblings.length
      || siblings.some(s => batch.candidates.some(c => c.rowId === s.rowId))) return false;
    const appearance = unchangedSibling ? sibling : candidate;
    const baseline = batch.baseline.find(row => row.id === input.variantId);
    if (!appearance || !baseline || appearance.hideId !== input.hideId || appearance.assetId !== input.assetId || appearance.imageSha256 !== input.imageSha256
      || appearance.geometrySha256 !== input.geometrySha256 || localPatchPublicationGeometryHash(appearance.geometry) !== input.geometrySha256) return false;
    if (unchangedSibling) {
      if (!sibling || candidate || sibling.attempts !== input.attempts || sibling.compositionVersion !== LOCAL_PATCH_COMPOSITION_VERSION
        || sibling.baselineSha256 !== baseline.sha256 || repair.baselineSha256 !== baseline.sha256
        || repair.selectedRawRequestKey !== undefined || repair.originalDiagnostic !== undefined) return false;
    } else if (!candidate || sibling || input.attempts !== 3 || repair.kind !== undefined
      || repair.selectedRawRequestKey !== candidate.rawRequestKey || !equalJson(repair.originalDiagnostic, candidate.audit)) return false;
    const game = await db.game.findUnique({ where: { id: input.gameId }, include: { childProfile: true } });
    const current = await db.targetVariantAsset.findUnique({ where: { id: input.variantId }, include: { targetInstance: true } });
    if (!game || game.deletedAt || game.ownerId !== batch.ownerId || game.childProfileId !== batch.childId
      || game.childProfile?.identityAssetId !== input.identityAssetId || game.childProfile.deletedAt || game.childProfile.ownerId !== batch.ownerId
      || game.childProfile.ageYears !== batch.ageYears || game.childProfile.photoCropJson !== batch.photoCropJson
      || ["DELETED", "REFUNDED", "CANCELLED"].includes(game.status)
      || !current || current.assetId !== input.assetId || current.attempts !== input.attempts || current.status !== "GENERATED"
      || current.judgeJson !== input.judgeJson || current.targetInstanceId !== appearance.targetInstanceId
      || current.targetInstance.gameSceneId !== appearance.sceneId || localPatchPublicationGeometryHash(current) !== input.geometrySha256) return false;
    const { targetInstance, ...currentFields } = current;
    if (sibling && localPatchRepairSiblingInvariantHash(currentFields) !== sibling.preservedSha256) return false;
    const scene = await db.gameScene.findUnique({ where: { id: appearance.sceneId } });
    const authored = localPatchBoardForVersion(appearance.boardId, input.sceneVersion)?.hides.find(h => h.id === input.hideId);
    if (!scene || scene.gameId !== input.gameId || scene.sceneSlug !== appearance.boardId || scene.sceneVersion !== input.sceneVersion
      || !authored || authored.targetId !== targetInstance.targetId) return false;
    const ownedAssets = await db.asset.findMany({ where: { id: { in: [input.identityAssetId, input.assetId] } } });
    for (const [id, sha, type, visibility] of [[input.identityAssetId, input.identitySha256, "IDENTITY_SHEET", "PRIVATE"],
      [input.assetId, input.imageSha256, "TARGET_SPRITE", "GAME"]] as const) {
      const asset = ownedAssets.find(a => a.id === id);
      if (!asset || asset.ownerId !== batch.ownerId || asset.status !== "READY" || asset.deletedAt || asset.type !== type || asset.visibility !== visibility
        || type === "IDENTITY_SHEET" && asset.storagePath !== batch.identityPath
        || type === "TARGET_SPRITE" && (asset.provider !== "local-patch" || asset.providerRequestId !== input.gameId)) return false;
      const blob = await db.fileBlob.findUnique({ where: { key: asset.storagePath } });
      if (!blob || createHash("sha256").update(Buffer.from(blob.data)).digest("hex") !== sha) return false;
    }
    const worldId = `${input.gameId}:board-wizard`;
    // This narrow adapter exposes a verified READ without reserving or changing
    // any ledger row inside the publication transaction.
    const ledger = await PrismaWorldBudgetStore.forContinuationApprovalTransaction(db).read(worldId);
    if (!ledger) return false;
    const retainedStore = new PrismaRetainedPurchaseStore(db);
    for (const boardReview of batch.reviews) {
      const result = boardReview.result, board = localPatchBoardForVersion(boardReview.boardId, input.sceneVersion);
      if (!result || !board || result.state !== "pass" || result.version !== repairReview || result.wireFault !== null
        || !result.evidence || result.requestKey !== boardReview.requestKey || result.operationFingerprint !== boardReview.fingerprint
        || result.wireHashes.length !== (collection ? 8 : 12) || result.wireHashes.some(sha => !/^[a-f0-9]{64}$/.test(sha))) return false;
      const bill = ledger.snapshot.requests.find(row => row.requestKey === boardReview.requestKey);
      if (!bill || !["settled", "linked"].includes(bill.state) || !("evidence" in bill) || bill.scope !== "judge"
        || bill.operationFingerprint !== boardReview.fingerprint || bill.reserveMicroUsd !== 500_000 || bill.conflicts.length
        || !sameChargeEvidence(bill.evidence, result.evidence) || !isTheModelWeAsked(bill.evidence.model, "gpt-5.6-sol")) return false;
      const retained = await retainedStore.get(worldId, boardReview.requestKey);
      if (!retained || retained.scope !== "judge" || retained.operationFingerprint !== boardReview.fingerprint
        || !retained.evidence || !sameChargeEvidence(retained.evidence, bill.evidence)) return false;
      const wire = JSON.parse(retained.bytes.toString());
      if (wire.wireFault !== null || wire.costUnknown !== false || wire.finishReason !== "stop"
        || wire.raw !== result.raw || wire.model !== bill.evidence.model || wire.requestId !== bill.evidence.providerRequestId
        || !sameChargeEvidence({ ...bill.evidence, rawUsage: wire.usage }, bill.evidence)) return false;
      const verdicts = parseLocalPatchBoardVerdicts(wire.raw, board.hides.map(hide => hide.id), input.sceneVersion);
      if (!equalJson(verdicts, result.verdicts) || board.hides.some(hide => localPatchQualityDisposition(verdicts[hide.id] ?? null,
        input.sceneVersion, { hideId: hide.id }).state !== "acceptable")) return false;
      if (boardReview.boardId === appearance.boardId && (!equalJson(receipt.verdict, verdicts[input.hideId]) || review.raw !== wire.raw
        || review.requestKey !== boardReview.requestKey || review.fingerprint !== boardReview.fingerprint
        || !equalJson(review.wireHashes, result.wireHashes) || review.model !== wire.model || review.costMicroUsd !== bill.evidence.amountMicroUsd)) return false;
    }
    return batch.reviews.some(r => r.boardId === appearance.boardId);
  } catch (error) { propagateWriteConflict(error); return false; }
}

function allowed(input: LocalPatchPublicationBinding): boolean {
  if (!isLocalPatchAdvisoryVersion(input.sceneVersion)) return false;
  if (!isLocalPatchStrictVersion(input.sceneVersion)) return true;
  try {
    const receipt = JSON.parse(input.judgeJson ?? "null");
    const review = receipt?.boardReview;
    const boundaryReview = review?.assessmentMode === PLAYER_REVIEW_MODE;
    const playerReview = boundaryReview || review?.assessmentMode === LEGACY_PLAYER_REVIEW_MODE;
    if (playerReview && (!hasLocalPatchCapability(input.sceneVersion, "integratedQuality") || review.reviewScope !== "ready-only/v1"
      || review.reviewedHideIds?.length !== 1)) return false;
    let repairWireCount = hasLocalPatchCapability(input.sceneVersion, "integratedQuality") ? 20 : 8;
    if (review?.reviewScope !== undefined) {
      const ids: unknown = review.reviewedHideIds;
      if (!hasLocalPatchCapability(input.sceneVersion, "integratedQuality") || !["unapproved-only/v1", "ready-only/v1"].includes(review.reviewScope) || !Array.isArray(ids)
        || ids.length < 1 || ids.length > 3 || new Set(ids).size !== ids.length || !ids.includes(input.hideId)) return false;
      const authored = localPatchHideForVersion(input.hideId, input.sceneVersion);
      const boardId = authored?.board.board;
      const board = authored?.board;
      if (!board || ids.some(id => !board.hides.some(h => h.id === id))) return false;
      const hideIds = ids as string[], parsed = parseLocalPatchBoardVerdicts(review.raw, hideIds, input.sceneVersion, review.reviewScope, review.assessmentMode);
      if (!parsed[input.hideId] || !equalJson(parsed[input.hideId], receipt.verdict)) return false;
      const evidenceIds = [`${boardId}:original-board`, `${boardId}:canonical-portrait`,
        ...hideIds.flatMap(id => [`${id}:before`, `${id}:after`, ...(boundaryReview ? RETURN_EDGES.map(edge => `${id}:return:${edge}`) : NEIGHBOR_QUADRANTS.map(q => `${id}:neighbors:${q}`))])];
      if (!equalJson(review.evidenceIds, evidenceIds) || review.imageLabels?.length !== evidenceIds.length) return false;
      repairWireCount = evidenceIds.length;
    }
    const compositionVersion = receipt?.compositionVersion === SELF_REPAIR_COMPOSITION_VERSION
      && isCollectionVersion(input.sceneVersion) && receipt?.selfRepair?.version === SELF_REPAIR_VERSION
      && receipt.selfRepair.phase === "awaiting-review" && selfRepairDecisionSchema.safeParse(receipt.selfRepair.decision).success
      && receipt.recoveryComposition?.outsideChangedPixels === 0 && receipt.recoveryComposition?.protectedChangedPixels === 0
      && isTheModelWeAsked(receipt.boardReview?.model ?? null, "gpt-5.6-sol")
      && receipt.boardReview?.wireHashes?.length === repairWireCount && receipt.boardReview?.requestKey?.startsWith("self-repair:board:")
      ? SELF_REPAIR_COMPOSITION_VERSION : receipt?.compositionVersion === AUTHORED_PATCH_COMPOSITION_VERSION ? AUTHORED_PATCH_COMPOSITION_VERSION : LOCAL_PATCH_COMPOSITION_VERSION;
    return receipt?.reviewState === "board-review-complete" && receipt.wireFault === null
      && receipt?.compositionVersion === compositionVersion
      && receipt?.boardReview?.compositionVersion === compositionVersion
      && receipt?.boardReview?.version === (boundaryReview ? PLAYER_REVIEW_VERSION : playerReview ? LEGACY_PLAYER_REVIEW_VERSION : isLocalPatchAgeVersion(input.sceneVersion) ? "local-patch-board-five-quality/v5-evidence-labeled" : "local-patch-board-five-quality/v3-head-safe")
      && localPatchQualityDisposition(receipt.verdict, input.sceneVersion, { hideId: input.hideId }).state === "acceptable";
  } catch { return false; }
}

/** Written with the target, not minted later by the assembler. No visual pass or human decision is invented. */
export async function recordLocalPatchPublicationPolicy(tx: Prisma.TransactionClient, input: LocalPatchPublicationBinding) {
  const started = Date.now();
  if (!await allowedForGame(tx, input)) {
    // Several historical evidence readers intentionally return false for
    // unreadable data. Distinguish a dead transaction from an actual refusal
    // without writing an approval, logging provider text or retrying a purchase.
    try {
      await tx.targetVariantAsset.findUnique({ where: { id: input.variantId }, select: { id: true } });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      const reason = code === "P2028" || code === "P2024" || code === "P2034" ? code : "unavailable";
      throwStorageError(new Error(`PUBLICATION_DATABASE: ${reason} after ${Date.now() - started}ms checking retained evidence`), error);
    }
    throw new Error("Unsupported or unresolved local-patch publication quality policy");
  }
  const id = idOf(input), metaJson = JSON.stringify(recordOf(input));
  const row = await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    id, actorType: "SYSTEM", action: LOCAL_PATCH_PUBLICATION_ACTION, entityType: "Game", entityId: input.gameId, metaJson,
  } });
  if (row.actorType !== "SYSTEM" || row.action !== LOCAL_PATCH_PUBLICATION_ACTION || row.entityId !== input.gameId || row.metaJson !== metaJson) {
    throw new Error("Local-patch publication binding changed during replay");
  }
}

export async function hasLocalPatchPublicationPolicy(c: Pick<Container, "db">, input: LocalPatchPublicationBinding) {
  if (!await allowedForGame(c.db, input)) return false;
  const row = await c.db.auditLog.findUnique({ where: { id: idOf(input) } });
  return !!row && row.actorType === "SYSTEM" && row.actorId === null && row.action === LOCAL_PATCH_PUBLICATION_ACTION
    && row.entityType === "Game" && row.entityId === input.gameId && row.metaJson === JSON.stringify(recordOf(input));
}

/** Is this the hide's first position? The row counts every painting bought, so past two of them the
 * counter proves nothing: the recorded selection names the painting, and only an owner's press buys a later one here. */
async function paintedAtPrimary(db: Prisma.TransactionClient, input: LocalPatchPublicationBinding,
    spent?: NonNullable<TrustedSourcePlacementContext["spares"]>[number]) {
  if (!spent && (input.attempts === 1 || input.attempts === 2)) return true;
  if (spent && (!spent.restoredPrimary || !await spentSpareAttempt(db, input) || spent.choice?.second.rowId !== input.variantId ||
      spent.choice.second.identitySha256 !== input.identitySha256)) return false;
  const receipt = JSON.parse(input.judgeJson ?? "null");
  const attempt = receipt?.ownerArtChoice !== undefined ? (await (await import("./owner-art-choice")).ownerArtPublicationAttempt(db, input))?.attempt
    : receipt?.playerArtFinalChoice !== undefined ? (await (await import("./player-art-final-choice")).playerArtFinalAttempt(db, input))?.attempt
    : input.attempts;
  if (attempt === 1 || attempt === 2) return true;
  return !spent && attempt !== undefined && ownerArtRetryAuthorized(db, { ...input, attempts: attempt });
}

/** A v18 row with an authored outline publishes only with a record of that outline
 * on this exact image; every other row must carry none. Rows of hides without an
 * outline that claim none are not looked up at all. A recovery candidate also needs
 * a plan the outline clears - the join refuses any other, and so does publication. */
export async function localPatchForegroundPublishable(db: Prisma.TransactionClient, input: LocalPatchPublicationBinding): Promise<boolean> {
  let receipt: { foreground?: unknown; authoredReturn?: { sourcePlacement?: { manifestSha256?: unknown } };
    selfRepair?: { decision?: unknown } } | null;
  try { receipt = JSON.parse(input.judgeJson ?? "null"); } catch { receipt = null; }
  const manifest = receipt?.authoredReturn?.sourcePlacement?.manifestSha256;
  const baker = input.sceneVersion === 13 && input.hideId === SWEET_BAKER.hideId && manifest === SWEET_BAKER.sha256;
  const revised = input.sceneVersion === 13 && REVISED_BOARD_SPARES.find(r => r.profile.hideId === input.hideId &&
    (r.sha256 === manifest || receipt?.foreground !== undefined ||
      (input.hideId === TOKYO_SPARE_HIDE && manifest === TOKYO_SPARE_WINDOW_SHA256)));
  // The fourth position shares a mission id with its primary but has its own
  // crop and foreground. Only the exact registered and claimed release may
  // supply that geometry. Membership alone cannot authorize a replacement.
  const timeline = (input.sceneVersion === 12 || input.sceneVersion === 13) && input.hideId.startsWith("time-") &&
    registeredBoardSpares().find(r => r.profile.hideId === input.hideId);
  if (!timeline && !baker && !revised && !authoredLocalPatchForeground(input.hideId) && !authoredLocalPatchFixedScenery(input.hideId) &&
      receipt?.foreground === undefined) return true;
  let hide = hasLocalPatchCapability(input.sceneVersion, "integratedQuality")
    ? localPatchHideForVersion(input.hideId, input.sceneVersion)?.hide : undefined;
  if (timeline) {
    const { resolveLocalPatchBoardsForGame, selectedSpare, sourcePlacementManifestForHide } = await import("./source-placement-release");
    const context = await resolveLocalPatchBoardsForGame(db, input.gameId, input.sceneVersion);
    if (context.reviewContext !== "fit-source-heads/v1" || !manifest ||
        sourcePlacementManifestForHide(context, input.hideId) !== manifest) return false;
    const spent = selectedSpare(context, input.hideId);
    if (spent ? !spent.choice || spent.release.sha256 !== manifest || !registeredBoardSpares().some(r => r.profile.hideId === input.hideId && r.sha256 === manifest) ||
        spent.choice.second.rowId !== input.variantId || spent.choice.second.identitySha256 !== input.identitySha256 ||
        !await spentSpareAttempt(db, input)
      : !await paintedAtPrimary(db, input, context.spares?.find(s => s.release.profile.hideId === input.hideId && s.choice))) return false;
    hide = context.boards.find(b => b.board === timeline.profile.boardId)?.hides.find(h => h.id === input.hideId);
  } else if (baker) {
    // Both the initial counter and the flour-floor spare have foreground art.
    // A foreground record alone is not proof that a spare was purchased.
    const { resolveLocalPatchBoardForGame, sourcePlacementManifestForHide } = await import("./source-placement-release");
    const { board, context } = await resolveLocalPatchBoardForGame(db, input.gameId, SWEET_BAKER.boardId, 13);
    if (!receipt?.foreground || sourcePlacementManifestForHide(context, input.hideId) !== SWEET_BAKER.sha256) return false;
    const spent = context.spares?.find(s => s.release.profile.hideId === input.hideId && s.choice);
    if (!await paintedAtPrimary(db, input, spent)) return false;
    hide = board?.hides.find(spot => spot.id === input.hideId);
  } else if (revised) {
    const { resolveLocalPatchBoardForGame, selectedSpare } = await import("./source-placement-release");
    const { board, context } = await resolveLocalPatchBoardForGame(db, input.gameId, revised.profile.boardId, 13);
    const selected = selectedSpare(context, input.hideId);
    // A new draft buys the widened placement directly. An older draft must
    // still have the authenticated projection of its original third claim.
    if (!selected || !selected.choice || selected.choice.second.rowId !== input.variantId || !await spentSpareAttempt(db, input) ||
        (selected.projected ?? selected.release).sha256 !== manifest) return false;
    if (selected.projected ? input.hideId !== TOKYO_SPARE_HIDE || manifest !== TOKYO_SPARE_WINDOW_SHA256
      : revised.sha256 !== manifest) return false;
    hide = board?.hides.find(spot => spot.id === input.hideId);
  }
  const row = await db.targetVariantAsset.findUnique({ where: { id: input.variantId }, select: { promptVersion: true } });
  if (!hide || !row || !foregroundBound(receipt, hide, row.promptVersion, input.imageSha256)) return false;
  const applied = foregroundForPinnedPrompt(hide, row.promptVersion), plan = selfRepairDecisionSchema.safeParse(receipt?.selfRepair?.decision);
  return !(applied && plan.success && foregroundPlanConflict(applied, plan.data));
}

async function allowedForGame(db: Prisma.TransactionClient, input: LocalPatchPublicationBinding) {
  // The dual verifier already authenticates both authored pixels and the
  // matching neighbor evidence. Run each check once per read. Never carry
  // an approval or image cache across a write or across transactions.
  if (!await localPatchForegroundPublishable(db, input)) return false;
  if (await hasDualVisualReview(db, input.gameId)) return allowedDualPublication(db, input);
  if (!await authoredLocalPatchPublicationMatches(db, input)) return false;
  let sourceStage: Parameters<typeof sourceNeighborPublicationMatches>[2];
  try { sourceStage = JSON.parse(input.judgeJson ?? "null")?.boardReview?.dual?.quality; } catch { /* Historical advisory receipt behavior stays with its original reader. */ }
  if (!await sourceNeighborPublicationMatches(db, input, sourceStage)) return false;
  if (input.sceneVersion === 13) return false; // A Detective never downgrades to historical single-role review.
  // Never apply a prospective receipt to a game without its immutable pin.
  try { if (isDualVisualReviewVersion(JSON.parse(input.judgeJson ?? "null")?.boardReview?.version)) return false; }
  catch { /* Historical advisory versions did not require a structured verdict. */ }
  return isRepair(input) ? allowedRepair(db, input) : await authoredSingleReviewVerified(db, input) && allowed(input);
}

/** A v4 single-review pass names the exact candidate in its retained paid
 * envelope. Mutable verdict/contract copies cannot borrow a different question.
 * Historical receipts have no authored contract and take their original path. */
async function authoredSingleReviewVerified(db: Prisma.TransactionClient, input: LocalPatchPublicationBinding): Promise<boolean> {
  if (!hasLocalPatchCapability(input.sceneVersion, "integratedQuality")) return true;
  try {
    const receipt = JSON.parse(input.judgeJson ?? "null");
    if (receipt?.authoredReturn === undefined) return true;
    const expected = authoredLocalPatchReviewBinding({ ...input, authoredReturn: receipt.authoredReturn,
      ...(receipt.authoredRecovery ? { authoredRecovery: receipt.authoredRecovery } : {}) }), review = receipt.boardReview;
    if (!expected || !review?.requestKey || !review.fingerprint) return false;
    const worldId = `${input.gameId}:board-wizard`;
    const ledger = await PrismaWorldBudgetStore.forContinuationApprovalTransaction(db).read(worldId);
    const bill = ledger?.snapshot.requests.find(row => row.requestKey === review.requestKey);
    const retained = await new PrismaRetainedPurchaseStore(db).get(worldId, review.requestKey);
    if (!bill || !["settled", "linked"].includes(bill.state) || !("evidence" in bill) || bill.scope !== "judge"
      || bill.operationFingerprint !== review.fingerprint || bill.conflicts.length || !retained?.evidence
      || retained.operationFingerprint !== review.fingerprint || !sameChargeEvidence(retained.evidence, bill.evidence)
      || review.costMicroUsd !== bill.evidence.amountMicroUsd) return false;
    const wire = JSON.parse(retained.bytes.toString());
    const bindings: unknown = wire.authoredReviewBindings;
    if (!Array.isArray(bindings) || bindings.filter(b => b?.hideId === input.hideId).length !== 1
      || bindings.find(b => b?.hideId === input.hideId)?.binding !== expected) return false;
    return wire.costUnknown === false && wire.wireFault === null && wire.finishReason === "stop"
      && wire.raw === review.raw && wire.model === review.model && wire.model === bill.evidence.model
      && wire.requestId === bill.evidence.providerRequestId
      && sameChargeEvidence({ ...bill.evidence, rawUsage: wire.usage }, bill.evidence);
  } catch (error) { propagateWriteConflict(error); return false; }
}

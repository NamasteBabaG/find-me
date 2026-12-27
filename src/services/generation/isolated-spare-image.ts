import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isQaPlacementSet } from "../../../content/detectives/spare-release";
import { placementGuideSchema, PLACEMENT_GUIDE_V2_VERSION } from "../../domain/generation/placement-guide";
import { IMAGE26 } from "../../domain/generation/planner/image26";
import { RETAINED_PURCHASE_VERSION, retainedPayloadDigest, type RetainedPurchase } from "../../domain/generation/retained-purchase";
import { canChooseSpare, spareFailure } from "../../domain/generation/spare-choice";
import { readSingleVisualReview } from "../../domain/generation/single-visual-review";
import { targetHeadEvidenceSchema } from "../../domain/generation/target-head-return";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { sameChargeEvidence, type WorldBudgetRequest, type WorldBudgetSnapshot } from "../../domain/generation/world-budget";
import { localPatchHideForVersion } from "../../domain/scene/local-patch-family-hide";
import { cropOf, maskForHide } from "../../domain/scene/local-patch-hides";
import type { AuthoredLocalPatchReturnContract } from "../../domain/scene/local-patch-return-region";
import { sourcePlacementSha256 } from "../../domain/scene/source-placement-release";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { fixedSourceFailureReceiptSchema } from "../../infra/generation/fixed-source-diagnostics";
import { backgroundPolicyOfIntent, backgroundReviewAnswered, backgroundRoundOfKey } from "./continuity-background";
import { sourceBodyBirthMarkerFor } from "./detectives-operational-policy";
import type { Image26Enrollment } from "./image26-enrollment";
import { isLeanWorld } from "./lean-release";
import { leanSubjectOnlyRefusal } from "./lean-repair";
import { authoredLocalPatchReviewBinding, expectedAuthoredLocalPatchReturn, expectedGuidedLocalPatchReturn } from "./local-patch-authored-return";
import { structuredReceiptMatches, type DualReviewProof } from "./local-patch-dual-evidence";
import { verifiedEmptyImage } from "./local-patch-empty-image";
import { localPatchPublicationGeometryHash } from "./local-patch-publication-policy";
import { RETAINED_RENDER_VERSION } from "./local-patch-render";
import { localPatchPainterRelease } from "./painter-release";
import type { singleMediumReviewPolicyOf } from "./single-medium-policy";
import { DETECTIVE_FAMILY_V2 } from "./source-family-scope";
import { isKingdomAlternate, kingdomGenerationWindowForHide, resolveLocalPatchBoardForGame, selectedSpare, sourceBodyBirthForHide } from "./source-placement-release";
import { subjectPlanOfHide, subjectPlanSha256, subjectUpgradeOf } from "./subject-enrollment";

type Reader = Prisma.TransactionClient;
type Policy = NonNullable<Awaited<ReturnType<typeof singleMediumReviewPolicyOf>>>;
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

type Frame = Pick<AuthoredLocalPatchReturnContract, "hideId" | "source" | "crop" | "child" | "local">;
function guide({ hideId, source, crop, child, local }: Frame, attempt: 2 | 3, policy: Policy) {
  return placementGuideSchema.parse({ version: PLACEMENT_GUIDE_V2_VERSION, hideId, attempt, sceneVersion: policy.sceneVersion,
    sourceSha256: source.sha256, reviewAuthorizationSha256: policy.priorAuthorizationSha256,
    geometrySha256: sha({ crop, child, returned: local }) });
}

const hex = /^[a-f0-9]{64}$/;
function parseStored(text: string | null) {
  try { return JSON.parse(text ?? "null"); } catch { return null; }
}

/** Both paths require the exact two settled purchases and the two different
 * rejected game images. Do not infer either from a row's attempt count. */
async function rejectedImages(db: Reader, gameId: string, ownerId: string, hideId: string,
    row: { rejectedAssetIdsJson: string | null; assetId: string | null }) {
  const assets: unknown = parseStored(row.rejectedAssetIdsJson);
  if (!Array.isArray(assets) || assets.length !== 2 || assets[0] === assets[1] ||
      assets.some(id => typeof id !== "string" || !/^ast_lp_[a-f0-9]{24}$/.test(id)) ||
      row.assetId !== assets[1] || row.rejectedAssetIdsJson !== JSON.stringify(assets)) return null;
  const inventory = await db.asset.findMany({ where: { id: { in: assets }, ownerId, providerRequestId: gameId,
    provider: "local-patch", type: "TARGET_SPRITE", visibility: "GAME", status: "READY", deletedAt: null,
    mimeType: "image/png" }, select: { id: true, storagePath: true, bytes: true } });
  if (inventory.length !== 2 || inventory.some(a => a.storagePath !== "game/" + a.id + ".png")) return null;
  const blobs = await db.fileBlob.findMany({ where: { key: { in: inventory.map(a => a.storagePath) }, contentType: "image/png" } });
  const digests: string[] = [];
  for (const id of assets) {
    const asset = inventory.find(a => a.id === id);
    const blob = blobs.find(b => b.key === asset?.storagePath);
    if (!asset || !blob || blob.data.byteLength !== asset.bytes || !asset.bytes) return null;
    const digest = retainedPayloadDigest(Buffer.from(blob.data));
    if (id !== "ast_lp_" + sha([gameId, hideId, digest]).slice(0, 24)) return null;
    digests.push(digest);
  }
  return digests;
}

/** Only read original, individually billed answers. The projection in the
 * mutable variant is never proof of what the reviewer actually returned. */
async function paidHistory(db: Reader, snapshot: WorldBudgetSnapshot, pin: Image26Enrollment, policy: Policy,
    target: { boardId: string; rowId: string; hideId: string; pose: string; images: string[]; authored?: AuthoredLocalPatchReturnContract },
    choice: NonNullable<NonNullable<ReturnType<typeof selectedSpare>>["choice"]> | undefined) {
  const { worldId } = snapshot, { gameId } = pin, { boardId, rowId, hideId, pose, images } = target;
  const receipts = new PrismaRetainedPurchaseStore(db);
  const answered = await backgroundReviewAnswered(db, gameId);
  let previous;
  for (const attempt of [1, 2] as const) {
    const image = images[attempt - 1]!, f = attempt === 1 ? choice?.first : choice?.second;
    const renderKey = [hideId, pose, "render", attempt].join(":");
    const keys = answered.get(rowId + ":" + image);
    if (keys?.length !== 1) return null;
    const reviewKey = keys[0]!;
    const paint = snapshot.requests.find(r => r.requestKey === renderKey);
    const judge = snapshot.requests.find(r => r.requestKey === reviewKey);
    if (paint?.state !== "settled" || paint.scope !== "image" || paint.origin !== "reserved" ||
        paint.conflicts.length || paint.unknownReasons.length || !hex.test(paint.operationFingerprint) ||
        paint.evidence.model !== pin.model || paint.reserveMicroUsd !== SUNBURST_IMAGE_RESERVE_MICRO_USD ||
        paint.evidence.amountMicroUsd <= 0 || paint.evidence.amountMicroUsd > paint.reserveMicroUsd ||
        judge?.state !== "settled" || judge.scope !== "judge" || judge.origin !== "reserved" ||
        judge.conflicts.length || judge.unknownReasons.length || !hex.test(judge.operationFingerprint) ||
        judge.evidence.model !== policy.model || judge.reserveMicroUsd > 250_000 ||
        judge.evidence.amountMicroUsd <= 0 || judge.evidence.amountMicroUsd > judge.reserveMicroUsd ||
        reviewKey !== "self-repair:board:" + boardId + ":" + judge.operationFingerprint) return null;
    if (f && (f.attempt !== attempt || f.rowId !== rowId || f.hideId !== hideId || f.imageSha256 !== image ||
        f.renderRequestKey !== renderKey || f.renderFingerprint !== paint.operationFingerprint ||
        f.reviewRequestKey !== reviewKey || f.reviewFingerprint !== judge.operationFingerprint ||
        f.identitySha256 !== policy.identitySha256)) return null;
    const raw = await receipts.original(worldId, renderKey);
    if (!raw?.evidence || raw.scope !== "image" || raw.unknownReason !== null ||
        raw.operationFingerprint !== paint.operationFingerprint || !sameChargeEvidence(raw.evidence, paint.evidence) ||
        retainedPayloadDigest(raw.bytes) !== raw.payloadSha256) return null;
    const picture = parseStored(raw.bytes.toString());
    if (picture?.version !== RETAINED_RENDER_VERSION || typeof picture.bytesBase64 !== "string" ||
        !isDeepStrictEqual(picture.authoredReturn, target.authored) ||
        !picture.bytesBase64.length || picture.rejected !== null || picture.failureReceipt !== undefined) return null;
    const round = await backgroundRoundOfKey(db, gameId, worldId, reviewKey);
    if (!round?.submitted || round.claimAt === null || round.cancelAt !== null || round.terminal?.kind !== "outcome" ||
        round.terminal.state !== "answered" || round.terminal.providerStatus !== "completed" || round.terminal.errorCode ||
        round.submitted.responseId !== round.terminal.responseId || judge.evidence.providerRequestId !== round.submitted.responseId ||
        round.claimAt > round.submitted.at || round.submitted.at > round.terminal.at) return null;
    const { intent } = round, { binding } = intent;
    const review = await receipts.original(worldId, reviewKey);
    if (intent.worldId !== worldId || intent.gameId !== gameId || intent.requestKey !== reviewKey ||
        intent.fingerprint !== judge.operationFingerprint || intent.reserveMicroUsd !== judge.reserveMicroUsd ||
        !hex.test(intent.bodySha256) || binding.hideId !== hideId || binding.variantId !== rowId ||
        binding.imageSha256 !== image || !hex.test(binding.geometrySha256) || binding.identitySha256 !== policy.identitySha256 ||
        binding.authoredReviewBinding !== authoredLocalPatchReviewBinding({ ...binding, authoredReturn: target.authored }) ||
        !review?.evidence || review.scope !== "judge" || review.unknownReason !== null ||
        review.operationFingerprint !== intent.fingerprint || !sameChargeEvidence(review.evidence, judge.evidence) ||
        retainedPayloadDigest(review.bytes) !== review.payloadSha256 ||
        !structuredReceiptMatches(review.bytes, backgroundPolicyOfIntent(intent), intent.fingerprint, round.submitted.responseId)) return null;
    const wire = JSON.parse(review.bytes.toString());
    if (wire.authoredReviewBinding !== binding.authoredReviewBinding || readSingleVisualReview(wire.raw)?.doubt !== false) return null;
    previous = { wire, binding, reviewKey, amount: judge.evidence.amountMicroUsd,
      sourceKey: renderKey, fingerprint: paint.operationFingerprint, payload: raw.payloadSha256 };
  }
  return previous;
}

/** Only a read of a concluded, empty third dispatch. The ordinary interruption
 * reader deliberately excludes third attempts. Never issue a recovery grant,
 * settle this charge or infer a failed dispatch from a missing answer. */
export async function isolatedThirdImage(db: Reader, snapshot: WorldBudgetSnapshot, request: WorldBudgetRequest,
    kept: RetainedPurchase, pin: Image26Enrollment, policy: Policy, ownerId: string) {
  const { gameId, version } = pin, { worldId } = snapshot, key = request.requestKey;
  if (!key.endsWith(":render:3") || pin.level !== (version === 12 ? "explorers" : "detectives") || pin.model !== IMAGE26 ||
      !pin.structuredReview || worldId !== gameId + ":board-wizard" || policy.worldId !== worldId ||
      policy.sceneVersion !== version || policy.worldCapMicroUsd !== 6_000_000 || request.state !== "unknown" ||
      request.unknownReasons.length !== 1 || !hex.test(request.operationFingerprint) ||
      kept.version !== RETAINED_PURCHASE_VERSION || kept.recoveredFromPayloadSha256 !== undefined || kept.evidence !== null ||
      request.reserveMicroUsd !== SUNBURST_IMAGE_RESERVE_MICRO_USD || kept.worldId !== worldId ||
      retainedPayloadDigest(kept.bytes) !== kept.payloadSha256 || !verifiedEmptyImage(request, kept)) return null;
  const original = localPatchHideForVersion(key.split(":")[0]!, version);
  if (!original || await localPatchPainterRelease(db, gameId) !== pin.painter) return null;
  const { board: { board: boardId }, hide: { id: hideId, targetId, pose: originalPose } } = original;
  const { board, context } = await resolveLocalPatchBoardForGame(db, gameId, boardId, version);
  const pose = context.primaryPlacement?.profile.hideId === hideId
    ? context.primaryPlacement.profile.replacement.pose : originalPose;
  const selected = selectedSpare(context, hideId), choice = selected?.choice ?? undefined;
  const hide = board?.hides.find(h => h.id === hideId && h.targetId === targetId);
  if (!board || !hide || key !== [hideId, hide.pose, "render", 3].join(":") ||
      isKingdomAlternate(context, hideId) || kingdomGenerationWindowForHide(context, hideId)?.authority.sourceErase) return null;
  if (selected) {
    if (pin.world !== "journey" || version !== 13 || context.release?.version !== DETECTIVE_FAMILY_V2 ||
        context.release.worldSlug !== "journey" || !isQaPlacementSet(context.release.sparePlacementSha256) ||
        !choice || choice.first.kind === "interrupted-first/v1" || choice.requestKey !== key || choice.second.identitySha256 !== policy.identitySha256 ||
        !canChooseSpare(choice.first, choice.second, snapshot.requests.filter(r => r.requestKey !== key), choice.pairPolicy)) return null;
  } else if (pin.source !== "face-crop-v1" || hide.pose !== pose || !await isLeanWorld(db, gameId)) return null;

  const row = await db.targetVariantAsset.findFirst({ where: { variant: "A", targetInstance: { targetId,
    gameScene: { gameId, sceneSlug: boardId, sceneVersion: version } } }, include: { targetInstance: true } });
  if (!row?.judgeJson || row.attempts !== 3 || row.status !== "PENDING" || row.lastError !== null ||
      row.provider !== "local-patch" || row.targetInstance.status !== "FAILED" ||
      !row.assetId || row.targetInstance.spriteAssetId !== row.assetId) return null;
  const birth = sourceBodyBirthForHide(context, hideId);
  const marker = birth ? sourceBodyBirthMarkerFor(birth, row.id, hideId, 3) : undefined;
  const authored = expectedAuthoredLocalPatchReturn(board, hide, version, context);
  const frame = authored ?? { ...expectedGuidedLocalPatchReturn(board, hide, version, context),
    hideId, crop: cropOf(hide), child: maskForHide(hide) };
  const wire = JSON.parse(kept.bytes.toString()), failure = fixedSourceFailureReceiptSchema.parse(wire.failureReceipt);
  if ((version === 13) !== !!authored?.sourcePlacement || failure.imageContentPresent !== false ||
      !kept.bytes.equals(Buffer.from(JSON.stringify({ version: RETAINED_RENDER_VERSION, bytesBase64: null,
        rejected: wire.rejected, failureReceipt: failure, ...(marker ? { sourceBodyBirth: marker } : {}),
        ...(authored ? { authoredReturn: authored } : {}) })))) return null;
  const current = parseStored(row.judgeJson), p = current?.boardReview?.dual as DualReviewProof | undefined;
  if (!p?.quality || current.hide !== hideId || current.pose !== pose || row.judgeJson !== JSON.stringify(current) ||
      current.geometrySha256 !== localPatchPublicationGeometryHash(row) || current.geometrySha256 !== p.geometrySha256 ||
      current.judgedSha256 !== p.imageSha256 || p.hideId !== hideId || p.identitySha256 !== policy.identitySha256 ||
      p.single !== policy.reviewMode || p.sceneVersion !== (version === 13 ? 13 : undefined) ||
      current.reviewState !== "board-review-complete" || current.wireFault !== null ||
      current.qualityDisposition?.state !== "retry" || current.verdict?.verdict !== "fail" ||
      !isDeepStrictEqual(current.authoredReturn, p.authoredReturn) || p.authoredRecovery) return null;
  if (choice && selected) {
    // Attempt 3 on an alternate crop replaced only the guide and appended
    // the immutable choice. Recover the exact signed second decision.
    if (!authored || marker || current.spareChoiceSha256 !== choice.choiceSha256 || !current.authoredReturn ||
        sourcePlacementSha256(current.authoredReturn) !== choice.second.contractSha256 ||
        !isDeepStrictEqual(current.authoredReturn.source, authored.source) ||
        !isDeepStrictEqual(current.authoredReturn.crop, selected.release.profile.originalCrop) ||
        current.authoredReturn.sourcePlacement?.basePlacementSha256 !== authored.sourcePlacement?.basePlacementSha256) return null;
    const { spareChoiceSha256, ...previous } = current;
    if (row.judgeJson !== JSON.stringify({ ...previous, placementGuide: guide(authored, 3, policy), spareChoiceSha256 })) return null;
    const judgeJson = JSON.stringify({ ...previous, placementGuide: guide(previous.authoredReturn, 2, policy) });
    if (sourcePlacementSha256(judgeJson) !== choice.second.receiptSha256 ||
        !isDeepStrictEqual(spareFailure({ id: row.id, attempts: 2, status: "FAILED", judgeJson }, gameId, hideId, pose),
          choice.second)) return null;
  } else {
    // A regular third painting preserves the second decision. Legacy LOW,
    // self-repair, and any unbound recovery have no authority on this path.
    const subject = await subjectUpgradeOf(db, gameId), plan = subjectPlanOfHide(hideId, version, context);
    if (!subject || !plan || subject.ownerId !== ownerId || subject.identitySha256 !== policy.identitySha256 ||
        current.spareChoiceSha256 !== undefined || !isDeepStrictEqual(current.sourceBodyBirth, marker) ||
        !isDeepStrictEqual(current.placementGuide, marker ? undefined : guide(frame, 2, policy)) ||
        !isDeepStrictEqual(current.authoredReturn, authored ?? undefined) || typeof current.measuredFraction !== "number" ||
        !(current.measuredFraction > 0 && current.measuredFraction <= 1) || current.kingdomFallback || current.ownerOneHideRepair ||
        current.selfRepair || current.guidedFrameRecovery || current.nativeMaskTail || current.adaptiveRecovery ||
        current.recoveryComposition || current.recomposition || current.reviewHistory || current.evidenceAttempts ||
        p.subject?.photoSha256 !== subject.photoSha256 || p.subject?.planSha256 !== subjectPlanSha256(plan) ||
        !leanSubjectOnlyRefusal(row.judgeJson, subject.ageYears, version)) return null;
  }
  const images = await rejectedImages(db, gameId, ownerId, hideId, row);
  if (!images || images[1] !== p.imageSha256) return null;
  const proof = await paidHistory(db, snapshot, pin, policy, { boardId, rowId: row.id, hideId, pose, images, authored: p.authoredReturn }, choice);
  const head = targetHeadEvidenceSchema.safeParse(p.quality.headEvidence);
  if (!proof || !head.success || head.data.sourceRequestKey !== proof.sourceKey ||
      head.data.sourceFingerprint !== proof.fingerprint || head.data.sourcePayloadSha256 !== proof.payload ||
      head.data.gameId !== gameId || head.data.hideId !== hideId || head.data.shippingSha256 !== p.imageSha256 ||
      head.data.identitySha256 !== p.identitySha256 || head.data.geometrySha256 !== p.geometrySha256 ||
      proof.binding.geometrySha256 !== p.geometrySha256 ||
      current.boardReview.raw !== proof.wire.raw || p.quality.structuredFault || p.quality.readFault) return null;
  for (const stage of [p.quality, p.continuity, p.subject]) {
    if (!stage || stage.readFault || stage.requestKey !== proof.reviewKey || stage.fingerprint !== proof.wire.fingerprint ||
        stage.wireFault !== null || stage.finishReason !== "stop" || stage.model !== policy.model ||
        stage.raw !== proof.wire.raw || stage.costMicroUsd !== proof.amount || !isDeepStrictEqual(stage.policy, proof.wire.policy))
      return null;
  }
  return { hideId, variantId: row.id, imageSha256: p.imageSha256 };
}

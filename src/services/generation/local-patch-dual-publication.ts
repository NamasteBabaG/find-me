import { propagateWriteConflict } from "../../infra/db/retry-write-conflict";
import { timelineRenderFor } from "./time-travel-runtime";
import { SOURCE_CROWN_COMPOSITION_VERSION } from "../../domain/scene/source-crown-return";
import { RETAINED_WINDOW_VERSION } from '../../domain/generation/retained-window';
import { singleReviewHeadEvidenceMatches } from "./single-review-head-evidence";
import { TARGET_HEAD_VISIBLE_VERSION } from "../../domain/generation/target-head-return";
import { singleMediumReviewPolicyOf } from "./single-medium-policy";
import { QA_FLOWERS_SHA256, QA_SPARES } from "../../../content/detectives/spare-release";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, isSingleVisualReviewVersion, singleVisualReviewEffort, readSingleVisualReviewVersion, readSingleVisualReview } from "../../domain/generation/single-visual-review";
import { isSingleReviewPolicy, isStructuredMediumPolicy } from "../../domain/generation/visual-review-policy";
import { DUAL_VISUAL_REVIEW_V2 } from "./visual-review-release";
import { nativeMaskTailPublicationAuthorized } from "./detectives-completion-budget";
import { ownerArtAttemptAuthorized } from "./owner-art-choice-record";
import { ownerFourthAttemptAuthorized } from "./one-hide-owner-record";
import { singleLowReviewAuthorization as detectivesSingleReviewAuthorization } from "./single-low-policy";
import { hasLocalPatchCapability } from "../../domain/scene/local-patch-family";
import type { Prisma } from "@prisma/client";
import { localPatchRuntimeContinuityVerdict } from "../../domain/scene/local-patch-body-continuity";
import { SELF_REPAIR_COMPOSITION_VERSION, SELF_REPAIR_VERSION, selfRepairDecisionSchema } from "../../domain/scene/local-patch-self-repair";
import { localPatchQualityDisposition, QUALITY_READER_STRICT } from "./local-patch-judge";
import { dualVisualReviewVersion } from "./visual-review-release";
import { qualityStageRaw, qualityStageReader, readContinuityStage, readQualityStage, subjectStageRaw,
  sourceNeighborPublicationMatches, styleReviewMatches, verifiedDualStage, type DualReviewProof } from "./local-patch-dual-evidence";
import { PLAYER_REVIEW_MODE } from "./local-patch-player-review";
import { LOCAL_PATCH_COMPOSITION_VERSION } from "./local-patch-seam";
import { AUTHORED_PATCH_COMPOSITION_VERSION } from "../../domain/scene/local-patch-return-region";
import { AUTHORED_RECOVERY_COMPOSITION_VERSION } from "../../domain/scene/local-patch-authored-recovery";
import { authoredLocalPatchPublicationMatches, authoredLocalPatchReviewBinding } from "./local-patch-authored-return";
import type { LocalPatchPublicationBinding } from "./local-patch-publication-policy";
import { poseOnlyV1Refusal, readSubjectAnswer, readSubjectAnswerV2, SUBJECT_POLICY_V2, SUBJECT_POLICY_VERSION, SUBJECT_READER,
  SUBJECT_READER_V2, subjectPlanFor } from "../../domain/generation/subject-policy";
import { SUBJECT_QUALITY_BUNDLE_VERSION } from "../../domain/generation/subject-quality-bundle";
import { timeEntry } from "../../../content/time-travel/registry";
import { turtle, turtlePrimary } from "../../../content/time-travel/turtle-listener-v1";
import { LISTENER, listenerId, cave } from "../../../content/time-travel/listener-v1";
import { listenerPlan, subjectPlanOfHide, subjectPlanSha256, subjectUpgradeOf, type SubjectUpgradeReceipt } from "./subject-enrollment";
import { isLeanWorld } from "./lean-release";
import { registeredBoardSpares } from "./board-spare-release";
import { TOKYO_SPARE_HIDE, TOKYO_SPARE_PARENT_SHA256, TOKYO_SPARE_WINDOW_SHA256 } from "../../../content/detectives/tokyo-spare-window-v1";
import { gradePlayerArtSeam, hasIllustratedPlayerArtFace, isPlayerArtFinalChoice,
  PLAYER_ART_FAULT_SEVERITY, PLAYER_ART_FINAL_CHOICE_V3, usesPlayerArtDetails } from "../../domain/generation/player-art-faults";
import { playerArtReviewOf, readPlayerArtReviewPin } from "./identity-source-release";

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** An Opus pass alone cannot publish. Re-read BOTH retained answers and their
 * settled receipts on every publication/protection read, not a boolean flag.
 * Each answer is read by the reader its decision names, and only by one its
 * question allows: a stage written before readers were named keeps its
 * historical strict reading, and a re-reading must describe that exact text. */
export async function allowedDualPublication(db: Prisma.TransactionClient, input: LocalPatchPublicationBinding): Promise<boolean> {
  try {
    const version = await dualVisualReviewVersion(db, input.gameId);
    const receipt = JSON.parse(input.judgeJson ?? "null"), review = receipt?.boardReview;
    const proof = review?.dual as DualReviewProof | undefined;
    const single = isSingleVisualReviewVersion(proof?.single);
    const enrolled = await (await import('./image26-enrollment')).image26EnrollmentOf(db, input.gameId);
    if (enrolled && (!single || !proof || enrolled.version !== input.sceneVersion ||
        !!proof.quality.structuredCrowd !== (version === DUAL_VISUAL_REVIEW_V2))) return false;
    if (single && (!proof || !!enrolled !== isStructuredMediumPolicy(proof.quality.policy))) return false;
    const authority = single ? await detectivesSingleReviewAuthorization(db, input.gameId) : null;
    if (proof?.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION && !await singleMediumReviewPolicyOf(db, input.gameId)) return false;
    if (single && (!authority || authority.identitySha256 !== input.identitySha256 || input.sceneVersion !== authority.sceneVersion
      || !proof?.continuity || !proof.subject || !isSingleReviewPolicy(proof.quality.policy)
      || proof.quality.policy.effort !== singleVisualReviewEffort(proof.single!) || readSingleVisualReviewVersion(proof.quality.raw) !== proof.single
      || ![proof.continuity, proof.subject].every(stage => stage.requestKey === proof.quality.requestKey && stage.fingerprint === proof.quality.fingerprint
        && stage.raw === proof.quality.raw && equal(stage.policy, proof.quality.policy) && stage.costMicroUsd === proof.quality.costMicroUsd
        && equal(stage.sourceNeighborReading, proof.quality.sourceNeighborReading))
      // An owner's answer decides its own doubts below (ownerArtPublicationAttempt).
      || receipt.ownerArtChoice === undefined && readSingleVisualReview(proof.quality.raw)?.doubt !== false)) return false;
    if (!single && proof && isSingleReviewPolicy(proof.quality.policy)) return false;
    if (!version || proof?.sceneVersion !== (input.sceneVersion === 13 ? 13 : undefined) || !hasLocalPatchCapability(input.sceneVersion, "integratedQuality") || review?.version !== version || review.effort !== (single ? singleVisualReviewEffort(proof!.single!) : "high")
      || review.assessmentMode !== PLAYER_REVIEW_MODE || review.reviewScope !== "ready-only/v1"
      || !equal(review.reviewedHideIds, [input.hideId]) || receipt.reviewState !== "board-review-complete"
      || receipt.wireFault !== null || receipt.renderFault != null || receipt.judgedSha256 !== input.imageSha256
      || receipt.geometrySha256 !== input.geometrySha256 || proof?.version !== version
      || proof.hideId !== input.hideId || proof.imageSha256 !== input.imageSha256 || proof.geometrySha256 !== input.geometrySha256
      || proof.identitySha256 !== input.identitySha256 || !proof.quality || !proof.continuity) return false;
    if(receipt.compositionVersion===SOURCE_CROWN_COMPOSITION_VERSION&&proof.single!==SINGLE_MEDIUM_VISUAL_REVIEW_VERSION)return false;
    if (!await authoredLocalPatchPublicationMatches(db, input)) return false;
    if (receipt.retainedWindow !== undefined && proof.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION) return false;
    if (receipt.retainedWindow === undefined && input.assetId.startsWith('ast_rsw_')) return false;
    // A visible-head decision publishes only with its measured retention; an older
    // one is first re-read for free (localPatchHeadRetentionUnread), never waived.
    if (proof.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION && proof.quality.headEvidence?.version === TARGET_HEAD_VISIBLE_VERSION
      && proof.quality.headEvidence.retention === undefined) return false;
    const selectionKinds = [receipt.playerArtPair, receipt.playerArtFinalChoice, receipt.ownerArtChoice]
      .filter(value => value !== undefined);
    if (selectionKinds.length > 1) return false;
    const finalArt = receipt.playerArtFinalChoice === undefined ? undefined
      : await (await import("./player-art-final-choice")).playerArtFinalAttempt(db, input);
    const ownerArt = receipt.ownerArtChoice === undefined ? undefined
      : await (await import("./owner-art-choice")).ownerArtPublicationAttempt(db, input);
    if (finalArt === null || ownerArt === null) return false;
    // Under the open rule the owner approved these exact pixels over a doubt. The
    // rule itself was read again above; bills, bindings and pixels are checked as usual.
    const ownerDecided = ownerArt?.open === true;
    // Keep the total on the publication row. The birth marker belongs to
    // the actual paid paint authenticated by playerArtFinalAttempt above.
    // An owner's answer may name an earlier painting than the last one bought.
    const birthInput = ownerArt?.open ? { ...input, attempts: ownerArt.attempt } : finalArt && receipt.sourceBodyBirth !== undefined
      ? { ...input, attempts: finalArt.attempt } : input;
    if (!await ownerFourthAttemptAuthorized(db, input) && !await ownerArtAttemptAuthorized(db, birthInput) && !await nativeMaskTailPublicationAuthorized(db, birthInput)) return false;
    const selectedAttempt = ownerArt?.attempt ?? finalArt?.attempt ?? (receipt.playerArtPair === undefined ? undefined
      : await (await import("./player-art-pair")).playerArtPairAttempt(db, input));
    if (selectedAttempt === null) return false;
    if (proof.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION && !await singleReviewHeadEvidenceMatches(db,
      selectedAttempt === undefined ? input : { ...input, attempts: selectedAttempt }, proof.quality.headEvidence)) return false;
    // A free head pixel correction publishes only as the exact reproduction of its paid sources.
    if (receipt.headPixelCorrection !== undefined && (proof.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
      || !await (await import("./head-pixel-correction")).headPixelCorrectionPublicationMatches(db, input))) return false;
    if (receipt.headPixelCorrection === undefined && input.assetId.startsWith("ast_hpc_")) return false;
    // A free crown tab publishes only as the exact reproduction of its paid sources over its baseline.
    if (receipt.crownTab !== undefined && (proof.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
      || !await (await import("./crown-tab")).crownTabPublicationMatches(db, input))) return false;
    if (receipt.crownTab === undefined && input.assetId.startsWith("ast_ctab_")) return false;
    if (receipt.sourceFigureReturn !== undefined && (proof.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
      || !await (await import('./source-figure-return')).sourceFigurePublicationMatches(db, input))) return false;
    if (receipt.sourceFigureReturn === undefined && input.assetId.startsWith('ast_fgr_')) return false;
    if (!await sourceNeighborPublicationMatches(db, input, proof.quality, finalArt?.finalChoice, ownerDecided)) return false;
    if (!equal(proof.authoredReturn, receipt.authoredReturn) || !equal(proof.authoredRecovery, receipt.authoredRecovery)) return false;
    if (receipt.compositionVersion !== RETAINED_WINDOW_VERSION && receipt.compositionVersion !== LOCAL_PATCH_COMPOSITION_VERSION && receipt.compositionVersion !== AUTHORED_PATCH_COMPOSITION_VERSION && receipt.compositionVersion !== AUTHORED_RECOVERY_COMPOSITION_VERSION && receipt.compositionVersion !== SOURCE_CROWN_COMPOSITION_VERSION) {
      if (receipt.compositionVersion !== SELF_REPAIR_COMPOSITION_VERSION || receipt.selfRepair?.version !== SELF_REPAIR_VERSION
        || receipt.selfRepair.phase !== "awaiting-review" || !selfRepairDecisionSchema.safeParse(receipt.selfRepair.decision).success
        || receipt.recoveryComposition?.outsideChangedPixels !== 0 || receipt.recoveryComposition?.protectedChangedPixels !== 0) return false;
    }
    if (review.compositionVersion !== receipt.compositionVersion) return false;
    const authoredReviewBinding = authoredLocalPatchReviewBinding({ ...input, authoredReturn: proof.authoredReturn, ...(proof.authoredRecovery ? { authoredRecovery: proof.authoredRecovery } : {}) });
    const worldId = `${input.gameId}:board-wizard`;
    // An enrolled world: its continuity may be a background answer, and every appearance
    // also needs its own subject approval. A pass written before the enrollment has none.
    const upgrade = await subjectUpgradeOf(db, input.gameId);
    // A lean world (local-patch-lean/v1) is judged by Sol alone, under its own policies, and is always enrolled.
    const lean = await isLeanWorld(db, input.gameId);
    if (lean && !upgrade) return false;
    if (!await verifiedDualStage(db, worldId, proof.quality, "scene-quality", { allowLean: lean, allowSingle: single, authoredReviewBinding })
      || !await verifiedDualStage(db, worldId, proof.continuity, "head-continuity", { allowBackground: !!upgrade, allowLean: lean, allowSingle: single, authoredReviewBinding })) return false;
    if (upgrade && !await allowedDualSubject(db, worldId, upgrade, proof, ownerDecided ? birthInput : input, lean, single, undefined, ownerDecided)) return false;
    const artPin = proof.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION ? await readPlayerArtReviewPin(db, input.gameId) : undefined;
    const faultSeverity = artPin ? PLAYER_ART_FAULT_SEVERITY : undefined;
    if (!styleReviewMatches(proof.quality, await timelineRenderFor(db, input.gameId, input.hideId)) ||
      proof.quality.faultSeverity !== faultSeverity || proof.quality.playerArtContext !== artPin?.context ||
      proof.continuity.playerArtContext !== (usesPlayerArtDetails(artPin?.context) ? artPin.context : undefined) ||
      receipt.compositionPermission === "pending-game-view-review" && !artPin?.context) return false;
    if (artPin?.context === PLAYER_ART_FINAL_CHOICE_V3 &&
        (!upgrade || !ownerDecided && !hasIllustratedPlayerArtFace(qualityStageRaw(proof.quality), input.hideId))) return false;
    if (isPlayerArtFinalChoice(artPin?.context) && !proof.quality.headEvidence?.sourceBindingVersion &&
        !equal(proof.quality.playerArtSeam, gradePlayerArtSeam(receipt.seam))) return false;
    // Each answer is read by the reader its decision names, never a newer one.
    const quality = ownerArt?.quality ??
      readQualityStage(proof.quality, input.hideId, input.sceneVersion, selectedAttempt !== undefined, finalArt?.finalChoice);
    const continuity = readContinuityStage(proof.continuity, input.hideId, version, proof.quality);
    return review.raw === proof.quality.raw && review.model === proof.quality.model
      && equal(quality, receipt.verdict)
      && localPatchQualityDisposition(quality ?? null, input.sceneVersion, { hideId: input.hideId, reader: qualityStageReader(proof.quality) ?? QUALITY_READER_STRICT }).state === "acceptable"
      && !!continuity && (ownerDecided || localPatchRuntimeContinuityVerdict(continuity).disposition === "pass");
  } catch (error) { propagateWriteConflict(error); return false; }
}

/** Reconstruct the subject plan against the placement that produced this
 * shot. This lookup alone is never authority to approve or publish it. */
export async function publicationSubjectPlan(db: Prisma.TransactionClient,
  input: Pick<LocalPatchPublicationBinding, "gameId" | "sceneVersion" | "hideId" | "variantId" | "attempts" | "identitySha256" | "imageSha256" | "judgeJson">,
  manifest: string | undefined, proof: Pick<DualReviewProof, "single"> & {
    quality: Pick<DualReviewProof["quality"], "requestKey" | "fingerprint">
  }, rankingClaim?: string) {
  const { KINGDOM_FALLBACK_PLACEMENT, KINGDOM_FALLBACK_PLACEMENT_SHA256 } = await import('../../../content/detectives/kingdom/fallback-placement-v1');
  const tokyoProjection = input.sceneVersion === 13 && input.hideId === TOKYO_SPARE_HIDE && manifest === TOKYO_SPARE_WINDOW_SHA256;
  const registered = tokyoProjection ? TOKYO_SPARE_PARENT_SHA256 : manifest;
  const release = [...QA_SPARES, ...registeredBoardSpares()].find(r => r.sha256 === registered);
  const primary = manifest === QA_FLOWERS_SHA256;
  const fallback = manifest === KINGDOM_FALLBACK_PLACEMENT_SHA256;
  const revisedBoard = input.sceneVersion === 13 && input.hideId === listenerId ? cave :
    input.sceneVersion === 12 && turtlePrimary(input.hideId) ? turtle : undefined;
  const listening = revisedBoard && !!manifest &&
    manifest === timeEntry(input.sceneVersion, revisedBoard, LISTENER)?.family.layoutDigest;
  const placement = release || primary || fallback || listening
    ? await (await import('./source-placement-release')).resolveLocalPatchBoardsForGame(db, input.gameId, input.sceneVersion) : undefined;
  if (listening) {
    if (placement?.release?.version !== "time-travel-placement/v1" || placement.release.layout !== LISTENER ||
        placement.manifestSha256 !== manifest || JSON.parse(input.judgeJson ?? "null")?.spareChoiceSha256 !== undefined) return null;
    return listenerPlan(input.hideId);
  }
  if (primary && placement?.primaryPlacement?.profile.hideId !== input.hideId) return null;
  if (fallback && (!placement || input.hideId !== KINGDOM_FALLBACK_PLACEMENT.hideId ||
    !(await import("./source-placement-release")).usesKingdomFallbackPrimary(placement))) return null;
  if ((primary || fallback) && JSON.parse(input.judgeJson ?? "null")?.spareChoiceSha256 !== undefined) return null;
  if (release) {
    const selected = placement?.spares?.find(s => s.release.sha256 === release.sha256);
    if ((selected?.projected ?? selected?.release)?.sha256 !== manifest) return null;
    const choice = selected?.choice;
    if (!choice || choice.second.rowId !== input.variantId || choice.second.hideId !== input.hideId
      || choice.second.identitySha256 !== input.identitySha256 || input.attempts !== 3 && !(input.attempts > 3 && await ownerArtAttemptAuthorized(db, input))
      || proof.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || JSON.parse(input.judgeJson!).spareChoiceSha256 !== choice.choiceSha256
      || [choice.first, choice.second].some(f => f.imageSha256 === input.imageSha256 || f.reviewRequestKey === proof.quality.requestKey)) return null;
  }
  let plan = subjectPlanOfHide(input.hideId, input.sceneVersion, placement);
  if ((primary || fallback) && placement) {
    const { selectedSpare, retainedPrimaryBoard } = await import("./source-placement-release");
    const claim = selectedSpare(placement, input.hideId)?.choice;
    if (claim) {
      // While ranking a failed spare the active board already describes paint 3.
      // Recover the original plan only for a specific reviewed shot of that claim.
      const prior = input.attempts === 1 ? claim.first : input.attempts === 2 ? claim.second : null;
      if (!rankingClaim || claim.choiceSha256 !== rankingClaim || input.sceneVersion !== 13 ||
        proof.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || !prior || prior.kind === "interrupted-first/v1" ||
        prior.attempt !== input.attempts ||
        prior.rowId !== input.variantId || prior.hideId !== input.hideId || prior.identitySha256 !== input.identitySha256 ||
        prior.imageSha256 !== input.imageSha256 || prior.reviewRequestKey !== proof.quality.requestKey ||
        prior.reviewFingerprint !== proof.quality.fingerprint) return null;
      const board = retainedPrimaryBoard(placement, input.hideId);
      const action = fallback ? KINGDOM_FALLBACK_PLACEMENT.fallback.placement.support
        : placement.primaryPlacement?.profile.replacement.placement.support;
      if (!board || !action) return null;
      plan = { ...subjectPlanFor(board, input.hideId), action };
    }
  }
  return plan;
}

/** The subject stage re-read on every publication/protection read: its own settled bill,
 * the enrolled photograph and age, this hide's plan, and an explicit pass of every check its
 * policy decides by: all eight under v1; under v2 the five of who the child is, with no
 * collection refusal. Each stage is read only by its own policy's reader. */
export async function allowedDualSubject(db: Prisma.TransactionClient, worldId: string, upgrade: SubjectUpgradeReceipt, proof: DualReviewProof,
  input: LocalPatchPublicationBinding, lean = false, single = false, rankingClaim?: string, ownerDecided = false): Promise<boolean> {
  const subject = proof.subject;
  const plan = await publicationSubjectPlan(db, input, proof.authoredReturn?.sourcePlacement?.manifestSha256, proof, rankingClaim);
  if (!plan) return false;
  const crown=JSON.parse(input.judgeJson??"null")?.crownReturn;
  if(subject?.recompositionAnchor&&crown===undefined)return false;
  if(crown!==undefined){const repair=await(await import("./published-crown-repair")).publishedCrownRepairOf(db,input.gameId);if(repair?.pin.selected.some(s=>s.rowId===input.variantId)&&!subject?.recompositionAnchor)return false;}
  if(subject?.recompositionAnchor&&!await (await import("./published-crown-repair")).publishedCrownSubjectAnchorMatches(db,input.gameId,input.hideId,subject.recompositionAnchor,upgrade))return false;
  const v2 = subject?.subjectPolicy === SUBJECT_POLICY_V2 && subject.reader === SUBJECT_READER_V2;
  if (!subject || !(v2 || subject.subjectPolicy === SUBJECT_POLICY_VERSION && subject.reader === SUBJECT_READER)
    || !ownerDecided && subject.collectionRefusal !== undefined
    || subject.photoSha256 !== upgrade.photoSha256 || subject.planSha256 !== subjectPlanSha256(plan) || upgrade.identitySha256 !== input.identitySha256) return false;
  const game = await db.game.findUnique({ where: { id: input.gameId }, include: { childProfile: true } });
  if (!game || game.ownerId !== upgrade.ownerId || game.childProfile?.ageYears !== upgrade.ageYears
    || game.childProfile.identityAssetId !== upgrade.identityAssetId) return false;
  if (!await verifiedDualStage(db, worldId, subject, "scene-quality", { allowLean: lean, allowSingle: single,
    authoredReviewBinding: authoredLocalPatchReviewBinding({ ...input, authoredReturn: proof.authoredReturn, ...(proof.authoredRecovery ? { authoredRecovery: proof.authoredRecovery } : {}) }) })) return false;
  // A lean world's subject reading always came with its quality answer (one Sol request).
  if (lean && subject.combined !== SUBJECT_QUALITY_BUNDLE_VERSION) return false;
  if (subject.combined && (!proof.quality.subjectBundle || proof.quality.subjectBundle.version !== subject.combined
    || proof.quality.subjectBundle.photoSha256 !== subject.photoSha256 || proof.quality.subjectBundle.planSha256 !== subject.planSha256
    || (proof.quality.subjectBundle.subjectPolicy ?? SUBJECT_POLICY_VERSION) !== subject.subjectPolicy
    || subject.requestKey !== proof.quality.requestKey || subject.fingerprint !== proof.quality.fingerprint || subject.raw !== proof.quality.raw
    || subject.costMicroUsd !== proof.quality.costMicroUsd || !equal(subject.sourceNeighbors, proof.quality.sourceNeighbors)
    || !equal(subject.sourceNeighborReading, proof.quality.sourceNeighborReading))) return false;
  const expected = { hideId: input.hideId, ageYears: upgrade.ageYears, plan };
  const playerArtReview = proof.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
    ? await playerArtReviewOf(db, input.gameId) : undefined;
  const reading = v2 ? readSubjectAnswerV2(subjectStageRaw(subject, ownerDecided), expected, playerArtReview) : readSubjectAnswer(subjectStageRaw(subject), expected);
  if (!reading.ok || !ownerDecided && reading.disposition !== "pass") return false;
  // A v1 answer about these pixels that a v2 answer replaced may only have refused the pose plan
  // (subject-rejudge/v1): the inner answer of a separate bundle, and any answer kept as superseded.
  const v1Admits = (raw: string | null) => {
    const old = readSubjectAnswer(raw, expected);
    return old.ok && (old.disposition === "pass" || poseOnlyV1Refusal(old));
  };
  const bundle = proof.quality.subjectBundle;
  if (bundle && !subject.combined) {
    const inner = subjectStageRaw({ raw: proof.quality.raw, combined: SUBJECT_QUALITY_BUNDLE_VERSION,
      ...(proof.quality.sourceNeighbors ? { sourceNeighbors: proof.quality.sourceNeighbors } : {}) });
    if (bundle.subjectPolicy === SUBJECT_POLICY_V2) {
      const own = readSubjectAnswerV2(inner, expected);
      if (!own.ok || own.disposition !== "pass") return false;
    } else if (!v1Admits(inner)) return false;
  }
  const superseded = proof.supersededSubject;
  if (superseded && (superseded.subjectPolicy !== SUBJECT_POLICY_VERSION || superseded.reader !== SUBJECT_READER
    || superseded.photoSha256 !== upgrade.photoSha256 || superseded.planSha256 !== subjectPlanSha256(plan) || !v1Admits(subjectStageRaw(superseded)))) return false;
  return true;
}

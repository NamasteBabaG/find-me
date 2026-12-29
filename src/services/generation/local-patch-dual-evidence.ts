import { boardReviewKey } from "../../domain/scene/board-review-key";
import { isStorybookRender, matchesStorybookLevel, type StorybookRender, type TimeRender } from "../../domain/generation/time-render";
import { propagateWriteConflict } from "../../infra/db/retry-write-conflict";
import type { NativeDetailEvidence } from "../../domain/generation/native-detail";
import { BOUND_SUBJECT_QUALITY_ENVELOPE_READER, BOUND_SUBJECT_QUALITY_ENVELOPE_READER_V2, readBoundSubjectQualityEnvelopeV2, readExactOuterPair,
  readSubjectQualityEnvelopeWith, type BoundSubjectQualityEnvelopeReader } from "../../domain/generation/bound-subject-quality-envelope";
import { targetHeadReturnDecision, TARGET_HEAD_VISIBLE_VERSION, type TargetHeadEvidence } from "../../domain/generation/target-head-return";
import { scaleReading,SCALE_READER,targetPaintSpeck,type ScaleReading } from '../../domain/generation/play-scale-reading';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, readSingleVisualReviewVersion, readSingleVisualReview, type SingleVisualReviewVersion } from "../../domain/generation/single-visual-review";
import { SINGLE_LOW_REVIEW_POLICIES, SINGLE_MEDIUM_REVIEW_POLICIES, BOUNDED_SINGLE_MEDIUM_REVIEW_POLICIES, isSingleReviewPolicy, isSingleMediumReviewPolicy } from "../../domain/generation/visual-review-policy";
import { STRUCTURED_MEDIUM_POLICIES, isStructuredMediumPolicy } from "../../domain/generation/visual-review-policy";
import { structuredMediumFault, structuredMediumTarget, type StructuredMediumFault } from "../../domain/generation/structured-medium-review";
import { BACKGROUND_REVIEW_TRANSPORT } from "../../domain/generation/background-review-round";
import { duplicates } from "../../domain/generation/planner/evidence";
import type { Prisma } from "@prisma/client";
import type { AuthoredLocalPatchReturnContract, AuthoredLocalPatchRecoveryContract } from "../../domain/scene/local-patch-return-region";
import type { VisualReviewPolicy } from "../../domain/generation/visual-review-policy";
import { LEAN_REVIEW_POLICIES, visualReviewPolicy } from "../../domain/generation/visual-review-policy";
import {
  CONTINUITY_READER_BOUNDED, CONTINUITY_READER_CROWD, CONTINUITY_READER_STRICT, localPatchRuntimeContinuityVerdict,
  readLocalPatchBodyContinuity, type ContinuityReader, type ContinuityReadFault, type ContinuityReading,
} from "../../domain/scene/local-patch-body-continuity";
import type { EvidenceStrategy } from "../../domain/scene/local-patch-evidence-policy";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { sha256Bytes } from "./fixed-sprite";
import { sameChargeEvidence, type WorldChargeEvidence } from "./world-budget";
import { DUAL_VISUAL_REVIEW_V2, DUAL_VISUAL_REVIEW_V3, DUAL_VISUAL_REVIEW_VERSION, isDualVisualReviewVersion, type DualVisualReviewVersion } from "./visual-review-release";
import { QUALITY_FAULT_LOCATION_MAX, QUALITY_READER_LOCATED_V2, QUALITY_READER_STRICT, QUALITY_READERS, localPatchQualityDisposition,
  answerFaultRows, parseLocalPatchVerdict, type LocalPatchVerdict, type QualityReader } from "./local-patch-judge";
import { parseVisualSceneVerdicts } from "./visual-review";
import { gradePlayerArtSeam, isPlayerArtFinalChoice, playerArtContextSchema, PLAYER_ART_FAULT_SEVERITY, PLAYER_ART_FINAL_CHOICE_V2,
  PLAYER_ART_FINAL_CHOICE_V3, PLAYER_ART_FINAL_FABRIC, readPlayerArtFinalFabricQuality, readPlayerArtQuality,
  usesPlayerArtDetails, type PlayerArtContext, type PlayerArtSeamGrade } from "../../domain/generation/player-art-faults";
import { finalPlayerArtFabricRemnant, provenPlayerArtSourceRemnant, readPlayerArtContinuity } from "../../domain/generation/player-art-continuity";
import { readPlayerArtReviewPin } from "./identity-source-release";
import { PLAYER_REVIEW_MODE } from "./local-patch-player-review";
import type { SUBJECT_POLICY_V2, SUBJECT_POLICY_VERSION, SUBJECT_READER, SUBJECT_READER_V2, SubjectCheck, SubjectRepairCodeV2 } from "../../domain/generation/subject-policy";
import { SUBJECT_QUALITY_BUNDLE_VERSION, readSubjectQualityBundle, type SubjectQualityBundleBinding } from "../../domain/generation/subject-quality-bundle";
import { collectionVarietyApplies } from "../../domain/generation/collection-variety-exhausted";

import { readSourceNeighborQualityBundle, type SourceNeighborQualityBundleBinding } from "../../domain/generation/source-neighbor-quality-bundle";
import { isDeepStrictEqual } from 'node:util';
import { readQuestionBoundSourceNeighborEnvelope } from "../../domain/generation/bound-source-neighbor-envelope";
import { BOUND_SOURCE_CONTRACT_READER, boundSourceNeighborReadingMarkerSchema, readQuestionBoundSourceContractEnvelope,
  type BoundSourceNeighborReadingMarker as BoundSourceNeighborReading } from "../../domain/generation/bound-source-contract-envelope";
import { BOUND_SOURCE_SUBJECT_ECHO_READER, readQuestionBoundSubjectEchoEnvelope } from "../../domain/generation/bound-source-subject-echo-envelope";
import { SOURCE_NEIGHBOR_BUNDLE_VERSION, SOURCE_NEIGHBOR_POLICY, SOURCE_NEIGHBOR_READER, SOURCE_NEIGHBOR_GAMEPLAY_POLICY, SOURCE_NEIGHBOR_GAMEPLAY_READER, type SourceNeighborContract } from "../../domain/scene/local-patch-source-neighbors";
import { KINGDOM_GAMEPLAY_NEIGHBOR_REVIEW } from '../../domain/generation/kingdom-generation';
import { resolveLocalPatchBoardsForGame, sourcePlacementForHide, sourcePlacementManifestForHide, kingdomReviewEvidenceForContext, type TrustedSourcePlacementContext } from "./source-placement-release";
import { authoredLocalPatchSourceNeighborContract, type AuthoredLocalPatchReceipt } from "./local-patch-authored-return";

/** Only the prospectively pinned, annotated appearance carries this envelope.
 * Its metadata is a reading aid; publication independently resolves its authority. */
export type SourceNeighborQualityEvidence = { readonly manifestSha256: string;
  readonly binding: SourceNeighborQualityBundleBinding; readonly contract: SourceNeighborContract };
export function sourceNeighborQualityEvidence(context: TrustedSourcePlacementContext, hideId: string, candidateSha256: string,
  receipt: AuthoredLocalPatchReceipt): SourceNeighborQualityEvidence | undefined {
  const entry = sourcePlacementForHide(context, hideId);
  if (!entry?.sourceNeighbors) return undefined;
  const prepared = authoredLocalPatchSourceNeighborContract(entry, receipt);
  if (!prepared || !context.manifestSha256) throw Error("SOURCE_NEIGHBOR: annotated placement has no authoritative contract");
  const gameplay = kingdomReviewEvidenceForContext(context, hideId) === KINGDOM_GAMEPLAY_NEIGHBOR_REVIEW;
  return { manifestSha256: sourcePlacementManifestForHide(context,hideId)!, contract: prepared.contract,
    binding: { version: SOURCE_NEIGHBOR_BUNDLE_VERSION,
      ...(gameplay ? { policy: SOURCE_NEIGHBOR_GAMEPLAY_POLICY, reader: SOURCE_NEIGHBOR_GAMEPLAY_READER }
        : { policy: SOURCE_NEIGHBOR_POLICY, reader: SOURCE_NEIGHBOR_READER }),
      contractSha256: prepared.contractSha256, candidateSha256 } };
}
/** One immutable raw document is retained. Unwrap the new envelope explicitly,
 * then let the original quality and subject readers decide their own documents. */
/** The stage's own question binding for its quality-subject document: a quality
 * stage names it directly, a subject stage through its combined labels. */
type SubjectBoundStage = { subjectBundle?: SubjectQualityBundleBinding; combined?: string; photoSha256?: string; planSha256?: string; subjectPolicy?: string };
function questionSubjectBinding(stage: SubjectBoundStage): SubjectQualityBundleBinding | undefined {
  if (stage.subjectBundle) return stage.subjectBundle;
  if (stage.combined !== SUBJECT_QUALITY_BUNDLE_VERSION || !stage.photoSha256 || !stage.planSha256) return undefined;
  return { version: SUBJECT_QUALITY_BUNDLE_VERSION, photoSha256: stage.photoSha256, planSha256: stage.planSha256,
    ...(stage.subjectPolicy === "local-patch-subject/v2" ? { subjectPolicy: "local-patch-subject/v2" as const } : {}) };
}
type SourceNeighborStage = { raw: string | null; sourceNeighbors?: SourceNeighborQualityEvidence; policy?: VisualReviewPolicy;
  sourceNeighborReading?: BoundSourceNeighborReading; requestKey?: string; fingerprint?: string } & SubjectBoundStage;
export function readSourceNeighborQualityStage(stage: SourceNeighborStage) {
  const raw = stage.policy && isSingleReviewPolicy(stage.policy) ? readSingleVisualReview(stage.raw)?.assessment ?? null : stage.raw;
  if (stage.sourceNeighborReading !== undefined) {
    const marker = boundSourceNeighborReadingMarkerSchema.safeParse(stage.sourceNeighborReading);
    if (!marker.success || !stage.sourceNeighbors || marker.data.sourceRequestKey !== stage.requestKey
      || marker.data.sourceFingerprint !== stage.fingerprint || marker.data.rawSha256 !== sha256Bytes(Buffer.from(stage.raw ?? ""))) return null;
    const expected = { contract: stage.sourceNeighbors.contract, binding: stage.sourceNeighbors.binding };
    return marker.data.version === BOUND_SOURCE_CONTRACT_READER ? readQuestionBoundSourceContractEnvelope(raw, expected)
      : marker.data.version === BOUND_SOURCE_SUBJECT_ECHO_READER ? readQuestionBoundSubjectEchoEnvelope(raw, expected, questionSubjectBinding(stage))
      : readQuestionBoundSourceNeighborEnvelope(raw, expected);
  }
  return stage.sourceNeighbors ? readSourceNeighborQualityBundle(raw, { contract: stage.sourceNeighbors.contract, binding: stage.sourceNeighbors.binding }) : null;
}
function sourceNeighborAssessmentRaw(stage: SourceNeighborStage, acceptUnresolved = false): string | null {
  if (!stage.sourceNeighbors) return stage.policy && isSingleReviewPolicy(stage.policy) ? readSingleVisualReview(stage.raw)?.assessment ?? null : stage.raw;
  const reading = readSourceNeighborQualityStage(stage);
  return reading?.ok && (acceptUnresolved || reading.sourceNeighbors.disposition !== "unresolved") ? reading.assessment.raw : null;
}
/** The companion and actual source geometry are re-resolved on every publication
 * read, including direct dual-policy reads. Cached pass flags and copied metadata
 * cannot stand in for the named wrapper in the actual retained paid answer. */
export async function sourceNeighborPublicationMatches(db: Prisma.TransactionClient, input: { gameId: string; sceneVersion: number;
  hideId: string; imageSha256: string; judgeJson: string | null; variantId?: string }, stage: QualityStage | undefined,
  finalChoice?: FinalArtQualityMode, ownerDecided = false): Promise<boolean> {
  try {
    if(stage?.scaleReading!==undefined){
      const j=JSON.parse(input.judgeJson??'null'),m=j?.sourceBodyGapFill??j?.rankedPainting;
      if(input.sceneVersion!==13||m?.gameId!==input.gameId||m.hideId!==input.hideId||m.candidateSha256!==input.imageSha256
        ||input.variantId&&m.rowId!==input.variantId||!isDeepStrictEqual(stage.scaleReading,scaleReading(j)))return false;
    }
    const context = await resolveLocalPatchBoardsForGame(db, input.gameId, input.sceneVersion);
    if (!sourcePlacementForHide(context, input.hideId)?.sourceNeighbors) return stage?.sourceNeighbors === undefined && stage?.sourceNeighborReading === undefined;
    const receipt = JSON.parse(input.judgeJson ?? "null") as AuthoredLocalPatchReceipt;
    const expected = sourceNeighborQualityEvidence(context, input.hideId, input.imageSha256, receipt);
    if (!expected) return stage?.sourceNeighbors === undefined && stage?.sourceNeighborReading === undefined;
    if (!stage || JSON.stringify(stage.sourceNeighbors) !== JSON.stringify(expected)) return false;
    if (stage.sourceNeighborReading !== undefined) {
      const marker = boundSourceNeighborReadingMarkerSchema.safeParse(stage.sourceNeighborReading);
      if (!marker.success || !input.variantId) return false;
      const proof = JSON.parse(input.judgeJson ?? 'null')?.boardReview?.dual as DualReviewProof | undefined;
      if (!proof) return false;
      const { authenticateBoundSourceNeighborReading } = await import('./bound-source-neighbor-reading');
      const reading = await authenticateBoundSourceNeighborReading(db, { gameId: input.gameId, worldId: input.gameId + ':board-wizard', stage,
        binding: { hideId: input.hideId, variantId: input.variantId, imageSha256: input.imageSha256, geometrySha256: proof.geometrySha256,
          identitySha256: proof.identitySha256, ...(proof.authoredReturn ? { authoredReviewBinding: (await import('./local-patch-authored-return')).authoredLocalPatchReviewBinding(proof)! } : {}) },
        questionBodySha256: marker.data.questionBodySha256 });
      if (!reading || !isDeepStrictEqual(reading, marker.data)) return false;
    }
    const reading = readSourceNeighborQualityStage(stage);
    if (ownerDecided) return !!reading?.ok;
    if (finalChoice === PLAYER_ART_FINAL_FABRIC) return !!readFinalPlayerArtFabric(stage, input.hideId) &&
      (await readPlayerArtReviewPin(db, input.gameId))?.context === PLAYER_ART_FINAL_CHOICE_V3;
    return !!reading?.ok && (reading.sourceNeighbors.disposition === "pass" ||
      stage.scaleReading?.version===SCALE_READER&&targetPaintSpeck(expected.contract,reading.sourceNeighbors,stage.headEvidence,stage.raw)
        &&readQualityStage(stage,input.hideId,input.sceneVersion)?.verdict==='pass' ||
      usesPlayerArtDetails(stage.playerArtContext) && provenPlayerArtSourceRemnant(expected.contract, reading.sourceNeighbors,
        readPlayerArtStageDetails(stage, input.hideId), stage.headEvidence, stage.raw) &&
        (await readPlayerArtReviewPin(db, input.gameId))?.context === stage.playerArtContext);
  } catch (error) { propagateWriteConflict(error); return false; }
}
/** A later reading of the SAME retained answer: recorded beside the original,
 * never in place of it, and bound to its request, fingerprint and exact text. */
export type ContinuityReReading = {
  readonly version: "continuity-reading/v1"; readonly reader: ContinuityReader; readonly previousReader: ContinuityReader;
  readonly sourceRequestKey: string; readonly sourceFingerprint: string; readonly rawSha256: string;
  readonly disposition: "pass" | "repair" | "unresolved"; readonly reason: string; readonly readAt: string;
};
/** The same, for a retained scene-quality answer. */
export type QualityReReading = {
  readonly version: "quality-reading/v1"; readonly reader: QualityReader; readonly previousReader: QualityReader;
  readonly sourceRequestKey: string; readonly sourceFingerprint: string; readonly rawSha256: string;
  readonly disposition: "acceptable" | "retry" | "unresolved"; readonly readAt: string;
};
/** One paid role's retained answer, as bought. */
export type DualStageBase = { requestKey: string; fingerprint: string; attempt: number;
  policy: VisualReviewPolicy; raw: string | null; model: string | null; finishReason: string | null;
  wireFault: string | null; costMicroUsd: number;
  /** The recovery variant of the question, when it was not the standard one. */
  strategy?: EvidenceStrategy;
  /** Named lossless envelope reading; absent on all historical decisions. */
  envelopeReader?: BoundSubjectQualityEnvelopeReader;
  /** An independently authenticated later reading of the same immutable source-neighbor answer. */
  sourceNeighborReading?: BoundSourceNeighborReading;
  /** Why the answer could not be used: a code and a JSON path, never answer text. */
  readFault?: ContinuityReadFault | null };
/** Each role names the reader that decided it. Absent on stages written before readers were named. */
export type ContinuityStage = DualStageBase & { reader?: ContinuityReader; reading?: ContinuityReReading;
  playerArtContext?: typeof PLAYER_ART_FINAL_CHOICE_V2 | typeof PLAYER_ART_FINAL_CHOICE_V3 };
export type QualityStage = DualStageBase & { reader?: QualityReader; reading?: QualityReReading; subjectBundle?: SubjectQualityBundleBinding;
  sourceNeighbors?: SourceNeighborQualityEvidence; headEvidence?: TargetHeadEvidence; nativeDetailEvidence?: NativeDetailEvidence; scaleReading?:ScaleReading;
  structuredFault?: StructuredMediumFault; structuredCrowd?: true; faultSeverity?: typeof PLAYER_ART_FAULT_SEVERITY;
  playerArtContext?: PlayerArtContext; playerArtSeam?: PlayerArtSeamGrade; styleReview?: StorybookRender };

/** The stage records a reading rule, not its authority. Recheck the immutable
 * render selection before choosing a saved picture and again at publication. */
export function styleReviewMatches(stage: QualityStage, render: TimeRender | undefined) {
  return isStorybookRender(render)
    ? stage.styleReview === render && stage.playerArtContext === PLAYER_ART_FINAL_CHOICE_V3
    : stage.styleReview === undefined;
}
/** An enrolled world's subject review (subject-policy.ts): an Opus HIGH answer about the
 * same pixels against the owned photograph and the canonical face, bound to both and to the plan.
 * A v1 stage is read by subject-read/v1 for good; a v2 stage (local-patch-subject/v2) by v2. */
export type SubjectStage = DualStageBase & { subjectPolicy: typeof SUBJECT_POLICY_VERSION | typeof SUBJECT_POLICY_V2;
  reader: typeof SUBJECT_READER | typeof SUBJECT_READER_V2;
  photoSha256: string; planSha256: string;
  recompositionAnchor?: import("./published-crown-repair").CrownSubjectAnchor;
  /** Check codes a refusal named, for the next painting's fixed repair line; never answer text. */
  failedChecks?: (SubjectCheck | SubjectRepairCodeV2)[]; combined?: typeof SUBJECT_QUALITY_BUNDLE_VERSION;
  sourceNeighbors?: SourceNeighborQualityEvidence;
  /** v2 only: why the collection refused an appearance that passed its own checks (subjectCollectionRefusal). */
  collectionRefusal?: string };
export type DualReviewStage = ContinuityStage | QualityStage | SubjectStage;
export type DualReviewProof = { version: DualVisualReviewVersion; hideId: string;
  /** New Detective proof only; absent on every historical proof and v12 binding. */
  sceneVersion?: 13;
  /** These fields project one retained paid document; they are not independent calls. */
  single?: SingleVisualReviewVersion;
  imageSha256: string; geometrySha256: string; identitySha256: string;
  /** Only v4 authored windows; also part of both immutable paid questions. */
  authoredReturn?: AuthoredLocalPatchReturnContract;
  authoredRecovery?: AuthoredLocalPatchRecoveryContract;
  quality: QualityStage; continuity: ContinuityStage | null;
  /** Present only in an enrolled world; absent on every historical proof. */
  subject?: SubjectStage | null;
  /** A v1 answer bought before local-patch-subject/v2 about these same pixels, read under v1 and refused for the
   * pose plan alone, kept beside the v2 answer that decided instead (subject-rejudge/v1). Never an approval. */
  supersededSubject?: SubjectStage };

/** The reader new scene-quality answers are decided by, under either pinned question. */
export const CURRENT_QUALITY_READER: QualityReader = QUALITY_READER_LOCATED_V2;
/** A free re-reading of a refused answer can only help when the current reader reads
 * more of it. v1-located and v2 parse alike, so an answer refused by v1-located is
 * never re-read for nothing; a strict refusal still is. */
export const qualityReaderReadsMore = (current: QualityReader, previous: QualityReader | undefined) =>
  QUALITY_FAULT_LOCATION_MAX[current] > (QUALITY_FAULT_LOCATION_MAX[previous ?? QUALITY_READER_STRICT] ?? Infinity);

/** The reader that decided a quality stage: its re-reading, its own record, or the strict historical one. */
export function qualityStageReader(stage: Pick<QualityStage, "reader" | "reading">): QualityReader | null {
  const reader = stage.reading?.reader ?? stage.reader ?? QUALITY_READER_STRICT;
  return (QUALITY_READERS as readonly string[]).includes(reader) ? reader : null;
}

/** Only a complete, coherent V2 anatomy reading can support an incidental-art detail. */
function playerArtStageReading(stage: QualityStage, hideId: string, reader: ContinuityReader) {
  if (!usesPlayerArtDetails(stage.playerArtContext) || !isStructuredMediumPolicy(stage.policy) ||
      stage.structuredFault !== undefined || stage.reading !== undefined) return null;
  const read = readPlayerArtContinuity(stage.raw, hideId, reader);
  if (!read?.continuity.ok || !stage.sourceNeighbors) return read;
  const details = read.details.filter(detail => detail.kind === "fabric-remnant" && detail.neighbor);
  if (details.length !== 1) return read;
  const neighbors = readSourceNeighborQualityStage(stage);
  if (!neighbors?.ok || !provenPlayerArtSourceRemnant(stage.sourceNeighbors.contract, neighbors.sourceNeighbors,
      details, stage.headEvidence, stage.raw)) return read;
  const where = details[0]!.where;
  const subjects = read.continuity.people.filter(person => person.faults.some(fault => fault.where === where));
  const person = subjects.length === 1 ? subjects[0] : undefined;
  if (!person || person.state !== "broken" || !person.visibleBody || person.headConnection !== "connected" ||
      person.faults.length !== 1 || person.faults[0]?.kind !== "other-anatomy") return read;
  // The same complete trace tagged the measured source chip as its only
  // anatomy fault. A separate cut, support fault or unclear head still wins.
  return { ...read, continuity: { ...read.continuity, people: read.continuity.people.map(entry => entry === person
    ? { ...person, state: "coherent" as const, faults: [] } : entry) } };
}

export function readPlayerArtStageDetails(stage: QualityStage, hideId: string) {
  const read = playerArtStageReading(stage, hideId, stage.structuredCrowd ? CONTINUITY_READER_CROWD : CONTINUITY_READER_BOUNDED);
  return read && localPatchRuntimeContinuityVerdict(read.continuity).disposition === "pass" ? read.details : [];
}

export function readFinalPlayerArtFabric(stage: QualityStage, hideId: string) {
  if (stage.playerArtContext !== PLAYER_ART_FINAL_CHOICE_V3 || !stage.sourceNeighbors || stage.structuredFault !== undefined ||
      stage.reading || stage.sourceNeighborReading || readSingleVisualReview(stage.raw)?.doubt !== false) return null;
  const anatomy = readPlayerArtContinuity(stage.raw, hideId,
    stage.structuredCrowd ? CONTINUITY_READER_CROWD : CONTINUITY_READER_BOUNDED, true);
  if (!anatomy || localPatchRuntimeContinuityVerdict(anatomy.continuity).disposition !== "pass") return null;
  const neighbors = readSourceNeighborQualityStage(stage);
  if (!neighbors?.ok) return null;
  const remnant = finalPlayerArtFabricRemnant(stage.sourceNeighbors.contract, neighbors.sourceNeighbors,
    anatomy.details, stage.headEvidence, stage.raw);
  const raw = remnant && readPlayerArtFinalFabricQuality(qualityStageRaw(stage), hideId, remnant.annotation);
  return remnant && raw ? { ...remnant, raw } : null;
}

/** The whole structured answer to this picture's own question, with no recorded fault. */
export function structuredStageComplete(stage: QualityStage, hideId: string): boolean {
  try {
    return !!stage.headEvidence && !!stage.subjectBundle && stage.structuredFault === undefined &&
      !structuredMediumFault(stage.raw, structuredMediumTarget(hideId, stage.headEvidence, stage.structuredCrowd === true, stage.sourceNeighbors,
        stage.faultSeverity === PLAYER_ART_FAULT_SEVERITY ? true : undefined,
        usesPlayerArtDetails(stage.playerArtContext) ? true : undefined,
        stage.playerArtContext === PLAYER_ART_FINAL_CHOICE_V3 ? true : undefined));
  } catch { return false; }
}

type FinalArtQualityMode = boolean | "rank-primary-finish" | typeof PLAYER_ART_FINAL_FABRIC;

/** A retained quality answer read exactly as its decision was made, or null. A
 * re-reading must still describe this exact answer and agree with itself. */
export function readQualityStage(stage: QualityStage, hideId: string, sceneVersion = 12, acceptNoticeable = false,
  finalChoice: FinalArtQualityMode = false): LocalPatchVerdict | null {
  const reader = qualityStageReader(stage);
  if (!reader || !visualStageReadable(stage) ||
    stage.faultSeverity !== undefined && (stage.faultSeverity !== PLAYER_ART_FAULT_SEVERITY || !isStructuredMediumPolicy(stage.policy)) ||
    stage.playerArtContext !== undefined && (!playerArtContextSchema.safeParse(stage.playerArtContext).success ||
      stage.faultSeverity !== PLAYER_ART_FAULT_SEVERITY)) return null;
  const needsSeamGrade = isPlayerArtFinalChoice(stage.playerArtContext) && !stage.headEvidence?.sourceBindingVersion;
  if (needsSeamGrade ? !stage.playerArtSeam || !isDeepStrictEqual(gradePlayerArtSeam(stage.playerArtSeam), stage.playerArtSeam)
    : stage.playerArtSeam !== undefined) return null;
  if (stage.styleReview !== undefined && !matchesStorybookLevel(stage.styleReview, sceneVersion)) return null;
  if (finalChoice && (!needsSeamGrade || stage.reading)) return null;
  if (isStructuredMediumPolicy(stage.policy) && !structuredStageComplete(stage, hideId)) return null;
  const raw = qualityStageRaw(stage);
  // A deterministic authored composition already used verified paid pixels.
  // A second paint is not justified by a located, harmless prop detail alone.
  // Identity, actual boundary breaks, head and continuity still decide below.
  const tolerateNoticeable = acceptNoticeable || stage.headEvidence?.sourceBindingVersion !== undefined;
  const details = readPlayerArtStageDetails(stage, hideId);
  const fabric = finalChoice === PLAYER_ART_FINAL_FABRIC ? readFinalPlayerArtFabric(stage, hideId) : null;
  if (finalChoice === PLAYER_ART_FINAL_FABRIC && !fabric) return null;
  const quality = fabric?.raw ?? (stage.faultSeverity === PLAYER_ART_FAULT_SEVERITY
    ? readPlayerArtQuality(raw, hideId, tolerateNoticeable, stage.playerArtContext, finalChoice === true, details, !!finalChoice, stage.styleReview) : raw);
  let verdict = parseVisualSceneVerdicts(quality, [hideId], sceneVersion, "ready-only/v1", PLAYER_REVIEW_MODE, reader)[hideId] ?? null;
  const neighbors = readSourceNeighborQualityStage(stage);
  if (neighbors && (!neighbors.ok || neighbors.sourceNeighbors.disposition === "unresolved")) return null;
  const ranked=sceneVersion===13&&stage.scaleReading?.version===SCALE_READER&&verdict?.verdict==='pass'
    &&verdict.childComplete==='pass'&&verdict.pictureWhole==='pass'&&'severeSeam' in verdict&&verdict.severeSeam==='pass'
    &&'neighborsIntact' in verdict&&verdict.neighborsIntact==='pass';
  const allowedRemnant = neighbors?.ok && details.length > 0 && stage.sourceNeighbors &&
    provenPlayerArtSourceRemnant(stage.sourceNeighbors.contract, neighbors.sourceNeighbors,
      details.filter(detail => tolerateNoticeable || detail.severity === "cosmetic"), stage.headEvidence, stage.raw);
  if (verdict && neighbors?.ok && neighbors.sourceNeighbors.disposition === "repair" && !allowedRemnant && !fabric &&
    !(ranked&&stage.sourceNeighbors&&targetPaintSpeck(stage.sourceNeighbors.contract,neighbors.sourceNeighbors,stage.headEvidence,stage.raw))) {
    const wire = Object.fromEntries(Object.entries(verdict).filter(([key]) =>
      !["claimedVerdict", "verdictOverridden", "downgraded", "contradicted", "unclassified"].includes(key)));
    const locations = neighbors.sourceNeighbors.faults.filter(f => !["unsure", "mapping-contradiction"].includes(f.code)).map(f => {
      const heads = stage.sourceNeighbors!.contract.neighbors.filter(n => f.sourceIds.includes(n.sourceId))
        .map(n => n.sourceId + " head=" + JSON.stringify(n.head)).join("; ");
      const after = neighbors.sourceNeighbors.answer.neighbors.filter(n => f.sourceIds.includes(n.sourceId)).flatMap(n => n.after)
        .map(a => a.ref + "=" + JSON.stringify(a.rect)).join("; ");
      return { check: "neighborsIntact", where: ("SOURCE_NEIGHBOR " + f.code + ": BEFORE " + heads + "; AFTER " + after).slice(0, 300) };
    });
    verdict = parseLocalPatchVerdict({ ...wire, neighborsIntact: "fail", verdict: "fail",
      reason: "Source comparison found a duplicated, fragmented or damaged source neighbor",
      faults: [...locations, ...answerFaultRows(verdict.faults)].slice(0, 16) }, sceneVersion, reader);
  }
  if (readSingleVisualReviewVersion(stage.raw) === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION) {
    const head = targetHeadReturnDecision(stage.raw, stage.headEvidence,ranked?SCALE_READER:undefined);
    if (head.disposition === "unresolved") return null;
    if (verdict && head.disposition === "repair") {
      const wire = Object.fromEntries(Object.entries(verdict).filter(([key]) =>
        !["claimedVerdict", "verdictOverridden", "downgraded", "contradicted", "unclassified"].includes(key)));
      verdict = parseLocalPatchVerdict({ ...wire, verdict:"fail",childComplete:"fail",pictureWhole:"fail",reason:head.reason,
        faults:[{check:"childComplete",where:head.reason},...answerFaultRows(verdict.faults)].slice(0,16) },sceneVersion,reader);
    }
  }
  const reading = stage.reading;
  if (reading && acceptNoticeable && !readQualityStage(stage, hideId, sceneVersion)) return null;
  if (reading && !acceptNoticeable && (reading.version !== "quality-reading/v1" || reading.previousReader !== (stage.reader ?? QUALITY_READER_STRICT)
    || reading.reader === reading.previousReader || reading.sourceRequestKey !== stage.requestKey
    || reading.sourceFingerprint !== stage.fingerprint || reading.rawSha256 !== sha256Bytes(Buffer.from(stage.raw ?? ""))
    || reading.disposition !== localPatchQualityDisposition(verdict, sceneVersion, { hideId, reader }).state)) return null;
  return verdict;
}

export function qualityStageRaw(stage: Pick<QualityStage, "raw" | "subjectBundle" | "sourceNeighbors" | "sourceNeighborReading"> & {
  requestKey?: string; fingerprint?: string; policy?: VisualReviewPolicy; envelopeReader?: string }, acceptUnresolved = false): string | null {
  const raw = sourceNeighborAssessmentRaw(stage, acceptUnresolved);
  if (!stage.subjectBundle) return stage.envelopeReader === undefined ? raw : null;
  if (stage.subjectBundle.version !== SUBJECT_QUALITY_BUNDLE_VERSION) return null;
  if (stage.envelopeReader === undefined) return readSubjectQualityBundle(raw)?.quality ?? null;
  return stage.policy && isSingleMediumReviewPolicy(stage.policy)
    ? readSubjectQualityEnvelopeWith(stage.envelopeReader, raw, stage.subjectBundle)?.quality ?? null : null;
}
export function subjectStageRaw(stage: Pick<SubjectStage, "raw" | "combined" | "sourceNeighbors" | "sourceNeighborReading"> & {
  requestKey?: string; fingerprint?: string;
  policy?: VisualReviewPolicy; envelopeReader?: string; photoSha256?: string; planSha256?: string; subjectPolicy?: string;
}, acceptUnresolved = false): string | null {
  const raw = sourceNeighborAssessmentRaw(stage, acceptUnresolved);
  if (stage.envelopeReader === undefined) return stage.combined === undefined ? raw : stage.combined === SUBJECT_QUALITY_BUNDLE_VERSION
    ? readSubjectQualityBundle(raw)?.subject ?? null : null;
  if (!stage.policy || !isSingleMediumReviewPolicy(stage.policy)
    || stage.combined !== SUBJECT_QUALITY_BUNDLE_VERSION || stage.subjectPolicy !== "local-patch-subject/v2"
    || !stage.photoSha256 || !stage.planSha256) return null;
  return readSubjectQualityEnvelopeWith(stage.envelopeReader, raw, { version: stage.combined, photoSha256: stage.photoSha256,
    planSha256: stage.planSha256, subjectPolicy: stage.subjectPolicy })?.subject ?? null;
}

/** Which readers may decide an answer to each pinned question. The strict
 * reader remains the reading of every historical v1 stage that names none. */
export const CONTINUITY_READERS_FOR: Readonly<Record<DualVisualReviewVersion, readonly ContinuityReader[]>> = Object.freeze({
  [DUAL_VISUAL_REVIEW_VERSION]: [CONTINUITY_READER_STRICT, CONTINUITY_READER_BOUNDED],
  [DUAL_VISUAL_REVIEW_V2]: [CONTINUITY_READER_CROWD],
  // v3 asks v1's continuity question; its stages always name their reader.
  [DUAL_VISUAL_REVIEW_V3]: [CONTINUITY_READER_BOUNDED],
});
/** The reader new answers to each question are decided by. */
export const CURRENT_CONTINUITY_READER: Readonly<Record<DualVisualReviewVersion, ContinuityReader>> = Object.freeze({
  [DUAL_VISUAL_REVIEW_VERSION]: CONTINUITY_READER_BOUNDED,
  [DUAL_VISUAL_REVIEW_V2]: CONTINUITY_READER_CROWD,
  [DUAL_VISUAL_REVIEW_V3]: CONTINUITY_READER_BOUNDED,
});

export function visualStageReadable(stage: Pick<DualReviewStage, "policy" | "model" | "wireFault" | "finishReason">) {
  return !stage.wireFault && stage.model === stage.policy.model
    && stage.finishReason === (stage.policy.provider === "anthropic" ? "end_turn" : "stop");
}

/** The reader that decided a stage: its re-reading, its own record, or the strict historical one. */
export function continuityStageReader(stage: Pick<ContinuityStage, "reader" | "reading">, version: DualVisualReviewVersion): ContinuityReader | null {
  const reader = stage.reading?.reader ?? stage.reader ?? (version === DUAL_VISUAL_REVIEW_VERSION ? CONTINUITY_READER_STRICT : null);
  return reader && CONTINUITY_READERS_FOR[version].includes(reader) ? reader : null;
}

/** Read a retained continuity stage exactly as its decision was made. A
 * re-reading must still describe this exact answer and agree with itself. */
export function readContinuityStage(stage: ContinuityStage, hideId: string, version: DualVisualReviewVersion,
  quality?: QualityStage): ContinuityReading | null {
  const reader = continuityStageReader(stage, version);
  if (!reader || !visualStageReadable(stage)) return null;
  if (stage.playerArtContext !== undefined) {
    if (!usesPlayerArtDetails(stage.playerArtContext) || !isStructuredMediumPolicy(stage.policy) || stage.reading) return null;
    if (quality?.playerArtContext === stage.playerArtContext && quality.requestKey === stage.requestKey &&
        quality.fingerprint === stage.fingerprint && quality.policy.version === stage.policy.version && quality.raw === stage.raw)
      return playerArtStageReading(quality, hideId, reader)?.continuity ?? null;
    return readPlayerArtContinuity(stage.raw, hideId, reader)?.continuity ?? null;
  }
  const raw = isSingleReviewPolicy(stage.policy) ? readSingleVisualReview(stage.raw)?.continuity ?? null : stage.raw;
  const read = readLocalPatchBodyContinuity(raw, [`${hideId}:people`], reader);
  const reading = stage.reading;
  if (reading) {
    const verdict = localPatchRuntimeContinuityVerdict(read);
    if (reading.version !== "continuity-reading/v1" || reading.previousReader !== (stage.reader ?? CONTINUITY_READER_STRICT)
      || reading.reader === reading.previousReader || reading.sourceRequestKey !== stage.requestKey
      || reading.sourceFingerprint !== stage.fingerprint || reading.rawSha256 !== sha256Bytes(Buffer.from(stage.raw ?? ""))
      || reading.disposition !== verdict.disposition || reading.reason !== verdict.reason) return null;
  }
  return read;
}

/**
 * A FAILED appearance whose complete, transport-clean answer was decided by a
 * reader its question no longer uses. Such an answer can be decided again for
 * free, once; the re-reading is recorded beside it and never repeated.
 *
 * - Continuity: the anatomy answer was refused by the strict 600-character reader.
 * - Quality alone: the Opus answer itself was refused by the strict reader, so no
 *   anatomy question was ever bought. Only a refusal qualifies (a readable strict
 *   verdict reads the same under every reader), and only when the current reader
 *   does NOT find it acceptable: a re-read pass would still need its anatomy
 *   question, which is never free, so it stays with the paid evidence route.
 */
/** Scheduling only: this exact MEDIUM answer already contains all three paid
 * roles, and only redundant matching metadata made its canonical envelope
 * unreadable, or its visible-head evidence predates measured retention. The
 * service still verifies the original bill, pixels and every role before
 * recording any changed decision. No new question is authorized. */
export function localPatchBoundEnvelopeUndecided(row: { status: string; attempts?: number; lastError?: string | null; judgeJson?: string | null }): boolean {
  if (localPatchHeadRetentionUnread(row) || localPatchVarietyExhaustedUndecided(row) || localPatchSourceNeighborEchoUndecided(row)) return true;
  if (row.status !== "FAILED" || !row.lastError?.startsWith("quality-unresolved:")) return false;
  try {
    const receipt = JSON.parse(row.judgeJson ?? "null"), p = receipt?.boardReview?.dual as DualReviewProof | undefined;
    if (receipt?.reviewState !== "board-review-complete" || p?.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
      || !p.quality || !p.continuity || !p.subject || p.quality.envelopeReader !== p.subject.envelopeReader
      || isStructuredMediumPolicy(p.quality.policy)
      || p.quality.envelopeReader !== undefined && p.quality.envelopeReader !== BOUND_SUBJECT_QUALITY_ENVELOPE_READER
        && p.quality.envelopeReader !== BOUND_SUBJECT_QUALITY_ENVELOPE_READER_V2
      || !p.quality.subjectBundle || !isSingleMediumReviewPolicy(p.quality.policy) || !visualStageReadable(p.quality)
      || p.imageSha256 !== receipt.judgedSha256 || p.geometrySha256 !== receipt.geometrySha256 || p.hideId !== receipt.hide) return false;
    const raw = sourceNeighborAssessmentRaw(p.quality);
    const previous = p.quality.envelopeReader === undefined ? readSubjectQualityBundle(raw)
      : readSubjectQualityEnvelopeWith(p.quality.envelopeReader, raw, p.quality.subjectBundle);
    const current = readBoundSubjectQualityEnvelopeV2(raw, p.quality.subjectBundle)
      ?? (!p.quality.sourceNeighbors ? readExactOuterPair(raw, p.quality.subjectBundle) : null);
    if (!current || JSON.stringify(previous) === JSON.stringify(current)) return false;
    const q = p.quality, s = p.subject, bundle = q.subjectBundle;
    if (!bundle) return false;
    return [p.continuity,s].every(v=>v.raw===q.raw && v.requestKey===q.requestKey && v.fingerprint===q.fingerprint
      && JSON.stringify(v.policy)===JSON.stringify(q.policy) && visualStageReadable(v))
      && s.photoSha256===bundle.photoSha256 && s.planSha256===bundle.planSha256
      && s.subjectPolicy===bundle.subjectPolicy;
  } catch { return false; }
}

/** Scheduling only. Adoption still reconstructs the original paid question and
 * authenticates all roles, its settled bill and terminal round before any write. */
export function localPatchSourceNeighborEchoUndecided(row: { status: string; lastError?: string | null; judgeJson?: string | null }): boolean {
  if (row.status !== 'FAILED' || !row.lastError?.startsWith('quality-unresolved:')) return false;
  try {
    const j = JSON.parse(row.judgeJson ?? 'null'), p = j?.boardReview?.dual as DualReviewProof | undefined;
    if (j?.reviewState !== 'board-review-complete' || p?.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
      || !p.quality?.sourceNeighbors || p.quality.sourceNeighborReading !== undefined || !p.continuity || !p.subject
      || isStructuredMediumPolicy(p.quality.policy)
      || !isSingleMediumReviewPolicy(p.quality.policy) || !visualStageReadable(p.quality)
      || p.imageSha256 !== j.judgedSha256 || p.geometrySha256 !== j.geometrySha256 || p.hideId !== j.hide
      || ![p.continuity, p.subject].every(s => s.requestKey === p.quality.requestKey && s.fingerprint === p.quality.fingerprint
        && s.raw === p.quality.raw && s.sourceNeighborReading === undefined && visualStageReadable(s))) return false;
    const outer = readSingleVisualReview(p.quality.raw);
    if (!outer || outer.doubt) return false;
    const expected = { contract: p.quality.sourceNeighbors.contract, binding: p.quality.sourceNeighbors.binding };
    return !!readQuestionBoundSourceNeighborEnvelope(outer.assessment, expected)
      || !!readQuestionBoundSourceContractEnvelope(outer.assessment, expected)
      || p.quality.envelopeReader === BOUND_SUBJECT_QUALITY_ENVELOPE_READER_V2
        && !!readQuestionBoundSubjectEchoEnvelope(outer.assessment, expected, p.quality.subjectBundle);
  } catch { return false; }
}

/** Scheduling only: a committed visible-head PASS whose head evidence predates
 * measured retention (head-retention/v1). Its exact settled all-role MEDIUM
 * document is read once more, free, with the derived measurement: the paid bytes,
 * prompt, fingerprint, intent and charge are untouched, the prior receipt joins
 * reviewHistory, and the measured reading cannot schedule itself again. */
export function localPatchHeadRetentionUnread(row: { status: string; judgeJson?: string | null }): boolean {
  if (row.status !== "GENERATED") return false;
  try {
    const receipt = JSON.parse(row.judgeJson ?? "null"), p = receipt?.boardReview?.dual as DualReviewProof | undefined, head = p?.quality?.headEvidence;
    return receipt?.reviewState === "board-review-complete" && p?.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
      && !!p.quality && !!p.continuity && !!p.subject && head?.version === TARGET_HEAD_VISIBLE_VERSION && head.retention === undefined
      && p.imageSha256 === receipt.judgedSha256 && p.geometrySha256 === receipt.geometrySha256 && p.hideId === receipt.hide
      && [p.continuity, p.subject].every(v => v.raw === p.quality.raw && v.requestKey === p.quality.requestKey && v.fingerprint === p.quality.fingerprint);
  } catch { return false; }
}

/** Scheduling only (collection-variety-exhausted/v1): an appearance whose repair
 * cycles are spent, refused ONLY by the collection's variety rule although its
 * exact settled all-role MEDIUM answer passed every check. That paid document is
 * read once more, free, under the rule that no longer refuses a last chance. */
export function localPatchVarietyExhaustedUndecided(row: { status: string; attempts?: number; judgeJson?: string | null }): boolean {
  if (row.status !== "FAILED" || typeof row.attempts !== "number") return false;
  try {
    const receipt = JSON.parse(row.judgeJson ?? "null"), p = receipt?.boardReview?.dual as DualReviewProof | undefined, faults: unknown = receipt?.verdict?.faults;
    return receipt?.reviewState === "board-review-complete" && p?.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
      && !!p.quality && !!p.continuity && !!p.subject && typeof p.subject.collectionRefusal === "string"
      && JSON.stringify(p.subject.failedChecks) === JSON.stringify(["collectionVariety"])
      && receipt.verdict?.verdict === "fail" && Array.isArray(faults) && faults.length > 0
      && faults.every(f => typeof f?.where === "string" && f.where.startsWith("SUBJECT collectionVariety: "))
      && p.imageSha256 === receipt.judgedSha256 && p.geometrySha256 === receipt.geometrySha256 && p.hideId === receipt.hide
      && [p.continuity, p.subject].every(v => v.raw === p.quality.raw && v.requestKey === p.quality.requestKey && v.fingerprint === p.quality.fingerprint)
      && !collectionVarietyApplies({ attempts: row.attempts, judgeJson: row.judgeJson ?? null });
  } catch { return false; }
}

export function localPatchRetainedAnswerUndecided(row: { status: string; attempts?: number; lastError?: string | null; judgeJson?: string | null }): boolean {
  if (localPatchBoundEnvelopeUndecided(row)) return true;
  try {
    const receipt = JSON.parse(row.judgeJson ?? "null"), review = receipt?.boardReview, proof = review?.dual as DualReviewProof | undefined;
    if (!proof || row.status !== "FAILED" || !row.lastError?.startsWith("quality-unresolved:") || receipt?.reviewState !== "board-review-complete"
      || !isDualVisualReviewVersion(review?.version) || proof.version !== review.version || !proof.quality
      || proof.quality.structuredFault && isStructuredMediumPolicy(proof.quality.policy)
      || proof.imageSha256 !== receipt.judgedSha256) return false;
    if (!proof.continuity) {
      if (receipt.verdict !== null || proof.quality.reading || !visualStageReadable(proof.quality)
        || !qualityReaderReadsMore(CURRENT_QUALITY_READER, proof.quality.reader)) return false;
      const verdict = parseVisualSceneVerdicts(proof.quality.raw, [proof.hideId], proof.sceneVersion ?? 12, "ready-only/v1", PLAYER_REVIEW_MODE, CURRENT_QUALITY_READER)[proof.hideId] ?? null;
      return localPatchQualityDisposition(verdict, proof.sceneVersion ?? 12, { hideId: proof.hideId, reader: CURRENT_QUALITY_READER }).state !== "acceptable";
    }
    if (proof.continuity.reading) return false;
    return visualStageReadable(proof.quality) && visualStageReadable(proof.continuity)
      && (proof.continuity.reader ?? CONTINUITY_READER_STRICT) !== CURRENT_CONTINUITY_READER[proof.version];
  } catch { return false; }
}

/** Scheduling hint only. The paid review still verifies all durable evidence,
 * pixels, questions and ownership; this helper never approves or dispatches. */
export function localPatchContinuityPending(row: { status: string; judgeJson?: string | null }): boolean {
  if (row.status !== "GENERATED") return false;
  try {
    const receipt = JSON.parse(row.judgeJson ?? "null"), proof = receipt?.dualQualityCheckpoint as DualReviewProof | undefined;
    if (!proof || receipt.boardReview || !isDualVisualReviewVersion(proof.version) || !proof.quality || proof.continuity
      || proof.hideId !== receipt.hide || proof.imageSha256 !== receipt.judgedSha256 || proof.geometrySha256 !== receipt.geometrySha256) return false;
    const reader = qualityStageReader(proof.quality), verdict = readQualityStage(proof.quality, proof.hideId, proof.sceneVersion ?? 12);
    return reader !== null && localPatchQualityDisposition(verdict, proof.sceneVersion ?? 12, { hideId: proof.hideId, reader }).state === "acceptable";
  } catch { return false; }
}

/** Only a complete, uniquely identified response can be used for a structured
 * verdict. Check both newly bought and recovered bytes against the settled id. */
export function structuredReceiptMatches(bytes: Buffer, policy: VisualReviewPolicy, fingerprint: string, responseId: string) {
  try {
    const text = bytes.toString(), wire = JSON.parse(text);
    const fields = ['verdict', 'raw', 'usage', 'requestId', 'model', 'finishReason', 'wireFault', 'costUnknown', 'policy',
      'fingerprint', 'transport', 'authoredReviewBinding', 'responseId', 'providerStatus', 'servedServiceTier'];
    return !duplicates(text) && isStructuredMediumPolicy(policy) && Object.keys(wire).every(k => fields.includes(k)) &&
      wire.transport === BACKGROUND_REVIEW_TRANSPORT && wire.providerStatus === 'completed' && wire.wireFault === null &&
      wire.verdict === null && typeof wire.raw === 'string' && !!wire.usage && typeof wire.usage === 'object' &&
      !Array.isArray(wire.usage) && ['default', 'flex'].includes(wire.servedServiceTier) &&
      wire.requestId === responseId && wire.responseId === responseId && /^resp_[A-Za-z0-9_-]{1,200}$/.test(responseId) &&
      wire.costUnknown === false && wire.fingerprint === fingerprint && wire.model === policy.model && wire.finishReason === 'stop' &&
      JSON.stringify(wire.policy) === JSON.stringify(policy);
  } catch { return false; }
}

/**
 * Proof that a stage is the answer that was actually paid for: the world's own
 * settled bill, the retained envelope and the stage agree in every field. Pure
 * read: it never reserves, settles or dispatches, so it can decide a stored
 * answer even when the world has no capacity left for a new one.
 */
export async function verifiedDualStage(db: Prisma.TransactionClient, worldId: string, stage: DualReviewStage,
  role: "scene-quality" | "head-continuity",
  /** An enrolled world's continuity may also be the background question's answer; a lean world's
   * (local-patch-lean/v1) answers are its own Sol policies of this role, at either tier. */
  options: { allowBackground?: boolean; allowLean?: boolean; allowSingle?: boolean; authoredReviewBinding?: string } = {}): Promise<{ bytes: Buffer; evidence: WorldChargeEvidence } | null> {
  const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const allowed = [visualReviewPolicy(role, "high"), ...(options.allowBackground && role === "head-continuity"
    ? [visualReviewPolicy(role, "high", undefined, "responses-background")] : []),
    ...(options.allowLean ? LEAN_REVIEW_POLICIES.filter(policy => policy.role === role) : []),
    ...(options.allowSingle ? [...SINGLE_LOW_REVIEW_POLICIES, ...SINGLE_MEDIUM_REVIEW_POLICIES, ...BOUNDED_SINGLE_MEDIUM_REVIEW_POLICIES,
      ...STRUCTURED_MEDIUM_POLICIES] : [])];
  if (!allowed.some(policy => equal(stage.policy, policy)) || !visualStageReadable(stage)
    || !Number.isSafeInteger(stage.attempt) || stage.attempt < 1
    || !stage.fingerprint || boardReviewKey(stage.requestKey)?.fingerprint !== stage.fingerprint) return null;
  const ledger = await PrismaWorldBudgetStore.forContinuationApprovalTransaction(db).read(worldId);
  if (!ledger) return null;
  const bill = ledger.snapshot.requests.find(r => r.requestKey === stage.requestKey);
  const retained = await new PrismaRetainedPurchaseStore(db).get(worldId, stage.requestKey);
  if (!bill || !["settled", "linked"].includes(bill.state) || !("evidence" in bill) || bill.scope !== "judge"
    || bill.operationFingerprint !== stage.fingerprint || bill.evidence.model !== stage.policy.model
    || bill.evidence.providerNamespace !== `${stage.policy.provider}:find-me-existing`
    || !retained?.evidence || retained.operationFingerprint !== stage.fingerprint
    || !sameChargeEvidence(retained.evidence, bill.evidence) || stage.costMicroUsd !== bill.evidence.amountMicroUsd) return null;
  let wire: DualReviewStage & { costUnknown?: boolean; authoredReviewBinding?: unknown };
  try { wire = JSON.parse(retained.bytes.toString()); } catch { return null; }
  if (isStructuredMediumPolicy(stage.policy) && (bill.conflicts.length || bill.unknownReasons.length ||
      !structuredReceiptMatches(retained.bytes, stage.policy, stage.fingerprint, bill.evidence.providerRequestId))) return null;
  if (wire.authoredReviewBinding !== options.authoredReviewBinding
    || options.authoredReviewBinding !== undefined && !/^[a-f0-9]{64}$/.test(options.authoredReviewBinding)
    || wire.costUnknown !== false || wire.fingerprint !== stage.fingerprint || !equal(wire.policy, stage.policy)
    || wire.raw !== stage.raw || wire.model !== stage.model || wire.wireFault !== stage.wireFault
    || wire.finishReason !== stage.finishReason) return null;
  return { bytes: retained.bytes, evidence: retained.evidence };
}

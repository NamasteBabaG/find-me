import { NATIVE_DETAIL_REPAIR_DIRECTION, nativeDetailEvidenceSchema, type NativeDetailEvidence } from "../../domain/generation/native-detail";
import { paintSendKey } from "../../domain/generation/parallel-paint-key";
import { sourceHeadMarkerSchema, sourceHeadAuthorityForPlacement, sourceHeadHash, sourceHeadPaintDirection,
  type SourceHeadMarker, type SourceHeadAuthority } from '../../domain/generation/source-head-recovery';
import { sourceHeadMaskPng, applySourceHeadPixels } from './source-head-pixels';
import { journeyHeadMarkerSchema, journeyHeadAuthorityFor, journeyHeadHash, journeyHeadPaintDirection, JOURNEY_SUNBURST_HEAD_PAINTER, JOURNEY_SUNBURST_HEAD_HIDE_ID, type JourneyHeadMarker, type JourneyHeadAuthority } from '../../domain/generation/journey-source-head';
import { JOURNEY_SUNBURST_TAIL_VERSION } from '../../domain/generation/journey-sunburst-tail';
import { journeyHeadMaskPng, applyJourneyHeadPixels } from './journey-source-head-recovery';
import { normalizeJourneyHeadProviderPng } from './journey-head-provider-frame';
import { sourceHeadJoinMarkerSchema, type SourceHeadJoinMarker } from '../../domain/generation/source-head-join';
import { wholeSourceContextMarkerSchema, type WholeSourceContextMarker } from "../../domain/generation/whole-source-context-purchase";
import { assertWholeSourceContextPlan, WHOLE_SOURCE_CONTEXT_VERSION, type WholeSourceContextPlan } from "../../domain/scene/whole-source-context";
import { prepareWholeSourceContextPixels, extractWholeSourceContextShipping } from "./whole-source-context-pixels";
import { wholeSourceContextPrompt } from "./whole-source-context-prompt";
import { WHOLE_SOURCE_CONTEXT_IMAGE_RESERVE } from "./whole-source-context-pin";
import { wholeSourceContextImagePolicy } from "../../infra/generation/openai-local-patch";
import { sourceBodyMarkerSchema, sourceBodyDirections, sourceBodyOverlay, SOURCE_BODY_REPAIR_VERSION, type SourceBodyMarker } from '../../domain/scene/source-body-repair';
import { sourceBodyMaskPng, applySourceBodyPixels } from './source-body-repair-compose';
import { kingdomFallbackRecoveryFrom, kingdomGenerationWindowForHide, sourceBodyForHide, sourceBodyBirthForHide } from './source-placement-release';
import { retainedWindowAuthorityFor } from '../../../content/detectives/retained-window-v1';
import { protectRetainedWindowPaintAlpha, retainedWindowSourceEraseEdit } from '../../domain/generation/retained-window';
import { sourceBodyBirthMarkerSchema, type SourceBodyBirthMarker } from '../../domain/generation/detectives-operational-policy';
import { nativeMaskTailMarkerSchema, nativeMaskTailDirections, nativeMaskTailEditRegion, type NativeMaskTailMarker } from "../../domain/generation/native-mask-tail";
import { GUIDED_FRAME_RECOVERY_VERSION, guidedFrameGeometry, guidedFrameOverlay, guidedFrameDirections, parseGuidedFrameMarker, guidedFrameVersionMatches, type GuidedFrameMarker } from '../../domain/generation/guided-frame-recovery';
import { PLACEMENT_GUIDE_V2_VERSION, placementGuideSchema, placementGuideDirections, placementGuideEditableRect, type PlacementGuide } from "../../domain/generation/placement-guide";
import { localPatchPlacementGuidePixels, localPatchPlacementGuideV2Pixels } from "./local-patch-placement-guide";
import { hasLocalPatchCapability } from "../../domain/scene/local-patch-family";
import { isCollectionVersion } from "../../domain/scene/local-patch-versions";
import { SUBJECT_PAINTER_V2, SUBJECT_PAINTER_V3, SUBJECT_PAINTER_V4, isPlanLedPainter, type SubjectPainterVersion } from "../../domain/generation/subject-painter";
import { localPatchReturnRegion, authoredLocalPatchReturnContract, AUTHORED_PATCH_COMPOSITION_VERSION, type AuthoredLocalPatchReturnContract, type LocalPatchCompositionVersion } from "../../domain/scene/local-patch-return-region";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { playerReviewEnabled } from "./local-patch-player-review";
import {
  LOCAL_PATCH_CROP, type LocalPatchBoard, type LocalPatchHide, cropOf, maskForHide,
} from "../../domain/scene/local-patch-hides";
import { analysePatchSeam, applyLocalPatch, composeBoundedLocalPatch, LOCAL_PATCH_COMPOSITION_VERSION, type LocalPatchCompositionPermission, type SeamReport } from "./local-patch-seam";
import {
  LOCAL_PATCH_JUDGE, localPatchJudgeSettings, judgeLocalPatch, localPatchJudgePrompt, parseLocalPatchVerdict,
  type JudgeWireFault, type LocalPatchJudgeRequest, type LocalPatchJudgeResult, type LocalPatchVerdict,
} from "./local-patch-judge";
import { judgeCharge } from "../../infra/generation/judge";
import { LOCAL_PATCH_POSE_WORDING, LOCAL_PATCH_PROMPT_VERSION, LOCAL_PATCH_BOARD_DRAWN_PROMPT_VERSION, LOCAL_PATCH_FIVE_PROMPT_VERSION, LOCAL_PATCH_CANONICAL_PROMPT_VERSION, LOCAL_PATCH_AGE_PROMPT_VERSION, LOCAL_PATCH_IDENTITY_LOCK_PROMPT_VERSION, LOCAL_PATCH_INTEGRATED_PROMPT_VERSION, LOCAL_PATCH_REFERENCE_NEUTRAL_PROMPT_VERSION, LOCAL_PATCH_BOARD_PAINT_PROMPT_VERSION, localPatchPrompt, type LocalPatchRepairCheck, type LocalPatchPaintRecipe } from "./local-patch-prompt";
import { purchaseOnce, type PurchaseInput, type PurchaseLedger, type RetainedPurchaseStore, type RetainedPurchase } from "./paid-operation";
import { LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, LOCAL_PATCH_PHOTO_REFERENCE_MODE, LOCAL_PATCH_IMAGE_POLICY, LOCAL_PATCH_LOW_IMAGE_POLICY, LOCAL_PATCH_SUNBURST_IMAGE_POLICY, localPatchRenderPolicySha256, type LocalPatchPurchase, type LocalPatchReferenceMode, type LocalPatchRenderInput, type LocalPatchSubmission } from "../../infra/generation/openai-local-patch";
import { sameLocalPatchSubmission } from "../../infra/generation/bounded-local-patch-edit";
import type { BudgetJson, WorldChargeEvidence } from "./world-budget";
import { isLocalPatchAdvisoryVersion, isLocalPatchAgeVersion, isLocalPatchStrictVersion } from "../../domain/scene/local-patch-catalog";
import type { LocalPatchRecoveryDirective } from "../../domain/scene/local-patch-recovery-directive";
import { adaptiveRecoveryPrompt, type AdaptiveRecoveryPlan } from "./local-patch-adaptive-recovery";
import { selfRepairDecisionSchema, selfRepairRenderInstructions, type SelfRepairDecision } from "../../domain/scene/local-patch-self-repair";
import { retainedRestylePrompt } from "./local-patch-restyle";
import { ageBodyRequestDirections, LOCAL_PATCH_AGE_BODY_PROMPT_VERSION, LOCAL_PATCH_AGE_BODY_PROP_PROMPT_VERSION, LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION, LOCAL_PATCH_FOREGROUND_PROMPT_VERSION, referenceNeutralHairDirections } from "./local-patch-prompt";
import { foregroundForPinnedPrompt, foregroundPlanConflict, foregroundRecord, occludeLocalPatch, type LocalPatchForegroundRecord } from "./local-patch-foreground";
import { assertAuthoredLocalPatchPlacement, assertAuthoredLocalPatchRecoveryGeometry, expectedAuthoredLocalPatchReturn, expectedGuidedLocalPatchReturn } from "./local-patch-authored-return";
import { assertTrustedSourcePlacementContext, sourcePlacementForHide, type TrustedSourcePlacementContext } from "./source-placement-release";
import { authoredRecoveryDiagnosisSchema, type AuthoredRecoveryDiagnosis } from "../../domain/scene/local-patch-authored-recovery";
import { prepareSourceNeighborContract } from "../../domain/scene/local-patch-source-neighbors";
import { fixedSourceFailureReceiptSchema, type FixedSourceFailureReceipt } from "../../infra/generation/fixed-source-diagnostics";

/**
 * One paid attempt at one hide, out of the scripts and into the product.
 *
 * Cut the crop, build the mask the pose needs, buy one render, check the seam,
 * composite only the declared rectangle, and judge the result once.
 *
 * BOTH purchases go through `purchaseOnce`, which is the point rather than
 * tidiness. The scripts budgeted the render and left the judgement outside, so a
 * ledger read 29.60c for a round that had cost 38.85c - and they kept the bytes
 * after settling rather than before, so an interruption between paying and
 * writing left money spent with nothing to show for it. One boundary means a
 * judgement is a purchase like any other, the bytes and the bill are retained
 * together before the ledger is settled, and a replay has to prove it is the
 * same operation before it may answer.
 *
 * A replayed judgement is RE-DERIVED from the retained reply rather than read
 * from a stored verdict. The rules have been corrected more than once - a fault
 * nobody could route, a check saying `unsure` beside a described defect - and
 * re-deriving is how those corrections reach answers already paid for, free.
 */

type PreparedBoundedRender = {
  readonly submission?: LocalPatchSubmission;
  /** One provider dispatch of the prepared request, with only its timeout left to select. */
  readonly dispatch: (timeoutMs: number | null, dispatchBy?: number | null) => Promise<LocalPatchPurchase>;
} & ({ readonly empiricalReserveMicroUsd: number } | {
  /** Billable token ceilings guaranteed for the prepared size, quality and exact input images and prompt. */
  readonly usageCeiling: {
    readonly textInputTokens: number;
    readonly imageInputTokens: number;
    readonly imageOutputTokens: number;
  };
  /** The exact provider rate card, in micro-dollars per token, with no assumed cache discounts. */
  readonly rateCard: { readonly textInput: number; readonly imageInput: number; readonly imageOutput: number };
});

function boundedRenderCharge(prepared: PreparedBoundedRender): number | null {
  if ("empiricalReserveMicroUsd" in prepared) return Number.isSafeInteger(prepared.empiricalReserveMicroUsd)
    && prepared.empiricalReserveMicroUsd > 0 ? prepared.empiricalReserveMicroUsd : null;
  const { usageCeiling, rateCard } = prepared;
  const charges = [
    [usageCeiling.textInputTokens, rateCard.textInput],
    [usageCeiling.imageInputTokens, rateCard.imageInput],
    [usageCeiling.imageOutputTokens, rateCard.imageOutput],
  ] as const;
  if (charges.some(([tokens, rate]) => !Number.isSafeInteger(tokens) || tokens < 0 || !Number.isFinite(rate) || rate < 0)) return null;
  const total = charges.reduce((sum, [tokens, rate]) => sum + Math.ceil(tokens * rate), 0);
  return total > 0 && Number.isSafeInteger(total) ? total : null;
}

export type LocalPatchRenderDeps = {
  readonly ledger: PurchaseLedger;
  readonly store: RetainedPurchaseStore;
  /**
   * The image model and settings this adapter buys under, as a digest.
   *
   * Part of the render fingerprint, because they decide what comes back: a
   * different model, quality or size is a different purchase and must never
   * replay the previous one. The adapter owns the settings; it does not get to
   * leave them out of the identity of what it bought.
   */
  readonly renderPolicySha256: string;
  /**
   * Buys one render. Sizes and fingerprint verification are the adapter's.
   *
   * It may hand back an image whose charge it cannot state - a reply that was
   * billed and whose usage could not be read is exactly that - and saying so is
   * not the same as failing. Throwing there would lose a picture that was paid
   * for, which is the mistake this whole route exists to stop making.
   */
  readonly render: (input: LocalPatchRenderInput) => Promise<LocalPatchPurchase>;
  /** Free preflight. Present only for providers that can bind all charges to one prepared edit. */
  readonly prepareBoundedRender?: (input: Omit<LocalPatchRenderInput, "timeoutMs"> & {
    readonly operationFingerprint: string;
  }) => Promise<PreparedBoundedRender | null>;
  readonly requireSubmissionBinding?: boolean;
  readonly parallelSend?: number;
  readonly verifySubmission?: (submission: LocalPatchSubmission) => Promise<boolean>;
  readonly afterRetain?: (value: RetainedPurchase) => Promise<void>;
  readonly authorizeDispatch?: (submission: LocalPatchSubmission, dispatchBy: number | null) => ReturnType<NonNullable<PurchaseInput["authorizeDispatch"]>>;
  /** Overridable so a test can answer without a network. */
  readonly judge?: (request: LocalPatchJudgeRequest) => Promise<LocalPatchJudgeResult>;
};

export type SubjectRenderDirection = { readonly text: string; readonly wardrobe?: string; readonly sha256: string;
  readonly photoPng: Buffer; readonly photoSha256: string; readonly policySha256: string; readonly quality: "low" | "medium" | "high";
  readonly painterVersion?: SubjectPainterVersion };

export type LocalPatchAttemptInput = {
  /** Persisted recipe, checked before any paid operation or scene decoding. */
  readonly expectedPromptVersion?: string;
  readonly paintRecipe?: LocalPatchPaintRecipe;
  readonly contentVersion?: number;
  readonly worldId: string;
  readonly board: LocalPatchBoard;
  readonly hide: LocalPatchHide;
  /** The board as it now stands, with any earlier hides already painted in. */
  readonly composedPng: Buffer;
  /** Only authored v4 windows require the source manifest authenticated by the caller. */
  readonly authoredSource?: { readonly sha256: string; readonly width: number; readonly height: number };
  readonly placementContext?: TrustedSourcePlacementContext;
  /** New companion recovery only; frozen paid diagnosis, never provider prose. */
  readonly authoredDiagnosis?: AuthoredRecoveryDiagnosis;
  /** Bounded one-world LOW recovery; never changes the authored source or window. */
  readonly guidedFrameRecovery?: GuidedFrameMarker;
  /** Persisted before starting a genuinely new ordinary purchase. */
  readonly placementGuide?: PlacementGuide;
  readonly nativeMaskTail?: NativeMaskTailMarker;
  readonly sourceBodyRepair?: SourceBodyMarker;
  readonly sourceBodyBirth?: SourceBodyBirthMarker;
  readonly sourceHeadRecovery?: { readonly marker: SourceHeadMarker; readonly authority: SourceHeadAuthority; readonly join?:SourceHeadJoinMarker };
  readonly journeyHeadRecovery?: { readonly marker: JourneyHeadMarker; readonly authority: JourneyHeadAuthority };
  readonly wholeSourceContext?: { readonly marker: WholeSourceContextMarker; readonly plan: WholeSourceContextPlan; readonly sourceFile: Buffer };
  readonly identityPng: Buffer;
  readonly referenceMode?: LocalPatchReferenceMode;
  readonly canonicalIdentityPng?: Buffer;
  readonly boardPeoplePng?: Buffer;
  /** For the judge, which needs a smaller copy than the painter does. */
  readonly judgeIdentityPng: Buffer;
  /** Stated by the parent. Never guessed; left out when unknown. */
  readonly ageYears?: number | null;
  /** Normal 1–2, final QA repair 3. A distinct key, never a reset of a paid attempt. */
  readonly attempt: number;
  /** New owner-paid edits must have a provider-backed charge bound. Prior purchases can replay. */
  readonly requireRenderChargeBound?: boolean;
  readonly repairChecks?: readonly LocalPatchRepairCheck[];
  /** Trusted caller validates the immutable extra-attempt grant first. */
  readonly recoveryDirective?: LocalPatchRecoveryDirective;
  readonly adaptiveRecovery?: AdaptiveRecoveryPlan;
  /** Separate durable recovery key; never repurposes a historical purchase. */
  readonly selfRepair?: { readonly cycle: number; readonly decision: SelfRepairDecision };
  /** Authenticated retained source for a v12 surface-only recovery. */
  readonly restyleSourcePng?: Buffer;
  /** Only an explicit native-detail refusal activates this versioned addendum. */
  readonly nativeDetailRepair?: NativeDetailEvidence;
  /** An enrolled world's subject plan for this appearance (subject-policy.ts), appended to the
   * pinned recipe and bound into the fingerprint. Absent: every historical purchase, byte for byte. */
  readonly subjectDirection?: SubjectRenderDirection & {
    /** Exact former directions (newest first) for replay only; never selected for a new purchase. */
    readonly legacy?: SubjectRenderDirection | readonly SubjectRenderDirection[] };
  readonly apiKey: string;
  /**
   * When this worker's request is going to be taken away from it, absolute.
   *
   * Each paid phase here is allowed four minutes of its own, and the route that
   * calls it declares five for the whole request - so a render that used most of
   * its allowance and a judgement that then started at all could not both finish.
   * Checked BEFORE each dispatch, never after: the point is not to notice the
   * overrun, it is to not start something that cannot end.
   */
  readonly deadlineAt?: number;
};

export type LocalPatchAttempt = {
  readonly accepted: boolean;
  /**
   * Why not, when not. `wire` is a reply that could not be trusted; `stopped` is
   * a purchase that could not go ahead - a reservation somebody else holds, a
   * charge nobody can describe, a request whose inputs changed - and neither is
   * a statement about the picture.
   */
  readonly refusedBecause: "judge" | "wire" | "render" | "stopped" | null;
  readonly stoppedReason: string | null;
  /**
   * Why the painted image itself could not be used, when it could not.
   *
   * Distinct from `stoppedReason`: this attempt DID buy something and the thing
   * it bought is no good, so the attempt is concluded and the next one may run.
   * A stop is the opposite - nothing was learned about the picture.
   */
  readonly renderFault: string | null;
  readonly patchPng: Buffer | null;
  /**
   * The crop as it would ship: composited back, fade and all. These are the
   * exact bytes `judgedSha256` is of and the exact bytes the judge was shown,
   * so what gets stored is what was judged rather than something recomputed
   * later that only ought to match. Present for a refusal too - a render nobody
   * can look at afterwards is a render nobody can learn from.
   */
  readonly shippingPng: Buffer | null;
  /** The whole board with this hide painted in. Only present when accepted. */
  readonly composedPng: Buffer | null;
  readonly seam: SeamReport | null;
  /** v8 local blend permission only; never substitutes for final visual review. */
  readonly compositionPermission?: LocalPatchCompositionPermission;
  readonly compositionVersion?: LocalPatchCompositionVersion;
  readonly authoredReturn?: AuthoredLocalPatchReturnContract;
  readonly sourceBodyComposition?: Awaited<ReturnType<typeof applySourceBodyPixels>>["proof"];
  readonly sourceHeadComposition?: Awaited<ReturnType<typeof applySourceHeadPixels>>['proof'];
  readonly journeyHeadComposition?: Awaited<ReturnType<typeof applyJourneyHeadPixels>>['proof'];
  /** v18 rows of a hide with an authored outline: what was restored, bound to `shippingPng`. */
  readonly foreground?: LocalPatchForegroundRecord;
  readonly verdict: LocalPatchVerdict | null;
  readonly wireFault: JudgeWireFault | null;
  readonly promptVersion: string;
  /** The crop this attempt would ship, bound to the verdict that judged it. */
  readonly judgedSha256: string | null;
  readonly renderCents: number;
  readonly judgeCents: number;
  readonly costUnknown: boolean;
  /** True when nothing was bought: both purchases came back from the ledger. */
  readonly replayed: boolean;
  /**
   * A reservation is held for something that was never dispatched, and only a
   * person can resolve it.
   *
   * Separate from every other refusal because it is the only one that does not
   * get better by waiting: the money is committed, no charge happened, and a
   * later tick cannot tell this reservation from a worker still waiting on a
   * provider. Whoever reads this has to stop asking and say so.
   */
  readonly needsOperator: boolean;
  readonly waitingForPurchase?: boolean;
  readonly failureReceipt?: FixedSourceFailureReceipt;
};

/** What to hold while a render or a judgement is in flight. */
export const LOCAL_PATCH_RESERVE = Object.freeze({ renderMicroUsd: 120_000, judgeMicroUsd: 40_000 });

/**
 * Room after a phase's own timeout for keeping what it bought.
 *
 * The dangerous moment is not the dispatch, it is the write that follows it: a
 * host that stops the request between paying and retaining leaves a charge
 * nobody can reconcile. This is the margin that keeps that write inside the
 * request, and it is deliberately generous.
 */
export const LOCAL_PATCH_PHASE_MARGIN_MS = 25_000;

/** Minimum useful provider window, not the provider's maximum timeout.
 * Requiring 240s + retention inside a 270s request left only five seconds for
 * identity/art/ledger preparation and deferred every real DB-backed attempt.
 * Dispatch still receives the actual remaining time; the painter caps it at
 * its unchanged maximum. Retention keeps its full margin on both phases. */
export const LOCAL_PATCH_MIN_PROVIDER_MS = Object.freeze({ render: 150_000, judge: 60_000 });

/**
 * Nothing was bought and nothing was learned: there was not enough of this
 * request left to finish a phase that had not started.
 *
 * A stop, not a refusal - the attempt stays unconcluded, so the next tick
 * resumes THIS attempt, replays whatever was already retained and buys only
 * what is still missing. A deferral must never cost an attempt.
 */
const deferred = (reason: string, renderCents = 0): LocalPatchAttempt =>
  ({ ...stopped(reason, renderCents, false) });

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const fingerprintOf = (parts: unknown) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/**
 * The mask handed to the painter: opaque everywhere but the pose's own box,
 * which is transparent, because transparent is the part the edits route may
 * paint.
 *
 * The shape punching the hole has to be OPAQUE. `dest-out` keeps the
 * destination where the source is transparent and removes it where the source
 * is opaque, so a transparent stamp removes nothing - and every mask sent for
 * this world was built with a transparent stamp, which made it 512x768 of solid
 * alpha with no editable region at all. The renders that came back were the
 * model following the prose, with the mask contributing nothing.
 */
export async function poseMask(hide: LocalPatchHide): Promise<Buffer> {
  const box = maskForHide(hide);
  const hole = await sharp({ create: { width: box.width, height: box.height, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 255 } } }).png().toBuffer();
  const mask = await sharp({ create: { ...LOCAL_PATCH_CROP, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 255 } } })
    .composite([{ input: hole, left: box.left, top: box.top, blend: "dest-out" }]).png().toBuffer();
  // A mask with nothing to paint in is not a mask, and it costs a render to find
  // that out at the provider. Cheap to check here, so it is checked here.
  const { data, info } = await sharp(mask).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let clear = 0;
  for (let i = 3; i < data.length; i += info.channels) if (data[i]! === 0) clear++;
  if (clear !== box.width * box.height) {
    throw new Error(`LOCAL_PATCH: the mask for ${hide.id} has ${clear} paintable pixels, expected ${box.width * box.height}`);
  }
  return mask;
}

/** What the judge is shown: the hide and a hand's width of its surroundings. */
async function viewAround(png: Buffer, crop: { left: number; top: number; width: number; height: number }, board: { width: number; height: number }) {
  const pad = 120;
  const left = Math.max(0, crop.left - pad), top = Math.max(0, crop.top - pad);
  return sharp(png, { limitInputPixels: 8_294_400 }).extract({
    left, top,
    width: Math.min(crop.width + pad * 2, board.width - left),
    height: Math.min(crop.height + pad * 2, board.height - top),
  }).resize(768, 768, { fit: "inside" }).png().toBuffer();
}

/**
 * What a render purchase keeps.
 *
 * An envelope rather than the raw PNG, for the same reason the judgement keeps
 * its reply rather than its verdict: whether the picture may be used is a
 * CONCLUSION, and a conclusion that lives only in the process that drew it is
 * one a restart reaches differently. A refused render keeps its bytes here as
 * evidence, and every later pass reads the same refusal for free.
 */
export const RETAINED_RENDER_VERSION = "local-patch-render/v1";

type RetainedRender = {
  readonly failureReceipt?: FixedSourceFailureReceipt;
  readonly submission?: LocalPatchSubmission;
  readonly chargeBoundViolation?: boolean;
  readonly providerAnsweredAt?: number;
  readonly unboundCharge?: { readonly evidence: WorldChargeEvidence | null; readonly failureReceipt?: FixedSourceFailureReceipt;
    readonly submission?: LocalPatchSubmission; readonly imageSha256?: string };
  readonly version: typeof RETAINED_RENDER_VERSION;
  /** Base64 of what came back, whether it may be drawn or not. */
  readonly bytesBase64: string | null;
  /** Null when the bytes are a usable patch; why not, otherwise. */
  readonly rejected: string | null;
  readonly authoredReturn?: AuthoredLocalPatchReturnContract;
  readonly authoredDiagnosis?: AuthoredRecoveryDiagnosis;
  readonly sourceHeadRecovery?: SourceHeadMarker;
  readonly journeyHeadRecovery?: JourneyHeadMarker;
  readonly wholeSourceContext?: { readonly marker: WholeSourceContextMarker; readonly plan: WholeSourceContextPlan };
};

/** The part of a judge's reply worth keeping: enough to re-derive the verdict. */
type RetainedJudgement = {
  raw: string | null; usage: Record<string, unknown> | null; requestId: string | null;
  model: string | null; finishReason: string | null; wireFault: JudgeWireFault | null;
};

/**
 * A purchase that could not go ahead. `costUnknown` defaults to TRUE, because
 * every route here is one where money may have moved and cannot be described:
 * reporting certainty by default is how an unresolved charge became a zero.
 */
const stopped = (reason: string, renderCents = 0, costUnknown = true): LocalPatchAttempt => ({
  accepted: false, refusedBecause: "stopped", stoppedReason: reason, renderFault: null,
  patchPng: null, shippingPng: null, composedPng: null, seam: null, verdict: null, wireFault: null,
  promptVersion: LOCAL_PATCH_PROMPT_VERSION, judgedSha256: null,
  renderCents, judgeCents: 0, costUnknown, replayed: false, needsOperator: false,
});

/** Reserved and never dispatched. Nothing was charged; a person has to unstick it. */
const heldForOperator = (reason: string, renderCents = 0): LocalPatchAttempt =>
  ({ ...stopped(reason, renderCents, false), needsOperator: true });

/**
 * Bought, and not a picture anybody can use. The charge is settled and known;
 * this attempt is finished and the next one may run.
 */
const refusedRender = (fault: string, renderCents: number): LocalPatchAttempt => ({
  accepted: false, refusedBecause: "render", stoppedReason: null, renderFault: fault,
  patchPng: null, shippingPng: null, composedPng: null, seam: null, verdict: null, wireFault: null,
  promptVersion: LOCAL_PATCH_PROMPT_VERSION, judgedSha256: null,
  renderCents, judgeCents: 0, costUnknown: false, replayed: false, needsOperator: false,
});

export async function renderLocalPatchHide(deps: LocalPatchRenderDeps, input: LocalPatchAttemptInput): Promise<LocalPatchAttempt> {
  if (input.wholeSourceContext) input = { ...input, wholeSourceContext: {
    marker: structuredClone(input.wholeSourceContext.marker), plan: structuredClone(input.wholeSourceContext.plan), sourceFile: Buffer.from(input.wholeSourceContext.sourceFile) } };
  if (input.expectedPromptVersion !== undefined && input.expectedPromptVersion !== promptVersionOf(input)) {
    throw new Error(`LOCAL_PATCH: prompt provenance conflict; stored ${input.expectedPromptVersion}, selected ${promptVersionOf(input)}`);
  }
  const sunburst = deps.renderPolicySha256 === localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY);
  if (sunburst && !input.subjectDirection) throw Error("LOCAL_PATCH: Sunburst paints only photo-backed enrolled appearances");
  if (sunburst && (input.contentVersion !== 12 && input.contentVersion !== 13 || input.wholeSourceContext))
    throw Error("LOCAL_PATCH: Sunburst requires source family 12/13 and its qualified crop frame");
  if (input.contentVersion === 13 && (input.paintRecipe !== "scene-integration-v8" || !sunburst && deps.renderPolicySha256 !== localPatchRenderPolicySha256(LOCAL_PATCH_IMAGE_POLICY)))
    throw Error("LOCAL_PATCH: Detective painting requires its pinned v19 MEDIUM recipe");
  if (hasLocalPatchCapability(input.contentVersion, "requiresFamilyPin") && !input.placementContext)
    throw Error("LOCAL_PATCH: Detective rendering requires its trusted source-family context");
  if (input.placementContext) {
    assertTrustedSourcePlacementContext(input.placementContext);
    if (input.worldId !== `${input.placementContext.gameId}:board-wizard` || input.contentVersion !== input.placementContext.sceneVersion)
      throw Error("LOCAL_PATCH: authored render context belongs to another game/version");
    assertAuthoredLocalPatchPlacement(input.board, input.hide, input.contentVersion!, input.placementContext);
  }
  if (input.hide.returnRect) {
    if (!hasLocalPatchCapability(input.contentVersion, "integratedQuality") || input.recoveryDirective)
      throw Error("LOCAL_PATCH: authored return windows require their pinned v12 recipe");
    localPatchReturnRegion(cropOf(input.hide), maskForHide(input.hide), input.hide.returnRect);
  }
  const authoredReturn = input.hide.returnRect ? input.placementContext
    ? expectedAuthoredLocalPatchReturn(input.board, input.hide, input.contentVersion!, input.placementContext)!
    : authoredLocalPatchReturnContract({ contentVersion: input.contentVersion!, boardId: input.board.board, hideId: input.hide.id,
      source: { art: input.board.art, sha256: input.authoredSource?.sha256 ?? "", width: input.authoredSource?.width ?? 0,
        height: input.authoredSource?.height ?? 0 }, crop: cropOf(input.hide), child: maskForHide(input.hide), authored: input.hide.returnRect }) : undefined;
  if (authoredReturn && input.authoredSource && (input.authoredSource.sha256 !== authoredReturn.source.sha256
    || input.authoredSource.width !== authoredReturn.source.width || input.authoredSource.height !== authoredReturn.source.height))
    throw Error("LOCAL_PATCH: authored source differs from the trusted context");
  const sourceHead=input.sourceHeadRecovery;
  const journeyHead=input.journeyHeadRecovery;
  if(sourceHead){
    const marker=sourceHeadMarkerSchema.parse(sourceHead.marker),authority=input.placementContext&&sourceHeadAuthorityForPlacement(sourcePlacementForHide(input.placementContext,input.hide.id));
    if(!authority||sourceHeadHash(authority)!==sourceHeadHash(sourceHead.authority)||marker.authoritySha256!==sourceHeadHash(authority)
      ||marker.hideId!==input.hide.id||marker.requestKey!==input.hide.id+':'+input.hide.pose+':render:4'
      ||input.contentVersion!==12||input.attempt!==4||!input.subjectDirection||input.subjectDirection.quality!=='medium'
      ||input.ageYears!==authority.ageYears
      ||sha(input.composedPng)!==authority.sourcePngSha256
      ||input.guidedFrameRecovery||input.placementGuide||input.nativeMaskTail||input.sourceBodyRepair||input.sourceBodyBirth
      ||input.wholeSourceContext||input.selfRepair||input.adaptiveRecovery||input.recoveryDirective)
      throw Error('SOURCE_HEAD: exact finite native MEDIUM head purchase required');
    if(sourceHead.join){const join=sourceHeadJoinMarkerSchema.parse(sourceHead.join);
      if(join.recoveryAuthorizationSha256!==marker.authorizationSha256||join.authoritySha256!==marker.authoritySha256
        ||join.sourceRequestKey!==marker.requestKey)throw Error('SOURCE_HEAD_JOIN: finite replay binding differs');}
  }
  if(journeyHead){
    const marker=journeyHeadMarkerSchema.parse(journeyHead.marker),authority=authoredReturn&&journeyHeadAuthorityFor(authoredReturn,marker);
    const sunburstHead=marker.painterRelease===JOURNEY_SUNBURST_HEAD_PAINTER;
    if(!authority||journeyHeadHash(authority)!==journeyHeadHash(journeyHead.authority)||marker.authoritySha256!==journeyHeadHash(authority)
      ||marker.hideId!==input.hide.id||marker.requestKey!==input.hide.id+':'+input.hide.pose+':render:'+marker.authorizedAttempt
      ||input.contentVersion!==13||input.attempt!==marker.authorizedAttempt||!input.subjectDirection||input.subjectDirection.quality!==(sunburstHead?'high':'medium')
      ||sunburstHead!==sunburst||sunburstHead&&marker.version!==JOURNEY_SUNBURST_TAIL_VERSION&&marker.hideId!==JOURNEY_SUNBURST_HEAD_HIDE_ID
      ||input.ageYears!==7||sha(input.composedPng)!==authority.sourcePngSha256
      ||sourceHead||input.guidedFrameRecovery||input.placementGuide||input.nativeMaskTail||input.sourceBodyRepair||input.sourceBodyBirth
      ||input.wholeSourceContext||input.selfRepair||input.adaptiveRecovery||input.recoveryDirective||input.nativeDetailRepair)
      throw Error('JOURNEY_HEAD: exact finite native MEDIUM head purchase required');
  }
  if (authoredReturn && input.selfRepair) {
    assertAuthoredLocalPatchRecoveryGeometry(authoredReturn, input.placementContext, input.selfRepair.decision);
    authoredRecoveryDiagnosisSchema.parse(input.authoredDiagnosis);
  } else if (input.authoredDiagnosis !== undefined) throw Error("LOCAL_PATCH: authored diagnosis requires an authored recovery");
  if (input.guidedFrameRecovery && (!parseGuidedFrameMarker(input.guidedFrameRecovery) || !guidedFrameVersionMatches(input.guidedFrameRecovery, input.contentVersion) || (input.nativeMaskTail ? input.attempt !== 4 : input.attempt !== 3)
    || input.selfRepair || input.adaptiveRecovery || input.recoveryDirective))
    throw Error('GUIDED_FRAME: only a trusted original-geometry third painting may use this guide');
  const guidedReturn = input.guidedFrameRecovery || input.placementGuide
    ? expectedGuidedLocalPatchReturn(input.board, input.hide, input.contentVersion!, input.placementContext) : undefined;
  if (guidedReturn && input.authoredSource && (input.authoredSource.sha256 !== guidedReturn.source.sha256
    || input.authoredSource.width !== guidedReturn.source.width || input.authoredSource.height !== guidedReturn.source.height))
    throw Error("GUIDED_FRAME: source pixels differ from the trusted placement");
  if (input.placementGuide) {
    const guide = placementGuideSchema.parse(input.placementGuide);
    const alternate = guide.attempt === 4 ? kingdomFallbackRecoveryFrom(input.placementContext!) : null;
    if (guide.hideId !== input.hide.id || guide.attempt !== input.attempt || guide.sceneVersion !== input.contentVersion
      || guide.attempt === 4 && (alternate?.hideId !== guide.hideId || guide.version !== PLACEMENT_GUIDE_V2_VERSION)
      || guide.sourceSha256 !== guidedReturn!.source.sha256
      || guide.geometrySha256 !== sha(Buffer.from(JSON.stringify({ crop: cropOf(input.hide), child: maskForHide(input.hide), returned: guidedReturn!.local })))
      || !input.subjectDirection || input.nativeMaskTail || input.sourceBodyRepair || input.sourceBodyBirth
      || input.wholeSourceContext || input.selfRepair || input.adaptiveRecovery || input.recoveryDirective)
      throw Error("PLACEMENT_GUIDE: persisted ordinary purchase and original geometry required");
  }
  if (input.nativeMaskTail && (input.contentVersion !== 13 || !nativeMaskTailMarkerSchema.safeParse(input.nativeMaskTail).success || !input.guidedFrameRecovery
    || input.nativeMaskTail.previousAuthorizationSha256 !== input.guidedFrameRecovery.authorizationSha256)) throw Error("NATIVE_MASK_TAIL: exact finite allowance and original guide required");
  const body=input.placementContext?sourceBodyForHide(input.placementContext,input.hide.id):null;
  const born=input.placementContext?sourceBodyBirthForHide(input.placementContext,input.hide.id):null;
  const validBirth=!!born&&sourceBodyBirthMarkerSchema.safeParse(input.sourceBodyBirth).success&&input.sourceBodyBirth!.policySha256===born.authorizationSha256&&input.sourceBodyBirth!.manifestSha256===born.sourceBodyManifestSha256&&input.sourceBodyBirth!.hideId===input.hide.id&&input.sourceBodyBirth!.attempt===input.attempt&&!input.sourceBodyRepair;
  const validRepair=!born&&!!input.sourceBodyRepair&&sourceBodyMarkerSchema.safeParse(input.sourceBodyRepair).success&&input.attempt===input.sourceBodyRepair.authorizedAttempt&&!input.sourceBodyBirth;
  if(!journeyHead&&(body ? !(validBirth||validRepair)||input.guidedFrameRecovery||input.nativeMaskTail||input.selfRepair||input.adaptiveRecovery||input.recoveryDirective : input.sourceBodyRepair!==undefined||input.sourceBodyBirth!==undefined))throw Error('SOURCE_BODY: trusted geometry and exact ordinary or finite purchase required');
  if (input.wholeSourceContext) {
    const marker = wholeSourceContextMarkerSchema.parse(input.wholeSourceContext.marker);
    const companion = input.placementContext && sourcePlacementForHide(input.placementContext, input.hide.id);
    if (input.contentVersion !== 12 || input.attempt !== 4 || marker.planSha256 !== input.wholeSourceContext.plan.sha256
      || !companion?.sourceNeighbors || !authoredReturn || !input.subjectDirection || input.subjectDirection.painterVersion !== SUBJECT_PAINTER_V4
      || input.guidedFrameRecovery || input.nativeMaskTail || input.sourceBodyRepair || input.sourceBodyBirth || input.selfRepair
      || input.adaptiveRecovery || input.recoveryDirective || input.restyleSourcePng)
      throw Error("WHOLE_SOURCE_CONTEXT: exact finite fourth and original subject/source placement required");
    assertWholeSourceContextPlan(input.wholeSourceContext.plan, companion.sourceNeighbors.contract, maskForHide(input.hide));
    if (sha(input.wholeSourceContext.sourceFile) !== companion.source.sha256) throw Error("WHOLE_SOURCE_CONTEXT: original source bytes changed");
  }
  const result = await renderLocalPatchHideInner(deps, input, authoredReturn, guidedReturn);
  return { ...result, promptVersion: promptVersionOf(input), ...(authoredReturn ? { authoredReturn } : {}),
    ...(isLocalPatchStrictVersion(input.contentVersion) ? { compositionVersion: input.hide.returnRect ? AUTHORED_PATCH_COMPOSITION_VERSION : LOCAL_PATCH_COMPOSITION_VERSION } : {}) };
}

function promptVersionOf(input: LocalPatchAttemptInput): string {
  if (input.paintRecipe === "scene-integration-v8") return LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION;
  if (input.paintRecipe === "scene-integration-v7") return LOCAL_PATCH_FOREGROUND_PROMPT_VERSION;
  if (input.paintRecipe === "scene-integration-v6") return LOCAL_PATCH_AGE_BODY_PROP_PROMPT_VERSION;
  if (input.paintRecipe === "scene-integration-v5") return LOCAL_PATCH_AGE_BODY_PROMPT_VERSION;
  if (input.paintRecipe === "scene-integration-v4") return LOCAL_PATCH_REFERENCE_NEUTRAL_PROMPT_VERSION;
  if (input.paintRecipe === "scene-integration-v3") return LOCAL_PATCH_INTEGRATED_PROMPT_VERSION;
  if (input.paintRecipe === "identity-body-v2") return LOCAL_PATCH_IDENTITY_LOCK_PROMPT_VERSION;
  if (input.paintRecipe === "board-paint-v1") return LOCAL_PATCH_BOARD_PAINT_PROMPT_VERSION;
  if (isLocalPatchAgeVersion(input.contentVersion)) return LOCAL_PATCH_AGE_PROMPT_VERSION;
  return isLocalPatchStrictVersion(input.contentVersion) ? LOCAL_PATCH_CANONICAL_PROMPT_VERSION
    : isLocalPatchAdvisoryVersion(input.contentVersion) ? LOCAL_PATCH_FIVE_PROMPT_VERSION
    : input.boardPeoplePng ? LOCAL_PATCH_BOARD_DRAWN_PROMPT_VERSION : LOCAL_PATCH_PROMPT_VERSION;
}

async function renderLocalPatchHideInner(deps: LocalPatchRenderDeps, input: LocalPatchAttemptInput, authoredReturn?: AuthoredLocalPatchReturnContract,
  guidedReturn?: Pick<AuthoredLocalPatchReturnContract, "local" | "source">): Promise<LocalPatchAttempt> {
  const { worldId, board, hide, attempt } = input;
  const sunburst = deps.renderPolicySha256 === localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY);
  const sourceHead=input.sourceHeadRecovery;
  const journeyHead=input.journeyHeadRecovery;
  if (isLocalPatchAgeVersion(input.contentVersion)) {
    if (input.referenceMode !== LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE || input.canonicalIdentityPng || input.boardPeoplePng) {
      throw new Error("LOCAL_PATCH: v9 requires portrait-only references, with no unrelated face atlas or old body sheet");
    }
  } else if (input.referenceMode !== undefined) {
    throw new Error("LOCAL_PATCH: portrait-only references belong to v9, not a legacy paid recipe");
  } else if (isLocalPatchStrictVersion(input.contentVersion) && (!input.canonicalIdentityPng || !input.boardPeoplePng)) {
    throw new Error("LOCAL_PATCH: canonical identity and board environment references are required before purchasing v8");
  }
  const crop = cropOf(hide);
  const promptVersion = promptVersionOf(input);
  // Validated here, before anything is bought; an invalid outline throws rather than being skipped.
  const foreground = isLocalPatchStrictVersion(input.contentVersion) ? foregroundForPinnedPrompt(hide, promptVersion) : null;
  if (input.selfRepair && (!isCollectionVersion(input.contentVersion) || !Number.isSafeInteger(input.selfRepair.cycle)
    || input.selfRepair.cycle < 1 || input.adaptiveRecovery || input.recoveryDirective)) throw Error("Invalid autonomous render recipe");
  const recovery = input.selfRepair ? selfRepairDecisionSchema.parse(input.selfRepair.decision) : null;
  // A recovery plan replaces the authored envelope with its own protected child, which
  // the outline must clear too. Refused here, before anything is reserved; the
  // self-repair phases refuse it first and return to diagnosis.
  const conflict = recovery && foreground ? foregroundPlanConflict(foreground, recovery) : null;
  if (conflict) throw new Error(`LOCAL_PATCH_FOREGROUND: ${hide.id}: ${conflict}`);
  const restyling = recovery?.action === "restyle-retained";
  if (restyling ? !hasLocalPatchCapability(input.contentVersion, "integratedQuality") || !input.restyleSourcePng?.length : input.restyleSourcePng !== undefined)
    throw Error("Retained surface repair requires a v12 diagnosis and authenticated source");
  const authoredMask = recovery?.protectedCore ?? maskForHide(hide);
  const bodyGeometry=(input.sourceBodyRepair||input.sourceBodyBirth)&&input.placementContext?sourceBodyForHide(input.placementContext,hide.id):null;
  if(bodyGeometry&&foreground)throw Error('SOURCE_BODY: a separate authored foreground requires its own qualification');
  const kingdomWindow = input.placementContext && !input.selfRepair && !journeyHead && !sourceHead && !input.wholeSourceContext && !bodyGeometry
    ? kingdomGenerationWindowForHide(input.placementContext, hide.id) : null;
  if (kingdomWindow && (!authoredReturn || !retainedWindowAuthorityFor(authoredReturn, kingdomWindow.manifestSha256)))
    throw Error('RETAINED_WINDOW: the Kingdom paint frame differs from its authored source');
  const supportBottom = kingdomWindow && 'supportBottom' in kingdomWindow ? kingdomWindow.supportBottom : undefined;
  const preserveSourceNeighbors = kingdomWindow?.authority.preserveSourceNeighbors === true;
  const sourceErase = kingdomWindow ? retainedWindowSourceEraseEdit(kingdomWindow.authority) : undefined;
  if (sourceErase && input.placementGuide?.version !== PLACEMENT_GUIDE_V2_VERSION)
    throw Error('RETAINED_WINDOW: source erasure requires the native placement guide');
  const guideChild = supportBottom === undefined ? authoredMask : { ...authoredMask, height: supportBottom - authoredMask.top };
  const pinnedReturn = guidedReturn?.local ?? authoredReturn?.local;
  const guideReturn = supportBottom === undefined ? pinnedReturn : { ...pinnedReturn!, height: supportBottom + 24 - pinnedReturn!.top };
  const guideGeometry = input.guidedFrameRecovery||input.placementGuide||bodyGeometry||input.wholeSourceContext ? guidedFrameGeometry(guideChild, guideReturn!) : null;
  const mask = authoredMask;
  const paintTarget = guideGeometry?.target ?? guideChild;
  if (input.adaptiveRecovery && (attempt !== 3 || !isLocalPatchStrictVersion(input.contentVersion) || input.recoveryDirective)) {
    throw Error("ADAPTIVE_RECOVERY: a diagnosis belongs only to its final normal attempt");
  }
  const restylePrompt = restyling ? retainedRestylePrompt(recovery) : null;
  const recipeFor = (wardrobe: string | undefined, subjectPainter?: SubjectPainterVersion) => {
    const recipePrompt = restylePrompt !== null ? restylePrompt : localPatchPrompt({ ground: board.ground, pose: hide.pose, ageYears: input.ageYears, repairChecks: input.repairChecks, boardPeopleReference: !!input.boardPeoplePng,
      wardrobe, placement: hide.placement, mask: paintTarget, contentVersion: input.contentVersion,
      hideId: hide.id, recoveryDirective: input.recoveryDirective, paintRecipe: input.paintRecipe, ...(subjectPainter ? { subjectPainter } : {}) })
      + (input.adaptiveRecovery ? `\n\n${adaptiveRecoveryPrompt(input.adaptiveRecovery, hide)}` : "")
      // v2 keeps its own boolean wording byte for byte; v3 has its own.
      // v4 repairs in v3's words: the pose follows the subject direction.
      + (recovery ? `\n\n${selfRepairRenderInstructions(recovery, subjectPainter === SUBJECT_PAINTER_V3 || subjectPainter === SUBJECT_PAINTER_V4 ? "v3" : subjectPainter === SUBJECT_PAINTER_V2)}` : "");
    return input.paintRecipe === "scene-integration-v4" ? referenceNeutralHairDirections(recipePrompt)
      : input.paintRecipe === "scene-integration-v5" || input.paintRecipe === "scene-integration-v6" || input.paintRecipe === "scene-integration-v7"
        || input.paintRecipe === "scene-integration-v8"
        ? ageBodyRequestDirections(recipePrompt) : recipePrompt;
  };
  const authoredWardrobe = hide.wardrobe ?? board.wardrobe;
  const legacy = input.subjectDirection?.legacy;
  const directions = input.subjectDirection ? [input.subjectDirection, ...(Array.isArray(legacy) ? legacy : legacy ? [legacy as SubjectRenderDirection] : [])] : [];
  if (directions.some(direction => !hasLocalPatchCapability(input.contentVersion, "integratedQuality") || restyling || !direction.text.trim()
    || direction.painterVersion !== undefined && !isPlanLedPainter(direction.painterVersion)
    || sha(direction.photoPng) !== direction.photoSha256 || !["low", "medium", "high"].includes(direction.quality)
    || direction.quality === "high" && !sunburst
    || direction.policySha256 !== localPatchRenderPolicySha256(direction.quality === "high" ? LOCAL_PATCH_SUNBURST_IMAGE_POLICY : direction.quality === "low" ? LOCAL_PATCH_LOW_IMAGE_POLICY : LOCAL_PATCH_IMAGE_POLICY)
    || createHash("sha256").update(JSON.stringify([direction.text, direction.wardrobe ?? null,
      direction.photoSha256, direction.policySha256, direction.quality])).digest("hex") !== direction.sha256))
    throw Error("LOCAL_PATCH: a subject plan belongs only to a v12 painting and must match its digest");
  // The painter sees only the crop. A source person clipped by that view is
  // still present in the canonical board outside it; completing that person by
  // shifting a new copy into the crop creates a double at the actual return.
  // This prospective companion direction is absent from every old paid prompt.
  const companion = authoredReturn?.sourcePlacement && input.placementContext
    ? sourcePlacementForHide(input.placementContext, hide.id) : null;
  const paintReturn = recovery?.returnWindow ?? (supportBottom === undefined ? authoredReturn?.local : guideReturn);
  const neighborContext = companion && paintReturn ? { boardId: companion.boardId, hideId: companion.hideId,
    source: companion.source, crop, returnRect: paintReturn } : null;
  const painterNeighbors = companion?.sourceNeighbors && neighborContext
    ? prepareSourceNeighborContract({ ...companion.sourceNeighbors.contract, ...neighborContext }, neighborContext) : null;
  if (painterNeighbors && !painterNeighbors.ok) throw Error("LOCAL_PATCH: painter return crosses an authoritative source head");
  const nativeEdit = input.nativeMaskTail ? nativeMaskTailEditRegion(authoredMask, authoredReturn!.local,
    painterNeighbors?.ok ? painterNeighbors.contract.neighbors.map(n => ({ ...n.head, left:n.head.left-crop.left, top:n.head.top-crop.top })) : []) : null;
  const authoredPaint = companion ? [
    "SOURCE-BOUND PAINTER local-patch-authored-paint/v1. This is a crop of the SAME continuous original scene, not a standalone picture to reframe or complete.",
    `AUTHORITATIVE PLACEMENT DATA: ${JSON.stringify({ source: companion.source, crop, childEnvelope: paintTarget,
      returnWindow: paintReturn, ...(nativeEdit ? { nativeEditEnvelope: nativeEdit.editable } : {}),
      ...(bodyGeometry?{sourceBodyFootprint:{editableRects:bodyGeometry.editableRects,editablePolygons:bodyGeometry.editablePolygons,protectedRects:bodyGeometry.protectedRects}}:{}),
      ...(sourceErase ? { sourceErase } : {}), sourcePlacement: authoredReturn!.sourcePlacement,
      sourceNeighbors: painterNeighbors?.ok ? { contractSha256: painterNeighbors.contractSha256,
        heads: painterNeighbors.contract.neighbors.map(n => ({ sourceId: n.sourceId,
          head: { ...n.head, left: n.head.left - crop.left, top: n.head.top - crop.top } })) } : null })}.`,
    "All child/return/head coordinates above use the original 512x768 crop; negative or outside head coordinates are intentional. Paint the canonical TARGET child only within childEnvelope. "
    + (sourceErase ? "The sourceErase rectangle additionally removes the original target's old lower leg and boot. Continue the bench cloth, rocks and floor wherever the new child does not cover that rectangle inside childEnvelope. Preserve neighboring people and their feet."
      : "The returnWindow is the exact area that will join back into the original board; its exterior is never replaced."),
    preserveSourceNeighbors ? "Replace the authored TARGET whole with the canonical child. Keep the registered non-target people in their original place and preserve their heads and visible anatomy."
      : "The registered heads identify original people for comparison, not a required final person count. Replace the authored TARGET with the canonical child. A source person wholly covered by the opaque return may be coherently removed or replaced WHOLE, with no original face, body or limb remnant; complete replacement is not a defect by itself.",
    "For every person continuing outside returnWindow, preserve their original scene coordinates, visible contours and anatomy. A person partly cut off by the INPUT CROP continues outside it in the original board: preserve that visible fragment exactly. Never complete a crop-clipped person by moving their head or body inward, inventing a foreground copy, erasing only half of them, or leaving their original head/face/body fragment beside a shifted replacement. Preserve continuous scenery across the return boundary.",
    "Do not move or widen the crop/window to solve a defect. If a complete target or intact neighbour cannot fit, the result must fail independent review and return to the bounded recovery plan; this direction is never an approval.",
  ].join("\n") : "";
  /** The pinned recipe alone, or with the subject plan (and its wardrobe in place of the authored one). */
  const basePromptWith = (plan: SubjectRenderDirection | undefined) => {
    if(journeyHead){
      if(!plan||!input.ageYears)throw Error('JOURNEY_HEAD: original identity/age plan required');
      return journeyHeadPaintDirection(journeyHead.authority,input.ageYears,journeyHead.marker);
    }
    if(sourceHead){
      if(!plan||!input.ageYears)throw Error('SOURCE_HEAD: original identity/age plan required');
      // The old subject direction can require a different arm/body action or
      // repair an old whole-body painting. Keep its identity inputs and hash,
      // but let this new source-head recipe alone describe the permitted edit.
      return sourceHeadPaintDirection(sourceHead.authority,input.ageYears);
    }
    if (input.wholeSourceContext) {
      if (!plan || plan.painterVersion !== SUBJECT_PAINTER_V4 || !input.ageYears) throw Error("WHOLE_SOURCE_CONTEXT: original enrolled subject plan required");
      const wardrobe = plan.wardrobe ?? authoredWardrobe;
      if (!wardrobe?.trim()) throw Error("WHOLE_SOURCE_CONTEXT: enrolled wardrobe is missing");
      return wholeSourceContextPrompt({ plan: input.wholeSourceContext.plan, hide, ground: board.ground, ageYears: input.ageYears,
        wardrobe, subjectDirection: plan.text });
    }
    const base = plan ? `${recipeFor(plan.wardrobe ?? authoredWardrobe, plan.painterVersion)}\n\n${plan.text}` : recipeFor(authoredWardrobe);
    const directed = authoredPaint ? `${base}\n\n${authoredPaint}` : base;
    if(bodyGeometry)return directed+'\n\n'+sourceBodyDirections(bodyGeometry);
    if (!guideGeometry) return directed;
    const guide = input.placementGuide ? placementGuideDirections(guideChild, guideReturn!, input.placementGuide.version, preserveSourceNeighbors, sourceErase) : guidedFrameDirections(guideChild, guideReturn!);
    const permission = input.nativeMaskTail ? guide.replace("The editor mask covers the orange context so surrounding scenery can be reconstructed coherently, but the child must stay inside cyan.",
      "The native editor mask covers only the ORIGINAL child envelope. Remove the original target person WHOLE inside that envelope, including hair above cyan, then draw the whole new child inside cyan. The orange return-boundary band is protected.") : guide;
    return directed + '\n\n' + permission + (input.nativeMaskTail ? '\n\n'+nativeMaskTailDirections : '');
  };
  const nativeDetailRepair=input.nativeDetailRepair ? nativeDetailEvidenceSchema.parse(input.nativeDetailRepair) : undefined;
  const promptWith=(plan:SubjectRenderDirection|undefined)=>basePromptWith(plan)+(kingdomWindow ? '\n\n'+kingdomWindow.direction : '')+(nativeDetailRepair
    ? '\n\n'+NATIVE_DETAIL_REPAIR_DIRECTION+'\nNATIVE_DETAIL_REFUSED_EVIDENCE: '+JSON.stringify(nativeDetailRepair) : '');

  const meta = await sharp(input.composedPng, { limitInputPixels: 8_294_400 }).metadata();
  const pinnedSource = authoredReturn?.source ?? guidedReturn?.source;
  if (pinnedSource && (meta.width !== pinnedSource.width || meta.height !== pinnedSource.height))
    throw Error("LOCAL_PATCH: authored source pixels differ from the pinned dimensions");
  let stylePng = restyling ? await sharp(input.restyleSourcePng!, { limitInputPixels: 8_294_400 }).resize(512, 768, { fit: "fill" }).png().toBuffer()
    : await sharp(input.composedPng, { limitInputPixels: 8_294_400 }).extract(crop).png().toBuffer();
  // The already drawn target is its own locator during surface repair. Supplying
  // another large portrait encouraged the painter to put its face on a neighbour.
  // The independent final review still compares against the canonical identity.
  const renderIdentityPng = restyling ? await sharp(stylePng).extract(mask).png().toBuffer() : input.identityPng;
  // Editing context and target placement differ: repaint only the existing returned context,
  // and keep the whole target within its unchanged authored envelope via the cyan guide.
  // v2 also keeps the seam band shut: the seam check reads exactly that band back.
  const guideV2 = input.placementGuide?.version === PLACEMENT_GUIDE_V2_VERSION;
  const guideEditable = guideV2 ? placementGuideEditableRect(guideChild, guideReturn!) : nativeEdit ? nativeEdit.editable : guideReturn!;
  const editable = guideGeometry ? guideEditable : guideChild;
  let maskPng = journeyHead ? await journeyHeadMaskPng(journeyHead.authority) : sourceHead ? await sourceHeadMaskPng(sourceHead.authority) : bodyGeometry ? await sourceBodyMaskPng(bodyGeometry) : await poseMask({ ...hide, mask: editable });
  if (kingdomWindow && (kingdomWindow.authority.foregroundTop || kingdomWindow.authority.preserveSourceNeighbors)) {
    const { data, info } = await sharp(maskPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    protectRetainedWindowPaintAlpha(kingdomWindow.authority, { ...info, data });
    maskPng = await sharp(data, { raw: info }).png().toBuffer();
  }
  let placementGuidePng: Buffer | undefined = guideGeometry ? await sharp(stylePng).composite([...(bodyGeometry?[{input:Buffer.from(sourceBodyOverlay(bodyGeometry))}]:[]),{ input:Buffer.from(guidedFrameOverlay(authoredMask,guideReturn!)) }]).png().toBuffer() : undefined;
  if (input.placementGuide) {
    const entry = sourcePlacementForHide(input.placementContext!, hide.id);
    placementGuidePng = await (guideV2 ? localPatchPlacementGuideV2Pixels : localPatchPlacementGuidePixels)({ sourcePng: input.composedPng, crop, child: guideChild,
      returned: guideReturn!, heads: entry?.sourceNeighbors?.contract.neighbors.map(n => n.head) ?? [] });
  }
  // Refused before anything is reserved, not after: one frame for source, mask and guide.
  if (guideV2) for (const png of [stylePng, maskPng, placementGuidePng!]) {
    const shape = await sharp(png).metadata();
    if (shape.width !== 512 || shape.height !== 768 || (png === maskPng && !shape.hasAlpha))
      throw Error("PLACEMENT_GUIDE: v2 source, mask and guide must share the 512x768 crop frame");
  }

  if (input.wholeSourceContext) {
    if (!painterNeighbors?.ok || !placementGuidePng) throw Error("WHOLE_SOURCE_CONTEXT: original source neighbors and guide required");
    const prepared = await prepareWholeSourceContextPixels({ sourceFile: input.wholeSourceContext.sourceFile,
      contract: painterNeighbors.contract, child: authoredMask, originalMaskPng: maskPng, originalGuidePng: placementGuidePng });
    if (JSON.stringify(prepared.plan) !== JSON.stringify(input.wholeSourceContext.plan)) throw Error("WHOLE_SOURCE_CONTEXT: native preparation mapping changed");
    stylePng = prepared.stylePng; maskPng = prepared.maskPng; placementGuidePng = prepared.placementGuidePng;
  }

  const renderKey = input.selfRepair ? `${hide.id}:${hide.pose}:self-repair:${input.selfRepair.cycle}`
    : paintSendKey(`${hide.id}:${hide.pose}:render:${attempt}`, deps.requireSubmissionBinding ? deps.parallelSend ?? 1 : 1);
  // Everything that decides what is being bought. A different photograph,
  // prompt, mask or crop is a different purchase and must never replay this one.
  const fingerprintFor = (prompt: string, plan: SubjectRenderDirection | undefined) => fingerprintOf({
    version: promptVersion, hide: hide.id, pose: hide.pose, crop,
    prompt: sha(Buffer.from(prompt)), style: sha(stylePng), identity: sha(renderIdentityPng), mask: sha(maskPng),
    ...(restyling ? { canonicalGeometry: sha(input.identityPng) } : {}),
    ...(input.boardPeoplePng ? { boardPeople: sha(input.boardPeoplePng) } : {}),
    ...(input.canonicalIdentityPng ? { canonicalIdentity: sha(input.canonicalIdentityPng) } : {}),
    ...(plan ? { referenceMode: LOCAL_PATCH_PHOTO_REFERENCE_MODE }
      : input.referenceMode ? { referenceMode: input.referenceMode } : {}),
    ...(isLocalPatchStrictVersion(input.contentVersion) ? { composition: "bounded-return/v1" } : {}),
    ...(authoredReturn ? { authoredReturn } : {}),
    ...(nativeDetailRepair ? { nativeDetailRepair } : {}),
    policy: input.wholeSourceContext ? localPatchRenderPolicySha256(wholeSourceContextImagePolicy(plan?.quality === "low" ? LOCAL_PATCH_LOW_IMAGE_POLICY : LOCAL_PATCH_IMAGE_POLICY))
      : plan?.policySha256 ?? deps.renderPolicySha256,
    ...(input.wholeSourceContext ? { wholeSourceContext: { marker: input.wholeSourceContext.marker, plan: input.wholeSourceContext.plan } } : {}),
    // The SHAPE of what is kept, not only what was bought. A record written
    // before this envelope existed would otherwise be read under this same
    // fingerprint and come out "cannot be read" - a good paid picture called a
    // bad one. A different shape is a different operation, which is a thing for
    // a person rather than a verdict.
    retained: RETAINED_RENDER_VERSION,
    ...(input.adaptiveRecovery ? { adaptiveRecovery: input.adaptiveRecovery.sha256 } : {}),
    ...(input.selfRepair ? { selfRepair: input.selfRepair } : {}),
    ...(input.authoredDiagnosis ? { authoredDiagnosis: input.authoredDiagnosis } : {}),
    ...(input.nativeMaskTail ? { nativeMaskTail: input.nativeMaskTail } : {}),
    ...(input.sourceBodyRepair ? { sourceBodyRepair: input.sourceBodyRepair } : {}),
    ...(input.sourceBodyBirth ? {sourceBodyBirth:input.sourceBodyBirth}:{}),
    ...(sourceHead ? {sourceHeadRecovery:sourceHead.marker,sourceHeadAuthoritySha256:sourceHeadHash(sourceHead.authority)}:{}),
    ...(journeyHead ? {journeyHeadRecovery:journeyHead.marker,journeyHeadAuthoritySha256:journeyHeadHash(journeyHead.authority)}:{}),
    ...(input.placementGuide ? { placementGuide: input.placementGuide } : {}),
    ...(placementGuidePng ? { guidedFrameRecovery: input.guidedFrameRecovery, placementGuideSha256:sha(placementGuidePng) } : {}),
    ...(plan ? { subject: plan.sha256 } : {}),
  });
  // A started purchase keeps its exact v1 subject or pre-enrollment fingerprint.
  // Only a genuinely new key gets v2. Foreign fingerprints still stop at purchaseOnce.
  let subject: SubjectRenderDirection | undefined = input.subjectDirection;
  const started = subject || input.requireRenderChargeBound ? await deps.ledger.readRequest(worldId, renderKey) : null;
  if (subject) {
    if (!started && sunburst && subject.quality !== "high") throw Error("LOCAL_PATCH: a new Sunburst purchase requires its declared HIGH subject policy");
    if (started) subject = directions.find(direction => started.operationFingerprint === fingerprintFor(promptWith(direction), direction));
  }
  const prompt = promptWith(subject);
  const renderFingerprint = fingerprintFor(prompt, subject);
  const isBoundSubmission = (submission: LocalPatchSubmission | undefined) =>
    submission?.worldId === worldId && submission.requestKey === renderKey && submission.operationFingerprint === renderFingerprint
    && /^[0-9a-f]{64}$/.test(submission.wireFingerprint);
  const readBoundedFailure = (value: unknown, submission?: LocalPatchSubmission) => {
    const receipt = fixedSourceFailureReceiptSchema.safeParse(value).data;
    return receipt?.worldId === worldId && receipt.requestKey === renderKey
      && receipt.fingerprint === (isBoundSubmission(submission) ? submission!.wireFingerprint : renderFingerprint) ? receipt : undefined;
  };
  const renderInput = { worldId, requestKey: renderKey, prompt, stylePng, identityPng: renderIdentityPng, maskPng,
    ...(placementGuidePng ? { placementGuidePng, placementGuideVersion:input.placementGuide?input.placementGuide.version:input.wholeSourceContext?WHOLE_SOURCE_CONTEXT_VERSION:bodyGeometry?SOURCE_BODY_REPAIR_VERSION:GUIDED_FRAME_RECOVERY_VERSION } : {}),
    ...(input.wholeSourceContext && painterNeighbors?.ok ? { wholeSourceContext: { plan: input.wholeSourceContext.plan, contract: painterNeighbors.contract, child: authoredMask } } : {}),
    ...(input.boardPeoplePng ? { boardPeoplePng: input.boardPeoplePng } : {}),
    ...(input.canonicalIdentityPng ? { canonicalIdentityPng: input.canonicalIdentityPng } : {}),
    ...(subject ? { referenceMode: LOCAL_PATCH_PHOTO_REFERENCE_MODE, subjectPhotoPng: subject.photoPng, subjectQuality: subject.quality }
      : input.referenceMode ? { referenceMode: input.referenceMode } : {}),
  } satisfies LocalPatchRenderInput;
  const ordinaryReserve = input.wholeSourceContext ? WHOLE_SOURCE_CONTEXT_IMAGE_RESERVE
    : subject?.quality === "high" ? LOCAL_PATCH_SUNBURST_IMAGE_POLICY.reserveMicroUsd : LOCAL_PATCH_RESERVE.renderMicroUsd;
  let boundedRender: PreparedBoundedRender | null | undefined;
  const prepareReservation = input.requireRenderChargeBound ? async () => {
    boundedRender = await deps.prepareBoundedRender?.({ ...renderInput, operationFingerprint: renderFingerprint });
    if (deps.requireSubmissionBinding && !isBoundSubmission(boundedRender?.submission)) return null;
    if (boundedRender && "empiricalReserveMicroUsd" in boundedRender && !deps.requireSubmissionBinding) return null;
    return boundedRender ? boundedRenderCharge(boundedRender) : null;
  } : undefined;

  // The window goes INTO the purchase, not around it: a replay costs no time and
  // needs no check, and a dispatch is refused by the thing that reserves for it.
  const windowFor = (minimumMs: number) => input.deadlineAt === undefined ? undefined : {
    deadlineAt: input.deadlineAt, needMs: minimumMs + LOCAL_PATCH_PHASE_MARGIN_MS, retainMs: LOCAL_PATCH_PHASE_MARGIN_MS,
  };

  const bought = await purchaseOnce(deps, {
    ...(windowFor(LOCAL_PATCH_MIN_PROVIDER_MS.render) ? { dispatchWindow: windowFor(LOCAL_PATCH_MIN_PROVIDER_MS.render)! } : {}),
    worldId, requestKey: renderKey, scope: "image",
    operationFingerprint: renderFingerprint,
    reserveMicroUsd: (input.requireRenderChargeBound ? started?.reserveMicroUsd : undefined) ?? ordinaryReserve,
    ...(prepareReservation ? { prepareReservation } : {}),
    ...(deps.afterRetain ? { afterRetain: deps.afterRetain } : {}),
    ...(deps.authorizeDispatch ? { authorizeDispatch: (dispatchBy: number | null) => {
      if (!boundedRender?.submission) throw Error("Parallel paint has no prepared submission");
      return deps.authorizeDispatch!(boundedRender.submission, dispatchBy);
    } } : {}),
    ...(input.requireRenderChargeBound ? { verifyRetainedBill: async (bytes: Buffer) => {
      let kept: RetainedRender;
      try {
        kept = JSON.parse(bytes.toString()) as RetainedRender;
      } catch { return false; }
      return !kept.unboundCharge && (!deps.requireSubmissionBinding || isBoundSubmission(kept.submission))
        && (kept.failureReceipt === undefined || !!readBoundedFailure(kept.failureReceipt, kept.submission))
        && (!deps.verifySubmission || !!kept.submission && await deps.verifySubmission(kept.submission));
    } } : {}),
    buy: async ({ timeoutMs, dispatchBy }) => {
      if(sourceHead?.join)throw Error('SOURCE_HEAD_JOIN: free replay cannot dispatch a painting');
      if (input.requireRenderChargeBound && !boundedRender) throw Error("Owner image requires a prepared, bounded dispatch");
      const result = boundedRender ? await boundedRender.dispatch(timeoutMs, dispatchBy)
        : await deps.render({ ...renderInput, ...(timeoutMs === null ? {} : { timeoutMs }) });
      const failureReceipt = result.failureReceipt === undefined ? undefined : input.requireRenderChargeBound
        ? readBoundedFailure(result.failureReceipt, result.submission) : fixedSourceFailureReceiptSchema.parse(result.failureReceipt);
      const foreignReceipt = result.failureReceipt !== undefined && failureReceipt === undefined
        || !!boundedRender?.submission && !sameLocalPatchSubmission(boundedRender.submission, result.submission);
      const returned = result.png ?? result.quarantined;
      const keep: RetainedRender = {
        version: RETAINED_RENDER_VERSION,
        bytesBase64: !foreignReceipt && returned ? returned.toString("base64") : null,
        rejected: foreignReceipt ? "Bounded painter returned a reply for a different submission" : result.rejected,
        ...(foreignReceipt ? { unboundCharge: { evidence: result.evidence,
          ...(result.failureReceipt ? { failureReceipt: result.failureReceipt } : {}),
          ...(result.submission ? { submission: result.submission } : {}),
          ...(returned ? { imageSha256: sha(returned) } : {}),
        } } : result.submission ? { submission: result.submission } : {}),
        ...(result.chargeBoundViolation ? { chargeBoundViolation: true } : {}),
        ...(deps.requireSubmissionBinding && failureReceipt ? { providerAnsweredAt: Date.now() } : {}),
        ...(input.wholeSourceContext ? { wholeSourceContext: { marker: input.wholeSourceContext.marker, plan: input.wholeSourceContext.plan } } : {}),
        ...(failureReceipt ? { failureReceipt } : {}),
        ...(input.sourceBodyRepair?{sourceBodyRepair:input.sourceBodyRepair}:{}),
        ...(input.sourceBodyBirth?{sourceBodyBirth:input.sourceBodyBirth}:{}),
        ...(sourceHead?{sourceHeadRecovery:sourceHead.marker}:{}),
        ...(journeyHead?{journeyHeadRecovery:journeyHead.marker}:{}),
        ...(authoredReturn?.sourcePlacement ? { authoredReturn, ...(input.authoredDiagnosis ? { authoredDiagnosis: input.authoredDiagnosis } : {}) } : {}),
      };
      const bytes = Buffer.from(JSON.stringify(keep));
      if (foreignReceipt) return { bytes, unknownReason: keep.rejected! };
      // A rejected picture is still a charge. Settling the bill the provider
      // priced is not approval of the image; refusing to settle it because the
      // image was refused is how a known amount became an unknown one.
      return result.evidence
        ? { bytes, evidence: result.evidence }
        : { bytes, unknownReason: result.unknownReason ?? "the provider answered and its charge was never stated" };
    },
  });
  if (bought.kind === "cancelled") return { ...stopped(bought.reason, 0, false), waitingForPurchase: true };
  if (bought.kind === "unbounded") return deps.requireSubmissionBinding ? heldForOperator(bought.reason) : stopped(bought.reason);
  if (bought.kind === "deferred") return bought.reserved ? heldForOperator(bought.reason)
    : { ...deferred(bought.reason), ...(input.requireRenderChargeBound ? { waitingForPurchase: true } : {}) };
  if (bought.kind !== "bought") {
    let failureReceipt: FixedSourceFailureReceipt | undefined;
    if (input.requireRenderChargeBound && "bytes" in bought && bought.bytes) {
      try {
        const kept = JSON.parse(bought.bytes.toString()) as RetainedRender;
        failureReceipt = readBoundedFailure(kept.failureReceipt, kept.submission);
      }
      catch { /* An unreadable envelope remains held. */ }
    }
    return { ...stopped(bought.reason), ...(failureReceipt ? { failureReceipt } : {}),
      ...(input.requireRenderChargeBound && bought.kind === "in-progress" ? { waitingForPurchase: true } : {}) };
  }

  const renderCents = bought.evidence.amountMicroUsd / 10_000;
  // Re-read from the retained envelope, never from what this process happens to
  // remember: a replay has to reach the same conclusion about the same bytes.
  let painted: RetainedRender;
  try { painted = JSON.parse(bought.bytes.toString()) as RetainedRender; }
  catch { return refusedRender(`${renderKey}: the retained render cannot be read`, renderCents); }
  if (painted.chargeBoundViolation) return heldForOperator("Parallel paint provider exceeded a certified token limit", renderCents);
  const failureReceipt = input.requireRenderChargeBound ? readBoundedFailure(painted.failureReceipt, painted.submission) : undefined;
  if (input.requireRenderChargeBound && painted.failureReceipt !== undefined && !failureReceipt)
    return refusedRender(`${renderKey}: retained failure receipt names a different request`, renderCents);
  if (painted.rejected !== null || !painted.bytesBase64) {
    return { ...refusedRender(painted.rejected ?? `${renderKey}: nothing usable was retained`, renderCents),
      ...(failureReceipt ? { failureReceipt } : {}) };
  }
  if (input.wholeSourceContext && JSON.stringify(painted.wholeSourceContext) !== JSON.stringify({ marker: input.wholeSourceContext.marker, plan: input.wholeSourceContext.plan }))
    throw Error("WHOLE_SOURCE_CONTEXT: retained native mapping changed");
  if(sourceHead&&JSON.stringify(painted.sourceHeadRecovery)!==JSON.stringify(sourceHead.marker))
    throw Error('SOURCE_HEAD: retained native source-head permission changed');
  if(sourceHead?.join&&(sourceHead.join.sourceFingerprint!==renderFingerprint||sourceHead.join.sourcePayloadSha256!==sha(bought.bytes)))
    throw Error('SOURCE_HEAD_JOIN: already-paid request fingerprint or payload differs');
  let journeyNormalized:Buffer|null=null;
  if(journeyHead){
    if(JSON.stringify(painted.journeyHeadRecovery)!==JSON.stringify(journeyHead.marker))throw Error('JOURNEY_HEAD: retained permission changed');
    try { journeyNormalized=(await normalizeJourneyHeadProviderPng(Buffer.from(painted.bytesBase64,'base64'))).png; }
    catch(error){if(!(error instanceof Error)||error.message!=='JOURNEY_HEAD: unsupported provider frame')throw error;
      return refusedRender(error.message,renderCents);}
  }
  const patchPng = journeyNormalized ?? (input.wholeSourceContext && painterNeighbors?.ok
    ? await extractWholeSourceContextShipping(Buffer.from(painted.bytesBase64, "base64"), input.wholeSourceContext.plan, painterNeighbors.contract, authoredMask)
    : await sharp(Buffer.from(painted.bytesBase64, "base64")).resize(LOCAL_PATCH_CROP.width, LOCAL_PATCH_CROP.height, { fit: "fill" }).png().toBuffer());
  // The outline is restored before the join, so the seam report describes the published pixels.
  const occluded = !sourceHead && !journeyHead && foreground ? await occludeLocalPatch(patchPng,
    await sharp(input.composedPng, { limitInputPixels: 8_294_400 }).extract(crop).png().toBuffer(), foreground) : null;
  const bodyApplied=bodyGeometry?await applySourceBodyPixels(input.composedPng,patchPng,bodyGeometry):null;
  let headApplied:Awaited<ReturnType<typeof applySourceHeadPixels>>|null=null;
  if(sourceHead){try{headApplied=await applySourceHeadPixels(input.composedPng,patchPng,sourceHead.authority,sourceHead.join?.version);}
    catch(error){if(!(error instanceof Error)||!error.message.startsWith('SOURCE_HEAD: new head boundary'))throw error;
      return {...refusedRender('quality-seam: '+error.message,renderCents),patchPng,replayed:bought.replayed};}}
  let journeyApplied:Awaited<ReturnType<typeof applyJourneyHeadPixels>>|null=null;
  if(journeyHead){try{journeyApplied=await applyJourneyHeadPixels(input.composedPng,patchPng,journeyHead.authority);}
    catch(error){if(!(error instanceof Error)||!error.message.startsWith('JOURNEY_HEAD: protected SOURCE exterior'))throw error;
      return {...refusedRender('quality-seam: '+error.message,renderCents),patchPng,replayed:bought.replayed};}}
  const restored = (shipping: Buffer) => ({...(occluded ? { foreground: foregroundRecord(foreground!, occluded.restoredPixels, sha(shipping)) } : {}),...(bodyApplied?{sourceBodyComposition:bodyApplied.proof}:{}),...(headApplied?{sourceHeadComposition:headApplied.proof}:{}),...(journeyApplied?{journeyHeadComposition:journeyApplied.proof}:{})});
  const bounded = isLocalPatchStrictVersion(input.contentVersion)
    ? await composeBoundedLocalPatch(input.composedPng, crop, journeyApplied?.png ?? headApplied?.png ?? bodyApplied?.png ?? occluded?.png ?? patchPng, mask, {
      requireAligned: !!journeyApplied || !!headApplied || !!bodyGeometry || hasLocalPatchCapability(input.contentVersion, "integratedQuality") && !playerReviewEnabled(),
      playerReview: hasLocalPatchCapability(input.contentVersion, "integratedQuality") && playerReviewEnabled(),
      ...(journeyHead?.marker.version === JOURNEY_SUNBURST_TAIL_VERSION ? { returnRect: journeyHead.authority.returned }
        : hide.returnRect ? { returnRect: hide.returnRect } : {}),
    }) : null;
  const seam = bounded?.report ?? await analysePatchSeam(input.composedPng, crop, patchPng, { allowedRect: { left: 0, top: 0, ...LOCAL_PATCH_CROP } });
  const fade = seam.verdict === "clean" || seam.verdict === "fade-recommended";
  const candidate = bounded?.candidate ?? await applyLocalPatch(input.composedPng, crop, patchPng, { fade, report: seam });
  if (bounded && !bounded.usable) {
    // Retain a viewable refusal, but never turn a diagnosed broken join into a
    // hard-pasted shipping image. This is a concluded, billed attempt, not a hold.
    const shipping = await sharp(candidate).extract(crop).png().toBuffer();
    return { ...refusedRender(`quality-seam: ${seam.reason}`, renderCents),
      patchPng, shippingPng: shipping, judgedSha256: sha(shipping), seam, compositionPermission: bounded.compositionPermission,
      compositionVersion: LOCAL_PATCH_COMPOSITION_VERSION, replayed: bought.replayed, ...restored(shipping) };
  }

  if (isLocalPatchAdvisoryVersion(input.contentVersion)) {
    // All five current pictures are reviewed together by the board worker.
    // This is render completion, NOT a invented passing judgement or permission
    // to publish: that worker later binds the final findings and policy record.
    const shipping = await sharp(candidate, { limitInputPixels: 8_294_400 }).extract(crop).png().toBuffer();
    return { accepted: true, refusedBecause: null, stoppedReason: null, renderFault: null, needsOperator: false,
      patchPng, shippingPng: shipping, composedPng: candidate, seam, verdict: null, wireFault: null,
      ...(bounded ? { compositionPermission: bounded.compositionPermission, compositionVersion: LOCAL_PATCH_COMPOSITION_VERSION } : {}),
      promptVersion, judgedSha256: sha(shipping), renderCents, judgeCents: 0, costUnknown: false, replayed: bought.replayed, ...restored(shipping) };
  }

  const size = { width: meta.width ?? 0, height: meta.height ?? 0 };
  const beforePng = await viewAround(input.composedPng, crop, size);
  const afterPng = await viewAround(candidate, crop, size);
  const expectation = { support: LOCAL_PATCH_POSE_WORDING[hide.pose].support, ageYears: input.ageYears };

  const judgeKey = `${hide.id}:${hide.pose}:judge:${attempt}`;
  // The QUESTION is part of what was bought, not just the pictures. Fingerprinting
  // the images and the model alone meant that changing the judge's instructions
  // could replay an answer purchased under the old ones. Re-deriving a verdict
  // from a retained reply after correcting the PARSER stays free, deliberately -
  // that is a different thing from changing what the model was asked to look at.
  const judgeSettings = localPatchJudgeSettings(input.contentVersion);
  const judgeFingerprint = fingerprintOf({
    model: judgeSettings.model, effort: judgeSettings.effort, maxOutputTokens: judgeSettings.maxOutputTokens,
    hide: hide.id, prompt: sha(Buffer.from(localPatchJudgePrompt(hide.id, expectation, input.contentVersion))),
    before: sha(beforePng), after: sha(afterPng), identity: sha(input.judgeIdentityPng),
  });

  const ask = deps.judge ?? ((request: LocalPatchJudgeRequest) => judgeLocalPatch(input.apiKey, request));
  const judged = await purchaseOnce(deps, {
    worldId, requestKey: judgeKey, scope: "judge",
    operationFingerprint: judgeFingerprint, reserveMicroUsd: LOCAL_PATCH_RESERVE.judgeMicroUsd,
    ...(windowFor(LOCAL_PATCH_MIN_PROVIDER_MS.judge) ? { dispatchWindow: windowFor(LOCAL_PATCH_MIN_PROVIDER_MS.judge)! } : {}),
    buy: async ({ timeoutMs }) => {
      const answer = await ask({ hideId: hide.id, beforePng, afterPng, identityPng: input.judgeIdentityPng, expectation,
        ...(input.contentVersion === undefined ? {} : { contentVersion: input.contentVersion }),
        ...(timeoutMs === null ? {} : { timeoutMs }) });
      const keep: RetainedJudgement = {
        raw: answer.raw, usage: answer.usage, requestId: answer.requestId,
        model: answer.model, finishReason: answer.finishReason, wireFault: answer.wireFault,
      };
      const bytes = Buffer.from(JSON.stringify(keep));
      const charge = judgeCharge(answer.model ?? "", answer.usage ?? undefined);
      // A charge nobody can state is not a charge of zero. No usage, a model
      // with no rate, or a reply we could not trust: the answer is kept and the
      // amount stays unknown rather than being settled as free.
      if (charge.costUnknown || answer.costUnknown || !answer.requestId) {
        const why = !answer.requestId ? "the reply carried no receipt"
          : charge.costUnknown ? `no rate for ${answer.model ?? "an unnamed model"} or no usage to price` : "the provider did not describe the charge";
        return { bytes, unknownReason: why };
      }
      return {
        bytes,
        evidence: {
          providerNamespace: "openai:find-me-existing",
          providerRequestId: answer.requestId,
          usageId: sha(Buffer.from(JSON.stringify(answer.usage ?? {}))),
          rawUsage: (answer.usage ?? {}) as BudgetJson,
          model: answer.model ?? LOCAL_PATCH_JUDGE.model,
          amountMicroUsd: Math.round(charge.costCents * 10_000),
          // Computed from a rate card, not read off an invoice. Saying otherwise
          // would present our own arithmetic as the provider's bill.
          costBasis: "conservative-upper-estimate",
        },
      };
    },
  });
  if (judged.kind === "deferred") return judged.reserved ? heldForOperator(judged.reason, renderCents) : deferred(judged.reason, renderCents);
  if (judged.kind !== "bought") return stopped(judged.reason, renderCents);

  // Re-derived from the retained reply, never read back from a stored verdict.
  const keep = JSON.parse(judged.bytes.toString()) as RetainedJudgement;
  let verdict: LocalPatchVerdict | null = null;
  if (keep.wireFault === null && typeof keep.raw === "string") {
    try {
      verdict = parseLocalPatchVerdict(JSON.parse(keep.raw), input.contentVersion);
    } catch { verdict = null; }
  }

  // Settled, decodable imagery publishes under the new policy even if review
  // disagrees or could not be parsed. The original findings remain untouched.
  const accepted = isLocalPatchAdvisoryVersion(input.contentVersion ?? 0)
    || (keep.wireFault === null && verdict?.verdict === "pass");
  // Taken from the candidate whether or not it is accepted: a refusal is bound
  // to its picture too, or nobody can tell later which render was refused.
  const shipping = await sharp(candidate, { limitInputPixels: 8_294_400 }).extract(crop).png().toBuffer();

  return {
    accepted,
    refusedBecause: accepted ? null : keep.wireFault !== null ? "wire" : "judge",
    stoppedReason: null,
    renderFault: null,
    needsOperator: false,
    patchPng,
    shippingPng: shipping,
    composedPng: accepted ? candidate : null,
    seam,
    verdict,
    wireFault: keep.wireFault,
    promptVersion: LOCAL_PATCH_PROMPT_VERSION,
    judgedSha256: sha(shipping),
    renderCents,
    judgeCents: judged.evidence.amountMicroUsd / 10_000,
    // Both purchases settled, so both amounts are stated. An unpriceable one
    // never reaches here: it comes back `stopped` with the answer retained.
    costUnknown: false,
    replayed: bought.replayed && judged.replayed,
  };
}

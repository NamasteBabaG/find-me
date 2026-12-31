import { propagateWriteConflict, retryDatabaseWrite, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { readWholeSourceContextPin, wholeSourceContextCandidate } from "./whole-source-context-pin";
import { windowStoppedRows } from './repeat-window-stop';
import { QA_PLANNER_STOPS, QA_PLANNER_FAULT, QA_PLANNER_NO_PATH } from '../../domain/generation/qa-generation-watch';
import { reviewedFailure26, routeInventory26, type RouteProof26, type VerifiedRest26 } from '../../domain/generation/planner/route-inventory26';
import { decide, type Incident } from '../../domain/generation/planner/decide';
import { refusedSparePass } from "./refused-spare-pass";
import { approvedSiblingReservations26 } from "./same-pixel-review";
import { isolatedByGame } from './isolated-failures';
import { reviewTargets26, unresolved26 } from '../../domain/generation/planner/local-patch26';
import { image26EnrollmentOf, image26Selection } from './image26-enrollment';
import { isUnboundReviewLedgerHold, LOCAL_PATCH_CONTINUE_IN_SLICE, LOCAL_PATCH_NEEDS_RELEASE, STRUCTURED_REVIEW_HOLD_26,
  structuredServerRetry26, UNBOUND_REVIEW_LEDGER, UNSENT_PAINT_STOP } from "./structured-server-marker";
export { LOCAL_PATCH_CONTINUE_IN_SLICE, LOCAL_PATCH_NEEDS_RELEASE, STRUCTURED_REVIEW_HOLD_26 } from "./structured-server-marker";
import { generationWorkMode, REVIEW_EXISTING_WORK_MODE, type GenerationWorkMode } from '../../domain/generation/work-mode';
import { QA_SUNBURST_TAIL_CAP } from '../../domain/generation/qa-sunburst-tail-completion';
import { boardConditioningHash } from "./board-conditioned-source";
import { wholeSourceContextExhausted } from "../../domain/generation/whole-source-context-purchase";
import { wholeSourceContextImagePolicy } from "../../infra/generation/openai-local-patch";
import { resumeBoundEnvelopeReconciliation } from "./bound-envelope-reconciliation";
import { resumeKingdomNeighborReview, kingdomNeighborReviewOf } from './kingdom-neighbor-review';
import { closeKingdomWorldAtCeiling } from './kingdom-cost-policy';
import { LOCAL_PATCH_CEILING_CLOSED } from '../../domain/generation/kingdom-ceiling';
import { keepLocalPatchPolling, localPatchMilestones, localPatchStallAfterClaim, LOCAL_PATCH_WORKER_ERRORS, NO_LOCAL_PATCH_STALL } from "../../domain/generation/local-patch-stall";
import { paintOverloadBackoffMs, paintOverloadNote, paintOverloadStreak, providerOverloaded, slicePaintWidth } from "../../domain/generation/paint-width";
import { paintShareForSlice, readPaintWidth } from "./paint-width-release";
import { applySourceCrownReturn } from "./source-crown-pixels";
import { correctSourceFigureReturn, sourceFigureCandidate } from './source-figure-return';
import { isOneHideWaitStep, ONE_HIDE_STEP, readOneHideRecord, readOwnerHideSet, readOwnerReviewKey } from "./one-hide-owner-record";
import { isOneHideAwaitingOwner, ONE_HIDE_AWAITING_OWNER, oneHideExhaustedStep } from "./one-hide-owner-hold";
import { DbStorage } from "../../infra/storage/db";
import { bindListBatches } from "../../infra/db/bind-list-batches";
import { sourceBodyGapCandidate } from '../../domain/generation/source-body-gap';
import { needsPlayerScale } from '../../domain/generation/source-body-seam';
import { readPlayerArtReviewPin } from "./identity-source-release";
import { trioCandidate } from '../../domain/generation/retained-trio';
import { pendingScaleReading } from '../../domain/generation/play-scale-reading';
import { sourceHeadRecoveryPinOf, sourceHeadRecoveryCandidate } from './source-head-recovery';
import { journeyHeadPinsOf, journeyHeadCandidate } from './journey-source-head-recovery';
import { journeyHeadMarker } from '../../domain/generation/journey-source-head';
import { sourceHeadMarker } from '../../domain/generation/source-head-recovery';
import { correctSourceBodyGap } from './source-body-gap';
import { resumePropJoinRepair,applyPropJoinRepair } from "./prop-join-repair";
import { sourceBodyBirthMarker } from "../../domain/generation/detectives-operational-policy";
import { readSourceBodyRepairPin, sourceBodyPurchaseCandidate } from './source-body-repair-pin';
import { sourceBodyMarker } from '../../domain/scene/source-body-repair';
import { nativeMaskTailCandidate, nativeMaskTailExhausted } from "../../domain/generation/native-mask-tail";
import { guidedFrameCandidate, guidedFrameExhausted } from "../../domain/generation/guided-frame-recovery";
import { qaCompletionGuidedRepair } from "../../domain/generation/qa-completion-recovery";
import { readQaCompletionCapacity, resumeQaCompletionRecovery } from "./qa-completion-capacity";
import { qaSunburstTailCompletionActive } from "./qa-sunburst-tail-completion";
import { reconcileLegacyPaidJoinHead } from "./legacy-paid-join-head-recovery";
import { legacyHeadCorrectionCandidate } from "../../domain/generation/legacy-paid-join-head";
import { reconcileVisibleHeadPolicy } from "./visible-head-policy-recovery";
import { restoreRetainedNormalHeadOnce } from "./retained-normal-head-scan";
import { correctHeadPixels, resumeKingdomHeadEdge } from "./head-pixel-correction";
import { REGISTERED_BOARD_SPARES } from "./board-spare-release";
import { boardSpareFailure } from "../../domain/generation/spare-choice";
import { readSpareChoices, spareProvenUnavailable, verifiedClosedSpareReview } from "./spare-choice";
import { QA_FLOWERS_SHA256, QA_SPARES, registeredPrimary } from "../../../content/detectives/spare-release";
import { correctCrownTabs } from "./crown-tab";
import { recordSingleTransportFaults } from "./single-transport-continuation";
import { singleTransportCandidate } from "../../domain/generation/single-transport-continuation";
import { crownTabCandidate } from "../../domain/generation/crown-tab";
import { headPixelCorrectionCandidate, kingdomHeadEdgeCandidate } from "../../domain/generation/head-pixel-correction";
import { detectivesNativeMaskTail } from "./detectives-completion-budget";
import { singleLowReviewAuthorization as detectivesSingleReviewAuthorization, hasSingleLowCapacity as hasDetectivesLowCapacity } from "./single-low-policy";
import { hasLocalPatchCapability } from "../../domain/scene/local-patch-family";
import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { type LocalPatchBoard, type LocalPatchHide } from "../../domain/scene/local-patch-hides";
import { ALL_LOCAL_PATCH_BOARDS, localPatchBoardForVersion, isLocalPatchAdvisoryVersion, isLocalPatchStrictVersion } from "../../domain/scene/local-patch-catalog";
import { worldsOwned } from "../world-catalog.service";
import { kingdomFallbackRecoveryFrom, kingdomGenerationWindowForHide, resolveLocalPatchBoardsForGame } from "./source-placement-release";
import { kingdomFallbackPainting } from './kingdom-fallback-recovery';
import { deliverLocalPatchNotifications } from "../local-patch-notifications";
import { GenerationPaused, boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { retainedPurchaseKeysFor } from "../../infra/db/prisma-retained-purchase-store";
import { buyLocalPatch, LOCAL_PATCH_SUNBURST_IMAGE_POLICY, localPatchImagePolicyForVersion, localPatchRenderPolicySha256 } from "../../infra/generation/openai-local-patch";
import { SUNBURST_REVIEW_COVERAGE_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import { env } from "../../lib/env";
import { identityRevisionPending } from "./identity-source-revision-state";
import { finishLocalPatchGame, LocalPatchPublicationDeadline } from "./local-patch-player";
import { needsFreshPublicationTurn } from "../../domain/generation/publication-window";
import { deliverGameMail } from "../publish.service";
import { SYSTEM } from "../audit.service";
import { prepareLocalPatchBoardReview, reviewLocalPatchBoard, localPatchBoardReviewKeys, type LocalPatchBoardReviewDeps } from "./local-patch-board-review";
import { transitionGame } from "../game-status";
import { LOCAL_PATCH_MIN_PROVIDER_MS, LOCAL_PATCH_PHASE_MARGIN_MS, LOCAL_PATCH_RESERVE } from "./local-patch-render";
import { localPatchAttemptPlan, localPatchSettled, localPatchFinalRepairAllowed, LOCAL_PATCH_NORMAL_ATTEMPTS } from "../../domain/scene/local-patch-attempts";
import { localPatchNeedsRecomposition, recomposeLocalPatchHide } from "./local-patch-recompose";
import { runLocalPatchPaidRepair, LOCAL_PATCH_PAID_REPAIR_ACTION, LocalPatchPaidRepairError } from "./local-patch-paid-repair";
import { readLocalPatchExtraAttemptPlan } from "./local-patch-extra-attempt";
import { needsSelfRepair, selfRepairEnabled, nativeSizeSelfRepairWork } from "../../domain/scene/local-patch-self-repair";
import { needsPlayerReview, playerReviewEnabled } from "./local-patch-player-review";
import { runLocalPatchSelfRepair, savedApplyingRepairOf, SELF_REPAIR_REQUEST_ACTION, type SelfRepairDeps } from "./local-patch-self-repair";
import { WorldBudgetError } from "./world-budget";
import { isPaintingKey } from "../../domain/generation/owner-image-interruption";
import { recoverLocalPatchImageInterruptions } from "./local-patch-interruption-recovery";
import { nextFundedImageCapacity, pendingImageCapacity, stoppedUnsentPaint } from "./local-patch-image-capacity";
import { ImageCapacityRefusal, UnsentPaint } from "../../domain/generation/image-capacity";
import { generationAdmissionTimeout } from "../../infra/db/generation-admission";
import { reconcilePendingLocalPatchImages } from "./local-patch-pending-image";
import { PENDING_IMAGE_LEASE_MS } from "../../domain/generation/pending-image-lease";
import { recoverPreparedLocalPatchReview, verifiedExpiredReviewHold } from "./local-patch-review-interruption-recovery";
import { activateLocalPatchEmergencyBudget } from "./local-patch-budget-recovery";
import { localPatchEvidenceRecovery, LOCAL_PATCH_EVIDENCE_RETRY_BACKOFF_MS } from "./local-patch-review-recovery";
import { localPatchRetainedAnswerUndecided, localPatchContinuityPending, localPatchBoundEnvelopeUndecided, readQualityStage, verifiedDualStage, type DualReviewProof } from "./local-patch-dual-evidence";
import { authoredLocalPatchReviewBinding } from "./local-patch-authored-return";
import { isPlayerArtFinalChoice, PLAYER_ART_FAULT_SEVERITY, usesPlayerArtDetails } from "../../domain/generation/player-art-faults";
import { ownerArtSettings, pendingOwnerArtChoices, requestOwnerArtChoice, withdrawOwnerArtRetry } from "./owner-art-choice";
import { OWNER_ART_LIFETIME_MS, OWNER_ART_RETRY_MS, OWNER_ART_STEP, ownerArtCheckpoint, ownerArtRetryAuthorized, ownerArtRetryFor, ownerArtUsesPrimary, ownerArtWaitActive,
  type OwnerArtChoice } from "./owner-art-choice-record";
import { deliverOwnerArtChoices } from "./owner-art-notices";
import { finalArtUsesPrimary } from "./player-art-final-receipt";
import { closedUnusableArtSpare, deliverFinalArt } from "./player-art-final-choice";
import { GIZA_FOOTWEAR_AUTHORING } from "../../../content/detectives/giza-footwear-return-v1";
import { structuredWireHide } from "./structured-wire-replay";
import { hasDualVisualReview } from "./visual-review-release";
import { LOCAL_PATCH_SUNBURST_PAINTER, localPatchPainterRelease, painterReleasePolicy, type LocalPatchPainterRelease } from "./painter-release";
import { advanceQualityBatches } from "./quality-batch";
import { subjectUpgradeOf } from "./subject-enrollment";
import { subjectRejudgePending } from "./subject-rejudge";
import { LOCAL_PATCH_BOARD_REVIEW_MIN_MS, localPatchBoardAwaitsProvider, localPatchProgressOrder, localPatchRestDecision, localPatchRestOf,
  localPatchReviewFits, localPatchReadyReviewOwed, selfRepairProgress, type LocalPatchRest } from "../../domain/scene/local-patch-progress";
import { continueAdmittedReviewInterruptions, openAdmittedInterruptions, recoverEnrolledReviewInterruptions, resumptionAfterContinuation,
  reviewContinuationRecorded, type ContinuationWhy } from "./subject-upgrade";
import { structuredRateLimit26, advanceContinuityInBackground, backgroundReviewWaiting, kingdomFlexOutage } from "./continuity-background";
import { settledLocalPatchReviews } from "./local-patch-settled-reviews";
import { enrollLeanWorld } from "./lean-enrollment";
import { isLeanWorld } from "./lean-release";
import { boundLeanRecoveryHold, parkedHoldSha256 } from "./lean-review-recovery-pin";
import { boundUnknownReviewRecoveryHold } from "./unknown-review-recovery";
import { leanSubjectOnlyRefusal } from "./lean-repair";
import { kingdomPaintLimit } from '../../domain/generation/kingdom-generation';
import { KINGDOM_GENERATION_V2, KINGDOM_GENERATION_V7, KINGDOM_GENERATION_V8, KINGDOM_GENERATION_V9, kingdomGenerationReleaseOf } from './kingdom-generation-release';
import { prepareKingdomWindow } from './retained-window-recovery';
import { kingdomDefaultTail } from './kingdom-default-tail';
import { retainedWindowMarkerSchema } from '../../domain/generation/retained-window';
import {
  LOCAL_PATCH_MAX_ATTEMPTS, LOCAL_PATCH_PROVIDER, LOCAL_PATCH_VARIANT, runLocalPatchHide,
  type LocalPatchHideDeps, type LocalPatchHideOutcome,
} from "./local-patch-hide";

/**
 * A world's version-pinned hides, one slice at a time, under a lease.
 *
 * The hide itself is the unit of work and it already survives being interrupted.
 * What this adds is the part a queue needs: deciding WHICH hide is next, holding
 * the work while it runs so two workers cannot paint the same child twice, and
 * letting a dead worker's claim be taken over without anyone declaring it dead
 * by hand.
 *
 * There is no capsule. The state of a world is the rows themselves - a hide is
 * done when its variant row says so - which means there is nothing to keep in
 * step with the truth and nothing that can disagree with it.
 *
 * The lease is a takeover window, not a lock: a worker that stops answering for
 * `LOCAL_PATCH_LEASE_MS` can be replaced. That is safe here precisely because
 * the layer underneath refuses to buy the same request key twice - a taken-over
 * worker's half-finished hide is replayed, not repurchased - so the worst a
 * wrong takeover costs is a duplicated free read.
 */

/** Games this engine owns. Nothing else may route here, and it routes nowhere else. */
export const LOCAL_PATCH_STYLE = "local-patch-world-v1";
/** After this long without a heartbeat, another worker may take the work. */
export const LOCAL_PATCH_LEASE_MS = PENDING_IMAGE_LEASE_MS;
/** A slice that cannot finish one paid hide should not start one. */
export const LOCAL_PATCH_MIN_SLICE_MS = 240_000;
/** How many hides one tick paints unless told otherwise. */
export const LOCAL_PATCH_HIDES_PER_SLICE = 1;
/**
 * The job is parked here when a reservation is held for something that was
 * never dispatched.
 *
 * A durable marker rather than a returned string, because the distinction is
 * invisible from the ledger: the next tick would see an ordinary pending
 * reservation, read it as a worker still waiting, and queue itself again
 * forever without buying or finishing anything. This is what stops that, and
 * what tells whoever looks why.
 */
/** Terminal visual/technical quality failure, not an accounting operator hold. */
export const LOCAL_PATCH_QUALITY_FAILED = "local-patch:quality-failed";
/** Operational budget outage: stay in generation, retry with backoff, never ask the parent to approve pictures. */
export const LOCAL_PATCH_RECOVERY_BUDGET_WAIT = "local-patch:recovery-budget-wait";
export const LOCAL_PATCH_RECOVERY_BACKOFF_MS = 60 * 60_000;
export const LEAN_RECOVERY_BACKOFF_MS = 3 * 60_000;
/** local-patch-settled-answer-first/v1: below one painting's reserve plus the largest single review's bound,
 * a world reads every settled answer before any purchase or budget stop. */
export const SETTLED_FIRST_CAPACITY_MICRO_USD = LOCAL_PATCH_RESERVE.renderMicroUsd + 250_000;
export const LOCAL_PATCH_EVIDENCE_RETRY_WAIT = "local-patch:evidence-retry-wait";
export const LOCAL_PATCH_IMAGE_REPLACEMENT_WAIT = "local-patch:image-replacement-wait";
/**
 * No automatic action remains within policy: every unfinished appearance has
 * used its evidence questions, or the next required purchase cannot fit the
 * authorized world budget and nothing in flight can return capacity. Parked
 * for a service decision, said so to the parent, and never polled: waiting
 * cannot change it. Nothing is deleted, approved or handed to the parent.
 */
export const LOCAL_PATCH_RECOVERY_EXHAUSTED = "local-patch:recovery-exhausted";
const PARKED_STEPS = [...QA_PLANNER_STOPS, LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_CEILING_CLOSED, ONE_HIDE_AWAITING_OWNER];
/**
 * The hold the engine itself writes when a review answer's charge cannot be stated (`paid-operation.ts`):
 * `<requestKey>: the result is kept but its charge cannot be stated (…)`, or `…: the provider answered and its charge
 * cannot be stated (…)`. A review refused before anything was reserved names its key too, and is not this.
 */
export const LOCAL_PATCH_INTERRUPTION_HOLD = /^self-repair:board:[a-z0-9-]+:[0-9a-f]{64}: (the result is kept but|the provider answered and) its charge cannot be stated \(/;

/**
 * local-patch-continue-in-slice/v1 (Codex rounds 14 to 16). An enrolled world whose ledger is held only by review answers
 * the automatic continuation admits (`openAdmittedInterruptions`) is never parked for a person: it yields, queued, and
 * stays a candidate of the scheduled selection; the next slice starts by continuing them
 * (`continueAdmittedReviewInterruptions`) under its own claim, so no parked job is ever released.
 *
 * A world parked before this existed is resumed in its own slice (a tick that names it, or the scheduled tick's
 * local-patch-parked-wake/v1 turn), and only when the hold the engine recorded names one of its own review interruptions
 * (`<requestKey>: …`): one still open, or one an earlier pass already continued and recorded on its image (that pass may
 * have stopped before the next image or the release). The job is re-queued only once nothing is open and the ledger is
 * no longer held, compared on the hold it observed, so a hold placed meanwhile stays.
 *
 * A refusal that waiting cannot change replaces the engine's own interruption hold with exactly why (Codex round 19), on
 * the same comparison: the park then says what a person must reconcile or authorize, and is never woken again. Time
 * running out, a question still in flight, or a refusal a concurrent resumption of the same image can cause (`transient`)
 * leaves the hold for the next turn. Any other hold is left as it is.
 *
 * local-patch-lean-review-recovery/v1: a hold a person released this world from (`boundLeanRecoveryHold`: the exact
 * job, reason and moment they read) is resumed the same way, on the held requests their release names.
 */
async function resumeParkedInterruption(c: Container, gameId: string, observed: { id: string; attempts: number; status: string;
    currentStep: string | null; lastError: string | null; updatedAt: Date },
  deps: Pick<LocalPatchBoardReviewDeps, "readBoardArt">, deadlineAt: number, structuredKeys?: readonly string[]): Promise<void> {
  if (await identityRevisionPending(c.db, gameId)) return;
  const unchanged = { id: observed.id, attempts: observed.attempts, status: "FAILED", currentStep: observed.currentStep, lastError: observed.lastError, updatedAt: observed.updatedAt };
  const writeUnrevisedHold = async (data: { lastError: string | null; status?: string; currentStep?: string }) => withTransactionRetry(c.db, async tx => {
    await fenceLocalPatchImages(tx, gameId);
    if (!await identityRevisionPending(tx, gameId)) await tx.generationJob.updateMany({ where: unchanged, data });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  if (observed.lastError === STRUCTURED_REVIEW_HOLD_26 || env().APP_ENV === "production" && isUnboundReviewLedgerHold(observed)) {
    if (!structuredKeys?.length) return;
    // The worker proved the original keys immediately before the wake. The
    // continuation rereads ALL open charges after polling, including any new
    // terminal 404s. Do not repeat that scan or release from a stale key list.
    const continued = await continueAdmittedReviewInterruptions(c, gameId, deps, deadlineAt);
    if (continued !== "done" && continued !== "none") return;
    for (const key of structuredKeys) if (!await reviewContinuationRecorded(c, gameId, key)) return;
    if ((await resumptionAfterContinuation(c, gameId)).action === "release")
      await writeUnrevisedHold({ status: "QUEUED", currentStep: "local-patch", lastError: null });
    return;
  }
  const bound = await boundLeanRecoveryHold(c.db, gameId, observed) ?? await boundUnknownReviewRecoveryHold(c.db, gameId, observed);
  const expiredKey = bound ? null : await verifiedExpiredReviewHold(c, gameId, observed.lastError, LOCAL_PATCH_CONTINUE_IN_SLICE);
  const explain = async (reason: string) => { if (bound || expiredKey || LOCAL_PATCH_INTERRUPTION_HOLD.test(observed.lastError ?? "")) {
    const lastError = `${LOCAL_PATCH_CONTINUE_IN_SLICE}: ${reason}`.slice(0, 500);
    // An unchanged explanation is the same hold; preserve its identity and finite wake budget.
    if (lastError !== observed.lastError) await writeUnrevisedHold({ lastError });
  } };
  const why: ContinuationWhy = {};
  const open = await openAdmittedInterruptions(c, gameId, why);
  if (open === "blocked") return explain(why.reason ?? "the automatic continuation cannot serve this world");
  const named = bound ? bound.heldRequestKeys : [expiredKey ?? observed.lastError?.split(": ")[0] ?? ""];
  for (const key of named) if (![...open.values()].some(item => item.requestKeys.includes(key)) && !await reviewContinuationRecorded(c, gameId, key))
    return explain(`${key} is neither an interruption the automatic continuation admits nor one it already continued and recorded`);
  if (open.size) {
    const continued = await continueAdmittedReviewInterruptions(c, gameId, deps, deadlineAt, undefined, why);
    // A concurrent resumption (the scheduled turn and the owner's tick) may have just continued the same image: never
    // explained over, so its own release is not undone; the next turn decides from what was recorded.
    if (continued === "blocked" && !why.transient) return explain(why.reason ?? `${named.join(", ")}: not continued`);
    if (continued !== "done") return;
  }
  const next = await resumptionAfterContinuation(c, gameId);
  if (next.action === "explain") return explain(next.reason);
  if (next.action === "retry") return;
  await writeUnrevisedHold({ status: "QUEUED", currentStep: "local-patch", lastError: null });
}

export type LocalPatchSliceResult = {
  readonly gameId: string;
  /** There is still runnable work: another tick should come. */
  readonly pending: boolean;
  /** Nothing was claimed - somebody else holds it, or it is not this engine's. */
  readonly claimed: boolean;
  readonly paused: boolean;
  /** Why this world is waiting for a person, when it is. Durable on the job too. */
  readonly attention: string | null;
  readonly outcomes: readonly LocalPatchHideOutcome[];
  /** Boards this build cannot paint, and why. Named rather than left to fail one by one. */
  readonly blocked: readonly { readonly boardId: string; readonly reason: string }[];
};


/**
 * Can this build paint this board at all?
 *
 * Authoring may introduce an unsupported board later. Refuse that explicitly
 * instead of discovering a laptop-only input after a paid identity stage.
 */
export function localPatchBoardBlockedReason(board: LocalPatchBoard): string | null {
  return board.art.startsWith("public/") ? null
    : `${board.board} is authored from ${board.art}, which is not shipped art`;
}

export function localPatchBoardFor(sceneSlug: string, version = 6): LocalPatchBoard | null {
  return localPatchBoardForVersion(sceneSlug, version);
}

/** Scheduling hint: an accepted row already carries a subject stage for its current pixels. */
export function subjectStageCurrent(row: { judgeJson: string | null }, expectedIdentitySha256?: string): boolean {
  try {
    const receipt = JSON.parse(row.judgeJson ?? "null"), dual = receipt?.boardReview?.dual;
    return !!dual?.subject && dual.imageSha256 === receipt.judgedSha256
      && (!expectedIdentitySha256 || dual.identitySha256 === expectedIdentitySha256);
  } catch { return false; }
}

type LocalPatchSliceOptions = {
  readonly hardDeadlineAt?: number;
  readonly maxHides?: number;
  /** Job entry points apply scheduling; the engine also supports a single controlled slice. */
  readonly respectSchedule?: boolean;
  /** Exact engine hold claimed by the scheduled recovery lane. */
  readonly structuredWake?: { readonly holdSha256: string; readonly keys: readonly string[] };
  /** Ordinary reviews and free retained recovery only; no render or diagnosis. */
  readonly workMode?: GenerationWorkMode;
  /** Explicit owner-authenticated publication. Never enters provider work. */
  readonly publicationOwnerId?: string;
  /** Synthetic provider injection; production uses the same existing credential. */
  readonly boardJudge?: LocalPatchBoardReviewDeps["judge"];
  /** Synthetic correction review; production still uses the existing key. */
  readonly repairJudge?: Parameters<typeof runLocalPatchPaidRepair>[2]["judge"];
  readonly diagnose?: SelfRepairDeps["diagnose"];
};

type LocalPatchRetry = { retryAt?: number; pollAt?: number; verifiedWait?: boolean; failure?: string };

export async function runLocalPatchWorldSlice(c: Container, deps: LocalPatchHideDeps, gameId: string,
  options: LocalPatchSliceOptions = {}): Promise<LocalPatchSliceResult> {
  let closeFailedClaim: ((error: unknown) => Promise<void>) | undefined;
  try {
    return await runLocalPatchSlice(c, deps, gameId, options, close => { closeFailedClaim = close; });
  } catch (error) {
    // If even the checkpoint cannot be written, the engine's existing lease
    // and payment ledger still govern takeover and replay.
    await closeFailedClaim?.(error).catch(() => console.warn("[local-patch] failed claim checkpoint unavailable"));
    throw error;
  }
}

async function runLocalPatchSlice(c: Container, deps: LocalPatchHideDeps, gameId: string,
  options: LocalPatchSliceOptions, watchClaim: (close: (error: unknown) => Promise<void>) => void): Promise<LocalPatchSliceResult> {
  const workMode = generationWorkMode(options.workMode);
  const publicationOnly = options.publicationOwnerId !== undefined;
  const empty = { gameId, outcomes: [], blocked: [] as { boardId: string; reason: string }[], attention: null as string | null };
  const game = await c.db.game.findUnique({ where: { id: gameId }, include: { scenes: { orderBy: { orderIndex: "asc" } } } });
  if (!game || game.deletedAt || game.styleVersion !== LOCAL_PATCH_STYLE) return { ...empty, pending: false, claimed: false, paused: false };
  // A refund or an operator stop is a dispatch barrier. Never resurrect a
  // stopped game by ticking it directly.
  if (game.status !== "TARGETS_GENERATING") return { ...empty, pending: false, claimed: false, paused: false };
  if (await identityRevisionPending(c.db, gameId)) return { ...empty, pending: false, claimed: false, paused: true,
    attention: "The rejected reference is undergoing a bound source revision; no board is bought or published" };
  const advisory = game.scenes.length > 0 && game.scenes.every(scene => isLocalPatchAdvisoryVersion(scene.sceneVersion));
  const strict = game.scenes.length > 0 && game.scenes.every(scene => isLocalPatchStrictVersion(scene.sceneVersion));
  const automatic = game.scenes.length === 9 && game.scenes.every(scene => selfRepairEnabled(scene.sceneVersion));
  if (game.scenes.some(scene => isLocalPatchAdvisoryVersion(scene.sceneVersion))
    && (!advisory || new Set(game.scenes.map(scene => scene.sceneVersion)).size !== 1)) {
    throw new Error("LOCAL_PATCH_WORLD: mixed legacy and five-hide scene versions are not a valid world");
  }
  // The catalog can offer several worlds under one content version. A purchase
  // still owns one complete nine-board world; reject a mixed selection before
  // recovery, reservation or provider dispatch can spend against it.
  if (game.scenes.length >= 9 && (game.scenes.length !== 9 || worldsOwned(game.scenes.map(scene => scene.sceneSlug)).length !== 1)) {
    throw new Error("LOCAL_PATCH_WORLD: all nine boards must belong to one complete world");
  }
  // A fully reviewed finite tail needs only the strict publisher. The ordinary
  // slice also walks old purchases and repair plans, which can consume the
  // entire hosted request before publication on a remote database.
  const trialPin = automatic && !publicationOnly && (workMode !== REVIEW_EXISTING_WORK_MODE || env().QA_IMAGE26_TRIAL)
    ? await image26EnrollmentOf(c.db, gameId) : null;
  const trial = workMode === REVIEW_EXISTING_WORK_MODE ? null : trialPin;
  const playerArt = trial ? await readPlayerArtReviewPin(c.db, gameId) : undefined;
  const twoPrimaryPaints = !!playerArt;
  const finalArt = isPlayerArtFinalChoice(playerArt?.context);
  // image26-production/v1 (enrollment step 6): a production enrollment runs the same image26 slice. Its stop is the
  // enrolled authority on this runtime instead of the QA stop ledger: a resumable named hold, nothing written.
  const productionPin = trialPin?.authority.kind === "production" ? trialPin : null;
  const { PRODUCTION_AUTHORITY_HOLD, image26PurchasesClosed, image26Runtime, productionAuthorityLive } = await import("./image26-financial");
  const stoppedSeat = { ...empty, claimed: false, pending: false, paused: true,
    attention: productionPin ? PRODUCTION_AUTHORITY_HOLD : "QA_TRIAL_PURCHASE_STOPPED" };
  const purchasesClosed = (db: Pick<Prisma.TransactionClient, "auditLog">) =>
    image26PurchasesClosed(db, trialPin!, gameId, image26Runtime(c));
  // Do not let a direct slice reopen a persisted hold. The worker's separate
  // collection lane still retrieves and settles previously submitted answers
  // without cancellation or a new job claim.
  if (trialPin && await purchasesClosed(c.db)) return stoppedSeat;
  if (trial) {
    const selection = image26Selection(game.scenes, game.searchLevel);
    if (productionPin ? env().APP_ENV !== "production" || env().QA_IMAGE26_TRIAL
      : env().APP_ENV !== "qa" || env().QA_IMAGE26_TRIAL !== trial.trial)
      return { ...empty, claimed: false, pending: false, paused: true, attention: "STOP INACTIVE_TRIAL" };
    if (selection.level !== trial.level || selection.world !== trial.world)
      throw Error("IMAGE26: scheduling does not match the sealed world");
  }
  const respectSchedule = (options.respectSchedule === true || !!trial) && !publicationOnly;
  const candidateTail = workMode === REVIEW_EXISTING_WORK_MODE && (!publicationOnly || game.ownerId === options.publicationOwnerId)
    && game.scenes.length === 9
    && game.scenes.every(scene => scene.sceneVersion === 13);
  const finalizingTail = candidateTail && await c.db.targetVariantAsset.findMany({
    where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
    select: { status: true, assetId: true, judgeJson: true },
  }).then(rows => rows.length === 27 && rows.every(row => {
    if (row.status !== "GENERATED" || !row.assetId) return false;
    try {
      const receipt = JSON.parse(row.judgeJson ?? "null");
      return receipt?.reviewState === "board-review-complete" && receipt.qualityDisposition?.state === "acceptable";
    } catch { return false; }
  })) && await qaSunburstTailCompletionActive(c, gameId);
  if (publicationOnly && !finalizingTail) return { ...empty, pending: false, claimed: false, paused: false,
    attention: "The owner's finite Sunburst world does not have a complete set of 27 reviewed appearances and an active grant." };
  // Resolve the draft's immutable source/placement companion once per content
  // version. No pin retains the original catalog objects and geometry exactly.
  const placementContexts = await Promise.all([...new Set(game.scenes.map(scene => scene.sceneVersion))]
    .map(version => resolveLocalPatchBoardsForGame(c.db, gameId, version)));
  const spares = placementContexts.flatMap(context => context.spares ?? []);
  const completion = twoPrimaryPaints && placementContexts.length === 1 ? placementContexts[0]?.completion : undefined;
  const spareRow = (row: { id:string } | undefined) => !!row && spares.some(s => s.choice?.second.rowId === row.id);
  // Another review in this slice may have atomically replaced a primary window.
  // Resume with the newly authenticated board before planning another purchase.
  const sparePlacementChanged = async () => {
    if ((await readSpareChoices(c.db, gameId, spares.filter(entry => !entry.choice).map(entry => entry.release))).size > 0)
      return true;
    if (finalArt) for (const entry of spares)
      if (entry.choice && !entry.restoredPrimary &&
          (await finalArtUsesPrimary(c.db, gameId, entry.choice) || await ownerArtUsesPrimary(c.db, gameId, entry.choice))) return true;
    return false;
  };
  const kingdomPlacement = placementContexts.find(context => context.release?.baseSceneVersion === 13 && context.release.worldSlug === 'kingdom');
  const fallback = kingdomPlacement ? kingdomFallbackRecoveryFrom(kingdomPlacement) : null;
  const boardFor = (slug: string, version: number) => placementContexts.find(context => context.sceneVersion === version)
    ?.boards.find(board => board.board === slug) ?? null;
  // local-patch-slice-pacing/v1: the provider passes below name each question whose answer the provider has just
  // said is still running (nothing in its board can move before it ends), take turns among their rounds, and stop
  // with room for one board review.
  const stillRunning = new Set<string>();
  const pollDeadlineAt = options.hardDeadlineAt === undefined ? undefined
    : options.hardDeadlineAt - LOCAL_PATCH_BOARD_REVIEW_MIN_MS - LOCAL_PATCH_PHASE_MARGIN_MS;
  const ahead = await c.db.generationJob.findUnique({ where: { id: `job_${gameId}` } });
  if (!ahead) return { ...empty, pending: false, claimed: false, paused: false };
  const retryHold26 = ahead.currentStep === LOCAL_PATCH_NEEDS_RELEASE && ahead.lastError === STRUCTURED_REVIEW_HOLD_26 ||
    !!productionPin && isUnboundReviewLedgerHold(ahead);
  if ((retryHold26 || options.structuredWake) && (!retryHold26 || !trial || !options.structuredWake?.keys.length ||
      ahead.status !== "FAILED" || options.structuredWake.holdSha256 !== parkedHoldSha256(ahead) ||
      (ahead.nextEligibleAt?.getTime() ?? 0) > Date.now()))
    return { ...empty, pending: false, claimed: false, paused: false, attention: ahead.lastError };
  if (ahead.currentStep === ONE_HIDE_STEP) return { ...empty, pending: true, claimed: false, paused: false };
  if (await isOneHideAwaitingOwner(c, gameId, ahead))
    return { ...empty, pending: false, claimed: false, paused: false, attention: ahead.lastError ?? ahead.currentStep };
  let job = ahead;
  // Existing provider work is reconciled before a held job or sibling scheduling can
  // defer it beyond the background response's short retention. No new request here.
  // A job parked for a person reviews nothing this slice: its responses get the whole slice. The world's claim
  // counter, one step per slice, decides where each pass starts.
  if (!finalizingTail && automatic && await subjectUpgradeOf(c.db, gameId)) {
    const parked = !!ahead.currentStep && PARKED_STEPS.includes(ahead.currentStep);
    await advanceContinuityInBackground(c, gameId, { deadlineAt: parked ? options.hardDeadlineAt : pollDeadlineAt, running: stillRunning,
      turn: ahead.attempts });
    const refreshed = await c.db.generationJob.findUnique({ where: { id: ahead.id } });
    if (!refreshed) return { ...empty, pending: false, claimed: false, paused: false };
    job = refreshed;
    // The independent clock may have stopped the game while the GET ran.
    if (trialPin && await purchasesClosed(c.db)) return stoppedSeat;
  }
  if (await ownerArtWaitActive(c.db, gameId, job) || respectSchedule && job.nextEligibleAt && job.nextEligibleAt.getTime() > Date.now())
    return { ...empty, pending: true, claimed: false, paused: false };
  // A v7 hide buys only its image. Reuse the dispatch boundary's conservative
  // minimum, then let it recheck after reservation and bound the actual call.
  const minHideMs = advisory ? LOCAL_PATCH_MIN_PROVIDER_MS.render + LOCAL_PATCH_PHASE_MARGIN_MS : LOCAL_PATCH_MIN_SLICE_MS;
  if (options.hardDeadlineAt !== undefined && options.hardDeadlineAt - Date.now() < minHideMs) {
    return { ...empty, pending: true, claimed: false, paused: false };
  }

  // local-patch-continue-in-slice/v1: a world the engine parked on one of its own interruptions that is now admitted.
  if (!finalizingTail && automatic && (retryHold26 || job.currentStep === LOCAL_PATCH_NEEDS_RELEASE) && await subjectUpgradeOf(c.db, gameId)) {
    if (retryHold26 && (job.status !== "FAILED" || job.attempts !== ahead.attempts ||
        parkedHoldSha256(job) !== options.structuredWake?.holdSha256 || (job.nextEligibleAt?.getTime() ?? 0) > Date.now()))
      return { ...empty, pending: false, claimed: false, paused: false, attention: job.lastError };
    await resumeParkedInterruption(c, gameId, job, { readBoardArt: deps.readBoardArt },
      (options.hardDeadlineAt ?? Date.now() + 270_000) - LOCAL_PATCH_PHASE_MARGIN_MS, options.structuredWake?.keys);
    job = await c.db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
  }
  if (retryHold26) {
    // A wake only records the continuation and releases its exact hold. A
    // fresh ordinary turn must claim the job and authorize the next question.
    const pending = job.status === "QUEUED" && job.currentStep === "local-patch";
    return { ...empty, pending, claimed: false, paused: false, attention: pending ? null : job.lastError };
  }
  if (!finalizingTail && automatic && job.currentStep === LOCAL_PATCH_NEEDS_RELEASE) {
    await recoverLocalPatchImageInterruptions(c, gameId);
    const budget = boardWizardBudgetOf(c), worldId = boardWizardWorldId(gameId);
    const audit = await budget.audit(worldId);
    if (game.scenes.every(scene => hasLocalPatchCapability(scene.sceneVersion, "integratedQuality")) && audit.unknownRequestKeys.some(key => key.startsWith("self-repair:board:"))) {
      for (const scene of game.scenes) {
        const prepared = await prepareLocalPatchBoardReview(c, { gameId, sceneId: scene.id }, { readBoardArt: deps.readBoardArt });
        if (prepared.ready && audit.unknownRequestKeys.includes(prepared.requestKey)) await recoverPreparedLocalPatchReview(c, prepared);
        else if (playerReviewEnabled() && (!prepared.ready || !prepared.extraPlan)) {
          const calibrated = await prepareLocalPatchBoardReview(c, { gameId, sceneId: scene.id }, { readBoardArt: deps.readBoardArt },
            { includePlayerCandidates: true, playerReview: true });
          if (calibrated.ready && audit.unknownRequestKeys.includes(calibrated.requestKey))
            await recoverPreparedLocalPatchReview(c, calibrated);
        }
      }
      // An enrolled world's dual questions have their own keys (quality, continuity, subject);
      // the ordinary recovery continues each one it can find again, within its bounds.
      if (await subjectUpgradeOf(c.db, gameId)) await recoverEnrolledReviewInterruptions(c, gameId, { readBoardArt: deps.readBoardArt });
    }
    job = await c.db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
  }
  // A lean world waits minutes, not an hour, for its in-flight answers to settle under its ceiling:
  // a Sol answer settles in minutes (local-patch-lean/v1).
  if (job.currentStep === LOCAL_PATCH_RECOVERY_BUDGET_WAIT && job.updatedAt.getTime() > Date.now()
    - (await isLeanWorld(c.db, gameId) ? LEAN_RECOVERY_BACKOFF_MS : LOCAL_PATCH_RECOVERY_BACKOFF_MS))
    return { ...empty, pending: true, claimed: false, paused: false };
  if (job.currentStep === LOCAL_PATCH_EVIDENCE_RETRY_WAIT && job.updatedAt.getTime() > Date.now() - LOCAL_PATCH_EVIDENCE_RETRY_BACKOFF_MS)
    return { ...empty, pending: true, claimed: false, paused: false };

  // The claim, and the takeover in the same statement: either this job is not
  // running, or whoever had it has not said anything for a lease. `attempts`
  // moves with it, so every write below can prove it belongs to THIS claim.
  //
  // `attempts` is IN THE CONDITION, not only in the increment. Without it the
  // claim succeeded while the token was computed from the earlier read, so a
  // worker that claimed and released in between left this one holding a number
  // that matched nothing: every fence failed, its own release matched no row,
  // and the job sat occupied until the lease ran out. Losing the race is fine -
  // the next tick takes it - but believing you won it with the wrong number is
  // not.
  // A bounded free compositor correction can resume ONLY its authenticated
  // from-birth prop refusal. It grants no picture, opinion or budget.
  if (!finalizingTail && isOneHideWaitStep(job.currentStep) && await resumeBoundEnvelopeReconciliation(c, gameId))
    job = await c.db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
  if (!finalizingTail && job.currentStep === LOCAL_PATCH_RECOVERY_EXHAUSTED && await resumeKingdomNeighborReview(c, gameId))
    job = await c.db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
  if (!finalizingTail && kingdomPlacement && job.currentStep === LOCAL_PATCH_RECOVERY_EXHAUSTED
    && await resumeKingdomHeadEdge(c, gameId, job, deps.readBoardArt))
    return { ...empty, pending: true, claimed: false, paused: false };
  if (!finalizingTail && isOneHideWaitStep(job.currentStep) && await resumePropJoinRepair(c, gameId))
    job = await c.db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
  if (!finalizingTail && isOneHideWaitStep(job.currentStep) && await resumeQaCompletionRecovery(c, gameId))
    job = await c.db.generationJob.findUniqueOrThrow({ where: { id: job.id } });
  // A job parked for a person is not a job to take. Every OTHER failure stays
  // claimable, because those do get better by trying again.
  if (job.currentStep && PARKED_STEPS.includes(job.currentStep)) {
    return { ...empty, pending: false, claimed: false, paused: false, attention: job.lastError ?? job.currentStep };
  }
  if (job.currentStep === ONE_HIDE_STEP) return { ...empty, pending: true, claimed: false, paused: false };
  const observeProgress = respectSchedule && automatic && workMode !== REVIEW_EXISTING_WORK_MODE;
  const eligibleAt = new Date(Date.now());
  if (respectSchedule && job.nextEligibleAt && job.nextEligibleAt > eligibleAt)
    return { ...empty, pending: true, claimed: false, paused: false };
  const readMilestones = async (db: Pick<Prisma.TransactionClient, "targetVariantAsset">) => localPatchMilestones(
    await db.targetVariantAsset.findMany({
      where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
      select: { id: true, status: true, assetId: true, judgeJson: true },
    }));
  const milestonesAtStart = observeProgress ? await readMilestones(c.db) : null;
  const liveGame = { status: "TARGETS_GENERATING", deletedAt: null, styleVersion: LOCAL_PATCH_STYLE,
    ...(publicationOnly ? { ownerId: options.publicationOwnerId } : {}) } satisfies Prisma.GameWhereInput;
  // Preserve the exact eligible job observed above, including a null step.
  // A retry cannot adopt a new schedule, a renewed lease or a different job.
  // paint-width/v1: the previous slice's overload note, read before the claim clears it.
  const overloadStreak = paintOverloadStreak(job.lastError);
  const observed = { id: job.id, gameId, attempts: job.attempts, status: job.status, currentStep: job.currentStep,
    updatedAt: job.updatedAt, nextEligibleAt: job.nextEligibleAt, game: liveGame } satisfies Prisma.GenerationJobWhereInput;
  const claimJob = async (db: Pick<Prisma.TransactionClient, "generationJob">) => {
    const now = Date.now();
    if (options.hardDeadlineAt !== undefined && options.hardDeadlineAt - now < minHideMs) return { count: 0 };
    return db.generationJob.updateMany({
      where: { ...observed, AND: [
        { OR: [{ status: { not: "RUNNING" } }, { updatedAt: { lt: new Date(now - LOCAL_PATCH_LEASE_MS) } }] },
        ...(respectSchedule ? [{ OR: [{ nextEligibleAt: null }, { nextEligibleAt: { lte: new Date(now) } }] }] : []),
      ] },
      data: { status: "RUNNING", attempts: { increment: 1 }, currentStep: "local-patch", lastError: null, nextEligibleAt: null },
    });
  };
  const claimed = trialPin
    ? await withTransactionRetry(c.db, async tx => await purchasesClosed(tx) ? null : claimJob(tx),
      { isolationLevel: "Serializable" }, { retryExpiredInCallback: true, deadlineAt: options.hardDeadlineAt })
    : await retryDatabaseWrite(() => claimJob(c.db));
  if (claimed === null) return stoppedSeat;
  if (!claimed.count) return { ...empty, pending: true, claimed: false, paused: false };
  const claim = job.attempts + 1;
  // Retry just this compare-and-set. A stopped game, a replacement worker or
  // another decision on the same attempt keeps its own state.
  const claimWhere = { id: job.id, gameId, attempts: claim, currentStep: "local-patch", game: liveGame };
  const updateClaim = (data: Prisma.GenerationJobUpdateManyArgs["data"], includeFailed = false) =>
    retryDatabaseWrite(() => c.db.generationJob.updateMany({
      where: { ...claimWhere, status: includeFailed ? { in: ["RUNNING", "FAILED"] } : "RUNNING",
        updatedAt: { gte: new Date(Date.now() - LOCAL_PATCH_LEASE_MS) } },
      data,
    }));
  let imageHoldReason: string | null = null;
  const imageCapacityCheckAt = async (db: Prisma.TransactionClient, now: number) => {
    if (!trial?.structuredReview) return null;
    const retryAt = await nextFundedImageCapacity(db, gameId, now);
    if (retryAt === null) return null;
    // Allow an earlier independent turn. The permit separately enforces the
    // provider's full delay, even if the image wake is already due.
    return Math.min(now + LEAN_RECOVERY_BACKOFF_MS, retryAt > now ? retryAt : now + 60_000);
  };
  const failClaim = async (error: unknown) => {
    // The outer claim handler records the exact wake. Publishing FAILED even
    // briefly would let QA persist a HOLD before that checkpoint is written.
    if (await imageCapacityCheckAt(c.db, Date.now()) !== null) return;
    await updateClaim({ status: "FAILED", lastError: (error instanceof Error ? error.message : String(error)).slice(0, 500) });
  };
  const retryCheckpoint = async (db: Prisma.TransactionClient,
    { retryAt, pollAt, verifiedWait = false, failure }: LocalPatchRetry):
    Promise<ReturnType<typeof localPatchStallAfterClaim> & { provenImageWait?: true }> => {
    const milestones = milestonesAtStart && !verifiedWait ? await readMilestones(db) : null;
    const noAdvance = milestones && ![...milestones].some(([id, checkpoint]) => milestonesAtStart?.get(id) !== checkpoint);
    const now = Date.now();
    const stall = localPatchStallAfterClaim({ noProgressSince: job.noProgressSince ?? null,
      noProgressClaims: job.noProgressClaims ?? 0 }, now, !noAdvance, failure !== undefined);
    const checkpoint = retryAt !== undefined ? { ...stall, nextEligibleAt: new Date(retryAt) }
      : pollAt !== undefined && !stall.exhausted ? { ...stall, nextEligibleAt: new Date(pollAt) } : stall;
    // Keep reading a purchased background reply while it can still settle.
    // Image recovery independently enforces its own purchase retry time.
    const awaitingReview = observeProgress && c.backgroundReview && (checkpoint.nextEligibleAt || checkpoint.exhausted)
      && (await backgroundReviewWaiting(db, gameId, { inFlightOnly: true, withinDeadlineAt: now }).catch(error => { propagateWriteConflict(error); return null; }))?.size;
    // A sibling error can interrupt the turn after it saved a provider wait.
    // Recheck that funded wait before recording a failure or a terminal stall.
    if (trial?.structuredReview && (checkpoint.exhausted || failure !== undefined)) {
      const imageCheck = await imageCapacityCheckAt(db, now);
      if (imageCheck !== null) return {
        ...NO_LOCAL_PATCH_STALL, nextEligibleAt: new Date(Math.min(imageCheck, awaitingReview ? now + 60_000 : Infinity)),
        exhausted: false, provenImageWait: true as const,
      };
    }
    if (awaitingReview || checkpoint.exhausted && trial?.structuredReview && (await structuredRateLimit26(db, gameId)).size)
      return keepLocalPatchPolling(checkpoint, now);
    return checkpoint;
  };
  if (automatic) watchClaim(async error => {
    // The token names this particular claim, even if it already marked itself
    // FAILED on a transient error. A replaced or parked claim is left alone.
    const where = { ...claimWhere, status: { in: ["RUNNING", "FAILED"] } };
    if (imageHoldReason) {
      // A failure during recovery or board bookkeeping must preserve the
      // original parking reason, even if reading the milestones would fail.
      await updateClaim({ status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE, lastError: imageHoldReason }, true);
      return;
    }
    if (!observeProgress) return;
    await withTransactionRetry(c.db, async tx => {
      const failure = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      const { exhausted, provenImageWait, ...checkpoint } = await retryCheckpoint(tx, { verifiedWait: error instanceof GenerationPaused, failure });
      await tx.generationJob.updateMany({
        where,
        data: { ...checkpoint, status: provenImageWait ? "QUEUED" : "FAILED",
          lastError: exhausted ? ((trial ? "FAULT " : "") + [LOCAL_PATCH_WORKER_ERRORS, failure].join(" ")).slice(0, 500) : failure,
          ...(exhausted ? { currentStep: trial ? QA_PLANNER_FAULT : LOCAL_PATCH_RECOVERY_EXHAUSTED } : {}) },
      });
    });
  });

  /**
   * Proof, inside the transaction that writes a target, that this worker still
   * holds the work and the game is still one that may receive child imagery.
   * A taken-over worker finishing a slow render writes nothing.
   */
  const fence = async (tx: Prisma.TransactionClient) => {
    const live = await tx.game.updateMany({
      where: { id: gameId, status: "TARGETS_GENERATING", deletedAt: null, styleVersion: LOCAL_PATCH_STYLE,
        ...(publicationOnly ? { ownerId: options.publicationOwnerId } : {}) },
      data: { styleVersion: LOCAL_PATCH_STYLE },
    });
    const held = await tx.generationJob.updateMany({
      where: { id: job.id, attempts: claim, status: "RUNNING", currentStep: "local-patch" },
      data: { currentStep: "local-patch" },
    });
    if (held.count !== 1 || live.count !== 1) throw new Error("LOCAL_PATCH_WORLD: this claim is no longer ours; a stale worker may not write child imagery");
  };
  if (finalizingTail) {
    // Renewal uses the same attempt token and fence as the terminal write.
    // Host limits may exceed the lease, so renew between board reads without
    // claiming again or leaving a background timer running on return.
    let renewedAt = Date.now();
    const renewLease = publicationOnly ? async () => {
      if (Date.now() - renewedAt < 60_000) return;
      await withTransactionRetry(c.db, fence);
      renewedAt = Date.now();
    } : undefined;
    try {
      await finishLocalPatchGame(c, gameId, fence, { transactionTimeoutMs: 120_000,
        sunburstTail: { capMicroUsd: QA_SUNBURST_TAIL_CAP, authorizationSha256: finalizingTail.authorizationSha256,
          deadlineAt: options.hardDeadlineAt, renewLease } });
    } catch (error) {
      // Keep the accepted pictures and ledger intact. The same claim can be
      // released on a database fault, or parked on a failed publication proof.
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      const timedOut = error instanceof LocalPatchPublicationDeadline;
      const refused = reason.startsWith("LOCAL_PATCH_PLAYER:") && !timedOut;
      await updateClaim({
        status: timedOut ? "QUEUED" : "FAILED", currentStep: refused ? LOCAL_PATCH_NEEDS_RELEASE : "local-patch", lastError: reason,
      });
      if (timedOut) return { ...empty, claimed: true, pending: true, paused: false };
      if (!refused) throw error;
      return { ...empty, claimed: true, pending: false, paused: false, attention: reason };
    }
    await deliverLocalPatchNotifications(c, gameId, { deadlineAt: options.hardDeadlineAt })
      .catch(error => console.error("[local-patch] ready; Sunburst completion notification unavailable", error));
    return { ...empty, claimed: true, pending: false, paused: false };
  }
  const failStrictQuality = async (reason: string) => withTransactionRetry(c.db, async tx => {
    await fence(tx);
    await transitionGame({ ...c, db: tx as Container["db"] }, gameId, "GENERATION_FAILED", SYSTEM, { reason });
    await tx.game.update({ where: { id: gameId }, data: { lastError: reason, configJson: null } });
    await tx.generationJob.update({ where: { id: job.id }, data: { status: "DONE", currentStep: LOCAL_PATCH_QUALITY_FAILED, lastError: reason } });
  });
  const saveRestDiagnostics = async (tx: Prisma.TransactionClient, reason: string, rests?: readonly VerifiedRest26[], stalled = false, alternatives?: ReturnType<typeof routeInventory26>[]) => {
    if (rests?.length) await tx.auditLog.create({ data: {
      id: "aud_rest_" + boardConditioningHash([gameId, job.id, claim, rests]).slice(0, 40), actorType: "SYSTEM",
      action: "local-patch:rest-diagnostics/v1", entityType: "Game", entityId: gameId,
      metaJson: JSON.stringify({ version: "local-patch-rest-diagnostics/v1", reason, hides: rests,
        ...(alternatives?.length ? { alternatives } : {}),
        ...(stalled || alternatives?.length ? { additionalProviderCallsAtDecision: 0 } : { providerCalls: 0 }) }),
    } });
  };
  const parkExhausted = async (reason: string, rests?: readonly VerifiedRest26[], kind: "NO_PATH" | "FAULT" = "FAULT",
      alternatives?: ReturnType<typeof routeInventory26>[]) => withTransactionRetry(c.db, async tx => {
    await fence(tx);
    await saveRestDiagnostics(tx, reason, rests, false, alternatives);
    const held = await tx.generationJob.update({ where: { id: job.id }, data: {
      status: "FAILED", currentStep: trial ? kind === "NO_PATH" ? QA_PLANNER_NO_PATH : QA_PLANNER_FAULT
        : LOCAL_PATCH_RECOVERY_EXHAUSTED, lastError: reason.slice(0, 500),
    } });
    if (trial) return;
    const scoped = { ...c, db: tx as Container["db"], storage: c.storage.id === "db" ? new DbStorage(tx) : c.storage };
    const currentStep = await oneHideExhaustedStep(scoped, gameId);
    if (currentStep !== held.currentStep) await tx.generationJob.update({ where: { id: job.id }, data: { currentStep, updatedAt: held.updatedAt } });
  }, env().APP_ENV === "qa" ? { timeout: 30_000 } : undefined);
  const yieldToContinue = async (options: LocalPatchRetry & { rests?: readonly LocalPatchRest[]; holdUntil?: number } = {}) => {
    const attention = await withTransactionRetry(c.db, async tx => {
      await fence(tx);
      const { exhausted, provenImageWait: _provenImageWait, ...checkpoint } = await retryCheckpoint(tx, options);
      const exhaustedReason = options.failure !== undefined ? LOCAL_PATCH_WORKER_ERRORS
        : `local-patch: ${checkpoint.noProgressClaims} claims over at least 20 minutes recorded no new usable image or review decision; inspect the remaining route before retrying.`;
      const reason = exhausted ? (trial ? "FAULT " : "") + exhaustedReason : null;
      if (reason) await saveRestDiagnostics(tx, reason, options.rests, true);
      const lastError = [reason, options.failure].filter(Boolean).join(" ").slice(0, 500) || null;
      await tx.generationJob.update({ where: { id: job.id }, data: {
        ...(observeProgress ? checkpoint : options.retryAt ? { nextEligibleAt: checkpoint.nextEligibleAt } : options.holdUntil ? { nextEligibleAt: new Date(options.holdUntil) } : {}),
        status: reason ? "FAILED" : "QUEUED",
        currentStep: reason ? trial ? QA_PLANNER_FAULT : LOCAL_PATCH_RECOVERY_EXHAUSTED : options.retryAt ? LOCAL_PATCH_IMAGE_REPLACEMENT_WAIT : "local-patch",
        lastError,
      } });
      return reason;
    });
    return { ...empty, claimed: true, pending: !attention, paused: false, attention };
  };
  /** A refused reservation either waits for capacity that can still appear, or
   * parks with its exact reason. `parked` is null while waiting can help. */
  const deferBudget = async (error: unknown): Promise<{ parked: string | null } | null> => {
    if (!automatic || !(error instanceof WorldBudgetError) || error.code !== "cap_exceeded") return null;
    if (await activateLocalPatchEmergencyBudget(c, gameId, error, fence)) return { parked: null };
    const audit = await boardWizardBudgetOf(c).audit(boardWizardWorldId(gameId));
    if (audit.pendingRequestKeys.length) {
      // A reservation still in flight can settle below its hold and return capacity.
      if (trial) {
        const now = Date.now();
        const imageCheck = await imageCapacityCheckAt(c.db, now);
        const outcome = await yieldToContinue(imageCheck === null
          ? { pollAt: now + LEAN_RECOVERY_BACKOFF_MS } : { pollAt: imageCheck, verifiedWait: true });
        return { parked: outcome.attention };
      }
      await withTransactionRetry(c.db, async tx => {
        await fence(tx);
        await tx.generationJob.update({ where: { id: job.id }, data: { ...NO_LOCAL_PATCH_STALL, status: "QUEUED", currentStep: LOCAL_PATCH_RECOVERY_BUDGET_WAIT,
          lastError: "Automatic recovery needs service budget capacity; no parent quality approval is required. " + error.message } });
      });
      return { parked: null };
    }
    // The ceiling is fixed, its one automatic extension is spent or does not
    // apply, and nothing in flight can return capacity: another hour cannot help.
    // The ledger's own ceiling refuses without naming the reservation; only
    // the narrower commercial cap attaches it. Nothing is invented here.
    // A reservation of unknown outcome stays held until a person reconciles it.
    const needed = error.refusedReservation?.reserveMicroUsd, unknown = audit.unknownRequestKeys.length;
    const reason = `local-patch: no automatic action remains within the authorized world budget; the next required purchase ${needed ? `reserves ${needed} and ` : "does not fit: "}`
      + `${audit.remainingMicroUsd} of ${audit.capMicroUsd} micro-USD remain with nothing in flight`
      + (unknown ? ` that can settle on its own (${unknown} of unknown outcome await reconciliation)` : "")
      + ". A service decision is required; no parent approval is requested.";
    // kingdom-generation/v6: the hard ceiling closes the world and refunds its order (Guy, 2026-11-19). The customer
    // outcome does not wait on supplier accounting (review QAV6-01): every UNKNOWN stays reserved and recorded in full
    // for reconciliation; nothing paid or pending is released. Free work was already read: a settled answer waiting
    // yields before this point, and a pending reservation waits above.
    const closed = await closeKingdomWorldAtCeiling(c, gameId, job.id, reason, fence);
    if (closed) return { parked: closed.reason };
    await parkExhausted(reason);
    return { parked: reason };
  };
  /** local-patch-settled-answer-first/v1: appearances still awaiting review whose current pixels already have an answered
   * round with a settled charge. Each is read by its own exact question before anything is bought or a budget stop is
   * taken; one its exact question cannot replay is left to the ordinary route (`unreplayable`, this slice only). */
  const unreplayable = new Set<string>();
  const settledAnswersWaiting = () => settledLocalPatchReviews(c, gameId, {
    trial: !!trial, kingdomContinuation: !!kingdomPlacement || !!trial, skip: unreplayable,
  });

  // local-patch-lean/v1: a lean world enrolls itself in the subject policy before anything is painted, and
  // never paints without it: a refusal parks the world with its reason, having bought nothing.
  if (automatic) {
    let enrollment: Awaited<ReturnType<typeof enrollLeanWorld>>;
    try { enrollment = await enrollLeanWorld(c, gameId, fence); }
    catch (error) {
      await failClaim(error);
      throw error;
    }
    if (enrollment.state === "refused") {
      await parkExhausted(enrollment.reason);
      return { ...empty, pending: false, claimed: true, paused: false, attention: enrollment.reason };
    }
  }

  // A staged correction is a separate REVIEW-ONLY state. Never let an older
  // failure, a rejected sibling, or an interrupted tick fall into image retries.
  try {
    const { runLocalPatchQualityPilot } = await import("./local-patch-quality-pilot");
    const pilot = workMode === REVIEW_EXISTING_WORK_MODE
      ? await runLocalPatchQualityPilot(c, gameId, { ...deps, fence }, options.hardDeadlineAt, workMode)
      : await runLocalPatchQualityPilot(c, gameId, { ...deps, fence }, options.hardDeadlineAt);
    if (pilot) {
      if (pilot.pending) await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.generationJob.update({ where: { id: job.id },
        data: { status: "QUEUED", currentStep: "local-patch", lastError: null } }); });
      return { ...empty, claimed: true, paused: false, ...pilot };
    }
    const repair = await runLocalPatchPaidRepair(c, gameId, { fence, apiKey: deps.apiKey,
      deadlineAt: options.hardDeadlineAt, judge: options.repairJudge });
    if (repair.state !== "none" && !(automatic && repair.state === "blocked")) {
      if (repair.state === "committed") {
        await finishLocalPatchGame(c, gameId, fence);
        await deliverLocalPatchNotifications(c, gameId, { deadlineAt: options.hardDeadlineAt }).catch(error => console.error("[local-patch] ready; repair notification unavailable", error));
      } else if (repair.state === "blocked") await failStrictQuality(repair.reason ?? "The paid-image correction did not pass visual review");
      else await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.generationJob.update({ where: { id: job.id }, data: {
        status: repair.state === "held" ? "FAILED" : "QUEUED", currentStep: repair.state === "held" ? LOCAL_PATCH_NEEDS_RELEASE : "local-patch",
        lastError: repair.reason } }); });
      return { ...empty, claimed: true, pending: repair.state === "pending", paused: false,
        attention: repair.state === "blocked" || repair.state === "held" ? repair.reason : null };
    }
  } catch (error) {
    if (error instanceof GenerationPaused) {
      const turn = await yieldToContinue({ verifiedWait: true });
      return { ...turn, pending: false, paused: true };
    }
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const refused = error instanceof LocalPatchPaidRepairError || /^LOCAL_PATCH_(PLAYER|REPAIR_REVIEW|QUALITY_PILOT):/.test(reason);
    if (observeProgress && !refused) return yieldToContinue({ failure: reason });
    await updateClaim({ status: "FAILED", currentStep: refused ? LOCAL_PATCH_NEEDS_RELEASE : "local-patch", lastError: reason });
    // A transient DB write/lost acknowledgement does not authorize a fresh
    // image or require an operator: the same durable repair branch replays.
    return { ...empty, claimed: true, pending: !refused, paused: false, attention: refused ? reason : null };
  }

  if (automatic) {
    await reconcilePendingLocalPatchImages(c, gameId, claim, fence);
    await recoverLocalPatchImageInterruptions(c, gameId, fence);
    await applyPropJoinRepair(c, gameId, undefined, { fence, readBoardArt: deps.readBoardArt });
  }

  const blocked: { boardId: string; reason: string }[] = [];
  const work: { board: LocalPatchBoard; hide: LocalPatchHide; sceneId: string }[] = [];
  for (const scene of game.scenes) {
    const board = boardFor(scene.sceneSlug, scene.sceneVersion);
    if (!board) { blocked.push({ boardId: scene.sceneSlug, reason: `${scene.sceneSlug} has no authored local-patch placements` }); continue; }
    const reason = localPatchBoardBlockedReason(board);
    if (reason) { blocked.push({ boardId: scene.sceneSlug, reason }); continue; }
    for (const hide of board.hides) work.push({ board, hide, sceneId: scene.id });
  }

  let rows = await c.db.targetVariantAsset.findMany({
    where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
    include: { targetInstance: { select: { targetId: true, gameSceneId: true } } },
  });
  if (trial && (blocked.length || work.length !== 27)) {
    const attention = "FAULT local-patch: incomplete authored placement set for the sealed world";
    await parkExhausted(attention);
    return { ...empty, pending: false, claimed: true, paused: false, attention, blocked };
  }
  const headEdgesAtStart = new Set(kingdomPlacement ? rows.filter(kingdomHeadEdgeCandidate).map(row => row.judgeJson) : []);
  // A last refusal can arrive AFTER the free composition pass. Give only
  // newly observed evidence a turn. An unchanged or ineligible join parks.
  const pendingJoin = (row: (typeof rows)[number]) => sourceBodyGapCandidate(row) || needsPlayerScale(row) || trioCandidate(row) || pendingScaleReading(row);
  const joinsAtStart = new Set(rows.filter(pendingJoin).map(row => row.judgeJson));
  const newBodyJoin = (candidates: typeof rows) => candidates.some(row =>
    row.status === 'FAILED' && !joinsAtStart.has(row.judgeJson) && pendingJoin(row));
  const newKingdomHeadEdge = (candidates: typeof rows) => !!kingdomPlacement && candidates.some(row =>
    !headEdgesAtStart.has(row.judgeJson) && kingdomHeadEdgeCandidate(row));
  const stateOf = (sceneId: string, targetId: string) =>
    rows.find(r => r.targetInstance.gameSceneId === sceneId && r.targetInstance.targetId === targetId);
  // Correct deterministic clipping from the retained current purchase BEFORE
  // planning another image attempt. Old decisions are archived, not transferred
  // onto changed pixels; a fresh board review will bind the new composition.
  if (strict) {
    const stale = work.filter(item => {
      const row = stateOf(item.sceneId, item.hide.targetId);
      // A missing review receipt on current trial pixels does not identify a
      // historical v3 composition to migrate. Keep the original for diagnosis.
      if (trial && row && (structuredServerRetry26(row) || unresolved26(row, false))) return false;
      return row && localPatchNeedsRecomposition(row, game.scenes.find(scene => scene.id === item.sceneId)!.sceneVersion, playerReviewEnabled());
    });
    const refreshLimit = Math.max(1, options.maxHides ?? 5);
    try {
      for (const item of stale.slice(0, refreshLimit)) {
        await recomposeLocalPatchHide(c, { gameId, ...item }, { fence, readBoardArt: deps.readBoardArt });
        const scene = game.scenes.find(value => value.id === item.sceneId)!;
        scene.generationStatus = "NEEDS_REGENERATION";
      }
    } catch (error) {
      const attention = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.generationJob.update({ where: { id: job.id },
        data: { status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE, lastError: attention } }); });
      return { ...empty, pending: false, claimed: true, paused: false, attention };
    }
    if (stale.length > refreshLimit) return yieldToContinue();
    if (stale.length) rows = await c.db.targetVariantAsset.findMany({
      where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
      include: { targetInstance: { select: { targetId: true, gameSceneId: true } } },
    });
  }
  // The worker can stop after committing an unreadable review but before the
  // terminal game transition. That is still unresolved evidence on restart,
  // never permission to buy another image merely to obtain a different judge.
  const extraPlan = await readLocalPatchExtraAttemptPlan(c, gameId);
  const kingdomRelease = !!kingdomPlacement && !extraPlan && await kingdomGenerationReleaseOf(c.db, gameId);
  const kingdomFairQueue = !!kingdomRelease && [KINGDOM_GENERATION_V7, KINGDOM_GENERATION_V8, KINGDOM_GENERATION_V9]
    .some(version => kingdomRelease.version === version);
  const kingdomFirstPaintOwed = () => kingdomFairQueue && work.some(item => {
    const row = stateOf(item.sceneId, item.hide.targetId);
    return !row || row.status === "PENDING" && !row.assetId;
  });
  const neighborReview = kingdomRelease && await kingdomNeighborReviewOf(c.db, gameId);
  // local-patch-continue-in-slice/v1. A ledger held only by review answers the automatic continuation admits does not
  // park the world: it yields, queued (a candidate of the scheduled selection), and its next slice continues them first.
  // A continuation this slice already tried and could not complete parks the world, never yields it again, and the park
  // says exactly why (`blockedWhy`): a person reads what to reconcile or authorize, never only that the ledger is held.
  let continuationBlocked = false;
  const blockedWhy: ContinuationWhy = {};
  const continuable = async () => {
    if (!automatic || extraPlan || continuationBlocked) return false;
    const open = await openAdmittedInterruptions(c, gameId, blockedWhy);
    return open !== "blocked" && open.size > 0;
  };
  const parkReason = (fallback: string) => blockedWhy.reason ? `${LOCAL_PATCH_CONTINUE_IN_SLICE}: ${blockedWhy.reason}`.slice(0, 500) : fallback;
  // First, while this slice has its time, under its own claim: one image at a time, each prepared alone. Also when the
  // ledger is not held: an approval whose image never recorded it (its pass stopped) is finished here.
  if (automatic && !extraPlan && await subjectUpgradeOf(c.db, gameId)) {
    const continued = await continueAdmittedReviewInterruptions(c, gameId, { readBoardArt: deps.readBoardArt },
      (options.hardDeadlineAt ?? Date.now() + 270_000) - LOCAL_PATCH_PHASE_MARGIN_MS, fence, blockedWhy);
    if (continued === "partial") return yieldToContinue();
    if (trial && continued === "done") rows = await c.db.targetVariantAsset.findMany({
      where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
      include: { targetInstance: { select: { targetId: true, gameSceneId: true } } },
    });
    continuationBlocked = continued === "blocked";
  }
  const reviewedScenes = new Set<string>();
  const ownerArtEnabled = usesPlayerArtDetails(playerArt?.context) && !!ownerArtSettings(c);
  const ownerHolds = new Map<string, OwnerArtChoice>(ownerArtEnabled
    ? (await pendingOwnerArtChoices(c.db, gameId)).map(choice => [choice.variantId, choice]) : []);
  let ownerArtRetry: "claimed" | "short-slice" | undefined;
  type OwnerWaitRow = Pick<(typeof rows)[number], "id" | "attempts" | "status" | "assetId" | "judgeJson" | "rejectedAssetIdsJson">;
  const ownerWaiting = (row: OwnerWaitRow | undefined) => {
    const choice = row && ownerHolds.get(row.id);
    return !!choice && row?.status === "FAILED" && choice.stoppedShotSha256 === ownerArtCheckpoint(row);
  };
  const askOwner = async (hideId: string, row: OwnerWaitRow, spareChoiceSha256?: string) => {
    if (!ownerArtEnabled || !trial || ownerWaiting(row)) return ownerWaiting(row);
    const requested = await requestOwnerArtChoice(c, { gameId, variantId: row.id, hideId, sceneVersion: trial.version },
      row, fence, spareChoiceSha256, options.hardDeadlineAt);
    if (requested === "ineligible" || requested === "exhausted") return false;
    if (requested === "queued") {
      try {
        for (const choice of await pendingOwnerArtChoices(c.db, gameId)) ownerHolds.set(choice.variantId, choice);
        await deliverOwnerArtChoices(c, { gameId, deadlineAt: Math.min(Date.now() + 10_000, options.hardDeadlineAt ?? Infinity) });
      } catch { console.warn("[local-patch] owner art notice queued for maintenance"); }
      return true;
    }
    // A short turn keeps the normal stall clock. A journaled claim can wait
    // for its bounded retry interval.
    if (requested === "deferred") ownerArtRetry = "claimed";
    else ownerArtRetry ??= "short-slice";
    return true;
  };
  /** Paintings their owner asked for with "one more try": at most one per hide, and only the one named. */
  const ownerRetries = new Map<string, NonNullable<Awaited<ReturnType<typeof ownerArtRetryFor>>>>();
  const waitForOwner = async () => {
    await withTransactionRetry(c.db, async tx => {
      await fence(tx);
      // Approval may have committed during this slice, before it released the
      // job. In that case the job must stay immediately eligible.
      const pending = await pendingOwnerArtChoices(tx, gameId);
      const checkAt = pending.length ? new Date(Math.min(Date.now() + OWNER_ART_LIFETIME_MS,
        ...pending.filter(choice => !choice.open && !choice.candidates.length).map(choice => choice.issuedAt + OWNER_ART_LIFETIME_MS))) : null;
      await tx.generationJob.update({ where: { id: job.id }, data: {
        ...NO_LOCAL_PATCH_STALL, status: "QUEUED", currentStep: checkAt ? OWNER_ART_STEP : "local-patch",
        nextEligibleAt: checkAt, lastError: null,
      } });
    });
    return { ...empty, pending: true, claimed: true, paused: false, attention: null };
  };
  // A held claim never grants another purchase. Only independently verified
  // failures can coexist with a new, disjoint reservation under the full cap.
  const deniedReviews = new Map<string, Incident>();
  const cooldowns = new Map<string, number>();
  const refreshFailures = async () => {
    if (trial) for (const failure of (await isolatedByGame(c.db, gameId)).values())
      deniedReviews.set(failure.subject.variantId, failure.diagnosis.incident);
  };
  const confirmedPlayerArtRejection = async (row: { status: string; attempts: number; assetId: string | null;
    rejectedAssetIdsJson: string | null; judgeJson: string | null }, hideId: string, version: 12 | 13) => {
    if (!twoPrimaryPaints || row.attempts < LOCAL_PATCH_NORMAL_ATTEMPTS ||
      !reviewedFailure26(row, hideId, version, true)) return false;
    const receipt = JSON.parse(row.judgeJson!);
    const proof = receipt.boardReview.dual as DualReviewProof;
    const head = proof.quality?.headEvidence;
    if (proof.quality?.faultSeverity !== PLAYER_ART_FAULT_SEVERITY || head?.gameId !== gameId || head.hideId !== hideId ||
      head.shippingSha256 !== proof.imageSha256 || head.geometrySha256 !== proof.geometrySha256 ||
      head.identitySha256 !== proof.identitySha256) return false;
    const quality = readQualityStage(proof.quality, hideId, version);
    // A readable, bound verdict may refuse the subject or visible anatomy
    // independently of the scene-quality role.
    if (!quality || quality.verdict !== "fail" && !(finalArt &&
      isPlayerArtFinalChoice(proof.quality.playerArtContext) && proof.subject && proof.continuity &&
      [proof.subject, proof.continuity].every(role => role.raw === proof.quality.raw &&
        role.fingerprint === proof.quality.fingerprint && role.requestKey === proof.quality.requestKey))) return false;
    return !!await verifiedDualStage(c.db, boardWizardWorldId(gameId), proof.quality, "scene-quality", { allowSingle: true,
      authoredReviewBinding: authoredLocalPatchReviewBinding(proof) });
  };
  const sparePass = refusedSparePass(completion);
  const stopRefusedSpare = async (rows: readonly OwnerWaitRow[]): Promise<{ restored: true } | { reason: string } | null> => {
    sparePass.reset();
    if (!twoPrimaryPaints || !trial) return null;
    if (finalArt && spares.some(entry => entry.choice)) {
      const releases = spares.map(entry => entry.release);
      for (const row of rows) {
        if (row.status !== "FAILED" || row.attempts !== LOCAL_PATCH_NORMAL_ATTEMPTS || !row.judgeJson || ownerWaiting(row)) continue;
        const hideId = JSON.parse(row.judgeJson)?.hide;
        if (typeof hideId !== "string" || !await confirmedPlayerArtRejection(row, hideId, trial.version) ||
          !await spareProvenUnavailable(c.db, gameId, hideId, releases)) continue;
        const restored = await withTransactionRetry(c.db, async tx => {
          await fence(tx);
          const exact = await tx.targetVariantAsset.findUnique({ where: { id: row.id } });
          const upgrade = await subjectUpgradeOf(tx, gameId);
          return !!upgrade && exact?.status === "FAILED" && exact.judgeJson === row.judgeJson &&
            await deliverFinalArt(tx, { gameId, hideId, sceneVersion: trial.version, variantId: row.id,
              identityAssetId: upgrade.identityAssetId, identitySha256: upgrade.identitySha256 }, exact, "spare-unavailable");
        });
        if (restored) return { restored: true };
      }
    }
    for (const { release, choice } of spares) {
      if (!choice) continue;
      const row = rows.find(candidate => candidate.id === choice.second.rowId);
      if (!row || row.attempts !== LOCAL_PATCH_MAX_ATTEMPTS || row.status !== "FAILED" || ownerWaiting(row)) continue;
      if (JSON.parse(row.judgeJson ?? "null")?.spareChoiceSha256 !== choice.choiceSha256) continue;
      const hideId = release.profile.hideId;
      // Its owner already answered "one more try". That painting comes first, and the question is not asked over it.
      if (ownerArtEnabled && await ownerArtRetryFor(c.db, { gameId, variantId: row.id, hideId, sceneVersion: trial.version }, row)) continue;
      const rejected = await confirmedPlayerArtRejection(row, hideId, trial.version);
      let closed = false;
      if (finalArt && !rejected) {
        const result = await withTransactionRetry(c.db, async tx => {
          await fence(tx);
          const exact = await tx.targetVariantAsset.findUnique({ where: { id: row.id } });
          if (!exact || exact.judgeJson !== row.judgeJson || !await closedUnusableArtSpare(tx, gameId, exact, choice))
            return { closed: false, restored: false };
          const upgrade = await subjectUpgradeOf(tx, gameId);
          const restored = !!upgrade && await deliverFinalArt(tx, { gameId, hideId, sceneVersion: trial.version,
            variantId: row.id, identityAssetId: upgrade.identityAssetId, identitySha256: upgrade.identitySha256 },
            exact, "spare-failed", choice);
          return { closed: true, restored };
        });
        if (result.restored) return { restored: true };
        closed = result.closed && !!JSON.parse(row.judgeJson ?? "null")?.renderFault;
      }
      // Both calls (after reviews and after painting) see a partial slice.
      // Keep restoration above, but let the whole-world pass below decide
      // when the last independent sibling has settled. A failed third paint
      // remains ineligible for painting and cannot enter publication.
      if (sparePass.defer(row, closed)) continue;
      if (!rejected && !closed) {
        // An unusable final review is an evidence incident, never a poor
        // picture by inference. Let its admitted same-pixel retry finish.
        if (localPatchEvidenceRecovery(row)?.exhausted) {
          if (await askOwner(hideId, row, choice.choiceSha256)) continue;
          const reason = "FAULT SPARE_REVIEW_EVIDENCE_EXHAUSTED " + hideId;
          await parkExhausted(reason, [{ hideId, rest: "evidence", evidenceKind: "spare-review-exhausted" }]);
          return { reason };
        }
        continue;
      }
      const rest: VerifiedRest26 = { hideId, rest: "spent", routeProof: { version: trial.version, attempts: row.attempts,
        historical: false, qualityRejected: true, noReviewOwed: true, noRepairLeft: true, spare: "USED", twoPaint: true } };
      const terminal = decide({ mode: "VERIFIED_WORLD", active: true, remaining: [rest], pendingReviews: 0,
        ledger: await boardWizardBudgetOf(c).audit(boardWizardWorldId(gameId)), now: Date.now() });
      if (terminal.kind !== "NO_PATH") continue;
      if (await askOwner(hideId, row, choice.choiceSha256)) continue;
      await parkExhausted(terminal.reason, [rest], terminal.kind, terminal.alternatives);
      return { reason: terminal.reason };
    }
    return null;
  };
  await refreshFailures();
  if (trial) {
    const limits = await structuredRateLimit26(c.db, gameId);
    if (limits.size) for (const row of rows) {
      let sha;
      try { sha = JSON.parse(row.judgeJson ?? "null")?.judgedSha256; } catch { continue; }
      const action = limits.get(row.id + ":" + sha);
      if (action?.kind === "wait") cooldowns.set(row.id, action.retryAt);
    }
  }
  const paintCapacity = trial ? await pendingImageCapacity(c.db, gameId) : new Map<string, number>();
  if (paintCapacity.size) {
    const stopped = await stoppedUnsentPaint(c.db, gameId);
    if (stopped) {
      const attention = UNSENT_PAINT_STOP + stopped;
      await parkExhausted(attention);
      return { ...empty, claimed: true, pending: false, paused: false, attention };
    }
  }
  const capacityWakeByHide = new Map<string, number>();
  for (const item of work) {
    const row = stateOf(item.sceneId, item.hide.targetId);
    const key = row?.status === "PENDING" ? `${item.hide.id}:${item.hide.pose}:render:${row.attempts}` : null;
    const retryAt = key === null ? undefined : paintCapacity.get(key);
    if (retryAt !== undefined) capacityWakeByHide.set(item.hide.id, retryAt);
  }
  const imageCapacityWait = (hideId: string) => {
    const at = capacityWakeByHide.get(hideId);
    return at !== undefined && at > Date.now() ? at : undefined;
  };
  const paintAfterUnusableReview = new Set<string>();
  const evidence26 = (row: (typeof rows)[number]) => {
    if (!trial) return null;
    const denied = deniedReviews.get(row.id);
    if (denied) return denied;
    if (cooldowns.has(row.id)) return "rate-limit-backoff";
    const retry = localPatchEvidenceRecovery(row)?.retry === true;
    if (structuredServerRetry26(row)) return retry ? "same-pixels" : "invalid-evidence";
    return unresolved26(row, retry);
  };
  const proposal = (hideId: string, action: "REVIEW" | "PAINT" | "REPAIR", row: (typeof rows)[number] | undefined,
      sent = false, repeatedWindow = false) => decide({ mode: "VERIFIED_SLOT", hideId, action,
    // image26-production/v1: a production enrollment's slot planner is active while its authority holds here.
    active: !!trial && (productionPin ? !env().QA_IMAGE26_TRIAL && productionAuthorityLive(productionPin, image26Runtime(c))
      : env().QA_IMAGE26_TRIAL === trial.trial), now: Date.now(), sent, repeatedWindow,
    approved: row?.status === "APPROVED",
    waitingUntil: ownerWaiting(row) ? Date.now() + OWNER_ART_LIFETIME_MS
      : (action === "PAINT" ? imageCapacityWait(hideId) : undefined) ?? (row ? cooldowns.get(row.id) : undefined),
    incident: row ? deniedReviews.get(row.id) : undefined,
    evidence: row && !(action === "PAINT" && (paintAfterUnusableReview.has(row.id) ||
      spareRow(row) && row.status === "FAILED" && row.attempts === 2)) ? evidence26(row) : null });
  let deferredBudgetError: WorldBudgetError | null = null;
  // local-patch-slice-pacing/v1. A free decision asks no provider, and a review may only send a question, but neither is
  // free of time: each rebuilds one board's evidence (identity, original art, the patch and its panels) and commits it.
  // One is started only while this slice can finish it, the claim is handed back with the rest still runnable, and each
  // is timed by board so a slow one shows in the logs. A board whose questions only await their provider is not rebuilt.
  let longestReviewMs = 0;
  const reviewFits = () => options.hardDeadlineAt === undefined || localPatchReviewFits(options.hardDeadlineAt - Date.now(), longestReviewMs);
  if (kingdomRelease && kingdomPlacement) {
    for (const item of work) {
      const row = stateOf(item.sceneId, item.hide.targetId);
      if (!row) continue;
      const profile = kingdomGenerationWindowForHide(kingdomPlacement, item.hide.id);
      if (!profile) continue;
      if (!reviewFits()) return yieldToContinue();
      let windowRefusal = 'candidate does not carry the paid render';
      if (await prepareKingdomWindow(c, gameId, item.hide.id, row, fence, deps.readBoardArt, why => { windowRefusal = why; })) return yieldToContinue();
      if (profile.authority.sourceErase && row.status === 'GENERATED'
        && retainedWindowMarkerSchema.safeParse(JSON.parse(row.judgeJson ?? 'null')?.retainedWindow).data?.manifestSha256 !== profile.manifestSha256) {
        if ((await boardWizardBudgetOf(c).audit(boardWizardWorldId(gameId))).pendingRequestKeys.length) return yieldToContinue({ verifiedWait: true });
        const attention = 'Kingdom Dragon Cave 1: the painted window could not be authenticated with its original leg erasure (' + windowRefusal + ').';
        await parkExhausted(attention);
        return { ...empty, claimed: true, pending: false, paused: false, attention };
      }
    }
  }
  const timedReview = async <T extends { readonly state: string }>(board: string, kind: "retained" | "settled" | "first" | "complete", review: () => Promise<T>) => {
    const started = Date.now();
    let state = "failed";
    try { const outcome = await review(); state = outcome.state; return outcome; }
    finally {
      const ms = Date.now() - started;
      longestReviewMs = Math.max(longestReviewMs, ms);
      console.info("[local-patch] board review", { gameId, board, kind, state, ms });
    }
  };
  const awaitingBoards = new Set<string>();
  // Scheduling only: publication re-verifies every subject stage, bill and binding.
  const subjectUpgrade = automatic && !extraPlan ? await subjectUpgradeOf(c.db, gameId) : null;
  // local-patch-lean/v1: an appearance whose second painting was refused only for who the child is (its quality and
  // continuity answers passed; the subject reading refused) is painted a third time with the reviewer's located
  // reasons, as its second was, and no paid diagnosis. Any other refusal, and a third one, goes to self-repair.
  const leanWorld = !!subjectUpgrade && await isLeanWorld(c.db, gameId);
  const leanThirdPainting = (row: { status: string; attempts: number; judgeJson: string | null } | undefined) => !twoPrimaryPaints && leanWorld && !!row
    && row.status === "FAILED" && row.attempts === LOCAL_PATCH_NORMAL_ATTEMPTS && leanSubjectOnlyRefusal(row.judgeJson, subjectUpgrade!.ageYears, game.scenes[0]!.sceneVersion);
  const guideGrant = automatic && !extraPlan ? await detectivesSingleReviewAuthorization(c.db, gameId) : null;
  const guideCapacity = !!guideGrant && await hasDetectivesLowCapacity(c, gameId);
  const contextPin=automatic&&!extraPlan?await readWholeSourceContextPin(c.db,gameId):null;
  const contextPainting=(row:typeof rows[number]|undefined)=>!twoPrimaryPaints&&!!row&&!!contextPin&&wholeSourceContextCandidate(contextPin,row);
  const contextExhausted=(row:typeof rows[number]|undefined)=>!!row&&wholeSourceContextExhausted(row);
  const journeyPins=!twoPrimaryPaints&&game.scenes.every(scene=>scene.sceneVersion===13)?await journeyHeadPinsOf(c.db,gameId):[];
  const journeyPainting=(row:typeof rows[number]|undefined)=>!!row&&journeyPins.some(p=>journeyHeadCandidate(p,row));
  const journeyExhausted=(row:typeof rows[number]|undefined)=>!!row&&row.status==='FAILED'&&row.attempts>=2&&!!journeyHeadMarker(row);
  const sourceHeadPin=automatic&&!extraPlan?await sourceHeadRecoveryPinOf(c.db,gameId):null;
  const headPainting=(row:typeof rows[number]|undefined)=>!twoPrimaryPaints&&!!row&&!!sourceHeadPin&&sourceHeadRecoveryCandidate(sourceHeadPin,row);
  const headExhausted=(row:typeof rows[number]|undefined)=>!!row&&row.status==='FAILED'&&row.attempts===4&&!!sourceHeadMarker(row);
  const bodyPin=guideCapacity?await readSourceBodyRepairPin(c.db,gameId):null;
  const bodyPainting=(row:typeof rows[number]|undefined)=>!twoPrimaryPaints&&!!row&&!!bodyPin&&sourceBodyPurchaseCandidate(bodyPin,row);
  const bodyExhausted=(row:typeof rows[number]|undefined)=>!!row&&row.status==='FAILED'&&!!sourceBodyMarker(row)&&row.attempts===sourceBodyMarker(row)!.authorizedAttempt;
  const nativeTailRows = new Set<string>();
  if (guideCapacity) for (const row of rows) if (nativeMaskTailCandidate(row) && await detectivesNativeMaskTail(c, gameId, row.id)) nativeTailRows.add(row.id);
  const nativeFourthPainting = (row: typeof rows[number] | undefined) => !twoPrimaryPaints && !!row && !spareRow(row) && nativeTailRows.has(row.id) && nativeMaskTailCandidate(row);
  const guidedThirdPainting = (row: Parameters<typeof guidedFrameCandidate>[0] | undefined) => !twoPrimaryPaints && !!row && !!guideGrant
    && guideCapacity && !sourceBodyBirthMarker(row) && guidedFrameCandidate(row);
  const readyReviewOwed = (row: { status: string; judgeJson: string | null }) => localPatchReadyReviewOwed(row,
    { required: !!subjectUpgrade, identitySha256: subjectUpgrade?.identityRevision ? subjectUpgrade.identitySha256 : undefined });
  const sunburstReviewDebtAtStart = deps.renderPolicySha256 === localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY)
    ? rows.filter(readyReviewOwed).length : 0;
  const completionAuthority = automatic && !extraPlan ? await readQaCompletionCapacity(c, boardWizardWorldId(gameId)) : null;
  const legacyHead = completionAuthority ? await reconcileLegacyPaidJoinHead(c, gameId, rows, fence) : { changed: false, continuePaidRows: [] as string[] };
  if (legacyHead.changed) rows = await c.db.targetVariantAsset.findMany({ where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
    include: { targetInstance: { select: { targetId: true, gameSceneId: true } } } });
  if (completionAuthority && await reconcileVisibleHeadPolicy(c, gameId, rows, fence)) rows = await c.db.targetVariantAsset.findMany({
    where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } }, include: { targetInstance: { select: { targetId: true, gameSceneId: true } } } });
  // A slow optional scan must not spend the window reserved for deciding an
  // already-ready image, re-reading an exact settled all-role document, or
  // correcting a measured head fade on pixels already paid for.
  // Retained normal paintings still get their free recovery when none is owed,
  // once per exact candidate state, so an unproductive scan cannot take every
  // slice's paid window (retained-normal-head-scan/v1).
  if (completionAuthority && !rows.some(row => readyReviewOwed(row) || localPatchBoundEnvelopeUndecided(row) || headPixelCorrectionCandidate(row))
    && await restoreRetainedNormalHeadOnce(c, gameId, completionAuthority.authorizationSha256, rows, fence, deps.readBoardArt)) rows = await c.db.targetVariantAsset.findMany({
    where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } }, include: { targetInstance: { select: { targetId: true, gameSceneId: true } } } });
  const legacyReviewOwed = (row: typeof rows[number] | undefined) => !!completionAuthority && !!row
    && !legacyHead.continuePaidRows.includes(row.id) && legacyHeadCorrectionCandidate(row);
  const completionRepair = (row: Parameters<typeof qaCompletionGuidedRepair>[0]) =>
    qaCompletionGuidedRepair(row, game.scenes[0]!.sceneVersion, !!completionAuthority);
  const mechanicalRepair = (row: { status: string; judgeJson: string | null } | undefined) => !!row
    && row.status === "FAILED" && nativeSizeSelfRepairWork(row.judgeJson);
  /** A v1 pose-plan refusal awaiting its v2 question about the same pixels (subject-rejudge/v1), read at the enrolled age. */
  const rejudgePending = (row: Parameters<typeof subjectRejudgePending>[0]) => !!subjectUpgrade && subjectRejudgePending(row, subjectUpgrade.ageYears);
  // A board also owes its v2 re-judgments (subject-rejudge/v1), whatever status the board itself carries.
  const subjectPendingScenes = (current: typeof rows) => new Set(subjectUpgrade ? game.scenes.filter(scene => current.some(row =>
    row.targetInstance.gameSceneId === scene.id && (row.status === "GENERATED" && !subjectStageCurrent(row, subjectUpgrade?.identityRevision ? subjectUpgrade.identitySha256 : undefined) || rejudgePending(row))))
    .map(scene => scene.id) : []);
  const subjectPending = subjectPendingScenes(rows);
  // Review retained pixels before buying diagnostics or replacements. A failed
  // sibling is no reason to withhold the independent ready appearance.
  if (automatic && !extraPlan) {
    const dual = await hasDualVisualReview(c.db, gameId);
    const reload = async () => { rows = await c.db.targetVariantAsset.findMany({
      where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
      include: { targetInstance: { select: { targetId: true, gameSceneId: true } } },
    }); };
    // Free work first, all of it: an answer already paid for, whose question now
    // uses a corrected reader, is decided before anything is reserved or bought.
    // A world never waits for budget while a retained answer could decide it.
    // Separate-role enrolled answers keep their ordinary route. One settled
    // MEDIUM document already carrying all roles may use its exact-bound reader.
    if (dual) for (const scene of game.scenes) {
      if (!hasLocalPatchCapability(scene.sceneVersion, "integratedQuality")) continue;
      const wireHides = trial && subjectUpgrade ? rows.filter(row => row.targetInstance.gameSceneId === scene.id)
        .map(structuredWireHide).filter((id): id is string => !!id) : [];
      for (let turn = 0; turn < 3; turn++) {
        // Try each classified extraction once. A missing correction never
        // prevents an independently corrected sibling from being decided.
        const wireHide = wireHides.shift();
        if (!wireHide && !rows.some(row => row.targetInstance.gameSceneId === scene.id && localPatchRetainedAnswerUndecided(row)
            && (!subjectUpgrade || localPatchBoundEnvelopeUndecided(row)))) break;
        // Out of time is not out of options: yield the claim with the rest of the
        // free work runnable. The next tick starts here again, before anything
        // paid, and nothing is parked for a reason a later tick resolves.
        if (!reviewFits()) {
          await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.generationJob.update({ where: { id: job.id },
            data: { status: "QUEUED", currentStep: "local-patch", lastError: null } }); });
          return { ...empty, claimed: true, pending: true, paused: false };
        }
        let decided;
        try {
          decided = await timedReview(scene.sceneSlug, "retained", () => reviewLocalPatchBoard(c, { gameId, sceneId: scene.id },
            { fence, apiKey: deps.apiKey, judge: options.boardJudge, readBoardArt: deps.readBoardArt },
            { decideRetained: true, ...(wireHide ? { onlyHideId: wireHide } : {}) }));
        } catch (error) {
          await failClaim(error);
          throw error;
        }
        if (!decided.decidedRetained) {
          if (wireHide) continue;
          break;
        }
        scene.generationStatus = decided.state === "done" ? "GENERATED" : "NEEDS_REGENERATION";
        await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.gameScene.update({ where: { id: scene.id },
          data: { generationStatus: scene.generationStatus } }); });
        await reload();
        // A newly adopted bound source-neighbor reading is one free unit of
        // work. Let the operator inspect it before another existing painting's
        // ordinary paid question can start in the same slice.
        if (wireHide || decided.sourceNeighborReadingApplied) return yieldToContinue();
      }
    }
    // single-transport-continuation/v1: a single question that ended in transit is logged on its pixels (free),
    // so evidence recovery asks its one continuation instead of resting the appearance as unreadable.
    if (dual && await recordSingleTransportFaults(c, gameId, rows, fence)) await reload();
    if (spares.length && await sparePlacementChanged()) return yieldToContinue();
    const correctable = spares.some(s => s.choice) ? rows.filter(r => !spareRow(r)) : rows;
    // Fix a source-mask gap or compare the retained paintings before any
    // further painting. The chosen shipping still owes its own assessment.
    if (dual && correctable.some(pendingJoin)) {
      if (!reviewFits()) return yieldToContinue();
      try {
        if (automatic && !extraPlan && correctable.some(pendingScaleReading)
          && await (await import('./read-ranked-appearance')).readRankedAppearance(c,gameId,correctable,fence,options.hardDeadlineAt)) return yieldToContinue();
        if (await correctSourceBodyGap(c, gameId, correctable, fence, deps.readBoardArt,options.hardDeadlineAt)) return yieldToContinue();
        if (automatic && !extraPlan && correctable.some(trioCandidate)
          && await (await import('./retained-trio')).recoverTrio(c,gameId,correctable,fence,options.hardDeadlineAt)) return yieldToContinue();
      }
      catch (error) {
        await failClaim(error);
        throw error;
      }
    }
    // A source-qualified whole-figure return is free and finite. Yield before
    // an ordinary question about its new shipping, or any sibling purchase.
    if (dual && correctable.some(sourceFigureCandidate)) {
      if (!reviewFits()) return yieldToContinue();
      try { if (await correctSourceFigureReturn(c, gameId, correctable, fence, deps.readBoardArt)) return yieldToContinue(); }
      catch (error) {
        await failClaim(error);
        throw error;
      }
    }
    // One authenticated free correction per slice, after paid-answer readings
    // and before any new diagnosis, painting or review. Yield after the write:
    // remaining free corrections get their turn first, and the changed shipping
    // later needs a fresh ordinary MEDIUM with its full unchanged time window.
    if (dual && correctable.some(headPixelCorrectionCandidate)) {
      if (!reviewFits()) {
        await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.generationJob.update({ where: { id: job.id },
          data: { status: "QUEUED", currentStep: "local-patch", lastError: null } }); });
        return { ...empty, claimed: true, pending: true, paused: false };
      }
      let corrected;
      try { corrected = await correctHeadPixels(c, gameId, correctable, fence, deps.readBoardArt); }
      catch (error) {
        await failClaim(error);
        throw error;
      }
      if (corrected) {
        await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.generationJob.update({ where: { id: job.id },
          data: { status: "QUEUED", currentStep: "local-patch", lastError: null } }); });
        return { ...empty, claimed: true, pending: true, paused: false };
      }
    }
    // crown-tab/v1: the same one free correction per slice for a paid crown drawn above its authored
    // window, before any new painting replaces it; the tabbed shipping needs a fresh ordinary MEDIUM.
    if (dual && correctable.some(crownTabCandidate)) {
      if (!reviewFits()) return yieldToContinue();
      let tabbed;
      try { tabbed = await correctCrownTabs(c, gameId, correctable, fence, deps.readBoardArt); }
      catch (error) {
        await failClaim(error);
        throw error;
      }
      if (tabbed) return yieldToContinue();
    }
    // Every open Message Batches round, before any review: polled, cancelled at its
    // deadline, or settled and linked once its batch has ended. Nothing is bought.
    // A round it cannot advance stops the slice with its reason, as a review does.
    if (dual) {
      try { await advanceQualityBatches(c, gameId, fence, options.hardDeadlineAt, { running: stillRunning, turn: claim,
        ...(pollDeadlineAt === undefined ? {} : { pollDeadlineAt }) }); }
      catch (error) {
        await failClaim(error);
        throw error;
      }
    }
    // local-patch-settled-answer-first/v1: every answer already paid for is read before any new question, painting or
    // budget stop (2026-11-02: a world parked on an unasked board's question with three settled answers unread).
    // Each is its own exact question, replayed only; out of time, the claim is handed back with the rest runnable.
    // Decisions it writes keep the existing cadence: a refusal that leads to a purchase (a repair, a next
    // painting) yields the slice, so that purchase starts in the next one, as when the ordinary review decided
    // it. An acceptance or a board still waiting on its siblings leads to nothing bought and keeps the slice.
    // Only a world short of capacity needs it: with room for a painting and its review, the ordinary review loop
    // reads the same settled answers before anything it cannot afford, exactly as before.
    let settledLeadsToPurchase = false;
    const settledFirst = dual && (!!trial || (await boardWizardBudgetOf(c).audit(boardWizardWorldId(gameId))).remainingMicroUsd < SETTLED_FIRST_CAPACITY_MICRO_USD);
    if (settledFirst) for (let turn = 0; turn < 3 * game.scenes.length; turn++) {
      const next = (await settledAnswersWaiting())[0];
      if (!next) break;
      if (!reviewFits()) return yieldToContinue();
      const scene = game.scenes.find(s => s.id === next.sceneId);
      if (!scene) { unreplayable.add(next.key); continue; }
      let review;
      try {
        review = await timedReview(scene.sceneSlug, "settled", () => reviewLocalPatchBoard(c, { gameId, sceneId: scene.id, deadlineAt: options.hardDeadlineAt },
          { fence, apiKey: deps.apiKey, judge: options.boardJudge, readBoardArt: deps.readBoardArt }, { onlyHideId: next.hideId, replayOnly: true }));
      } catch (error) {
        await failClaim(error);
        throw error;
      }
      await reload();
      // Not decided by its exact settled question: the ordinary route keeps it, as before.
      if ((await settledAnswersWaiting()).some(w => w.key === next.key)) { unreplayable.add(next.key); continue; }
      reviewedScenes.add(scene.id);
      if (review.state !== "done" && review.state !== "pending") settledLeadsToPurchase = true;
      scene.generationStatus = review.state === "done" ? "GENERATED" : "NEEDS_REGENERATION";
      await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.gameScene.update({ where: { id: scene.id },
        data: { generationStatus: scene.generationStatus } }); });
    }
    if (settledLeadsToPurchase) return yieldToContinue();
    // A first image and a first review for every appearance outrank another
    // question about a picture that already had one, so the budget can still
    // finish the other appearances before it pays for a second round.
    const reviewedOnce = (row: (typeof rows)[number]) => {
      try { return JSON.parse(row.judgeJson ?? "null")?.reviewState === "board-review-complete"; } catch { return false; }
    };
    /** Review work on an appearance's current pixels: exactly what gives its board firstWork or retry below. */
    const reviewWork = (row: (typeof rows)[number]) => readyReviewOwed(row)
      || rejudgePending(row) || playerReviewEnabled() && needsPlayerReview(row)
      || !!localPatchEvidenceRecovery(row)?.retry;
    const sentKey = (row: (typeof rows)[number]) => {
      try { const sha = JSON.parse(row.judgeJson ?? "null")?.judgedSha256; return typeof sha === "string" ? `${row.id}:${sha}` : null; } catch { return null; }
    };
    const firstPassComplete = () => work.every(item => {
      const row = stateOf(item.sceneId, item.hide.targetId);
      return !!row && row.status !== "PENDING" && (row.status !== "GENERATED" || reviewedOnce(row));
    });
    // An interrupted row can share a board with a new sibling. Prioritize at
    // the purchase boundary, not by excluding the board. An in-flight first
    // question is already served and must not block other paid work.
    const firstPassOwed = () => (!kingdomPlacement || kingdomFairQueue) && work.some(item => {
      const row = stateOf(item.sceneId, item.hide.targetId);
      if (row && (deniedReviews.has(row.id) || cooldowns.has(row.id))) return false;
      return !row || row.status === "PENDING" && !row.assetId ||
        row.status === "GENERATED" && !reviewedOnce(row) && !stillRunning.has(sentKey(row) ?? "");
    });
    const plans = game.scenes.flatMap<{
      scene: (typeof game.scenes)[number]; ready: typeof rows; firstWork: boolean; retry: boolean;
      continuityPending: boolean; awaiting: boolean; target: { hideId: string; rowId: string; retry: boolean } | null;
    }>(scene => {
      const sceneRows = rows.filter(row => row.targetInstance.gameSceneId === scene.id);
      const ready = sceneRows.filter(row => row.status === "GENERATED");
      if (trial) {
        const targets = work.filter(item => item.sceneId === scene.id).flatMap(item => {
          const row = stateOf(scene.id, item.hide.targetId);
          if (!row || !reviewWork(row)) return [];
          const evidence = evidence26(row);
          const next = proposal(item.hide.id, "REVIEW", row, stillRunning.has(sentKey(row) ?? ""));
          if (next.kind !== "RUN" && next.kind !== "WAIT") return [];
          return [{ hideId: item.hide.id, rowId: row.id, running: next.kind === "WAIT",
            retry: evidence === "same-pixels", continuity: localPatchContinuityPending(row) }];
        });
        const { ordered, awaiting } = reviewTargets26(targets, job.noProgressClaims ?? 0);
        if (awaiting) awaitingBoards.add(scene.id);
        return ordered.map(target => ({ scene, ready, firstWork: !target.retry, retry: target.retry,
          continuityPending: target.continuity, awaiting: false, target }));
      }
      // An enrolled world re-assesses every accepted appearance that has no subject stage
      // for its current pixels, even on a board already marked complete.
      const subjectWork = subjectPending.has(scene.id);
      // Planning only: incomplete boards with exclusively concluded approvals
      // have no new evidence to review. Final assembly still validates every
      // actual image/geometry/identity binding, including tampered pixels.
      // A v1 pose-plan refusal awaits its v2 subject question about the same pixels (subject-rejudge/v1).
      const firstWork = subjectWork || sceneRows.some(rejudgePending)
        || sceneRows.some(row => playerReviewEnabled() && needsPlayerReview(row)) || ready.some(readyReviewOwed);
      return [{ scene, ready, firstWork, continuityPending: sceneRows.some(localPatchContinuityPending), retry: sceneRows.some(row => localPatchEvidenceRecovery(row)?.retry),
        awaiting: localPatchBoardAwaitsProvider(sceneRows.filter(reviewWork).map(sentKey), stillRunning), target: null }];
    }).sort((a, b) => Number(!a.continuityPending) - Number(!b.continuityPending) || Number(!a.firstWork) - Number(!b.firstWork));
    for (const plan of plans) if (plan.awaiting) awaitingBoards.add(plan.scene.id);
    const visitedBoards = new Set<string>();
    for (const { scene, ready, firstWork, retry, target } of plans) {
      if (!hasLocalPatchCapability(scene.sceneVersion, "integratedQuality") || (target ? visitedBoards.has(scene.id)
        : scene.generationStatus === "GENERATED" && !subjectPending.has(scene.id))) continue;
      if (!(firstWork || retry) && ready.length !== boardFor(scene.sceneSlug, scene.sceneVersion)?.hides.length) continue;
      if (!kingdomRelease && !firstWork && retry && (target ? firstPassOwed() : !firstPassComplete())) continue;
      if (!firstWork && retry && kingdomFirstPaintOwed() && rows.filter(row => row.targetInstance.gameSceneId === scene.id
        && localPatchEvidenceRecovery(row)?.retry).every(row => row.judgeJson
          && JSON.parse(row.judgeJson).reviewInterruption?.providerFailed === "background-provider-failed/v1")) continue;
      // Every question it owes is sent: decided by a later slice, once its answer arrives.
      if (awaitingBoards.has(scene.id)) continue;
      // local-patch-slice-pacing/v1: no board is started that the slice cannot finish; the next tick takes the rest.
      if (!reviewFits()) break;
      try {
        const review = await timedReview(scene.sceneSlug, "first", () => reviewLocalPatchBoard(c, { gameId, sceneId: scene.id, deadlineAt: options.hardDeadlineAt },
          { fence, apiKey: deps.apiKey, judge: options.boardJudge, readBoardArt: deps.readBoardArt, deferInterruptedReview: firstPassOwed() },
          target ? { onlyHideId: target.hideId } : undefined));
        if (trial && target && review.state === "held") {
          const ledger = await boardWizardBudgetOf(c).audit(boardWizardWorldId(gameId));
          if (ledger.held && await continuable()) return yieldToContinue();
          await refreshFailures();
          const subject = rows.find(row => row.id === target.rowId);
          const imageSha256 = subject && sentKey(subject)?.slice(subject.id.length + 1);
          const proved = deniedReviews.has(target.rowId) || review.holdType && review.costCents === 0 &&
            (!ledger.unknownRequestKeys.length || imageSha256 && await approvedSiblingReservations26(c.db, gameId,
              { variantId: target.rowId, hideId: target.hideId, imageSha256 }, ledger));
          if (!ledger.held && proved) {
            if (!deniedReviews.has(target.rowId)) deniedReviews.set(target.rowId,
              review.holdType === "RATE_LIMIT" ? "TEMPORARY" : "TERMINAL");
            continue;
          }
          await parkExhausted(UNBOUND_REVIEW_LEDGER);
          return { ...empty, claimed: true, pending: false, paused: false, attention: UNBOUND_REVIEW_LEDGER };
        }
        visitedBoards.add(scene.id);
        reviewedScenes.add(scene.id);
        if (review.state === "held") {
          if (await continuable()) return yieldToContinue();
          const attention = parkReason(review.reason ?? "Review charge requires reconciliation");
          await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.generationJob.update({ where: { id: job.id },
            data: { status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE, lastError: attention } }); });
          return { ...empty, claimed: true, pending: false, paused: false, attention };
        }
        scene.generationStatus = review.state === "done" ? "GENERATED" : "NEEDS_REGENERATION";
        await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.gameScene.update({ where: { id: scene.id },
          data: { generationStatus: scene.generationStatus } }); });
        // A completed free reading changes which appearances still owe a first answer.
        // Re-read these rows before deciding whether an already-paid continuation may run.
        await reload();
        // One paid assessment per slice. Do not spend the provider window on
        // every board before the worker can durably yield its claim.
        if ((dual || playerReviewEnabled()) && review.costCents > 0) break;
      } catch (error) {
        if (error instanceof WorldBudgetError && error.code === "cap_exceeded") { deferredBudgetError = error; continue; }
        if (error instanceof GenerationPaused) {
          await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.generationJob.update({ where: { id: job.id },
            data: { status: "QUEUED", currentStep: "local-patch" } }); });
          return { ...empty, claimed: true, pending: false, paused: true };
        }
        await failClaim(error);
        throw error;
      }
    }
    if (reviewedScenes.size) await reload();
    const rejectedSpare = await stopRefusedSpare(rows);
    if (rejectedSpare && "restored" in rejectedSpare) return yieldToContinue();
    if (rejectedSpare) return { ...empty, claimed: true, pending: false, paused: false, attention: rejectedSpare.reason };
    if (dual && (newKingdomHeadEdge(rows) || newBodyJoin(rows))) return yieldToContinue();
  }
  const unresolvedQuality = strict && rows.find(row => row.status === "FAILED" && row.lastError?.startsWith("quality-unresolved:"));
  const giza = work.find(item => item.hide.id === GIZA_FOOTWEAR_AUTHORING.hideId);
  const footwearReview = giza && stateOf(giza.sceneId, giza.hide.targetId);
  const footwearReceipt = footwearReview && JSON.parse(footwearReview.judgeJson ?? "null");
  if (footwearReview && footwearReceipt?.gizaFootwearReturn !== undefined) {
    if (footwearReview.status === "FAILED" && !structuredServerRetry26(footwearReview)) {
      const reason = "NO_PATH GIZA_FOOTWEAR_REVIEW_REFUSED " + GIZA_FOOTWEAR_AUTHORING.hideId;
      await parkExhausted(reason, [{ hideId: GIZA_FOOTWEAR_AUTHORING.hideId, rest: "spent" }], "NO_PATH");
      return { ...empty, pending: false, claimed: true, paused: false, attention: reason };
    }
    if (footwearReceipt.reviewState !== "board-review-complete" || footwearReceipt.qualityDisposition?.state !== "acceptable")
      return yieldToContinue({ pollAt: Date.now() + 60_000 });
  }
  if (unresolvedQuality && !automatic) {
    const attention = `local-patch: ${unresolvedQuality.lastError}`;
    await failStrictQuality(attention);
    return { ...empty, pending: false, claimed: true, paused: false, attention };
  }

  const allowRepair = localPatchFinalRepairAllowed(env().APP_ENV, strict);
  if (spares.length && await sparePlacementChanged()) return yieldToContinue();
  const windowStops=await windowStoppedRows(c.db,gameId,rows);
  for (const spare of spares) if (spare.choice) windowStops.delete(spare.choice.second.rowId);
  if (twoPrimaryPaints && trial) for (const item of work) {
    const row = stateOf(item.sceneId, item.hide.targetId);
    if (!row || row.status !== "FAILED" || row.attempts !== 1 || !localPatchEvidenceRecovery(row)?.exhausted) continue;
    const proof = boardSpareFailure(row, gameId, item.hide.id, item.hide.pose, trial.version);
    if (proof?.kind === "exhausted-review" && await verifiedClosedSpareReview(c.db, gameId, row))
      paintAfterUnusableReview.add(row.id);
  }
  const attemptLimit = allowRepair && !twoPrimaryPaints ? LOCAL_PATCH_MAX_ATTEMPTS : LOCAL_PATCH_NORMAL_ATTEMPTS;
  const extraRows = new Set(extraPlan?.selected.map(entry => entry.rowId));
  if (extraPlan && extraPlan.others.some(entry => rows.find(row => row.id === entry.rowId)?.status === "FAILED")) {
    const attention = "local-patch: an unchanged sibling did not pass its first review; no additional image is authorized for that appearance";
    await failStrictQuality(attention);
    return { ...empty, pending: false, claimed: true, paused: false, attention };
  }
  // The extra allowance belongs to named rows, never to this engine or to a
  // restarted invocation. All other delivered pixels are protected by the grant.
  const fallbackRow = (row: typeof rows[number] | undefined) => !!fallback && row?.id === fallback.rowId;
  const settledHide = (row: typeof rows[number] | undefined) => extraPlan
    ? !row || !extraRows.has(row.id) || localPatchSettled(row, 4)
    : fallbackRow(row) ? row?.status === 'GENERATED' || row?.status === 'APPROVED'
      : twoPrimaryPaints && spareRow(row) ? localPatchSettled(row, LOCAL_PATCH_MAX_ATTEMPTS)
      : headPainting(row)||bodyPainting(row)?false:localPatchSettled(row, nativeFourthPainting(row) ? 4 : attemptLimit);
  // local-patch-no-route-rest/v1: an appearance with no automatic evidence question left is never painted again,
  // so it no longer holds the whole world in the normal phase; others' final repairs may start (2026-11-03: four such
  // rows at attempt 1 kept giza 2's third painting unreachable and the world idle).
  // Include even a damaged row with no eligible review or paint in the
  // decision. A missing receipt must not consume the last attempt of a peer.
  const planState = (item: (typeof work)[number]) => {
    const row = stateOf(item.sceneId, item.hide.targetId);
    const stopped = !!row && windowStops.has(row.id);
    const unavailable = trial ? proposal(item.hide.id, "PAINT", row, false, stopped).kind !== "RUN" : stopped;
    return row && (unavailable || automatic && localPatchEvidenceRecovery(row)?.exhausted && !paintAfterUnusableReview.has(row.id))
      ? { status: row.status, attempts: LOCAL_PATCH_MAX_ATTEMPTS } : row;
  };
  const plan = localPatchAttemptPlan(work.map(planState), allowRepair && !twoPrimaryPaints);
  const normalReviewsPending = strict && game.scenes.some(scene => scene.generationStatus !== "GENERATED"
    && boardFor(scene.sceneSlug, scene.sceneVersion)?.hides.every(hide => stateOf(scene.id, hide.targetId)?.status === "GENERATED"));
  // A rendered but not reviewed normal candidate may still require attempt2.
  // Finish those reviews before handing any earlier failure its last attempt.
  // An enrolled world schedules by local-patch-progress/v1: paid work in flight first, then the
  // appearance with the fewest paid tries, so every appearance advances before any gets another cycle.
  const progress = !!subjectUpgrade && automatic && !extraPlan;
  const selfRepairOf = (row: { judgeJson: string | null } | undefined) => {
    try { return JSON.parse(row?.judgeJson ?? "{}").selfRepair as Parameters<typeof selfRepairProgress>[0]; } catch { return null; }
  };
  // A refused sibling purchase describes the state before other repairs committed.
  // A newly saved applying plan gets one ordinary slice only when its next phase fits;
  // every purchase still passes through the unchanged ledger and ceiling.
  const repairCheckpoints = new Map(rows.map(row => [row.id, JSON.stringify(selfRepairOf(row) ?? null)]));
  if (ownerArtEnabled && trial && ownerArtSettings(c)?.open) for (const item of work) {
    const row = stateOf(item.sceneId, item.hide.targetId);
    if (!row || row.status !== "FAILED" && row.status !== "PENDING") continue;
    const scope = { gameId, variantId: row.id, hideId: item.hide.id, sceneVersion: trial.version };
    const retry = await ownerArtRetryFor(c.db, scope, row);
    if (retry) { ownerRetries.set(row.id, retry); continue; }
    // That painting came back and was refused too. Ask again at once, with every picture there is.
    const evidence = row.status === "FAILED" && !ownerWaiting(row) && await ownerArtRetryAuthorized(c.db, { ...scope, attempts: row.attempts, judgeJson: row.judgeJson })
      ? localPatchEvidenceRecovery(row) : undefined;
    if (evidence === null || evidence?.exhausted)
      await askOwner(item.hide.id, row, spares.find(entry => entry.choice?.second.rowId === row.id)?.choice?.choiceSha256);
  }
  const automaticWork = automatic && !extraPlan && !journeyPins.length ? work.filter(item => {
    const row = stateOf(item.sceneId, item.hide.targetId);
    if (spareRow(row) || fallbackRow(row) || ownerWaiting(row) || row && ownerRetries.has(row.id)) return false;
    // The prospective policy buys at most two paintings of the primary position.
    // Dedicated in-code pixel corrections above are still available without a repaint.
    if (twoPrimaryPaints) return false;
    if (trial ? proposal(item.hide.id, "REPAIR", row, false, !!row && windowStops.has(row.id)).kind !== "RUN"
      : row && windowStops.has(row.id)) return false;
    if (kingdomRelease && kingdomPlacement && kingdomGenerationWindowForHide(kingdomPlacement, item.hide.id)?.authority.sourceErase) return false;
    return needsSelfRepair(row) && !legacyReviewOwed(row) && !headPainting(row) && !headExhausted(row) && !contextPainting(row) && !contextExhausted(row) && !sourceBodyBirthMarker(row!) && !bodyPainting(row) && !bodyExhausted(row) && !(row && (guidedFrameExhausted(row) && !completionRepair(row) && !mechanicalRepair(row) || nativeMaskTailExhausted(row))) && !leanThirdPainting(row) && !guidedThirdPainting(row) && !(hasLocalPatchCapability(game.scenes.find(scene => scene.id === item.sceneId)?.sceneVersion, "integratedQuality")
      && (localPatchEvidenceRecovery(row!) || playerReviewEnabled() && needsPlayerReview(row!)))
      // Re-asked under v2 about the same pixels before any repair (subject-rejudge/v1).
      && !rejudgePending(row!);
  }).sort((a, b) => {
    const cycle = (item: typeof a) => {
      try {
        const state = JSON.parse(stateOf(item.sceneId, item.hide.targetId)?.judgeJson ?? "{}").selfRepair;
        // Resume a frozen purchase/plan before beginning another one. Fairness
        // applies between completed cycles, never by abandoning a paid phase.
        return state && ["diagnosing", "applying"].includes(state.phase) ? -1 : state?.cycle ?? 0;
      } catch { return 0; }
    };
    return cycle(a) - cycle(b);
  }) : [];
  const todo = journeyPins.length ? work.filter(item=>journeyPainting(stateOf(item.sceneId,item.hide.targetId))) : extraPlan ? work.filter(item => {
    const row = stateOf(item.sceneId, item.hide.targetId);
    return row && extraRows.has(row.id) && ((row.status === "FAILED" && row.attempts === 3)
      || (row.status === "PENDING" && row.attempts === 4));
  }) : (progress
    // Every unsettled appearance is a candidate; the progress order, not the tier, decides who goes first.
    ? work.filter(item => headPainting(stateOf(item.sceneId,item.hide.targetId)) || contextPainting(stateOf(item.sceneId,item.hide.targetId)) || bodyPainting(stateOf(item.sceneId,item.hide.targetId)) || nativeFourthPainting(stateOf(item.sceneId, item.hide.targetId)) || guidedThirdPainting(stateOf(item.sceneId, item.hide.targetId)) || !settledHide(stateOf(item.sceneId, item.hide.targetId)))
    : plan.indices.map(index => work[index]!)).filter(item => {
    if (automaticWork.includes(item)) return false;
    const candidate = stateOf(item.sceneId, item.hide.targetId);
    if (ownerWaiting(candidate) || candidate && ownerRetries.has(candidate.id) || trial && proposal(item.hide.id, "PAINT", candidate, false,
        !!candidate && windowStops.has(candidate.id)).kind !== "RUN") return false;
    if (candidate && spareRow(candidate)) return !!trial && allowRepair &&
      (candidate.status === "FAILED" && candidate.attempts === 2 || candidate.status === "PENDING" && candidate.attempts === 3);
    if (fallback && candidate && fallbackRow(candidate)) return kingdomFallbackPainting(fallback, candidate);
    if(candidate&&windowStops.has(candidate.id))return false;
    if (legacyReviewOwed(candidate)) return false;
    if(headPainting(candidate))return true;
    if(headExhausted(candidate))return false;
    if(contextPainting(candidate))return true;
    if(contextExhausted(candidate))return false;
    if (automatic && hasLocalPatchCapability(game.scenes.find(scene => scene.id === item.sceneId)?.sceneVersion, "integratedQuality") && candidate && localPatchEvidenceRecovery(candidate) && !paintAfterUnusableReview.has(candidate.id)) return false;
    if (playerReviewEnabled() && candidate && needsPlayerReview(candidate)) return false;
    if (candidate && rejudgePending(candidate)) return false;
    // A ready appearance is reviewed, never repainted ahead of its review.
    if (progress && candidate?.status === "GENERATED") return false;
    if (!plan.finalRepair || !normalReviewsPending) return true;
    const row = stateOf(item.sceneId, item.hide.targetId);
    // Reviews gate a NEW final purchase, never recovery of one already started.
    return row?.status === "PENDING" && (headPainting(row) || bodyPainting(row) || nativeFourthPainting(row) || row.attempts === LOCAL_PATCH_MAX_ATTEMPTS);
  });
  const outcomes: LocalPatchHideOutcome[] = [];
  // The review-existing turn reaches the same ordinary readers and free pixel
  // corrections above, then skips BOTH paid diagnosis/repair and render queues.
  // maxHides:0 cannot express this: the historical image limit clamps to one.
  // A wide enrolled Kingdom v8 can refill freed review slots. Older Kingdom
  // pins keep their serial review-before-paint policy.
  const wideKingdom = twoPrimaryPaints && !!kingdomPlacement && !!kingdomRelease && kingdomRelease.version === KINGDOM_GENERATION_V8;
  const wide = workMode !== REVIEW_EXISTING_WORK_MODE && !publicationOnly && (!kingdomPlacement && !kingdomRelease || wideKingdom) && !extraPlan
    && !journeyPins.length && !fallback && !neighborReview && await readPaintWidth(c.db, gameId) > 1;
  const sliceWidth = wide && await c.db.worldBudgetLedger.findUnique({ where: { worldId: boardWizardWorldId(gameId) }, select: { worldId: true } })
    ? slicePaintWidth((await paintShareForSlice(c.db, gameId)).width, overloadStreak) : 1;
  let overloaded: unknown = null;
  const serialLimit = Math.max(1, options.maxHides ?? (advisory ? 5 : LOCAL_PATCH_HIDES_PER_SLICE));
  const owesKingdomReview = (row: (typeof rows)[number]) => {
    const evidenceState = evidence26(row);
    if (evidenceState && evidenceState !== "same-pixels") return false;
    const evidence = localPatchEvidenceRecovery(row);
    // A deferred transport retry does not compete with a first paint.
    if (kingdomFirstPaintOwed() && evidence?.retry && row.judgeJson
      && JSON.parse(row.judgeJson).reviewInterruption?.providerFailed === "background-provider-failed/v1") return false;
    return readyReviewOwed(row) || rejudgePending(row) || localPatchContinuityPending(row)
      || !!(evidence?.retry || evidence?.waiting);
  };
  const kingdomRolling = wide && wideKingdom;
  let kingdomOwed = 0;
  if (kingdomRelease && workMode !== REVIEW_EXISTING_WORK_MODE && !neighborReview)
    kingdomOwed = kingdomRolling ? rows.filter(owesKingdomReview).length : Number(rows.some(owesKingdomReview));
  const refillFirstPaints = kingdomRolling && kingdomOwed > 0;
  const limit = workMode === REVIEW_EXISTING_WORK_MODE || neighborReview ? 0
    : kingdomRelease ? kingdomPaintLimit(kingdomOwed, sliceWidth, kingdomRolling) : wide ? sliceWidth * serialLimit : serialLimit;
  // Paid repairs keep their serial number per slice in a wide world; only paintings widen.
  const repairLimit = wide ? serialLimit : limit;
  let paused = false;
  let attention: string | null = null;
  if (limit > 0 && (todo.length || automaticWork.length) && kingdomRelease && kingdomRelease.version === KINGDOM_GENERATION_V2
    && await kingdomFlexOutage(c.db, gameId)) {
    const tail = await kingdomDefaultTail(c, gameId, boardWizardWorldId(gameId));
    if (!tail.fits) {
      if (tail.pending || (await settledAnswersWaiting()).length) return yieldToContinue({ verifiedWait: tail.pending });
      await parkExhausted(tail.reason);
      return { ...empty, claimed: true, pending: false, paused: false, attention: tail.reason };
    }
  }

  // local-patch-progress/v1: one order for repairs and renders; an appearance whose repair cycles
  // under the current subject policy are spent is left out (and reported below, never repurchased).
  const order = (item: (typeof work)[number]) => work.indexOf(item);
  const ordered = progress ? localPatchProgressOrder([
    ...automaticWork.map(item => { const row = stateOf(item.sceneId, item.hide.targetId);
      return { item, kind: "repair" as const, order: order(item), ...selfRepairProgress(selfRepairOf(row), row?.attempts ?? 0),
        ...(mechanicalRepair(row) ? { inFlight: true, exhausted: false } : {}) }; }),
    ...todo.map(item => { const row = stateOf(item.sceneId, item.hide.targetId);
      return { item, kind: "render" as const, order: order(item), inFlight: row?.status === "PENDING", served: row?.attempts ?? 0, exhausted: false }; }),
  ]) : null;

  try {
    // A new failure after recovery returns here with its actual review evidence.
    // The engine diagnoses again; no terminal quality status or parent gate.
    let repairsStarted = 0;
    // crown-tab/v1 before any repurchase: a paid crown cut above its window is tabbed back for free first,
    // whenever its refusal was decided; only a tab refused here leaves the ordinary repair or painting.
    const tabbedInstead = async (item: (typeof work)[number]) => {
      const row = stateOf(item.sceneId, item.hide.targetId);
      if (!row || spareRow(row) || !crownTabCandidate(row) || !await correctCrownTabs(c, gameId, [row], fence, deps.readBoardArt)) return false;
      game.scenes.find(scene => scene.id === item.sceneId)!.generationStatus = "NEEDS_REGENERATION";
      return true;
    };
    const repairOne = async (item: (typeof work)[number]) => {
      if (await tabbedInstead(item)) return;
      try {
        await runLocalPatchSelfRepair(c, { gameId, ...item, deadlineAt: options.hardDeadlineAt },
          { ...deps, fence, diagnose: options.diagnose });
        repairsStarted++;
      } catch (error) {
        if (error instanceof WorldBudgetError && error.code === "cap_exceeded") { deferredBudgetError = error; return; }
        throw error;
      }
      game.scenes.find(scene => scene.id === item.sceneId)!.generationStatus = "NEEDS_REGENERATION";
    };
    let ownerRetryUnanswered = false;
    // The owner's own "one more try" first, one at a time: each press buys the one painting it names.
    for (const item of ownerRetries.size && workMode !== REVIEW_EXISTING_WORK_MODE ? work : []) {
      const row = stateOf(item.sceneId, item.hide.targetId);
      if (!row || !ownerRetries.has(row.id)) continue;
      if (options.hardDeadlineAt !== undefined && options.hardDeadlineAt - Date.now() < minHideMs) break;
      try {
        const outcome = await runLocalPatchHide(c, { ...deps, fence }, { gameId, board: item.board, hide: item.hide, finalRepair: true, ownerArtRetry: true,
          ...(options.hardDeadlineAt === undefined ? {} : { deadlineAt: options.hardDeadlineAt }) });
        outcomes.push(outcome);
        // Accepted, and its answer was lost: the reserve stays, nothing else starts, and the held-ledger path below
        // takes the world to a person. Yielding here would replay the same unanswered row forever.
        if (outcome.state === "held") {
          imageHoldReason = (outcome.reason ?? LOCAL_PATCH_NEEDS_RELEASE).slice(0, 500);
          attention = imageHoldReason;
          await updateClaim({ lastError: imageHoldReason, ...(!automatic ? { status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE } : {}) });
        }
        if (outcome.state === "held" || outcome.state === "stopped" && outcome.costUnknown) { ownerRetryUnanswered = true; break; }
      } catch (error) {
        if (!(error instanceof WorldBudgetError) || error.code !== "cap_exceeded") throw error;
        // The room went to its siblings since the press. Nothing was bought, and the owner decides again.
        await withdrawOwnerArtRetry(c, { gameId, variantId: row.id }, fence);
      }
      return { ...await yieldToContinue(), outcomes, blocked };
    }
    // Historical order: every repair first, then the renders.
    for (const item of ordered || ownerRetryUnanswered ? [] : automaticWork) {
      if (repairsStarted >= repairLimit) break;
      if (options.hardDeadlineAt !== undefined && options.hardDeadlineAt - Date.now() < minHideMs) break;
      await repairOne(item);
    }
    // paint-width/v1: a world pinned wide paints up to its fair share of ordinary first paintings together.
    // Every other world runs the serial loop below unchanged.
    if (wide && !ownerRetryUnanswered) {
      const special = (row: ReturnType<typeof stateOf>) => spareRow(row) || journeyPainting(row) || headPainting(row) || contextPainting(row)
        || bodyPainting(row) || plan.finalRepair || leanThirdPainting(row) || guidedThirdPainting(row) || nativeFourthPainting(row);
      let batch: (typeof work)[number][] = [];
      let stop = false;
      const flush = async () => {
        const items = batch; batch = [];
        if (!items.length) return;
        const parallel = items.length > 1;
        const settled = await Promise.allSettled(items.map(item => {
          const row = stateOf(item.sceneId, item.hide.targetId);
          return runLocalPatchHide(c, { ...deps, fence }, { gameId, board: item.board, hide: item.hide,
            ...(spareRow(row) ? { finalRepair: true } : {
              finalRepair: journeyPainting(row) || headPainting(row) || contextPainting(row) || bodyPainting(row) || plan.finalRepair || leanThirdPainting(row) || guidedThirdPainting(row) || nativeFourthPainting(row),
              ...(headPainting(row) ? { sourceHeadRecovery: true } : {}),
              ...(journeyPainting(row) ? { journeyHeadRecovery: true } : {}),
              ...(guidedThirdPainting(row) ? { guidedFrame: true } : {}),
              ...(nativeFourthPainting(row) ? { nativeMaskTail: true } : {}),
              ...(bodyPainting(row) ? { sourceBodyRepair: true } : {}),
              ...(contextPainting(row) ? { wholeSourceContext: true } : {}),
            }),
            ...(parallel ? { parallel: true } : {}),
            ...(options.hardDeadlineAt === undefined ? {} : { deadlineAt: options.hardDeadlineAt }) });
        }));
        // Results in the world's own order, with the serial loop's bookkeeping; then the first refusal.
        let thrown: unknown = null;
        for (const [index, result] of settled.entries()) {
          if (result.status === "rejected") {
            const error = result.reason;
            if (automatic && error instanceof WorldBudgetError && error.code === "cap_exceeded") {
              // A refill is optional while earlier pictures still owe review.
              // Reconsider the same purchase after the ordinary review path.
              if (refillFirstPaints) stop = true;
              else deferredBudgetError = error;
              continue;
            }
            if (!(error instanceof GenerationPaused) && providerOverloaded(error instanceof Error ? error.message : String(error))) {
              overloaded ??= error; continue;
            }
            thrown ??= error; continue;
          }
          const item = items[index]!;
          let outcome = result.value;
          if (outcome.state === "generated") {
            const corrected = await applyPropJoinRepair(c, gameId, item.hide.id, { fence, readBoardArt: deps.readBoardArt });
            if (corrected) outcome = { ...outcome, assetId: corrected };
            const crown = await applySourceCrownReturn(c, gameId, item.hide.id, { fence, readBoardArt: deps.readBoardArt });
            if (crown) outcome = { ...outcome, assetId: crown };
          }
          outcomes.push(outcome);
          if (outcome.capacityRetryAt !== undefined) {
            capacityWakeByHide.set(outcome.hideId, outcome.capacityRetryAt);
            continue;
          }
          if (outcome.state === "held" && !imageHoldReason) {
            imageHoldReason = (outcome.reason ?? LOCAL_PATCH_NEEDS_RELEASE).slice(0, 500);
            attention = imageHoldReason;
            await updateClaim({ lastError: imageHoldReason, ...(!automatic ? { status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE } : {}) });
          }
          if (outcome.state === "held" || outcome.state === "stopped") stop = true;
        }
        if (thrown !== null) throw thrown;
        // Overload backs off: nothing new is started in this slice, and nothing is marked failed.
        if (overloaded) stop = true;
      };
      for (const entry of ordered ?? todo.map(item => ({ item, kind: "render" as const }))) {
        if (stop) break;
        const item = entry.item;
        const current = stateOf(item.sceneId, item.hide.targetId);
        if (trial && proposal(item.hide.id, entry.kind === "repair" ? "REPAIR" : "PAINT", current,
          false, !!current && windowStops.has(current.id) && !spareRow(current)).kind !== "RUN") continue;
        if (entry.kind === "repair") {
          // Repairs stay one at a time, after the paintings already started.
          await flush(); if (stop) break;
          if (repairsStarted >= repairLimit) continue;
          if (options.hardDeadlineAt !== undefined && options.hardDeadlineAt - Date.now() < minHideMs) break;
          await repairOne(item);
          continue;
        }
        if (refillFirstPaints && current && (current.status !== "PENDING" || current.attempts > 1)) continue;
        if (outcomes.length + batch.length >= limit) { if (ordered) continue; break; }
        if (options.hardDeadlineAt !== undefined && options.hardDeadlineAt - Date.now() < minHideMs) break;
        if (await tabbedInstead(item)) continue;
        if (special(current)) { await flush(); if (stop) break; batch.push(item); await flush(); continue; }
        batch.push(item);
        if (batch.length >= sliceWidth) await flush();
      }
      if (!stop) await flush();
    }
    // local-patch-progress/v1 takes repairs and renders as one ordered list.
    for (const entry of wide || ownerRetryUnanswered ? [] : ordered ?? todo.map(item => ({ item, kind: "render" as const }))) {
      const item = entry.item;
      const current = stateOf(item.sceneId, item.hide.targetId);
      if (trial && proposal(item.hide.id, entry.kind === "repair" ? "REPAIR" : "PAINT", current,
        false, !!current && windowStops.has(current.id) && !spareRow(current)).kind !== "RUN") continue;
      if (entry.kind === "repair") {
        if (repairsStarted + (kingdomRelease ? outcomes.length : 0) >= limit) continue;
        if (options.hardDeadlineAt !== undefined && options.hardDeadlineAt - Date.now() < minHideMs) break;
        await repairOne(item);
        continue;
      }
      if (outcomes.length + (kingdomRelease ? repairsStarted : 0) >= limit) { if (ordered) continue; break; }
      if (options.hardDeadlineAt !== undefined && options.hardDeadlineAt - Date.now() < minHideMs) break;
      if (await tabbedInstead(item)) continue;
      let outcome: LocalPatchHideOutcome;
      try { outcome = await runLocalPatchHide(c, { ...deps, fence }, { gameId, board: item.board, hide: item.hide,
        ...(spareRow(stateOf(item.sceneId,item.hide.targetId)) ? { finalRepair: true } : {
        finalRepair: journeyPainting(stateOf(item.sceneId,item.hide.targetId)) || headPainting(stateOf(item.sceneId,item.hide.targetId)) || contextPainting(stateOf(item.sceneId,item.hide.targetId)) || bodyPainting(stateOf(item.sceneId,item.hide.targetId)) || !!extraPlan || plan.finalRepair || leanThirdPainting(stateOf(item.sceneId, item.hide.targetId)) || guidedThirdPainting(stateOf(item.sceneId, item.hide.targetId)) || nativeFourthPainting(stateOf(item.sceneId, item.hide.targetId)),
        ...(headPainting(stateOf(item.sceneId,item.hide.targetId))?{sourceHeadRecovery:true}:{}),
        ...(journeyPainting(stateOf(item.sceneId,item.hide.targetId))?{journeyHeadRecovery:true}:{}),
        ...(guidedThirdPainting(stateOf(item.sceneId, item.hide.targetId)) ? { guidedFrame: true } : {}),
        ...(nativeFourthPainting(stateOf(item.sceneId, item.hide.targetId)) ? { nativeMaskTail: true } : {}),
        ...(bodyPainting(stateOf(item.sceneId,item.hide.targetId))?{sourceBodyRepair:true}:{}),
        ...(contextPainting(stateOf(item.sceneId,item.hide.targetId))?{wholeSourceContext:true}:{}),
        ...(extraPlan ? { extraAttemptAuthorizationId: extraPlan.authorizationId } : {}),
        }),
        ...(options.hardDeadlineAt === undefined ? {} : { deadlineAt: options.hardDeadlineAt }) }); }
      catch (error) {
        if (automatic && error instanceof WorldBudgetError && error.code === "cap_exceeded") { deferredBudgetError = error; continue; }
        throw error;
      }
      if (outcome.state === "generated") {
        const corrected = await applyPropJoinRepair(c, gameId, item.hide.id, { fence, readBoardArt: deps.readBoardArt });
        if (corrected) outcome = { ...outcome, assetId: corrected };
        const crown=await applySourceCrownReturn(c,gameId,item.hide.id,{fence,readBoardArt:deps.readBoardArt});
        if(crown)outcome={...outcome,assetId:crown};
      }
      outcomes.push(outcome);
      if (outcome.capacityRetryAt !== undefined) {
        capacityWakeByHide.set(outcome.hideId, outcome.capacityRetryAt);
        continue;
      }
      if (outcome.state === "held") {
        imageHoldReason = (outcome.reason ?? LOCAL_PATCH_NEEDS_RELEASE).slice(0, 500);
        attention = imageHoldReason;
        // Legacy worlds have no automatic image recovery, so park before any
        // subsequent board read. Automatic worlds keep the fence during the
        // recovery check and the claim handler parks them if the check fails.
        await updateClaim({ lastError: imageHoldReason, ...(!automatic ? { status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE } : {}) });
        break;
      }
      // A world that cannot buy anything is not a world to keep buying in.
      if (outcome.state === "stopped") break;
      if (kingdomRelease && (outcome.state === 'generated' || outcome.state === 'refused' || outcome.state === 'gave-up'))
        return { ...await yieldToContinue(), outcomes, blocked };
    }
  } catch (error) {
    // No budget stop while an answer already paid for still awaits its reading (local-patch-settled-answer-first/v1).
    if (automatic && error instanceof WorldBudgetError && error.code === "cap_exceeded" && (await settledAnswersWaiting()).length)
      return { ...await yieldToContinue(), outcomes, blocked };
    const deferred = error instanceof GenerationPaused ? null : await deferBudget(error);
    if (error instanceof GenerationPaused) paused = true;
    else if (deferred) return { ...empty, pending: !deferred.parked, claimed: true, paused: false, attention: deferred.parked, outcomes, blocked };
    else {
      await failClaim(error);
      throw error;
    }
  }
  // paint-width/v1: the provider refused for load. No hide is failed and the world is not parked; it waits,
  // longer each time, and the next slice paints one hide as a probe. A held image keeps its own recovery.
  if (overloaded && !imageHoldReason && !paused) {
    const streak = overloadStreak + 1;
    const detail = overloaded instanceof Error ? overloaded.message : String(overloaded);
    const until = Date.now() + paintOverloadBackoffMs(streak);
    return { ...await yieldToContinue({ pollAt: until, holdUntil: until, verifiedWait: true,
      failure: paintOverloadNote(streak, detail) }), outcomes, blocked };
  }

  // Kingdom must authenticate and compose a retained window before its first
  // board review. The serial loop yields after each paint; the wide path must
  // yield after its batch, with the overload backoff above still taking priority.
  if (wideKingdom && !paused && !attention && outcomes.some(outcome => outcome.state === "generated"))
    return { ...await yieldToContinue(), outcomes, blocked };

  // Per board, once its three hides have all come to rest. Written whether they
  // landed or not: a board with a hide nobody could paint is not GENERATED, and
  // saying it is has already let a board ship with the child missing from it.
  let after = await c.db.targetVariantAsset.findMany({
    where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
    include: { targetInstance: { select: { targetId: true, gameSceneId: true } } },
  });
  let pendingReviews = 0;
  // Do not open fresh Opus work while a saved quality receipt still needs Sol,
  // including a checkpoint created in the first review phase of THIS slice.
  let continuityPending = automatic && !extraPlan && after.some(localPatchContinuityPending);
  const subjectAfter = subjectPendingScenes(after);
  for (const scene of game.scenes) {
    const board = boardFor(scene.sceneSlug, scene.sceneVersion);
    if (!board || localPatchBoardBlockedReason(board)) continue;
    // Its questions await their provider: nothing to rebuild or decide yet, and the world is neither finished nor at rest.
    if (awaitingBoards.has(scene.id)) { pendingReviews++; continue; }
    const mine = board.hides.map(hide => after.find(r => r.targetInstance.gameSceneId === scene.id && r.targetInstance.targetId === hide.targetId));
    if (!mine.every(settledHide)) continue;
    // The per-hide pass owns every open trial review. A full-board replay
    // must not accidentally select a quarantined appearance a second time.
    if (trial && mine.some((row, i) => row && proposal(board.hides[i]!.id, "REVIEW", row).kind === "FAULT" ||
      row && cooldowns.has(row.id))) continue;
    // A complete board of an enrolled world still owes subject approvals: never READY before them.
    if (scene.generationStatus === "GENERATED" && subjectAfter.has(scene.id)) { pendingReviews++; continue; }
    let good = mine.every(row => row && (row.status === "GENERATED" || row.status === "APPROVED"));
    const reviewOnlyReady = !!extraPlan && mine.every(row => row && (row.status === "GENERATED"
      || row.status === "FAILED" && extraPlan.reviewOnly.some(entry => entry.rowId === row.id)));
    if (advisory && (good || reviewOnlyReady) && scene.generationStatus !== "GENERATED") {
      if (hasLocalPatchCapability(scene.sceneVersion, "integratedQuality") && continuityPending && !mine.some(row => row && localPatchContinuityPending(row))) { pendingReviews++; continue; }
      if (reviewedScenes.has(scene.id)) { pendingReviews++; continue; }
      if (attention || paused) { pendingReviews++; continue; }
      // local-patch-slice-pacing/v1: a review this slice cannot finish is the next tick's.
      if (!reviewFits()) { pendingReviews++; continue; }
      try {
        const reviewed = await timedReview(scene.sceneSlug, "complete", () => reviewLocalPatchBoard(c, { gameId, sceneId: scene.id,
          ...(options.hardDeadlineAt === undefined ? {} : { deadlineAt: options.hardDeadlineAt }) }, {
          fence, apiKey: deps.apiKey, judge: options.boardJudge, readBoardArt: deps.readBoardArt,
        }));
        if (automatic && !extraPlan && hasLocalPatchCapability(scene.sceneVersion, "integratedQuality") && reviewed.costCents > 0) {
          after = await c.db.targetVariantAsset.findMany({ where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
            include: { targetInstance: { select: { targetId: true, gameSceneId: true } } } });
          continuityPending = after.some(localPatchContinuityPending);
        }
        if (reviewed.state === "blocked") {
          if (automatic) {
            await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.gameScene.update({ where: { id: scene.id }, data: { generationStatus: "NEEDS_REGENERATION" } }); });
            continue;
          }
          attention = `local-patch: ${reviewed.reason ?? "required quality evidence unavailable"}`;
          await failStrictQuality(attention);
          return { gameId, pending: false, claimed: true, paused: false, attention, outcomes, blocked };
        }
        if (reviewed.state === "retry") {
          await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.gameScene.update({ where: { id: scene.id }, data: { generationStatus: "NEEDS_REGENERATION" } }); });
          continue;
        }
        if (reviewed.state === "done") good = true;
        if (reviewed.state !== "done") {
          pendingReviews++;
          if (reviewed.state === "held") {
            // Held only by interruptions the automatic continuation admits: queued for the next slice, never parked.
            if (await continuable()) return { ...await yieldToContinue(), outcomes, blocked };
            if (trial) {
              await refreshFailures();
              if (mine.some(row => row && deniedReviews.has(row.id))) { pendingReviews--; continue; }
              return { ...await yieldToContinue({ pollAt: Date.now() + 60_000 }), outcomes, blocked };
            }
            attention = parkReason(reviewed.reason ?? "local-patch: grouped review requires charge reconciliation");
            await withTransactionRetry(c.db, async tx => {
              await fence(tx);
              await tx.generationJob.update({ where: { id: job.id }, data: {
                status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE, lastError: attention,
              } });
            });
            return { gameId, pending: false, claimed: true, paused: false, attention, outcomes, blocked };
          }
          continue;
        }
      } catch (error) {
        if (error instanceof GenerationPaused) { paused = true; pendingReviews++; continue; }
        if (automatic && error instanceof WorldBudgetError && error.code === "cap_exceeded") { deferredBudgetError = error; pendingReviews++; continue; }
        await failClaim(error);
        throw error;
      }
    }
    if (!attention) await withTransactionRetry(c.db, async tx => {
      await fence(tx);
      await tx.gameScene.update({ where: { id: scene.id }, data: { generationStatus: good ? "GENERATED" : "NEEDS_REGENERATION" } });
    });
  }

  // A grouped quality review can conclude new FAILED rows. Use those committed
  // decisions, not the pre-review snapshot, for retries and final readiness.
  if (strict) after = await c.db.targetVariantAsset.findMany({
    where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
    include: { targetInstance: { select: { targetId: true, gameSceneId: true } } },
  });

  // A settled cancellation can be read by the very last review of the world,
  // after the early transport sweep. Record it before deciding the world is
  // out of work. Otherwise the last image never gets another scheduler turn.
  if (automatic && !extraPlan && after.some(row => singleTransportCandidate(row))
    && await hasDualVisualReview(c.db, gameId) && await recordSingleTransportFaults(c, gameId, after, fence)) {
    after = await c.db.targetVariantAsset.findMany({
      where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
      include: { targetInstance: { select: { targetId: true, gameSceneId: true } } },
    });
  }

  // Include failed normal attempts that were deliberately absent from this
  // slice's todo. The final normal completion must queue the repair pass.
  // A complete-board pass above can itself have recorded the second located
  // refusal. Use only fresh, settled and independently bound window facts.
  const rejectedSpare = await stopRefusedSpare(after);
  if (rejectedSpare && "restored" in rejectedSpare) return { ...await yieldToContinue(), outcomes, blocked };
  if (rejectedSpare) return { ...empty, claimed: true, pending: false, paused: false, attention: rejectedSpare.reason, outcomes, blocked };
  if (spares.length && await sparePlacementChanged()) return { ...await yieldToContinue(), outcomes, blocked };
  const finalWindowStops = trial || twoPrimaryPaints ? await windowStoppedRows(c.db, gameId, after) : windowStops;
  for (const spare of spares) if (spare.choice) finalWindowStops.delete(spare.choice.second.rowId);
  const left = work.filter(item => {
    const row = after.find(r => r.targetInstance.gameSceneId === item.sceneId && r.targetInstance.targetId === item.hide.targetId);
    if (ownerWaiting(row)) return true;
    if (trial && row && (finalWindowStops.has(row.id) || evidence26(row) || twoPrimaryPaints && row.status === "FAILED"
      && row.attempts >= LOCAL_PATCH_NORMAL_ATTEMPTS)) return true;
    return !settledHide(row) || automatic && !extraPlan && (legacyReviewOwed(row) || needsSelfRepair(row) || !!row && (progress && readyReviewOwed(row) || !!localPatchEvidenceRecovery(row)));
  });
  // A world the ledger is holding cannot authorise anything, so another tick
  // would read the same rows, buy nothing and ask again forever. Held is a
  // state for a person, not a state to poll.
  const heldImage = outcomes.find(outcome => outcome.state === "held" && outcome.reason === attention)?.hideId;
  const imageRetryTimes: number[] = [];
  let heldImageRecovered = false;
  let laterPaintingClosed = false;
  if (automatic) await recoverLocalPatchImageInterruptions(c, gameId, fence, {
    onWait: (retryAt, hideId) => { if (!attention || heldImage === hideId) imageRetryTimes.push(retryAt); },
    onRecovered: hideId => { if (heldImage === hideId) heldImageRecovered = true; },
    onClosed: () => { laterPaintingClosed = true; },
  });
  const currentBudget = await boardWizardBudgetOf(c).audit(boardWizardWorldId(gameId));
  const held = currentBudget.held;
  if (trial && heldImage && !held && !heldImageRecovered) {
    await refreshFailures();
    const failed = work.find(item => item.hide.id === heldImage);
    const row = failed && after.find(r => r.targetInstance.gameSceneId === failed.sceneId &&
      r.targetInstance.targetId === failed.hide.targetId);
    if (row && deniedReviews.has(row.id)) attention = null;
  }
  // Held only by interruptions the automatic continuation admits: queued for the next slice, never parked.
  if (held && !attention && await continuable()) return { ...await yieldToContinue(), outcomes, blocked };
  // kingdom-image-interruption/v1 (v6): an interrupted painting whose replacement is waiting out its backoff is a wait,
  // not a state for a person. The interrupted painting's own "held" outcome wrote needs-release, which no cron serves;
  // the job is queued again instead. Any other stop keeps its park. If something else also holds the ledger, the world
  // parks once the wait has passed and the replacement is admitted.
  if ((held || trial && attention) && imageRetryTimes.length)
    return { ...await yieldToContinue({ retryAt: Math.min(...imageRetryTimes), verifiedWait: true }), outcomes, blocked };
  // A painting whose answer was lost is now closed as spent. The next turn reads it fresh and asks its owner at once,
  // instead of sleeping with the questions that were already open.
  if (!held && !attention && laterPaintingClosed) return { ...await yieldToContinue({ verifiedWait: true }), outcomes, blocked };
  if (!held && heldImageRecovered) return { ...await yieldToContinue({ verifiedWait: true }), outcomes, blocked };
  if ((held || attention) && (automatic || !imageHoldReason)) {
    if (trial) {
      const route = decide({ mode: "VERIFIED_WORLD", active: true, ledger: currentBudget, now: Date.now(),
        pendingReviews, remaining: left.map(item => ({ hideId: item.hide.id, rest: "evidence" as const })) });
      // The image recovery and its verified backoff ran above. When every
      // pending sibling is still unsent, polling cannot settle a held first
      // paint. Keep all reservations, surface the unproven charge immediately.
      const noReplyDue = route.kind === "WAIT" && held && !pendingReviews &&
        currentBudget.unknownRequestKeys.some(isPaintingKey) &&
        await (await import("./local-patch-image-capacity")).onlyDeferredPaints(c.db, gameId, currentBudget.pendingRequestKeys);
      if (route.kind === "WAIT" && !noReplyDue) return { ...await yieldToContinue({ pollAt: route.checkAt }), outcomes, blocked };
      attention = "FAULT UNRESOLVED_CHARGE_OR_ADMISSION";
      await parkExhausted(attention);
      return { gameId, claimed: true, pending: false, paused, attention, outcomes, blocked };
    }
    attention = parkReason(attention ?? "local-patch: the world ledger is held; reconcile its unresolved charge before continuing");
    await withTransactionRetry(c.db, async tx => {
      await fence(tx);
      await tx.generationJob.update({ where: { id: job.id }, data: {
        status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE, lastError: attention,
      } });
    });
  }
  // Only a complete nine-board world can become a playable product. A refused
  // hide never falls back to an avatar/body sprite and never becomes READY.
  if (!left.length && !pendingReviews && !paused && !held && !attention && game.scenes.length === 9) {
    const failures = work.filter(item => {
      const row = after.find(r => r.targetInstance.gameSceneId === item.sceneId && r.targetInstance.targetId === item.hide.targetId);
      return !row || !["GENERATED", "APPROVED"].includes(row.status);
    });
    const expected = game.scenes.reduce((sum, scene) => sum + (boardFor(scene.sceneSlug, scene.sceneVersion)?.hides.length ?? 0), 0);
    if (!blocked.length && !failures.length && work.length === expected) {
      const deadlineAt = options.hardDeadlineAt;
      if (automatic && deadlineAt !== undefined && expected === 27) {
        if (needsFreshPublicationTurn(deadlineAt - Date.now(), reviewedScenes.size > 0 || outcomes.length > 0))
          return yieldToContinue();
        let renewed = Date.now();
        const renewLease = async () => {
          if (Date.now() - renewed < 60_000) return;
          await withTransactionRetry(c.db, fence);
          renewed = Date.now();
        };
        try { await finishLocalPatchGame(c, gameId, fence, { ordinary: { deadlineAt, renewLease } }); }
        catch (error) {
          if (error instanceof LocalPatchPublicationDeadline) return yieldToContinue();
          throw error;
        }
      } else await finishLocalPatchGame(c, gameId, fence);
      // Readiness is already committed. Notification failure must never turn
      // a playable world back into a failed generation job.
      await (advisory ? deliverLocalPatchNotifications(c, gameId, { deadlineAt: options.hardDeadlineAt }) : deliverGameMail(c, gameId, SYSTEM)).catch(error => console.error(`[local-patch] ${gameId}: ready, notification unavailable`, error));
      return { gameId, pending: false, claimed: true, paused: false, attention: null, outcomes, blocked };
    }
    attention = `local-patch: ${failures.length} appearances ${advisory ? "have no usable asset after technical recovery" : "require review"}; ${blocked.length} boards unavailable`;
    if (strict) {
      await failStrictQuality(attention);
      return { gameId, pending: false, claimed: true, paused: false, attention, outcomes, blocked };
    }
    await withTransactionRetry(c.db, async tx => {
      await fence(tx);
      await tx.game.update({ where: { id: gameId }, data: { status: "MANUAL_REVIEW", lastError: attention, configJson: null } });
      await tx.generationJob.update({ where: { id: job.id }, data: { status: "DONE", currentStep: null, lastError: attention } });
    });
  }
  // The claim goes back either way: the next tick re-takes it. Holding it open
  // for the lease would make a paused world wait six minutes for nothing.
  //
  // Unless a person has to look. Then it is parked WITH the reason, where the
  // job status screen reads it, and no tick takes it again until somebody says
  // so - because the thing that is stuck is a committed reservation, and no
  // amount of retrying resolves one of those.
  // A parked job was already written the moment it was parked; leaving it alone
  // here is the point, not an omission.
  if (!attention) {
    if (ownerArtRetry) return { ...await yieldToContinue({ pollAt: Date.now() + OWNER_ART_RETRY_MS,
      verifiedWait: ownerArtRetry === "claimed" }), outcomes, blocked };
    if (left.length && !pendingReviews && left.every(item =>
      ownerWaiting(after.find(row => row.targetInstance.gameSceneId === item.sceneId && row.targetInstance.targetId === item.hide.targetId))))
      return { ...await waitForOwner(), outcomes, blocked };
    if (newKingdomHeadEdge(after) || automatic && !extraPlan && newBodyJoin(after))
      return { ...await yieldToContinue(), outcomes, blocked };
    if (deferredBudgetError && automatic && after.some(row => {
      const repair = savedApplyingRepairOf(row.judgeJson);
      return repair && repairCheckpoints.get(row.id) !== JSON.stringify(selfRepairOf(row))
        && (repair.decision!.action === "recompose-retained" || currentBudget.remainingMicroUsd >= LOCAL_PATCH_RESERVE.renderMicroUsd);
    })) return { ...await yieldToContinue(), outcomes, blocked };
    if (deferredBudgetError && automatic && (await settledAnswersWaiting()).length) return { ...await yieldToContinue(), outcomes, blocked };
    // Sunburst's review coverage may deliberately defer another painting on a
    // partial board. Give its already-paid pictures their ordinary review turn
    // before declaring money exhausted. Yield only after new pixels or a real
    // reduction in debt; an unchanged blocked review cannot wake itself forever.
    if (deferredBudgetError && automatic && deps.renderPolicySha256 === localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY)
      && currentBudget.remainingMicroUsd >= SUNBURST_REVIEW_COVERAGE_MICRO_USD) {
      const owed = after.filter(readyReviewOwed).length;
      if (owed > 0 && (outcomes.some(outcome => outcome.state === "generated") || owed < sunburstReviewDebtAtStart))
        return { ...await yieldToContinue(), outcomes, blocked };
    }
    const deferred = deferredBudgetError ? await deferBudget(deferredBudgetError) : null;
    if (deferred) return { gameId, pending: !deferred.parked, claimed: true, paused: false, attention: deferred.parked, outcomes, blocked };
    // What is left when nothing automatic remains to start for any of it: appearances whose repair cycles under
    // local-patch-subject/v2 are spent (local-patch-progress/v1), appearances with no evidence question left, or
    // a transport outage still being waited out. Any mixture of the first two stops the world with every name
    // and its reason; nothing more is bought for them.
    // local-patch-no-route-rest/v1: the painter's own "no attempt left" for an appearance this slice asked it to paint.
    const gaveUp = new Set(outcomes.filter(outcome => outcome.state === "gave-up").map(outcome => outcome.hideId));
    const rests = await Promise.all(left.map(async (item): Promise<VerifiedRest26> => {
      const row = after.find(r => r.targetInstance.gameSceneId === item.sceneId && r.targetInstance.targetId === item.hide.targetId);
      const evidenceKind = row && evidence26(row);
      if (trial) {
        if (row?.status === "PENDING" && imageCapacityWait(item.hide.id) !== undefined)
          return { hideId: item.hide.id, rest: "waiting" };
        const choice = proposal(item.hide.id, "REVIEW", row, evidenceKind === "rate-limit-backoff");
        if (choice.kind === "WAIT") return { hideId: item.hide.id, rest: "waiting" };
        if (choice.kind === "FAULT") return { hideId: item.hide.id, rest: "evidence", evidenceKind: evidenceKind ?? choice.reason };
      }
      const recovery = automatic && row ? localPatchEvidenceRecovery(row) : null, diagnosis = recovery?.step?.diagnosis;
      // A generic gave-up is unroutable, never proof of a final refusal.
      // This slice has compared the exact paid recipe at the previous
      // attempt. Bind that result to the still-rejected asset before
      // classifying the guided repair as spent. Review debt takes priority.
      const repeatedGuide = trial?.version === 12 && !!row && row.attempts === 2 &&
        outcomes.some(result => result.state === "gave-up" && result.duplicateGuideRow === row.id &&
          result.hideId === item.hide.id && result.assetId === row.assetId) &&
        reviewedFailure26(row, item.hide.id, 12);
      const rest = localPatchRestOf({ hideId: item.hide.id,
        windowStopped:!!row&&finalWindowStops.has(row.id),
        finalSpareStatus: row && spareRow(row) && row.attempts >= LOCAL_PATCH_MAX_ATTEMPTS ? row.status : undefined,
        evidence: recovery ? { retry: recovery.retry, waiting: recovery.waiting, exhausted: recovery.exhausted,
          ...(diagnosis ? { kind: `${diagnosis.role} ${diagnosis.kind}` } : {}) } : null,
        reviewOwed: legacyReviewOwed(row) || !!row && (progress && readyReviewOwed(row) || rejudgePending(row) || playerReviewEnabled() && needsPlayerReview(row)),
        // Legacy worlds still owe their historical end-of-world third attempt:
        // a normal-phase gave-up there must not park them before that pass.
        noRoute: automatic && (gaveUp.has(item.hide.id) || !!neighborReview && neighborReview.rowId === row?.id && row.status === 'FAILED'
          || !!fallback && !!row && fallbackRow(row) && row.status === 'FAILED' && !kingdomFallbackPainting(fallback, row)),
        repairSpent: !legacyReviewOwed(row) && (twoPrimaryPaints && row?.status === "FAILED"
          && row.attempts >= LOCAL_PATCH_NORMAL_ATTEMPTS && !spareRow(row) && !fallbackRow(row)
          || repeatedGuide || journeyExhausted(row) || headExhausted(row) || contextExhausted(row) || progress && !!row && !journeyPainting(row) && !headPainting(row) && !contextPainting(row) && !bodyPainting(row) && !nativeFourthPainting(row) && (bodyExhausted(row) || !!sourceBodyBirthMarker(row) && row.attempts>=LOCAL_PATCH_MAX_ATTEMPTS || guidedFrameExhausted(row) && !completionRepair(row) && !mechanicalRepair(row) || nativeMaskTailExhausted(row) || needsSelfRepair(row) && selfRepairProgress(selfRepairOf(row), row.attempts).exhausted && !mechanicalRepair(row))) });
      if (!trial || !row || rest.rest !== "spent" && rest.rest !== "window") return rest;
      // All saved-answer, local transform and signed geometry passes have
      // run above. A counter alone cannot justify closing the order.
      const entry = spares.find(s => s.release.profile.hideId === item.hide.id);
      const reviewed = row.status === "FAILED" && (finalWindowStops.has(row.id) || sparePass.proved(row)
        || (twoPrimaryPaints ? await confirmedPlayerArtRejection(row, item.hide.id, trial.version)
          : reviewedFailure26(row, item.hide.id, trial.version)));
      const noRepairLeft = !journeyPainting(row) && !headPainting(row) && !contextPainting(row)
        && !bodyPainting(row) && !nativeFourthPainting(row) && (!guidedThirdPainting(row) || repeatedGuide)
        && (twoPrimaryPaints || !completionRepair(row) && !mechanicalRepair(row));
      const noSpareGrant = !entry?.choice && (!finalArt ||
        await spareProvenUnavailable(c.db, gameId, item.hide.id, spares.map(candidate => candidate.release)));
      return { ...rest, routeProof: {
        version: trial.version, attempts: row.attempts, historical: false, qualityRejected: reviewed,
        noReviewOwed: !evidenceKind && !recovery?.waiting && !recovery?.retry && !readyReviewOwed(row)
          && !localPatchBoundEnvelopeUndecided(row) && !headPixelCorrectionCandidate(row),
        noRepairLeft,
        ...(twoPrimaryPaints ? { twoPaint: true as const } : {}),
        spare: (!entry ? "NOT_ENROLLED" : noSpareGrant ? "NOT_GRANTED"
          : entry.choice?.second.rowId === row.id ? "USED" : "UNVERIFIED") satisfies RouteProof26["spare"],
      } };
    }));
    if (trial) {
      // A hide whose question is already with its owner has left the scheduler. Counted here it reads as a provider
      // still working, and a sibling that needs a question of its own is never asked about.
      const undecided = rests.filter((_, index) => !ownerWaiting(after.find(r =>
        r.targetInstance.gameSceneId === left[index]!.sceneId && r.targetInstance.targetId === left[index]!.hide.targetId)));
      const decision = decide({ mode: "VERIFIED_WORLD", active: true, remaining: undecided, completion,
        pendingReviews, ledger: currentBudget, now: Date.now() });
      if (decision.kind === "FAULT" || decision.kind === "NO_PATH") {
        // Exhausted artwork is a persistent decision request. Independent
        // billing, authority and infrastructure faults keep their own routes.
        let asked = false;
        const ledgerClear = !currentBudget.held && currentBudget.overCapMicroUsd === 0 &&
          !currentBudget.conflictRequestKeys.length && !currentBudget.overrunRequestKeys.length;
        for (const [index, item] of left.entries()) {
          const rest = rests[index];
          if (!ledgerClear || rest?.rest !== "spent" && rest?.rest !== "window" && rest?.rest !== "evidence") continue;
          const row = after.find(r => r.targetInstance.gameSceneId === item.sceneId && r.targetInstance.targetId === item.hide.targetId);
          const spare = spares.find(entry => entry.choice?.second.rowId === row?.id)?.choice;
          if (!row || ownerWaiting(row) || row.status !== "FAILED" ||
              rest.rest === "evidence" && !localPatchEvidenceRecovery(row)?.exhausted) continue;
          if (await askOwner(item.hide.id, row, spare?.choiceSha256)) asked = true;
        }
        if (asked) return { ...await yieldToContinue({ verifiedWait: ownerArtRetry !== "short-slice" || ownerHolds.size > 0,
          ...(ownerArtRetry ? { pollAt: Date.now() + OWNER_ART_RETRY_MS } : {}) }),
          outcomes, blocked };
        await parkExhausted(decision.reason, rests, decision.kind, decision.alternatives);
        return { gameId, pending: false, claimed: true, paused: false, attention: decision.reason, outcomes, blocked };
      }
      if (decision.kind === "WAIT") {
        const paintWaits = left.flatMap(item => {
          const at = imageCapacityWait(item.hide.id);
          return at === undefined ? [] : [at];
        });
        return { ...await yieldToContinue({
          pollAt: Math.min(decision.checkAt, ...cooldowns.values(), ...paintWaits),
          verifiedWait: paintWaits.length > 0 || cooldowns.size > 0, rests,
        }), outcomes, blocked };
      }
    }
    const rest = trial || pendingReviews ? null : localPatchRestDecision(rests);
    if (rest?.action === "wait") {
      await withTransactionRetry(c.db, async tx => { await fence(tx); await tx.generationJob.update({ where: { id: job.id }, data: {
        ...NO_LOCAL_PATCH_STALL, status: "QUEUED", currentStep: LOCAL_PATCH_EVIDENCE_RETRY_WAIT,
        lastError: "Judge evidence is waiting out a provider outage; automatic retry follows service backoff within its fixed question limit. No image redraw or parent approval.",
      } }); });
      return { gameId, pending: true, claimed: true, paused: false, attention: null, outcomes, blocked };
    }
    if (rest?.action === "park") {
      await parkExhausted(rest.reason, rests);
      return { gameId, pending: false, claimed: true, paused: false, attention: rest.reason, outcomes, blocked };
    }
    if (left.length || pendingReviews) {
      const providerWait = pendingReviews > 0 && awaitingBoards.size === pendingReviews
        && left.every((item, index) => rests[index]?.rest || awaitingBoards.has(item.sceneId));
      // A live poll has its own durable deadline in retryCheckpoint. A stale
      // running flag must never reset the trial's no-progress history forever.
      const continuation = await yieldToContinue({ verifiedWait: paused || (!trial && providerWait),
        ...(trial && providerWait ? { pollAt: Date.now() + 60_000 } : {}), rests });
      return { ...continuation, pending: continuation.pending && !paused, paused, outcomes, blocked };
    }
    await updateClaim({ status: "DONE", currentStep: null });
  }

  return { gameId, pending: (left.length > 0 || pendingReviews > 0) && !paused && !held && !attention, claimed: true, paused, attention, outcomes, blocked };
}

/**
 * The painter this box can buy a local patch with, or nothing.
 *
 * `null` is not a placeholder any more - it is the answer whenever this box is
 * not configured to spend: no key, or a provider that is not the real one. The
 * queue REFUSES the style in that case rather than letting it fall through to
 * the legacy painter, which is the whole reason the route was wired before the
 * adapter existed.
 *
 * The kill switch, the tester list and the daily ceiling are NOT asked here.
 * They are asked per hide, inside the claim, by the same function that answers
 * them for the board engine - so a world that pauses mid-slice stops at the
 * next hide rather than at the next deploy.
 *
 * `release` is the game's own painter pin (`localPatchPainterForGame`); without
 * one the content version decides, as it always has.
 */
export function localPatchPainterDeps(_c: Container, contentVersion = 6, release: LocalPatchPainterRelease | null = null): LocalPatchHideDeps | null {
  const e = env();
  const apiKey = e.OPENAI_API_KEY?.trim();
  if (e.GENERATION_PROVIDER !== "openai" || !apiKey) return null;
  const policy = release ? painterReleasePolicy(release, contentVersion) : localPatchImagePolicyForVersion(contentVersion);
  // GPT Image edits expose the aggregate image-input token count after the
  // request. The size/quality calculator provides output estimates only.
  // https://developers.openai.com/api/docs/guides/images-vision#gpt-image-model-inputs
  // Leave prepareBoundedRender unavailable until this provider can guarantee all billable tokens.
  return {
    apiKey,
    renderPolicySha256: localPatchRenderPolicySha256(policy),
    render: async input => {
      // A declared HIGH subject is Sunburst only when the game's own immutable
      // pin selected it. Old LOW/MEDIUM directions remain their original model.
      if (input.subjectQuality === "high" && release !== LOCAL_PATCH_SUNBURST_PAINTER)
        throw Error("Sunburst subject painting requires the game's painter pin");
      if (release === LOCAL_PATCH_SUNBURST_PAINTER && input.subjectPhotoPng && input.subjectQuality !== "high")
        throw Error("Sunburst cannot buy a historical subject policy; retained purchases replay before dispatch");
      if (release === LOCAL_PATCH_SUNBURST_PAINTER && !input.subjectPhotoPng)
        throw Error("Sunburst paints only photo-backed enrolled appearances");
      const base = input.subjectQuality === "high" ? policy : input.subjectPhotoPng ? input.subjectQuality === "low" ? painterReleasePolicy("local-patch-painter/low-v1", 12) : localPatchImagePolicyForVersion(contentVersion) : policy;
      return buyLocalPatch(apiKey,input,{policy:input.wholeSourceContext?wholeSourceContextImagePolicy(base):base});
    },
  };
}

/** The painter of one game: the release pinned when its draft was created, never
 * the deployment's current setting. Every paid painting of the game, repairs
 * included, is bought through what this returns. */
export async function localPatchPainterForGame(c: Container, gameId: string, contentVersion: number | undefined): Promise<LocalPatchHideDeps | null> {
  const release = await localPatchPainterRelease(c.db, gameId);
  // Read the checkout seal even when the trial is off and the painter pin
  // disappeared. In that case deriving a painter from the scene would downgrade
  // an enrolled game. Historical games without an enrollment keep their policy.
  const pin = await image26EnrollmentOf(c.db, gameId);
  // image26-production/v1 (enrollment step 6): a production enrollment paints on a deployment with no QA trial, under
  // the same painter, model and version pins, through the production paint guard. Its authority is checked by that
  // guard before every image is sent (a resumable pause), so building the painter buys nothing.
  const production = pin?.authority.kind === "production" && !env().QA_IMAGE26_TRIAL;
  if (pin ? pin.painter !== release || !production && pin.trial !== env().QA_IMAGE26_TRIAL ||
    pin.model !== env().GENERATION_MODEL || pin.version !== contentVersion : !!env().QA_IMAGE26_TRIAL) return null;
  const deps = localPatchPainterDeps(c, contentVersion, release);
  // Merely constructing this adapter buys nothing. Only the verified finite
  // journey head pin in runLocalPatchHide can select it for the Paris request.
  const head = deps && contentVersion === 13 ? localPatchPainterDeps(c, 13, LOCAL_PATCH_SUNBURST_PAINTER) : null;
  if (pin && deps) {
    const { trialPaintGuard, productionPaintGuard, PaintSpendUnavailable, SubjectEvidenceUnavailable } = await import("./local-patch-subject-review");
    const paintGuard = production ? productionPaintGuard : trialPaintGuard;
    const guard = (render: LocalPatchHideDeps["render"]): LocalPatchHideDeps["render"] => async input => {
      // This handler belongs to the two checks only. Never wrap render() or
      // fetch here: once a send might have started we must retain exposure.
      const unavailable = (error: unknown): never => {
        if (!input.deferCapacity || !input.operationFingerprint) throw error;
        // Capacity, admission and operator pauses already have a way back.
        // None consumes a guard-failure attempt or weakens the next check.
        if (error instanceof ImageCapacityRefusal) throw error;
        if (generationAdmissionTimeout(error) || error instanceof GenerationPaused) throw new ImageCapacityRefusal(0);
        const code = error && typeof error === "object" && "code" in error ? error.code : null;
        const category = error instanceof PaintSpendUnavailable ? "spend"
          : error instanceof SubjectEvidenceUnavailable ? "subject"
          : code === "P2034" ? "db-contention"
          : code === "P2028" || code === "P1008" || code === "P1017" ? "db-unavailable"
          : error instanceof Error && error.name === "TimeoutError" ? "timeout" : "guard";
        throw new UnsentPaint(input.worldId, input.requestKey, input.operationFingerprint, category);
      };
      const check = await paintGuard(c, pin, input).catch(unavailable);
      return render({ ...input, beforeImageSend: capture => check(capture).catch(unavailable) });
    };
    return { ...deps, render: guard(deps.render), ...(head ? { sunburstHeadRender: guard(head.render) } : {}) };
  }
  return deps && head ? { ...deps, sunburstHeadRender: head.render } : deps;
}

/**
 * Everything private this engine can have written for one game.
 *
 * A local patch is the child drawn into a picture, and a retained purchase is
 * the same child in the bytes that were paid for. Both have to be findable by
 * whoever deletes a game, and "findable" cannot mean "whoever wrote the deletion
 * routine remembered this engine exists" - that is how a resumed attempt once
 * left a child's image behind after a deletion that reported success.
 *
 * Derived from every authored placement rather than only the current scene
 * rows, so removing a scene or losing its pointer does not hide a paid reply.
 *
 * Called inside the deletion transaction, after its Game -> Job fence.
 */
export async function localPatchPrivateInventory(c: { db: Pick<Prisma.TransactionClient, "gameScene" | "targetInstance" | "targetVariantAsset" | "asset" | "auditLog" | "worldBudgetLedger"> }, gameId: string): Promise<{
  readonly assetIds: string[];
  readonly storagePaths: string[];
  readonly retainedPurchaseKeys: string[];
}> {
  const rows = await c.db.targetVariantAsset.findMany({
    where: { targetInstance: { gameScene: { gameId } } },
    select: { assetId: true, rejectedAssetIdsJson: true },
  });
  const assetIds = new Set<string>();
  for (const target of await c.db.targetInstance.findMany({ where: { gameScene: { gameId } }, select: { spriteAssetId: true } })) {
    if (target.spriteAssetId) assetIds.add(target.spriteAssetId);
  }
  for (const row of rows) {
    if (row.assetId) assetIds.add(row.assetId);
    if (!row.rejectedAssetIdsJson) continue;
    try {
      const parsed: unknown = JSON.parse(row.rejectedAssetIdsJson);
      if (Array.isArray(parsed)) for (const id of parsed) if (typeof id === "string") assetIds.add(id);
    } catch { /* an unreadable pointer is reported by the asset scan, not swallowed here */ }
  }
  // Also everything this engine wrote FOR this game, whatever any row says.
  // A picture kept by a worker that then lost its claim is never named by a
  // row - the write that would have named it is the one the fence refused -
  // and a child nobody can find is exactly what deletion must not leave.
  const written = await c.db.asset.findMany({
    where: { provider: LOCAL_PATCH_PROVIDER, providerRequestId: gameId },
    select: { id: true, storagePath: true },
  });
  for (const asset of written) assetIds.add(asset.id);
  const assets = new Map(written.map(asset => [asset.id, asset.storagePath]));
  for (const batch of bindListBatches([...assetIds].filter(id => !assets.has(id)))) {
    const named = await c.db.asset.findMany({ where: { id: { in: batch } }, select: { id: true, storagePath: true } });
    for (const asset of named) assets.set(asset.id, asset.storagePath);
  }

  const worldId = boardWizardWorldId(gameId);
  const requestKeys: string[] = ["canonical-age:identity:1"];
  for (const board of ALL_LOCAL_PATCH_BOARDS) {
    for (const hide of board.hides) {
      for (let attempt = 1; attempt <= LOCAL_PATCH_MAX_ATTEMPTS; attempt++) {
        requestKeys.push(`${hide.id}:${hide.pose}:render:${attempt}`, `${hide.id}:${hide.pose}:judge:${attempt}`);
      }
    }
  }
  // Deletion must also cover every paint and judge at the pinned flowers
  // placement, including an ordinary final-repair third attempt.
  const primary = registeredPrimary(QA_FLOWERS_SHA256)!.profile;
  for (let attempt = 1; attempt <= LOCAL_PATCH_MAX_ATTEMPTS; attempt++) {
    for (const stage of ["render", "judge"]) {
      const key = [primary.hideId, primary.replacement.pose, stage, attempt].join(":");
      if (!requestKeys.includes(key)) requestKeys.push(key);
    }
  }
  for (const { profile } of [...QA_SPARES, ...REGISTERED_BOARD_SPARES]) {
    const alternate = [profile.hideId,profile.replacement.pose,"render",3].join(":");
    if (!requestKeys.includes(alternate)) requestKeys.push(alternate);
  }
  for (const boardId of new Set(ALL_LOCAL_PATCH_BOARDS.map(board => board.board))) {
    for (const version of [8, 9, 10, 11, 12, 13]) requestKeys.push(...localPatchBoardReviewKeys(boardId, version));
  }
  const extraPlan = await readLocalPatchExtraAttemptPlan(c as Pick<Container, "db">, gameId);
  if (extraPlan) requestKeys.push(...extraPlan.selected.map(entry => entry.requestKey), ...extraPlan.reviewRequestKeys);
  const [legacyOwnerRepair, ownerPlan] = await Promise.all([readOneHideRecord(c.db, gameId, "repair"), readOwnerHideSet(c.db, gameId)]);
  for (const repair of [legacyOwnerRepair, ...(ownerPlan ?? [])]) {
    if (repair?.choice.mode !== "repair") continue;
    requestKeys.push(repair.choice.imageRequestKey);
    const reviewKey = await readOwnerReviewKey(c.db, repair);
    if (reviewKey) requestKeys.push(reviewKey);
  }
  // These keys are frozen BEFORE a repair dispatch, so a crash before the
  // result-row write cannot orphan the private retained judge evidence.
  for (const audit of await c.db.auditLog.findMany({ where: { action: LOCAL_PATCH_PAID_REPAIR_ACTION, entityType: "Game", entityId: gameId }, select: { metaJson: true } })) {
    const b = JSON.parse(audit.metaJson ?? "null");
    if (!b || b.gameId !== gameId || !Array.isArray(b.reviews)) throw new Error("LOCAL_PATCH_WORLD: repair deletion inventory is corrupt");
    for (const review of b.reviews) {
      if (typeof review.requestKey !== "string" || !review.requestKey.startsWith("repair:") || review.requestKey.length > 250) throw new Error("LOCAL_PATCH_WORLD: repair request inventory is invalid");
      requestKeys.push(review.requestKey);
    }
  }
  for (const audit of await c.db.auditLog.findMany({ where: { action: SELF_REPAIR_REQUEST_ACTION, entityType: "Game", entityId: gameId }, select: { metaJson: true } })) {
    const value = JSON.parse(audit.metaJson ?? "null");
    if (typeof value?.requestKey !== "string" || value.requestKey.length > 250
      || !(value.requestKey.startsWith("self-repair:") || value.requestKey.includes(":self-repair:"))) throw Error("Invalid automatic recovery deletion inventory");
    requestKeys.push(value.requestKey);
  }
  // Every paid purchase reserves its key in this world's ledger before its
  // bytes are kept (purchaseOnce: reserve, buy, then retain), and the ledger
  // never drops a request. Recovery paints beyond the ordinary bounds
  // (source-head, whole-source and native-mask fourths, a corrected body's
  // fifth, the Great Wall retry) are therefore listed without another bound.
  const ledger = await c.db.worldBudgetLedger.findUnique({ where: { worldId }, select: { snapshotJson: true } });
  if (ledger) {
    let reserved: unknown;
    try { reserved = JSON.parse(ledger.snapshotJson)?.requests; } catch { reserved = null; }
    if (!Array.isArray(reserved)) throw new Error("LOCAL_PATCH_WORLD: ledger deletion inventory is corrupt");
    const listed = new Set(requestKeys);
    for (const request of reserved) {
      const key: unknown = request?.requestKey;
      if (typeof key !== "string") throw new Error("LOCAL_PATCH_WORLD: ledger deletion inventory is corrupt");
      // A key the store cannot address was never retained.
      try { retainedPurchaseKeysFor(worldId, [key]); } catch { continue; }
      if (!listed.has(key)) { listed.add(key); requestKeys.push(key); }
    }
  }
  return {
    assetIds: [...assetIds],
    storagePaths: [...assets.values()],
    retainedPurchaseKeys: retainedPurchaseKeysFor(worldId, requestKeys),
  };
}

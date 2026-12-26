import { retryDatabaseWrite, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { withWorkerFileBlobs } from "../../infra/db/worker-file-blobs";
import { QA_PLANNER_STOPS, isQaPlannerStop } from "../../domain/generation/qa-generation-watch";
import { nextWholeSourceContextWake, resumeWholeSourceContextRepair } from "./whole-source-context-repair";
import type { Prisma } from "@prisma/client";
import { nextBoundEnvelopeReconciliation, resumeBoundEnvelopeReconciliation } from "./bound-envelope-reconciliation";
import { nextQaCompletionRecovery, resumeQaCompletionRecovery } from "./qa-completion-capacity";
import { nextPublishedCrownRepair,tickPublishedCrownRepair } from "./published-crown-repair";
import { nextPropJoinRepair, resumePropJoinRepair } from "./prop-join-repair";
import { nextIdentitySourceRevision, tickIdentitySourceRevision } from "./identity-source-revision-queue";
import { resumeIdentityReasonHold } from "./identity-reason-recovery";
import { resumeSourceHeadRecovery } from './source-head-recovery';
import { resumeSourceHeadJoinRecovery } from './source-head-join-recovery';
import { statusOf } from "../game-status";
import { nextDetectivesCompletionWake } from "./detectives-completion-budget";
import type { Container } from "../container";
import { LEASE_MS as PIPELINE_LEASE_MS, RESUMABLE_STATUSES, runGenerationPipeline } from "./pipeline";
import { FIXED_WORLD_STYLE_PREFIX, isFixedWorldStyle } from "./fixed-world-stage-record";
import { BOARD_WIZARD_STYLE, boardWizardEnabled, runBoardConditionedWizardSlice } from "./board-conditioned-wizard";
import { isOneHideWaitStep, ONE_HIDE_STEP } from "./one-hide-owner-record";
import { isOneHideAwaitingOwner, ONE_HIDE_AWAITING_OWNER, qaOwnerRecoveryConfigured } from "./one-hide-owner-hold";
import { ONE_HIDE_FINAL_HOLD, tickOneHideOwnerRecovery } from "./one-hide-owner-worker";
import { LOCAL_PATCH_LEASE_MS, LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_QUALITY_FAILED, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_RECOVERY_BUDGET_WAIT, LOCAL_PATCH_RECOVERY_BACKOFF_MS, LEAN_RECOVERY_BACKOFF_MS, LOCAL_PATCH_EVIDENCE_RETRY_WAIT, LOCAL_PATCH_STYLE, localPatchPainterForGame, runLocalPatchWorldSlice, STRUCTURED_REVIEW_HOLD_26 } from "./local-patch-world";
import { generationWorkMode, REVIEW_EXISTING_WORK_MODE, type GenerationWorkMode } from '../../domain/generation/work-mode';
import { LOCAL_PATCH_EVIDENCE_RETRY_BACKOFF_MS } from "./local-patch-review-recovery";
import { LOCAL_PATCH_SPEND_PAUSED, LOCAL_PATCH_SPEND_PAUSE_RECHECK_MS, paidRetryProvider, pauseLocalPatchForSpendGuard } from "./local-patch-spend-pause";
import { claimParkedWake, nextParkedWake, parkedHoldSha256, scheduledParkedGames, type ParkedWake } from "./local-patch-parked-wake";
import { productionPaidOrder, verifiedRetryOrder } from "../../domain/spend-policy";
import { isUnboundReviewLedgerHold } from "./structured-server-marker";
import { selfRepairEnabled } from "../../domain/scene/local-patch-self-repair";
import { transitionGame } from "../game-status";
import { SYSTEM } from "../audit.service";
import { GENERATION_RETRY_BACKOFF_MS } from "../../domain/generation-health";
import { keepLocalPatchPolling, localPatchStallAfterClaim, LOCAL_PATCH_WORKER_ERRORS, NO_LOCAL_PATCH_STALL } from "../../domain/generation/local-patch-stall";
import { isLeanWorld } from "./lean-release";
import { LOCAL_PATCH_CEILING_CLOSED } from "../../domain/generation/kingdom-ceiling";
import { noticeKingdomCostAboveAlert } from "./kingdom-cost-policy";
import { advanceCeilingRefund } from "./kingdom-ceiling-refund";
import { deliverLocalPatchNotifications } from "../local-patch-notifications";
import { runWithWorldProviderScope } from "../../infra/generation/world-provider-scope";
import { env } from "../../lib/env";
import { backgroundReviewWaiting } from "./continuity-background";
import { SPARSE_WORKER_EXHAUSTIONS } from "../../domain/generation/head-return-worker-recovery";
import { resumeHeadReturnWorker } from "./head-return-worker-recovery";
import { parkedFinalArtHide, resumeParkedFinalArt, scheduledParkedFinalArtGames } from "./parked-player-art-recovery";
import { gizaFootwearHold, resumeGizaFootwear, scheduledGizaFootwearGames } from "./giza-footwear-recovery";

/** kingdom-generation/v6: after a world's slice, tell the service once if it passed the alert line. Never throws. */
async function costNotice(c: Container, gameId: string | null, hardDeadlineAt: number) {
  if (!gameId) return;
  await noticeKingdomCostAboveAlert(c, gameId, { deadlineAt: Math.min(hardDeadlineAt, Date.now() + 20_000) })
    .catch(() => console.error("[generation] cost notice unavailable"));
}

async function runNamedTickMaintenance(c: Container, gameId: string, hardDeadlineAt: number) {
  await advanceCeilingRefund(c, gameId).catch(() => console.error("[generation] ceiling refund unavailable"));
  await deliverLocalPatchNotifications(c, gameId, { deadlineAt: Math.min(hardDeadlineAt, Date.now() + 20_000) })
    .catch(() => console.error("[generation] ready mail unavailable"));
}

/**
 * Moving generation forward a slice at a time.
 *
 * With a real image model a three-world game is one identity sheet plus nine
 * hiding spots — about ten minutes — which no serverless request will survive.
 * The pipeline was always resumable, so the queue is just "run it again, with a
 * deadline, until there is nothing left". Two things call this: the page the
 * parent is watching (the client as the clock) and a cron (so it finishes even
 * if they close the tab).
 */

export interface TickResult {
  gameId: string | null;
  status: string | null;
  /** Whether the game still needs another tick. */
  pending: boolean;
  /** Why it is waiting for a person, when it is. */
  attention?: string | null;
}

/** generation-fair-turns/v1 (review P0-3): a world whose job moved this recently already had its turn (or is being
 * ticked by its page); the cron offers the turn to the oldest world that did not. A lone world keeps every turn. */
export const CRON_FAIR_TURN_MS = 5 * 60_000;

/**
 * The oldest game that still has work to do, then a fair turn (review P0-3): oldest-first alone kept re-serving one
 * world that throws or only waits while every world behind it waited. If the oldest candidate was served within
 * CRON_FAIR_TURN_MS (or already in this cron request: `exclude`), the oldest candidate that was not served gets the turn.
 * The selection query itself is unchanged; this only chooses among its answers.
 */
export async function nextPendingGame(c: Container, options: { readonly exclude?: readonly string[] } = {}): Promise<string | null> {
  const first = await oldestPendingGame(c);
  if (!first) return null;
  const exclude = new Set(options.exclude ?? []);
  try {
    const now = Date.now();
    const served = await c.db.generationJob.findMany({ where: { updatedAt: { gt: new Date(now - CRON_FAIR_TURN_MS) } }, select: { gameId: true } });
    const skip = new Set([...exclude, ...served.map(job => job.gameId)]);
    if (!skip.has(first)) return first;
    const other = await oldestPendingGame(c, [...skip]);
    return other ?? (exclude.has(first) ? null : first);
  } catch {
    // Fairness is an optimisation of the turn order, never a reason to stop the cron.
    return exclude.has(first) ? null : first;
  }
}

async function oldestPendingGame(c: Container, notIn: readonly string[] = []): Promise<string | null> {
  const game = await c.db.game.findFirst({
    where: await pendingGameWhere(c, Date.now(), notIn),
    orderBy: { paidAt: "asc" },
    select: { id: true },
  });
  return game?.id ?? null;
}

async function pendingGameWhere(c: Container, now: number, notIn: readonly string[] = []): Promise<Prisma.GameWhereInput> {
  // The slice already uses three minutes for verified lean worlds. Cron must
  // admit those same worlds after that pause, including when their page is closed.
  // This selects a turn only; the slice still owns its claim and all spend gates.
  const earlyBudgetJobs = await c.db.generationJob.findMany({
    where: { status: "QUEUED", currentStep: LOCAL_PATCH_RECOVERY_BUDGET_WAIT,
      updatedAt: { gt: new Date(now - LOCAL_PATCH_RECOVERY_BACKOFF_MS), lte: new Date(now - LEAN_RECOVERY_BACKOFF_MS) },
      game: { status: "TARGETS_GENERATING", styleVersion: LOCAL_PATCH_STYLE, deletedAt: null, paidAt: { not: null }, orders: {
        some: { paymentStatus: "PAID", paidAt: { not: null }, refundedAt: null },
        none: { OR: [{ paymentStatus: "REFUNDED" }, { refundedAt: { not: null } }] },
      } } },
    select: { gameId: true },
  });
  const earlyLeanIds = (await Promise.all([...new Set(earlyBudgetJobs.map(job => job.gameId))].map(async gameId => {
    // A malformed pin is that world's own refusal, never authority for an early
    // turn or a reason to stop cron from selecting another runnable world.
    return await isLeanWorld(c.db, gameId).catch(() => false) ? gameId : null;
  }))).filter(id => id !== null);
  // Fixed worlds use their qualified import. Persistently held worlds only
  // enter the separate recovery lane under their existing wake policies.
  return { status: { in: [...RESUMABLE_STATUSES] }, deletedAt: null, ...(notIn.length ? { id: { notIn: [...notIn] } } : {}),
      jobs: { none: { currentStep: { in: [...QA_PLANNER_STOPS, LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_CEILING_CLOSED, ONE_HIDE_AWAITING_OWNER] } } },
      // A minute cron must not spend its turn nudging a healthy paid render
      // already held by another worker. Match the world claimant's strict
      // takeover boundary; queued/released jobs remain immediately runnable.
      AND: [
        // A failed attempt gets a bounded retry pause; the remaining paid games
        // receive cron turns while it waits. Direct owner ticks remain available.
        { NOT: { status: "GENERATION_FAILED", jobs: { some: { status: "FAILED", updatedAt: { gt: new Date(now - GENERATION_RETRY_BACKOFF_MS) } } } } },
        { NOT: { styleVersion: { not: LOCAL_PATCH_STYLE }, jobs: { some: {
          status: "RUNNING", updatedAt: { gte: new Date(now - PIPELINE_LEASE_MS) },
        } } } },
        { OR: [{ jobs: { none: { currentStep: LOCAL_PATCH_QUALITY_FAILED } } }, { orders: {
          some: { paymentStatus: "PAID", paidAt: { not: null }, refundedAt: null },
          none: { OR: [{ paymentStatus: "REFUNDED" }, { refundedAt: { not: null } }] },
        } }] },
        { OR: [{ id: { in: earlyLeanIds }, jobs: { some: { status: "QUEUED", currentStep: LOCAL_PATCH_RECOVERY_BUDGET_WAIT,
          updatedAt: { lte: new Date(now - LEAN_RECOVERY_BACKOFF_MS) } } } }, { NOT: { jobs: { some: {
          currentStep: LOCAL_PATCH_RECOVERY_BUDGET_WAIT, updatedAt: { gt: new Date(now - LOCAL_PATCH_RECOVERY_BACKOFF_MS) },
        } } } }] },
        { NOT: { jobs: { some: { currentStep: LOCAL_PATCH_EVIDENCE_RETRY_WAIT, updatedAt: { gt: new Date(now - LOCAL_PATCH_EVIDENCE_RETRY_BACKOFF_MS) } } } } },
        // Paused by this deployment's spend guard: looked at again every ten minutes, never claimed meanwhile.
        { NOT: { jobs: { some: { currentStep: LOCAL_PATCH_SPEND_PAUSED, updatedAt: { gt: new Date(now - LOCAL_PATCH_SPEND_PAUSE_RECHECK_MS) } } } } },
        { NOT: { jobs: { some: { currentStep: LOCAL_PATCH_QUALITY_FAILED } }, OR: [
          { scenes: { none: {} } }, { scenes: { some: { sceneVersion: { notIn: [10, 11, 12, 13] } } } },
        ] } },
        { NOT: { styleVersion: LOCAL_PATCH_STYLE, status: "TARGETS_GENERATING", jobs: { some: {
          status: "RUNNING", updatedAt: { gte: new Date(now - LOCAL_PATCH_LEASE_MS) },
        } } } },
        { NOT: { styleVersion: LOCAL_PATCH_STYLE, status: { in: ["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"] }, jobs: { some: {
          status: "RUNNING", updatedAt: { gte: new Date(now - PIPELINE_LEASE_MS) },
        } } } },
      ],
      ...(boardWizardEnabled() ? { OR: [{ styleVersion: BOARD_WIZARD_STYLE }, { NOT: { styleVersion: { startsWith: FIXED_WORLD_STYLE_PREFIX } } }] } : { NOT: { styleVersion: { startsWith: FIXED_WORLD_STYLE_PREFIX } } }) };
}

const paidGameWhere = {
  deletedAt: null,
  paidAt: { not: null },
  orders: {
    some: { paymentStatus: "PAID", paidAt: { not: null }, refundedAt: null },
    none: { OR: [{ paymentStatus: "REFUNDED" }, { refundedAt: { not: null } }] },
  },
} satisfies Prisma.GameWhereInput;

/** Admission fairness tracks only paid games that can use a scheduled turn.
 * The scheduled worker still proves its lease and payment again before work. */
export async function canOfferProductionWorkerTurn(c: Container, gameId: string, recovery: boolean): Promise<boolean> {
  return !!await c.db.game.findFirst({ where: { id: gameId, ...paidGameWhere,
    ...(recovery ? {} : { status: { in: [...RESUMABLE_STATUSES] }, jobs: { none: { nextEligibleAt: { gt: new Date() } } } }),
  }, select: { id: true } });
}

/** A minute offers a turn to every runnable paid world, oldest turn first. */
export async function scheduledGenerationGames(c: Container): Promise<string[]> {
  const now = Date.now();
  const games = await c.db.game.findMany({
    where: { AND: [paidGameWhere, await pendingGameWhere(c, now), { jobs: { none: { nextEligibleAt: { gt: new Date(now) } } } }] },
    select: { id: true, paidAt: true, jobs: { select: { lastServedAt: true } } },
  });
  const servedAt = (game: typeof games[number]) => Math.max(0, ...game.jobs.map(job => job.lastServedAt?.getTime() ?? 0));
  return games.sort((a, b) => servedAt(a) - servedAt(b)
    || (a.paidAt?.getTime() ?? 0) - (b.paidAt?.getTime() ?? 0)
    || a.id.localeCompare(b.id)).map(game => game.id);
}

// A cron wake must not turn FAILED back into QUEUED before a trial stop
// has been observed. Ordinary and historical orders keep their own rules.
async function stoppedTrial(c: Container, gameId: string | null, admitted = false) {
  const trial = env().QA_IMAGE26_TRIAL;
  if (!trial || env().APP_ENV !== 'qa') return false;
  if (gameId && !(await (await import('./image26-enrollment')).image26TrialGameIds(c.db)).includes(gameId)) return false;
  const guard = await import('./qa-trial-stop');
  // A previously admitted turn can still lose authority while waiting
  // for a wake. Do not record the wake or replay recovery on a frozen seat.
  if (admitted) return guard.qaTrialStopped(c.db, trial, gameId ?? undefined);
  return !await guard.qaTrialPurchasesOpen(c.db, trial, gameId ?? undefined);
}

/** Recheck the paid world and its retry window after dispatch. The engine still owns the provider lease. */
export async function runScheduledGeneration(c: Container, gameId: string, budgetMs: number, hardMs: number,
  recovery = false): Promise<TickResult> {
  const servedAt = new Date();
  const startedAt = servedAt.getTime();
  const before = await c.db.game.findFirst({ where: { id: gameId, ...paidGameWhere }, select: {
    status: true, styleVersion: true, updatedAt: true, scenes: { select: { sceneVersion: true } },
    jobs: { where: { id: `job_${gameId}` }, select: {
      id: true, status: true, currentStep: true, lastError: true, updatedAt: true, nextEligibleAt: true, lastServedAt: true, attempts: true,
      noProgressSince: true, noProgressClaims: true,
    } },
  } });
  if (!before || !recovery && !RESUMABLE_STATUSES.includes(statusOf(before)))
    return { gameId, status: before ? statusOf(before) : null, pending: false };
  const status = statusOf(before);
  if (await stoppedTrial(c, gameId)) return { gameId, status, pending: false };
  const job = before.jobs[0];
  const productionReviewHold = env().APP_ENV === "production" && isUnboundReviewLedgerHold(job);
  const finalArtHold = recovery && env().APP_ENV === "production" && !!parkedFinalArtHide(job);
  const gizaHold = recovery && env().APP_ENV === "production" && gizaFootwearHold(job);
  const parked = productionReviewHold || job?.currentStep === LOCAL_PATCH_NEEDS_RELEASE || isOneHideWaitStep(job?.currentStep);
  if (job) {
    if (recovery && (job.currentStep === ONE_HIDE_STEP
      || job.currentStep === LOCAL_PATCH_RECOVERY_EXHAUSTED && job.lastError === ONE_HIDE_FINAL_HOLD
      || await isOneHideAwaitingOwner(c, gameId, job)))
      return { gameId, status, pending: false };
    const leaseMs = before.styleVersion === LOCAL_PATCH_STYLE && before.status === "TARGETS_GENERATING"
      ? LOCAL_PATCH_LEASE_MS : PIPELINE_LEASE_MS;
    if (isQaPlannerStop(job.currentStep) && !(recovery && productionReviewHold) && !finalArtHold && !gizaHold ||
        job.currentStep === LOCAL_PATCH_CEILING_CLOSED || !recovery && parked) return { gameId, status, pending: false };
    if ((job.nextEligibleAt?.getTime() ?? 0) > startedAt || job.status === "RUNNING" && job.updatedAt.getTime() >= startedAt - leaseMs)
      return { gameId, status, pending: true };
    // Scheduling records the turn without refreshing the engine's lease.
    // This single-row update never acquires a Game lock after a Job lock.
    const served = await retryDatabaseWrite(() => c.db.generationJob.updateMany({ where: {
      id: job.id, status: job.status, currentStep: job.currentStep,
      updatedAt: job.updatedAt, lastServedAt: job.lastServedAt, nextEligibleAt: job.nextEligibleAt,
      game: { status: before.status, ...paidGameWhere },
    }, data: { lastServedAt: servedAt, updatedAt: job.updatedAt } }));
    if (served.count !== 1) return { gameId, status, pending: true };
  } else if (!recovery) {
    const created = await withTransactionRetry(c.db, async tx => {
      // Creating the deterministic job follows Game → Job and leaves the
      // game's observed activity timestamp unchanged.
      const locked = await tx.game.updateMany({ where: { id: gameId, status: before.status,
        updatedAt: before.updatedAt, ...paidGameWhere }, data: { updatedAt: before.updatedAt } });
      if (locked.count !== 1) return false;
      await tx.generationJob.upsert({ where: { id: `job_${gameId}` }, update: {},
        create: { id: `job_${gameId}`, gameId, lastServedAt: servedAt } });
      return true;
    });
    if (!created) return { gameId, status, pending: true };
  }
  return runWithWorldProviderScope(gameId, () => withWorkerFileBlobs(c.databaseUrl, gameId, async () => {
    // A successful diagnosis requeues work for a fresh ordinary worker. Maintenance
    // has no image lease and must not spend the remainder of its turn on a retry.
    if (recovery && job?.currentStep === LOCAL_PATCH_RECOVERY_EXHAUSTED && SPARSE_WORKER_EXHAUSTIONS.some(reason => reason === job.lastError))
      return { gameId, status, pending: await resumeHeadReturnWorker(c, gameId, job) };
    if (gizaHold && job && await resumeGizaFootwear(c, { ...job, gameId }, startedAt + hardMs))
      return { gameId, status, pending: true };
    if (finalArtHold && job)
      return { gameId, status, pending: await resumeParkedFinalArt(c, { ...job, gameId }, startedAt + hardMs) };
    const structuredHold = job && (productionReviewHold || job.currentStep === LOCAL_PATCH_NEEDS_RELEASE && job.lastError === STRUCTURED_REVIEW_HOLD_26);
    const resume = recovery && parked ? structuredHold ? await nextParkedWake(c, Date.now(), gameId)
      : await resumeScheduledHold(c, gameId) : true;
    if (structuredHold && (!resume || resume === true || !resume.structured26 || parkedHoldSha256(job) !== resume.holdSha256))
      return { gameId, status, pending: false };
    if (!resume) return { gameId, status, pending: false };
    const elapsed = Date.now() - startedAt;
    try {
      return await tickGeneration(c, gameId, Math.max(0, budgetMs - elapsed), Math.max(0, hardMs - elapsed),
        { scheduled: recovery ? "recovery" : "generation", parkedWake: resume === true ? undefined : resume });
    } catch (error) {
      if (!recovery && before.status === "TARGETS_GENERATING" && before.styleVersion === LOCAL_PATCH_STYLE
        && before.scenes.length === 9 && before.scenes.every(scene => selfRepairEnabled(scene.sceneVersion)))
        await backOffUnclaimedWorldTurn(c, gameId, servedAt, job?.attempts ?? 0).catch(() => {
          console.warn("[generation/worker] retry checkpoint unavailable");
        });
      throw error;
    }
  }));
}

async function backOffUnclaimedWorldTurn(c: Container, gameId: string, servedAt: Date, attempts: number) {
  // The engine records failures once it owns a claim. The scheduler can
  // classify only a turn that failed before creating one.
  const where = {
    id: `job_${gameId}`, lastServedAt: servedAt, attempts, status: { in: ["QUEUED", "FAILED"] },
    OR: [{ currentStep: "local-patch" }, { currentStep: null }],
    game: { ...paidGameWhere, status: "TARGETS_GENERATING", styleVersion: LOCAL_PATCH_STYLE },
  } satisfies Prisma.GenerationJobWhereInput;
  const job = await c.db.generationJob.findFirst({ where, select: {
    noProgressSince: true, noProgressClaims: true, updatedAt: true, attempts: true,
  } });
  if (!job) return;
  const now = Date.now();
  const inFlight = c.backgroundReview
    && (await retryDatabaseWrite(() => backgroundReviewWaiting(c.db, gameId, { inFlightOnly: true, withinDeadlineAt: now })))?.size;
  const stall = localPatchStallAfterClaim(job, now, false, true);
  const { exhausted, ...checkpoint } = inFlight ? keepLocalPatchPolling(stall, now) : stall;
  await retryDatabaseWrite(() => c.db.generationJob.updateMany({
    where: { ...where, updatedAt: job.updatedAt, attempts: job.attempts, noProgressClaims: job.noProgressClaims },
    data: { ...checkpoint, ...(exhausted ? {
      status: "FAILED", currentStep: LOCAL_PATCH_RECOVERY_EXHAUSTED,
      lastError: LOCAL_PATCH_WORKER_ERRORS,
    } : { status: "QUEUED" }) },
  }));
}

async function resumeScheduledHold(c: Container, gameId: string): Promise<boolean | ParkedWake> {
  if (await nextIdentitySourceRevision(c, gameId)) return true;
  const wake = await nextParkedWake(c, Date.now(), gameId);
  if (wake) return wake;
  if (env().APP_ENV !== "qa" || c.storage.id !== "db") return false;
  return await resumeBoundEnvelopeReconciliation(c, gameId)
    || await resumeQaCompletionRecovery(c, gameId)
    || await resumeWholeSourceContextRepair(c, gameId)
    || Boolean(await nextDetectivesCompletionWake(c, gameId))
    || await resumePropJoinRepair(c, gameId);
}

/** Explicitly held work is discovered on a separate cron so it cannot delay ordinary dispatch. */
export async function scheduledRecoveryGames(c: Container): Promise<{ games: string[]; discoveryFailed: number }> {
  const held = c.db.game.findMany({ where: { ...paidGameWhere, styleVersion: LOCAL_PATCH_STYLE, OR: [
    { status: "MANUAL_REVIEW", jobs: { some: { status: "DONE", lastError: "board-wizard: unresolved-identity" } } },
    ...(env().APP_ENV === "production" && paidRetryProvider(c) === "payplus" ? [{
      status: "TARGETS_GENERATING", searchLevel: "detectives", jobs: { some: {
        status: "FAILED", currentStep: LOCAL_PATCH_RECOVERY_EXHAUSTED, lastError: { in: [...SPARSE_WORKER_EXHAUSTIONS] },
      } },
    }] : []),
    ...(env().APP_ENV === "qa" && c.storage.id === "db" ? [{ status: "TARGETS_GENERATING" as const, searchLevel: "detectives" as const,
      jobs: { some: { status: "FAILED" as const, OR: [
        // The exact historical trial hold is discoverable only when the
        // bounded parked-wake lane proves its current interruption receipts.
        { currentStep: LOCAL_PATCH_NEEDS_RELEASE, OR: [{ lastError: null }, { lastError: { not: STRUCTURED_REVIEW_HOLD_26 } }] },
        { currentStep: { in: [LOCAL_PATCH_RECOVERY_EXHAUSTED, ONE_HIDE_AWAITING_OWNER] },
          OR: [{ lastError: null }, { lastError: { not: ONE_HIDE_FINAL_HOLD } }] },
      ] } } }] : []),
  ] }, select: { id: true } });
  const candidates = await Promise.allSettled([
    held.then(rows => rows.map(row => row.id)), nextPublishedCrownRepair(c, null), nextIdentitySourceRevision(c, null),
    scheduledParkedGames(c), scheduledParkedFinalArtGames(c), scheduledGizaFootwearGames(c), nextPropJoinRepair(c),
    nextBoundEnvelopeReconciliation(c), nextQaCompletionRecovery(c), nextWholeSourceContextWake(c),
  ]);
  const games = [...new Set(candidates.flatMap(candidate => candidate.status === "fulfilled" && candidate.value ? candidate.value : []))];
  const discoveryFailed = candidates.filter(candidate => candidate.status === "rejected").length;
  if (!games.length || env().APP_ENV !== "qa") return { games, discoveryFailed };
  const jobs = await c.db.generationJob.findMany({ where: { id: { in: games.map(id => `job_${id}`) } },
    select: { gameId: true, status: true, currentStep: true } });
  const byGame = new Map(jobs.map(job => [job.gameId, job]));
  const checked = await Promise.allSettled(games.map(async id => {
    const job = byGame.get(id);
    return job && await isOneHideAwaitingOwner(c, id, job) ? null : id;
  }));
  return { games: checked.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []),
    discoveryFailed: discoveryFailed + checked.filter(result => result.status === "rejected").length };
}

/**
 * Do as much of one game as fits in `budgetMs`, then return. Safe to call
 * concurrently: every step is idempotent and a finished hiding spot is skipped.
 */
export async function tickGeneration(c: Container, gameId: string | null, budgetMs: number, hardMs = 270_000,
  control: { readonly workMode?: GenerationWorkMode; readonly publicationOwnerId?: string; readonly exclude?: readonly string[];
    readonly scheduled?: "generation" | "recovery"; readonly parkedWake?: ParkedWake } = {}): Promise<TickResult> {
  const now = Date.now();
  const workMode = generationWorkMode(control.workMode);
  if (control.publicationOwnerId !== undefined && workMode !== REVIEW_EXISTING_WORK_MODE)
    throw Error('GENERATION_WORK_MODE: publication requires review-existing mode');
  if (workMode === REVIEW_EXISTING_WORK_MODE) {
    // Do not enter cron selection, identity/source revision or any other engine.
    // The narrower turn can only review one named, already generating local world.
    if (!gameId) return { gameId: null, status: null, pending: false };
    const before = await c.db.game.findUnique({ where: { id: gameId }, select: {
      status: true, styleVersion: true, deletedAt: true, ownerId: true, scenes: { select: { sceneVersion: true } },
    } });
    if (control.publicationOwnerId !== undefined && before?.ownerId !== control.publicationOwnerId)
      return { gameId, status: null, pending: false, attention: 'Only the owner can publish this reviewed QA game.' };
    if (!before || before.deletedAt || before.styleVersion !== LOCAL_PATCH_STYLE || before.status !== 'TARGETS_GENERATING')
      return { gameId, status: before ? statusOf(before) : null, pending: false };
    const job = await c.db.generationJob.findUnique({ where: { id: `job_${gameId}` },
      select: { status: true, currentStep: true, lastError: true } });
    if (job?.currentStep === ONE_HIDE_STEP) return { gameId, status: statusOf(before), pending: true };
    if (job && (job.currentStep === ONE_HIDE_AWAITING_OWNER || await isOneHideAwaitingOwner(c, gameId, job)))
      return { gameId, status: statusOf(before), pending: false, attention: job.lastError };
    if (!control.scheduled) await runNamedTickMaintenance(c, gameId, now + hardMs);
    const painter = await localPatchPainterForGame(c, gameId, before.scenes[0]?.sceneVersion);
    if (!painter) return { gameId, status: statusOf(before), pending: false };
    const paused = await pauseLocalPatchForSpendGuard(c, gameId, LOCAL_PATCH_LEASE_MS,
      [...QA_PLANNER_STOPS, LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_QUALITY_FAILED, ONE_HIDE_STEP]);
    if (paused) return { gameId, status: statusOf(before), pending: false, attention: paused };
    const result = await runLocalPatchWorldSlice(c, painter, gameId, { hardDeadlineAt: now + hardMs, respectSchedule: true, workMode,
      ...(control.publicationOwnerId === undefined ? {} : { publicationOwnerId: control.publicationOwnerId }) });
    await costNotice(c, gameId, now + hardMs);
    const after = await c.db.game.findUnique({ where: { id: gameId }, select: { status: true } });
    return { gameId, status: after ? statusOf(after) : null, pending: result.pending, attention: result.attention };
  }
  // A named ordinary turn also handles this world's owed ceiling refund and delivery notice.
  if (gameId && !control.scheduled) await runNamedTickMaintenance(c, gameId, now + hardMs);
  if (await stoppedTrial(c, gameId, !!control.scheduled)) return { gameId, status: null, pending: false };
  if (gameId && control.scheduled !== "generation" && qaOwnerRecoveryConfigured(c)) {
    const job = await c.db.generationJob.findUnique({ where: { id: `job_${gameId}` },
      select: { status: true, currentStep: true, lastError: true, game: { select: { status: true } } } });
    if (job && await isOneHideAwaitingOwner(c, gameId, job))
      return { gameId, status: statusOf(job.game), pending: false, attention: job.lastError };
  }
  const structuredRecovery = !!gameId && control.scheduled === "recovery" && !!control.parkedWake?.structured26?.length;
  const crownRepair=structuredRecovery ? null : await nextPublishedCrownRepair(c,gameId);
  if(crownRepair)return tickPublishedCrownRepair(c,crownRepair,now+hardMs);
  const referenceRepair = structuredRecovery ? null : await nextIdentitySourceRevision(c, gameId, now);
  if (referenceRepair) {
    const result = await tickIdentitySourceRevision(c, referenceRepair, now + hardMs, now);
    const current = await c.db.game.findUnique({ where: { id: referenceRepair }, select: { status: true } });
    return { gameId: referenceRepair, status: current ? statusOf(current) : null, ...result };
  }
  // local-patch-parked-wake/v1: a world the engine parked on one of its own review interruptions gets this whole turn, at
  // most three times per hold and ten minutes apart; its own slice decides, compared on the hold it observed.
  const wake = gameId ? null : await nextParkedWake(c, now);
  const reconciled = structuredRecovery ? null : await resumeIdentityReasonHold(c, gameId);
  const capacityWake = structuredRecovery ? null : await nextDetectivesCompletionWake(c, gameId);
  const propWake = gameId ? null : await nextPropJoinRepair(c);
  const envelopeWake = gameId ? null : await nextBoundEnvelopeReconciliation(c);
  const completionCandidate = gameId ? null : await nextQaCompletionRecovery(c);
  const completionWake = completionCandidate && await resumeQaCompletionRecovery(c, completionCandidate) ? completionCandidate : null;
  const contextCandidate = gameId ? null : await nextWholeSourceContextWake(c);
  const contextWake = contextCandidate && await resumeWholeSourceContextRepair(c,contextCandidate) ? contextCandidate : null;
  const preferred = gameId ?? reconciled ?? envelopeWake ?? completionWake ?? contextWake ?? capacityWake ?? propWake;
  const parkedWake = preferred ? control.parkedWake : wake;
  const id = preferred ?? parkedWake?.gameId ?? (await nextPendingGame(c, control.exclude ? { exclude: control.exclude } : {}));
  if (!id) return { gameId: null, status: null, pending: false };
  if (!gameId && await stoppedTrial(c, id)) return { gameId: id, status: null, pending: false };
  const before = await c.db.game.findUnique({ where: { id }, select: { status: true, styleVersion: true, scenes: { select: { sceneVersion: true } } } });
  if (!before) return { gameId: id, status: null, pending: false };
  if (before.styleVersion === LOCAL_PATCH_STYLE) {
    const terminal = await c.db.generationJob.findUnique({ where: { id: `job_${id}` }, select: {
      id: true, status: true, currentStep: true, lastError: true, updatedAt: true, nextEligibleAt: true,
    } });
    const productionReviewRecovery = structuredRecovery && env().APP_ENV === "production";
    const unboundReviewRecovery = productionReviewRecovery && isUnboundReviewLedgerHold(terminal);
    if (isQaPlannerStop(terminal?.currentStep) && !unboundReviewRecovery)
      return { gameId: id, status: statusOf(before), pending: false, attention: terminal?.lastError };
    if (parkedWake && (env().GENERATION_ENABLED !== "on" || parkedWake.gameId !== id || before.status !== "TARGETS_GENERATING"
      || terminal?.id !== parkedWake.jobId || terminal.status !== "FAILED" ||
      terminal.currentStep !== LOCAL_PATCH_NEEDS_RELEASE && !unboundReviewRecovery
      || parkedHoldSha256(terminal) !== parkedWake.holdSha256 || (terminal.nextEligibleAt?.getTime() ?? 0) > now))
      return { gameId: id, status: statusOf(before), pending: false };
    if (terminal?.currentStep === LOCAL_PATCH_NEEDS_RELEASE && terminal.lastError === STRUCTURED_REVIEW_HOLD_26 &&
        (!structuredRecovery || !parkedWake?.requiresPaidRetry))
      return { gameId: id, status: statusOf(before), pending: false };
    if (terminal?.currentStep === ONE_HIDE_STEP) {
      if (control.scheduled !== "generation") return { gameId: id, status: statusOf(before), pending: true };
      const result = await tickOneHideOwnerRecovery(c, id, now + hardMs, () => localPatchPainterForGame(c, id, before.scenes[0]?.sceneVersion));
      const after = await c.db.game.findUnique({ where: { id }, select: { status: true } });
      return { gameId: id, status: after ? statusOf(after) : null, ...result };
    }
    if (terminal?.currentStep === LOCAL_PATCH_RECOVERY_EXHAUSTED && terminal.lastError === ONE_HIDE_FINAL_HOLD)
      return { gameId: id, status: statusOf(before), pending: false, attention: terminal.lastError };
    // A world closed at its hard ceiling (kingdom-generation/v6 refunding, v7 held for a person) is never resumed by a
    // tick: its GENERATION_FAILED is final, not a failure to retry. Cron already skips it; this covers a named tick
    // (the parent's waiting page, an admin link). Only a person's explicit action may continue it.
    if (terminal?.currentStep === LOCAL_PATCH_CEILING_CLOSED)
      return { gameId: id, status: statusOf(before), pending: false, attention: terminal.lastError };
    if(before.status==='TARGETS_GENERATING'&&terminal?.currentStep===LOCAL_PATCH_RECOVERY_EXHAUSTED&&await resumeSourceHeadJoinRecovery(c,id))
      return {gameId:id,status:statusOf(before),pending:true,attention:null};
    if(before.status==='TARGETS_GENERATING'&&terminal?.currentStep===LOCAL_PATCH_RECOVERY_EXHAUSTED&&await resumeSourceHeadRecovery(c,id))
      return {gameId:id,status:statusOf(before),pending:true,attention:null};
    if (terminal?.currentStep === LOCAL_PATCH_QUALITY_FAILED) {
      if (before.scenes.length !== 9 || !before.scenes.every(scene => selfRepairEnabled(scene.sceneVersion)))
        return { gameId: id, status: statusOf(before), pending: false, attention: terminal.lastError };
      await resumeAutomaticLocalPatchRecovery(c, id);
      return { gameId: id, status: (await c.db.game.findUniqueOrThrow({ where: { id } })).status, pending: true, attention: null };
    }
    if (["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"].includes(before.status)) {
      // An identity declined before its first lease must yield cron turns too.
      const paused = await pauseLocalPatchForSpendGuard(c, id, PIPELINE_LEASE_MS,
        [...QA_PLANNER_STOPS, LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_QUALITY_FAILED], ["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"]);
      if (paused) return { gameId: id, status: statusOf(before), pending: false, attention: paused };
      // The pinned engine owns its identity contract from the first preview.
      // The pipeline returns after approval; it never paints legacy targets.
      await runGenerationPipeline(c, id, { deadlineAt: now + budgetMs, hardDeadlineAt: now + hardMs });
      const after = await c.db.game.findUnique({ where: { id }, select: { status: true } });
      const status = after ? statusOf(after) : null;
      return { gameId: id, status, pending: status !== null && ["PAID", "AVATAR_GENERATING", "GENERATION_FAILED", "TARGETS_GENERATING"].includes(status) };
    }
    // Missing spend configuration must stop this pinned engine, never fall
    // through to the legacy painter and quietly generate a different game.
    const painter = await localPatchPainterForGame(c, id, before.scenes[0]?.sceneVersion);
    if (!painter) return { gameId: id, status: statusOf(before), pending: false };
    // An owner this deployment may not spend for parks the world, unclaimed (local-patch-spend-pause/v1).
    if (before.status === "TARGETS_GENERATING") {
      const paused = await pauseLocalPatchForSpendGuard(c, id, LOCAL_PATCH_LEASE_MS,
        [...QA_PLANNER_STOPS, LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_QUALITY_FAILED, ONE_HIDE_STEP]);
      if (paused) return { gameId: id, status: statusOf(before), pending: false, attention: paused };
    }
    // Both cron entry points claim a finite turn only once the painter and spend guard are ready.
    // Missing paid results retain the original provider/event check inside the continuation as well.
    if (parkedWake?.requiresPaidRetry) {
      const paid = await c.db.game.findFirst({ where: { id, ...paidGameWhere, readyAt: null, deliveredAt: null },
        select: { ownerId: true, orders: { include: { events: true } } } });
      if (!paid || !(productionReviewRecovery ? productionPaidOrder(paid.orders, paid.ownerId) :
        verifiedRetryOrder(paid.orders, paid.ownerId, paidRetryProvider(c))))
        return { gameId: id, status: statusOf(before), pending: false };
    }
    if (parkedWake && !await claimParkedWake(c, parkedWake)) return { gameId: id, status: statusOf(before), pending: false };
    const result = await runLocalPatchWorldSlice(c, painter, id, { hardDeadlineAt: now + hardMs, respectSchedule: true,
      ...(parkedWake?.structured26 ? { structuredWake: { holdSha256: parkedWake.holdSha256, keys: parkedWake.structured26 } } : {}) });
    await costNotice(c, id, now + hardMs);
    const after = await c.db.game.findUnique({ where: { id }, select: { status: true } });
    return { gameId: id, status: after ? statusOf(after) : null, pending: result.pending, attention: result.attention };
  }
  if (before.styleVersion === BOARD_WIZARD_STYLE) {
    if (!boardWizardEnabled()) return { gameId: id, status: statusOf(before), pending: false };
    const result = await runBoardConditionedWizardSlice(c, id, { hardDeadlineAt: now + hardMs });
    const after = await c.db.game.findUnique({ where: { id }, select: { status: true } });
    return { gameId: id, status: after ? statusOf(after) : null, pending: result.pending };
  }
  // No READY claim: keep the real held status while declining legacy polling.
  if (isFixedWorldStyle(before.styleVersion)) return { gameId: id, status: statusOf(before), pending: false };
  await runGenerationPipeline(c, id, { deadlineAt: now + budgetMs, hardDeadlineAt: now + hardMs });
  const after = await c.db.game.findUnique({ where: { id }, select: { status: true, styleVersion: true } });
  const status = after ? statusOf(after) : null;
  return { gameId: id, status, pending: status !== null && after !== null && !isFixedWorldStyle(after.styleVersion) && RESUMABLE_STATUSES.includes(status) };
}

/** Upgrade a concluded quality refusal, never a refund, accounting hold or live
 * request. The paid game resumes its original rows/identity/ledger, not generation
 * from scratch. No admin action or fabricated quality approval is involved. */
export async function resumeAutomaticLocalPatchRecovery(c: Container, gameId: string): Promise<void> {
  if (await stoppedTrial(c, gameId)) return;
  await withTransactionRetry(c.db, async tx => {
    const game = await tx.game.findUniqueOrThrow({ where: { id: gameId }, include: { scenes: true, orders: true } });
    const job = await tx.generationJob.findUniqueOrThrow({ where: { id: `job_${gameId}` } });
    if (game.status !== "GENERATION_FAILED" || game.deletedAt || game.configJson || game.readyAt || game.styleVersion !== LOCAL_PATCH_STYLE
      || game.scenes.length !== 9 || !game.scenes.every(scene => selfRepairEnabled(scene.sceneVersion))
      || job.status !== "DONE" || job.currentStep !== LOCAL_PATCH_QUALITY_FAILED
      || !game.orders.some(o => o.userId === game.ownerId && o.paymentStatus === "PAID" && o.paidAt && !o.refundedAt)
      || game.orders.some(o => o.paymentStatus === "REFUNDED" || o.refundedAt)) return;
    const claimed = await tx.generationJob.updateMany({ where: { id: job.id, status: "DONE", attempts: job.attempts, currentStep: LOCAL_PATCH_QUALITY_FAILED },
      data: { ...NO_LOCAL_PATCH_STALL, nextEligibleAt: null, status: "QUEUED", currentStep: "local-patch", lastError: null, attempts: { increment: 1 } } });
    if (claimed.count !== 1) return;
    await transitionGame(c, gameId, "TARGETS_GENERATING", SYSTEM, { reason: "automatic-quality-recovery", preservedExistingTargets: true }, tx);
    await tx.game.update({ where: { id: gameId }, data: { lastError: null } });
  }, { timeout: 30_000 });
}

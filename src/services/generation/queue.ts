import { nextWholeSourceContextWake, resumeWholeSourceContextRepair } from "./whole-source-context-repair";
import { nextBoundEnvelopeReconciliation } from "./bound-envelope-reconciliation";
import { nextQaCompletionRecovery, resumeQaCompletionRecovery } from "./qa-completion-capacity";
import { nextPublishedCrownRepair,tickPublishedCrownRepair } from "./published-crown-repair";
import { nextPropJoinRepair } from "./prop-join-repair";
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
import { ONE_HIDE_STEP } from "./one-hide-owner-record";
import { ONE_HIDE_FINAL_HOLD, tickOneHideOwnerRecovery } from "./one-hide-owner-worker";
import { LOCAL_PATCH_LEASE_MS, LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_QUALITY_FAILED, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_RECOVERY_BUDGET_WAIT, LOCAL_PATCH_RECOVERY_BACKOFF_MS, LEAN_RECOVERY_BACKOFF_MS, LOCAL_PATCH_EVIDENCE_RETRY_WAIT, LOCAL_PATCH_STYLE, localPatchPainterForGame, runLocalPatchWorldSlice } from "./local-patch-world";
import { generationWorkMode, REVIEW_EXISTING_WORK_MODE, type GenerationWorkMode } from '../../domain/generation/work-mode';
import { LOCAL_PATCH_EVIDENCE_RETRY_BACKOFF_MS } from "./local-patch-review-recovery";
import { LOCAL_PATCH_SPEND_PAUSED, LOCAL_PATCH_SPEND_PAUSE_RECHECK_MS, pauseLocalPatchForSpendGuard } from "./local-patch-spend-pause";
import { claimParkedWake, nextParkedWake } from "./local-patch-parked-wake";
import { selfRepairEnabled } from "../../domain/scene/local-patch-self-repair";
import { transitionGame } from "../game-status";
import { SYSTEM } from "../audit.service";
import { GENERATION_RETRY_BACKOFF_MS } from "../../domain/generation-health";
import { isLeanWorld } from "./lean-release";
import { LOCAL_PATCH_CEILING_CLOSED } from "../../domain/generation/kingdom-ceiling";
import { noticeKingdomCostAboveAlert } from "./kingdom-cost-policy";
import { advanceCeilingRefund } from "./kingdom-ceiling-refund";
import { deliverLocalPatchNotifications } from "../local-patch-notifications";

/** kingdom-generation/v6: after a world's slice, tell the service once if it passed the alert line. Never throws. */
async function costNotice(c: Container, gameId: string | null, hardDeadlineAt: number) {
  if (!gameId) return;
  await noticeKingdomCostAboveAlert(c, gameId, { deadlineAt: Math.min(hardDeadlineAt, Date.now() + 20_000) })
    .catch(() => console.error("[generation] cost notice unavailable"));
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
  const now = Date.now();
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
  const earlyLeanIds: string[] = [];
  for (const gameId of new Set(earlyBudgetJobs.map(job => job.gameId))) {
    // A malformed pin is that world's own refusal, never authority for an early
    // turn or a reason to stop cron from selecting another runnable world.
    try { if (await isLeanWorld(c.db, gameId)) earlyLeanIds.push(gameId); } catch { /* fail closed for this candidate */ }
  }
  const game = await c.db.game.findFirst({
    // Fixed-from-birth games await their qualified import/manual QA, not this
    // painter. Selecting the oldest fixed PAID game would starve legacy work.
    //
    // And a world parked for a person is not a candidate at all. Parking is on
    // the JOB while the game stays TARGETS_GENERATING, so the oldest parked game
    // kept being chosen, its slice kept declining, and every runnable game
    // behind it waited on a decision nobody had made yet. It can still be ticked
    // directly, by an operator who knows what they are looking at.
    where: { status: { in: [...RESUMABLE_STATUSES] }, deletedAt: null, ...(notIn.length ? { id: { notIn: [...notIn] } } : {}),
      jobs: { none: { currentStep: { in: [LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_CEILING_CLOSED] } } },
      // A minute cron must not spend its turn nudging a healthy paid render
      // already held by another worker. Match the world claimant's strict
      // takeover boundary; queued/released jobs remain immediately runnable.
      AND: [
        // A failed attempt gets a bounded retry pause; the remaining paid games
        // receive cron turns while it waits. Direct owner ticks remain available.
        { NOT: { status: "GENERATION_FAILED", jobs: { some: { status: "FAILED", updatedAt: { gt: new Date(Date.now() - GENERATION_RETRY_BACKOFF_MS) } } } } },
        { NOT: { styleVersion: { not: LOCAL_PATCH_STYLE }, jobs: { some: {
          status: "RUNNING", updatedAt: { gte: new Date(Date.now() - PIPELINE_LEASE_MS) },
        } } } },
        { OR: [{ jobs: { none: { currentStep: LOCAL_PATCH_QUALITY_FAILED } } }, { orders: {
          some: { paymentStatus: "PAID", paidAt: { not: null }, refundedAt: null },
          none: { OR: [{ paymentStatus: "REFUNDED" }, { refundedAt: { not: null } }] },
        } }] },
        { OR: [{ id: { in: earlyLeanIds }, jobs: { some: { status: "QUEUED", currentStep: LOCAL_PATCH_RECOVERY_BUDGET_WAIT,
          updatedAt: { lte: new Date(now - LEAN_RECOVERY_BACKOFF_MS) } } } }, { NOT: { jobs: { some: {
          currentStep: LOCAL_PATCH_RECOVERY_BUDGET_WAIT, updatedAt: { gt: new Date(now - LOCAL_PATCH_RECOVERY_BACKOFF_MS) },
        } } } }] },
        { NOT: { jobs: { some: { currentStep: LOCAL_PATCH_EVIDENCE_RETRY_WAIT, updatedAt: { gt: new Date(Date.now() - LOCAL_PATCH_EVIDENCE_RETRY_BACKOFF_MS) } } } } },
        // Paused by this deployment's spend guard: looked at again every ten minutes, never claimed meanwhile.
        { NOT: { jobs: { some: { currentStep: LOCAL_PATCH_SPEND_PAUSED, updatedAt: { gt: new Date(Date.now() - LOCAL_PATCH_SPEND_PAUSE_RECHECK_MS) } } } } },
        { NOT: { jobs: { some: { currentStep: LOCAL_PATCH_QUALITY_FAILED } }, OR: [
          { scenes: { none: {} } }, { scenes: { some: { sceneVersion: { notIn: [10, 11, 12, 13] } } } },
        ] } },
        { NOT: { styleVersion: LOCAL_PATCH_STYLE, status: "TARGETS_GENERATING", jobs: { some: {
          status: "RUNNING", updatedAt: { gte: new Date(Date.now() - LOCAL_PATCH_LEASE_MS) },
        } } } },
        { NOT: { styleVersion: LOCAL_PATCH_STYLE, status: { in: ["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"] }, jobs: { some: {
          status: "RUNNING", updatedAt: { gte: new Date(Date.now() - PIPELINE_LEASE_MS) },
        } } } },
      ],
      ...(boardWizardEnabled() ? { OR: [{ styleVersion: BOARD_WIZARD_STYLE }, { NOT: { styleVersion: { startsWith: FIXED_WORLD_STYLE_PREFIX } } }] } : { NOT: { styleVersion: { startsWith: FIXED_WORLD_STYLE_PREFIX } } }) },
    orderBy: { paidAt: "asc" },
    select: { id: true },
  });
  return game?.id ?? null;
}

/**
 * Do as much of one game as fits in `budgetMs`, then return. Safe to call
 * concurrently: every step is idempotent and a finished hiding spot is skipped.
 */
export async function tickGeneration(c: Container, gameId: string | null, budgetMs: number, hardMs = 270_000,
  control: { readonly workMode?: GenerationWorkMode; readonly publicationOwnerId?: string; readonly exclude?: readonly string[] } = {}): Promise<TickResult> {
  const now = Date.now();
  // kingdom-ceiling-refund/v1: a named tick also finishes this world's owed refund and notice (no-op for every other world).
  if (gameId) await advanceCeilingRefund(c, gameId).catch(() => console.error("[generation] ceiling refund unavailable"));
  // Review P1-7: a READY world's pending parent mail goes out on its own next tick, not only on a cron sweep.
  if (gameId) await deliverLocalPatchNotifications(c, gameId, { deadlineAt: Math.min(now + hardMs, Date.now() + 20_000) })
    .catch(() => console.error("[generation] ready mail unavailable"));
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
    const job = await c.db.generationJob.findUnique({ where: { id: `job_${gameId}` }, select: { currentStep: true } });
    if (job?.currentStep === ONE_HIDE_STEP) return { gameId, status: statusOf(before), pending: true };
    const painter = await localPatchPainterForGame(c, gameId, before.scenes[0]?.sceneVersion);
    if (!painter) return { gameId, status: statusOf(before), pending: false };
    const paused = await pauseLocalPatchForSpendGuard(c, gameId, LOCAL_PATCH_LEASE_MS,
      [LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_QUALITY_FAILED]);
    if (paused) return { gameId, status: statusOf(before), pending: false, attention: paused };
    const result = await runLocalPatchWorldSlice(c, painter, gameId, { hardDeadlineAt: now + hardMs, workMode,
      ...(control.publicationOwnerId === undefined ? {} : { publicationOwnerId: control.publicationOwnerId }) });
    await costNotice(c, gameId, now + hardMs);
    const after = await c.db.game.findUnique({ where: { id: gameId }, select: { status: true } });
    return { gameId, status: after ? statusOf(after) : null, pending: result.pending, attention: result.attention };
  }
  const crownRepair=await nextPublishedCrownRepair(c,gameId);
  if(crownRepair)return tickPublishedCrownRepair(c,crownRepair,now+hardMs);
  const referenceRepair = await nextIdentitySourceRevision(c, gameId, now);
  if (referenceRepair) {
    const result = await tickIdentitySourceRevision(c, referenceRepair, now + hardMs, now);
    const current = await c.db.game.findUnique({ where: { id: referenceRepair }, select: { status: true } });
    return { gameId: referenceRepair, status: current ? statusOf(current) : null, ...result };
  }
  // local-patch-parked-wake/v1: a world the engine parked on one of its own review interruptions gets this whole turn, at
  // most three times per hold and ten minutes apart; its own slice decides, compared on the hold it observed.
  const wake = gameId ? null : await nextParkedWake(c, now);
  const reconciled = await resumeIdentityReasonHold(c, gameId);
  const capacityWake = await nextDetectivesCompletionWake(c, gameId);
  const propWake = gameId ? null : await nextPropJoinRepair(c);
  const envelopeWake = gameId ? null : await nextBoundEnvelopeReconciliation(c);
  const completionCandidate = gameId ? null : await nextQaCompletionRecovery(c);
  const completionWake = completionCandidate && await resumeQaCompletionRecovery(c, completionCandidate) ? completionCandidate : null;
  const contextCandidate = gameId ? null : await nextWholeSourceContextWake(c);
  const contextWake = contextCandidate && await resumeWholeSourceContextRepair(c,contextCandidate) ? contextCandidate : null;
  const id = gameId ?? reconciled ?? envelopeWake ?? completionWake ?? contextWake ?? capacityWake ?? propWake ?? (wake && await claimParkedWake(c, wake) ? wake.gameId : null) ?? (await nextPendingGame(c, control.exclude ? { exclude: control.exclude } : {}));
  if (!id) return { gameId: null, status: null, pending: false };
  const before = await c.db.game.findUnique({ where: { id }, select: { status: true, styleVersion: true, scenes: { select: { sceneVersion: true } } } });
  if (!before) return { gameId: id, status: null, pending: false };
  if (before.styleVersion === LOCAL_PATCH_STYLE) {
    const terminal = await c.db.generationJob.findUnique({ where: { id: `job_${id}` }, select: { currentStep: true, lastError: true } });
    if (terminal?.currentStep === ONE_HIDE_STEP) {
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
        [LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_QUALITY_FAILED], ["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"]);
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
      const paused = await pauseLocalPatchForSpendGuard(c, id, LOCAL_PATCH_LEASE_MS, [LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_QUALITY_FAILED]);
      if (paused) return { gameId: id, status: statusOf(before), pending: false, attention: paused };
    }
    const result = await runLocalPatchWorldSlice(c, painter, id, { hardDeadlineAt: now + hardMs });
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
  await c.db.$transaction(async tx => {
    const game = await tx.game.findUniqueOrThrow({ where: { id: gameId }, include: { scenes: true, orders: true } });
    const job = await tx.generationJob.findUniqueOrThrow({ where: { id: `job_${gameId}` } });
    if (game.status !== "GENERATION_FAILED" || game.deletedAt || game.configJson || game.readyAt || game.styleVersion !== LOCAL_PATCH_STYLE
      || game.scenes.length !== 9 || !game.scenes.every(scene => selfRepairEnabled(scene.sceneVersion))
      || job.status !== "DONE" || job.currentStep !== LOCAL_PATCH_QUALITY_FAILED
      || !game.orders.some(o => o.userId === game.ownerId && o.paymentStatus === "PAID" && o.paidAt && !o.refundedAt)
      || game.orders.some(o => o.paymentStatus === "REFUNDED" || o.refundedAt)) return;
    const claimed = await tx.generationJob.updateMany({ where: { id: job.id, status: "DONE", attempts: job.attempts, currentStep: LOCAL_PATCH_QUALITY_FAILED },
      data: { status: "QUEUED", currentStep: "local-patch", lastError: null, attempts: { increment: 1 } } });
    if (claimed.count !== 1) return;
    await transitionGame(c, gameId, "TARGETS_GENERATING", SYSTEM, { reason: "automatic-quality-recovery", preservedExistingTargets: true }, tx);
    await tx.game.update({ where: { id: gameId }, data: { lastError: null } });
  }, { timeout: 30_000 });
}

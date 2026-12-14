import { canManageGameCreation } from "@/domain/game/access";
import { NextResponse } from "next/server";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { nextIdentitySourceRevision } from "@/services/generation/identity-source-revision-queue";
import { tickGeneration } from "@/services/generation/queue";
import { runRetentionIfDue } from "@/services/retention.service";
import { retryFailedAdminAlerts } from "@/services/admin-alert.service";
import { resumeKingdomCeilingRefunds } from "@/services/generation/kingdom-ceiling-refund";
import { alertStalledGeneration } from "@/services/generation-health.service";
import { alertStuckPayPlusCharges } from "@/services/payment-stuck-charge.service";
import { sweepQualityBatches } from "@/services/generation/quality-batch";
import { recordCronHeartbeat } from "@/services/jobs-heartbeat.service";
import { env } from "@/lib/env";
import { purchaseTesters } from "@/lib/purchasing";
import { feedbackActivation, sweepFirstPlayFeedback } from "@/services/first-play-feedback.service";
import { currentUser, draftTokenFromCookie, isAdminEmail } from "@/lib/server/session";
import { safeEqual } from "@/lib/ids";
import { REVIEW_EXISTING_WORK_MODE } from '@/domain/generation/work-mode';
import { JOURNEY_WALL_COAT_SELECTOR } from '@/domain/generation/journey-wall-coat';
import { JOURNEY_PARIS_CHAIR_SELECTOR } from '@/domain/generation/journey-paris-chair';
import { JOURNEY_SUNBURST_HEAD_HIDE_ID, JOURNEY_WALL_REPLACEMENT_HIDE } from '@/domain/generation/journey-source-head';
import { KINGDOM_FALLBACK_PLACEMENT } from '../../../../../content/detectives/kingdom/fallback-placement-v1';

export const runtime = "nodejs";
/** The owner-only QA publication turn may revalidate 27 stored appearances. */
export const maxDuration = 600;

/**
 * Stop starting new hiding spots after this long.
 *
 * This is not the request budget: it is the last moment at which starting more
 * work is safe. A spot takes ~55s and its provider may retry, so the one that
 * starts last can still run for a couple of minutes — and a 240s cutoff against
 * a 300s ceiling produced exactly the "Task timed out after 300 seconds" that
 * killed slices mid-spot and left the lease held.
 */
// Stop launching spots after 30s. A spot is two image calls (painting, then
// pass two) and two judges; each pass is started only if it can finish before
// HARD_MS, and one that cannot is deferred with what came before it kept, so
// provider work stays within the available budget (see slot-patches PASS_*_MIN_MS).
// This is cooperative, not cancellation of arbitrary I/O; the watchdog records
// overruns and the runtime DB client separately bounds its queries.
const SLICE_MS = 30_000;
/** The request's hard limit for generation work: the host's 300s less room for I/O and the answer. */
const HARD_MS = 270_000;
const SUNBURST_PUBLICATION_MS = 540_000;
/** A cron request serves at most this many worlds, and starts another only with this much of its budget left. */
const CRON_MAX_TURNS = 4;
const CRON_NEXT_TURN_MIN_MS = 150_000;

/**
 * Move generation forward.
 *
 * Two callers, on purpose: the cron (so a game finishes even if the parent
 * closes the tab) and the /creating page (so it finishes *quickly* while they
 * are watching). Both are safe to run at once — every step is idempotent and a
 * finished hiding spot is skipped.
 */
export async function POST(req: Request) {
  const startedAt = Date.now();
  const hardDeadlineAt = startedAt + HARD_MS;
  const requestId = crypto.randomUUID();
  let phase = "qa-access";
  // Deliberately no game/child ids, URL, headers, credentials or raw DB error.
  const log = (event: string) => console.info("[jobs/tick]", { requestId, event, phase, elapsedMs: Date.now() - startedAt });
  const enter = (next: string) => { phase = next; log("phase"); };
  log("start");
  const deadlineWatchdog = (deadline: number) => setTimeout(() => console.error("[jobs/tick]", {
    requestId, event: "deadline-exceeded", phase, elapsedMs: Date.now() - startedAt,
  }), Math.max(0, deadline - Date.now()));
  let watchdog = deadlineWatchdog(hardDeadlineAt);
  // Observation only: never return success while uncancelled DB/provider writes
  // continue. Cancellation belongs to each operation, not Promise.race here.
  watchdog.unref?.();
  try {
    const denied = await qaAccessDenied(req, true);
    if (denied) return denied;
    const c = getContainer();
    const query = new URL(req.url).searchParams;
    const gameId = query.get("gameId"), requestedMode = query.get('mode'), restore = query.get('restore');
    const publication = query.get('publication');
    enter("authorization");
    if (!(await isAllowed(req, gameId))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    if (requestedMode !== null && (requestedMode !== 'review-existing' || !gameId || env().APP_ENV !== 'qa' || c.storage.id !== 'db'))
      return NextResponse.json({ error: 'unsupported-work-mode' }, { status: 400 });
    // Only the scheduled tick comes without a game (isAllowed: the cron's own credential). Its run is what lets a
    // screen tell a parent the window may close (jobs-heartbeat.service).
    if (!gameId) await recordCronHeartbeat(c.db);
    if (publication !== null) {
      if (publication !== 'sunburst-tail-v1' || requestedMode !== 'review-existing' || !gameId || restore !== null
        || query.getAll('publication').length !== 1)
        return NextResponse.json({ error: 'unsupported-publication' }, { status: 400 });
      const owner = await currentUser();
      if (!owner) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      const deadline = startedAt + SUNBURST_PUBLICATION_MS;
      clearTimeout(watchdog);
      watchdog = deadlineWatchdog(deadline);
      watchdog.unref?.();
      enter('sunburst-publication');
      const result = await tickGeneration(c, gameId, SLICE_MS, Math.max(0, deadline - Date.now()),
        { workMode: REVIEW_EXISTING_WORK_MODE, publicationOwnerId: owner.id });
      return NextResponse.json({ ...result, retention: null }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (restore !== null) {
      const hideId = query.get('hideId'), sourceKey = query.get('sourceKey');
      if (!['retained-window-v1','retained-window-alternate-v1','retained-kingdom-tail-v1','journey-source-head-v2','journey-source-head-sunburst-v1','journey-source-head-sunburst-tail-v1','journey-head-frame-v1',JOURNEY_WALL_COAT_SELECTOR,JOURNEY_PARIS_CHAIR_SELECTOR,KINGDOM_FALLBACK_PLACEMENT.version].includes(restore) || requestedMode !== 'review-existing' || !gameId || env().APP_ENV !== 'qa'
        || c.storage.id !== 'db' || !hideId || !/^[A-Za-z0-9._:-]{1,160}$/.test(hideId)
        || sourceKey !== null && !/^[A-Za-z0-9._:-]{1,240}$/.test(sourceKey))
        return NextResponse.json({ error: 'unsupported-free-restore' }, { status: 400 });
      if (restore === KINGDOM_FALLBACK_PLACEMENT.version) {
        if (req.method !== 'POST' || req.headers.get('origin') !== new URL(req.url).origin
          || query.getAll('restore').length !== 1 || sourceKey !== null || hideId !== KINGDOM_FALLBACK_PLACEMENT.hideId)
          return NextResponse.json({ error: 'unsupported-kingdom-placement' }, { status: 400 });
        enter('kingdom-alternate-placement');
        const { enrollKingdomFallbackRecovery } = await import('@/services/generation/kingdom-fallback-recovery');
        const enrolled = await enrollKingdomFallbackRecovery(c, gameId);
        return NextResponse.json({ enrolled, providerCalls: 0, approvalTransferred: false }, { headers: { 'Cache-Control': 'no-store' } });
      }
      if (restore === JOURNEY_WALL_COAT_SELECTOR || restore === JOURNEY_PARIS_CHAIR_SELECTOR) {
        const chair = restore === JOURNEY_PARIS_CHAIR_SELECTOR;
        const candidates = query.getAll('previousCandidateSha256');
        if (sourceKey !== null || hideId !== (chair ? JOURNEY_SUNBURST_HEAD_HIDE_ID : JOURNEY_WALL_REPLACEMENT_HIDE)
          || candidates.length !== 1 || !/^[a-f0-9]{64}$/.test(candidates[0]!))
          return NextResponse.json({ error: chair ? 'unsupported-retained-chair' : 'unsupported-retained-coat' }, { status: 400 });
        const owner = await currentUser();
        if (!owner) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
        enter(chair ? 'retained-journey-paris-chair' : 'retained-journey-wall-coat');
        const { restoreJourneyParisChair, restoreJourneyWallCoat } = await import('@/services/generation/journey-source-head-recovery');
        const restored = await (chair ? restoreJourneyParisChair : restoreJourneyWallCoat)(c, gameId, owner.id, candidates[0]!);
        return NextResponse.json({ restored, providerCalls: 0, approvalTransferred: false }, { headers: { 'Cache-Control': 'no-store' } });
      }
      if(restore==='journey-head-frame-v1'){
        if(sourceKey!==null)return NextResponse.json({error:'unsupported-head-source-key'},{status:400});
        enter('retained-journey-head-frame');
        const restored=await (await import('@/services/generation/journey-source-head-recovery')).restoreJourneyHeadProviderFrame(c,gameId,hideId);
        return NextResponse.json({restored,providerCalls:0,approvalTransferred:false},{headers:{'Cache-Control':'no-store'}});
      }
      if(restore==='journey-source-head-v2'){
        if(sourceKey!==null)return NextResponse.json({error:'unsupported-head-source-key'},{status:400});
        enter('finite-journey-head-enrollment');
        const enrolled=await (await import('@/services/generation/journey-source-head-recovery')).resumeJourneySourceHead(c,gameId,hideId);
        return NextResponse.json({enrolled,providerCalls:0,approvalTransferred:false},{headers:{'Cache-Control':'no-store'}});
      }
      if(restore==='journey-source-head-sunburst-v1'){
        if(sourceKey!==null||hideId!=='paris-detectives-hide-1')return NextResponse.json({error:'unsupported-head-source-key'},{status:400});
        enter('finite-journey-sunburst-head-enrollment');
        const enrolled=await (await import('@/services/generation/journey-source-head-recovery')).resumeJourneySunburstHead(c,gameId);
        return NextResponse.json({enrolled,providerCalls:0,approvalTransferred:false},{headers:{'Cache-Control':'no-store'}});
      }
      if(restore==='journey-source-head-sunburst-tail-v1'){
        if(sourceKey!==null)return NextResponse.json({error:'unsupported-head-source-key'},{status:400});
        enter('finite-journey-sunburst-tail-enrollment');
        const enrolled=await (await import('@/services/generation/journey-source-head-recovery')).resumeJourneySunburstTailHead(c,gameId,hideId);
        return NextResponse.json({enrolled,providerCalls:0,approvalTransferred:false},{headers:{'Cache-Control':'no-store'}});
      }
      enter('retained-window-free-restore');
      const recovery = await import('@/services/generation/retained-window-recovery');
      if(restore==='retained-kingdom-tail-v1'){
        if(sourceKey!==null)return NextResponse.json({error:'unsupported-kingdom-tail-source-key'},{status:400});
        const restored=await recovery.restoreRetainedKingdomTail(c,gameId,hideId);
        return NextResponse.json({restored,providerCalls:0,approvalTransferred:false},{headers:{'Cache-Control':'no-store'}});
      }
      if(restore==='retained-window-alternate-v1'){
        if(sourceKey!==null)return NextResponse.json({error:'unsupported-alternate-source-key'},{status:400});
        const restored=await recovery.restoreRetainedWindowNeighborAlternate(c,gameId,hideId);
        return NextResponse.json({restored,providerCalls:0,approvalTransferred:false},{headers:{'Cache-Control':'no-store'}});
      }
      const restored = sourceKey === null ? await recovery.restoreRetainedWindow(c, gameId, hideId)
        : await recovery.restoreRetainedWindow(c, gameId, hideId, undefined, undefined, sourceKey);
      return NextResponse.json({ restored, providerCalls: 0, approvalTransferred: false }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const workMode = requestedMode === 'review-existing' ? REVIEW_EXISTING_WORK_MODE : undefined;
    // A source repair needs one full provider window. Optional chores must not starve it every minute.
    const referenceRepair = !gameId ? await nextIdentitySourceRevision(c, null) : null;
    if (referenceRepair && hardDeadlineAt - Date.now() >= 230_000) {
      enter("reference-repair");
      const result = await tickGeneration(c, referenceRepair, SLICE_MS, hardDeadlineAt - Date.now());
      return NextResponse.json({ ...result, retention: null }, { headers: { "Cache-Control": "no-store" } });
    }
    // Give persisted notification intent a bounded turn before new painting.
    enter("notification-retry");
    if (!gameId) await retryFailedAdminAlerts(c, { deadlineAt: Math.min(hardDeadlineAt, Date.now() + 20_000) });
    // kingdom-ceiling-refund/v1: owed refunds and their parent notices finish even after a crash or a transient failure.
    if (!gameId) await resumeKingdomCeilingRefunds(c, { deadlineAt: Math.min(hardDeadlineAt, Date.now() + 20_000) }).catch(() => {
      console.error("[jobs/tick]", { requestId, event: "ceiling-refund-sweep-failed" });
    });
    if (!gameId) {
      const feedbackFrom = feedbackActivation(env(), c.email?.id);
      if (feedbackFrom) {
        enter("first-play-feedback");
        await sweepFirstPlayFeedback(c, {
          earliestPlay: feedbackFrom,
          deadlineAt: Math.min(hardDeadlineAt - SLICE_MS, Date.now() + 20_000),
          excludedEmails: [...purchaseTesters(), ...(c.adminEmails ?? [])],
        }).catch(() => console.error("[jobs/tick]", { requestId, event: "first-play-feedback-failed" }));
      }
      enter("generation-health");
      await alertStalledGeneration(c, { deadlineAt: Math.min(hardDeadlineAt, Date.now() + 15_000) });
      // payment-stuck/v1: a PayPlus order still unpaid here, for which PayPlus shows a charge, is told to the team.
      enter("payment-stuck-scan");
      await alertStuckPayPlusCharges(c, { deadlineAt: Math.min(hardDeadlineAt, Date.now() + 25_000) }).catch(() => {
        console.error("[jobs/tick]", { requestId, event: "payment-stuck-scan-failed" });
      });
      // Batch questions of games no longer generating: cancelled, settled, deleted at the provider.
      // Its window opens once its records are read, and closes in time for the generation slice.
      enter("quality-batch-sweep");
      await sweepQualityBatches(c, { deadlineAt: hardDeadlineAt - SLICE_MS }).catch(() => {
        console.error("[jobs/tick]", { requestId, event: "quality-batch-sweep-failed" });
      });
    }
    if (hardDeadlineAt - Date.now() < SLICE_MS) {
      log("deferred");
      return NextResponse.json({ pending: true, deferred: true }, { status: 202, headers: { "Cache-Control": "no-store", "Retry-After": "30" } });
    }
    enter("generation");
    const remainingMs = Math.max(0, hardDeadlineAt - Date.now());
    const result = workMode === undefined ? await tickGeneration(c, gameId, SLICE_MS, remainingMs)
      : await tickGeneration(c, gameId, SLICE_MS, remainingMs, { workMode });
    // generation-fair-turns/v1 (review P0-3): one cron request keeps serving other worlds while a full turn still fits.
    // A world that only waits returns in seconds, so it no longer spends the whole minute's turn. Each slice still keeps
    // its own claim, spend gates and hard deadline; the served worlds are not offered again in this request.
    if (!gameId && workMode === undefined && result?.gameId) {
      const served = [result.gameId];
      for (let turn = 1; turn < CRON_MAX_TURNS && hardDeadlineAt - Date.now() >= CRON_NEXT_TURN_MIN_MS; turn++) {
        enter("generation-turn-" + turn);
        const next = await tickGeneration(c, null, SLICE_MS, Math.max(0, hardDeadlineAt - Date.now()), { exclude: [...served] });
        if (!next?.gameId || served.includes(next.gameId)) break;
        served.push(next.gameId);
      }
    }
    // Retention rides only the cron, with room for its database operations.
    enter("retention");
    const retention = gameId || hardDeadlineAt - Date.now() < 30_000 ? null : await runRetentionIfDue(c).catch(() => {
      console.error("[jobs/tick]", { requestId, event: "retention-failed" });
      return null;
    });
    return NextResponse.json({ ...result, retention }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[jobs/tick]", { requestId, event: "failed", phase, elapsedMs: Date.now() - startedAt });
    throw error;
  } finally {
    clearTimeout(watchdog);
    log("end");
  }
}

/** Vercel Cron sends a GET with the CRON_SECRET bearer token. */
export async function GET(req: Request) {
  return POST(req);
}

async function isAllowed(req: Request, gameId: string | null): Promise<boolean> {
  const secret = env().CRON_SECRET;
  const header = req.headers.get("authorization");
  if (secret && header && safeEqual(`Bearer ${secret}`, header)) return true;
  if (!gameId) return false;
  // Otherwise this only advances a game the caller can already see. A database
  // that is missing or broken means "no", not a 500 on a public endpoint.
  try {
    const c = getContainer();
    const [game, user, draftToken] = await Promise.all([c.db.game.findUnique({ where: { id: gameId }, select: { ownerId: true, draftToken: true } }), currentUser(), draftTokenFromCookie()]);
    if (!game) return false;
    return canManageGameCreation(game, draftToken, user?.id ?? null, isAdminEmail(user?.email));
  } catch (err) {
    console.warn("[jobs/tick] cannot check access:", err instanceof Error ? err.message.split("\n")[0] : err);
    return false;
  }
}

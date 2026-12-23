import { canManageGameCreation } from "@/domain/game/access";
import { generationAdmissionTimeout, selectWithPoolRetry } from "@/infra/db/generation-admission";
import { NextResponse } from "next/server";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { scheduledGenerationGames, tickGeneration } from "@/services/generation/queue";
import { dispatchGenerationWorkers, jobCronAuthorized } from "@/services/generation/worker-dispatch";
import { runWithWorldProviderScope } from "@/infra/generation/world-provider-scope";
import { recordCronHeartbeat } from "@/services/jobs-heartbeat.service";
import { env } from "@/lib/env";
import { currentUser, draftTokenFromCookie, isAdminEmail } from "@/lib/server/session";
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
/**
 * The scheduler dispatches one invocation per eligible world. An authorized
 * named turn (while a parent watches or for an explicit QA action) keeps its
 * existing endpoint and uses the same per-world engine lease as a worker.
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
    const query = new URL(req.url).searchParams;
    const gameId = query.get("gameId"), requestedMode = query.get('mode'), restore = query.get('restore');
    const publication = query.get('publication');
    enter("authorization");
    if (!(await isAllowed(req, gameId))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const settings = env();
    if (settings.APP_ENV === "qa" && settings.QA_IMAGE26_TRIAL) {
      // Only the scoped process can acquire a turn in a trial. A browser
      // nudge is also a web tick. It must not claim before the worker.
      const headers = { "Cache-Control": "no-store" };
      if (query.size !== (gameId ? 1 : 0)) return NextResponse.json({ error: "unsupported-trial-query" }, { status: 400, headers });
      const skipped = "independent-qa-worker";
      return NextResponse.json(gameId ? { deferred: true, skipped } : { eligible: 0, accepted: 0, failed: 0, skipped }, { headers });
    }
    const c = getContainer();
    if (requestedMode !== null && (requestedMode !== 'review-existing' || !gameId || env().APP_ENV !== 'qa' || c.storage.id !== 'db'))
      return NextResponse.json({ error: 'unsupported-work-mode' }, { status: 400 });
    const production = settings.APP_ENV === "production" && process.env.VERCEL === "1";
    if (!gameId) {
      if (query.size) return NextResponse.json({ error: "unsupported-cron-query" }, { status: 400 });
      enter("dispatch");
      const games = await selectWithPoolRetry(() => scheduledGenerationGames(c), hardDeadlineAt);
      const dispatch = await dispatchGenerationWorkers(c, req, games);
      if (dispatch.accepted > 0 || dispatch.eligible === 0 || production && !dispatch.failed) {
        await recordCronHeartbeat(c.db, Date.now(), settings.APP_ENV === "qa" ? {
          commit: settings.APP_COMMIT, simulation: settings.QA_WIZARD_MOCK === "on" && settings.GENERATION_PROVIDER === "mock"
            && settings.PAYMENT_PROVIDER === "mock" && settings.EMAIL_PROVIDER === "console",
          eligible: dispatch.eligible, accepted: dispatch.accepted, failed: dispatch.failed,
        } : undefined);
      }
      return NextResponse.json(dispatch, { status: dispatch.failed ? 503 : 200, headers: { "Cache-Control": "no-store" } });
    }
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
      const result = await runWithWorldProviderScope(gameId, () => tickGeneration(c, gameId, SLICE_MS, Math.max(0, deadline - Date.now()),
        { workMode: REVIEW_EXISTING_WORK_MODE, publicationOwnerId: owner.id }));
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
    if (hardDeadlineAt - Date.now() < SLICE_MS) {
      log("deferred");
      return NextResponse.json({ pending: true, deferred: true }, { status: 202, headers: { "Cache-Control": "no-store", "Retry-After": "30" } });
    }
    // An owner/cookie-authorized nudge and a named cron request must enter the
    // same paid queue and global worker cap as ordinary and recovery cron.
    // Their authorization above is independent of the worker's own token.
    if (production) {
      enter("dispatch");
      const dispatch = await dispatchGenerationWorkers(c, req, [gameId]);
      if (dispatch.failed) return NextResponse.json({ pending: true, deferred: true }, { status: 503,
        headers: { "Cache-Control": "no-store", "Retry-After": "30" } });
      return NextResponse.json({ pending: !!(dispatch.accepted || dispatch.waiting), accepted: dispatch.accepted === 1,
        ...(dispatch.waiting ? { queued: true } : {}) }, { status: 202,
        headers: { "Cache-Control": "no-store", ...(dispatch.waiting ? { "Retry-After": "30" } : {}) } });
    }
    enter("generation");
    const remainingMs = Math.max(0, hardDeadlineAt - Date.now());
    const result = await runWithWorldProviderScope(gameId, () => workMode === undefined
      ? tickGeneration(c, gameId, SLICE_MS, remainingMs)
      : tickGeneration(c, gameId, SLICE_MS, remainingMs, { workMode }));
    return NextResponse.json({ ...result, retention: null }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (phase === "generation" && generationAdmissionTimeout(error)) {
      // A prior phase of this turn may already have committed. Only the
      // ordinary next lease may resume it, with the original purchase keys.
      console.warn("[jobs/tick] waiting for database admission", { requestId });
      return NextResponse.json({ pending: true, deferred: true }, { status: 202,
        headers: { "Cache-Control": "no-store", "Retry-After": "30" } });
    }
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
  if (jobCronAuthorized(req)) return true;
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

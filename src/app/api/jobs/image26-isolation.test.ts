import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as tickGet, POST as tick } from './tick/route';
import { GET as maintenanceGet, POST as maintenance } from './maintenance/route';
import { POST as worker } from './worker/route';

const f = vi.hoisted(() => ({
  cron: '', trial: '' as string | undefined, app: 'qa',
  denied: vi.fn(), user: vi.fn(), game: vi.fn(), container: vi.fn(), after: vi.fn(), network: vi.fn(),
  scheduled: vi.fn(), heartbeat: vi.fn(), turn: vi.fn(), recovery: vi.fn(), sweep: vi.fn(),
  deployment: vi.fn(), watch: vi.fn(),
}));
vi.mock('next/server', async original => ({ ...await original<typeof import('next/server')>(), after: f.after }));
vi.mock('@/lib/env', () => ({ env: () => ({ APP_ENV: f.app, QA_IMAGE26_TRIAL: f.trial, CRON_SECRET: f.cron }) }));
vi.mock('@/lib/server/qa-access', () => ({ qaAccessDenied: f.denied }));
vi.mock('@/lib/server/session', () => ({ currentUser: f.user, draftTokenFromCookie: async () => null, isAdminEmail: () => false }));
vi.mock('@/services/container', () => ({ getContainer: f.container }));
vi.mock('@/services/jobs-heartbeat.service', () => ({ recordCronHeartbeat: f.heartbeat }));
vi.mock('@/services/generation/queue', () => ({ tickGeneration: f.turn, runScheduledGeneration: f.turn,
  scheduledGenerationGames: f.scheduled, scheduledRecoveryGames: f.recovery }));
vi.mock('@/services/admin-alert.service', () => ({ retryFailedAdminAlerts: f.sweep }));
vi.mock('@/services/first-play-feedback.service', () => ({ feedbackActivation: () => false, parentMailActivation: () => null, sweepFirstPlayFeedback: f.sweep }));
vi.mock('@/services/generation-health.service', () => ({ alertStalledGeneration: f.sweep }));
vi.mock('@/services/generation/qa-worker-gate', () => ({ qaWorkerDeployment: f.deployment }));
vi.mock('@/services/generation/qa-generation-watch', () => ({ watchQaTrial: f.watch }));
vi.mock('@/services/generation/capacity-alert', () => ({ alertGenerationCapacity: f.sweep }));
vi.mock('@/services/generation/kingdom-ceiling-refund', () => ({ resumeKingdomCeilingRefunds: f.sweep }));
vi.mock('@/services/generation/quality-batch', () => ({ sweepQualityBatches: f.sweep }));
vi.mock('@/services/local-patch-notifications', () => ({ deliverLocalPatchNotifications: f.sweep }));
vi.mock('@/services/payment-stuck-charge.service', () => ({ alertStuckPayPlusCharges: f.sweep }));
vi.mock('@/services/retention.service', () => ({ runRetentionIfDue: f.sweep }));
vi.mock('@/services/generation/production-holds', () => ({
  collectProductionHeldReviews: async () => 0,
  watchProductionHolds: async (...args: unknown[]) => { await f.sweep(...args); return { watched: 0, opened: 0, cleared: 0, failed: 0 }; } }));

const gameId = 'synthetic-web-game';
function request(route: string, method = 'POST', token = true, body?: unknown) {
  return new Request('https://qa.example.invalid/api/jobs/' + route, {
    method, headers: token ? { authorization: 'Bearer ' + f.cron } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  f.app = 'qa';
  f.cron = randomUUID();
  f.trial = 'synthetictrialweb26';
  f.deployment.mockReturnValue({ mode: 'authorized-qa' });
  f.watch.mockResolvedValue({ sent: 0, failed: 0 });
  f.denied.mockResolvedValue(null);
  f.user.mockResolvedValue(null);
  f.game.mockResolvedValue({ ownerId: 'synthetic-owner', draftToken: null });
  f.container.mockReturnValue({ db: { game: { findUnique: f.game } }, storage: { id: 'db' } });
  f.scheduled.mockResolvedValue([]);
  f.recovery.mockResolvedValue({ games: [], discoveryFailed: 0 });
  f.turn.mockResolvedValue({ pending: true });
  vi.stubGlobal('fetch', f.network.mockRejectedValue(Error('Offline fixtures only')));
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function noWebWork() {
  for (const effect of [f.network, f.scheduled, f.heartbeat, f.turn, f.recovery, f.sweep, f.after])
    expect(effect).not.toHaveBeenCalled();
}

describe('the independent QA trial worker owns generation, recovery and outbox dispatch', () => {
  it('runs only the scoped watch from the independent maintenance clock, with no heartbeat or generation work', async () => {
    for (const response of [
      await tickGet(request('tick', 'GET')), await tick(request('tick')),
      await maintenanceGet(request('maintenance', 'GET')), await maintenance(request('maintenance')),
    ]) {
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const info = await response.json();
      expect(info.skipped).toBe('independent-qa-worker');
      expect(JSON.stringify(info)).not.toContain(f.trial!);
    }
    expect(f.container).toHaveBeenCalledTimes(2);
    expect(f.watch).toHaveBeenCalledTimes(2);
    expect(f.deployment).toHaveBeenCalledWith('authorized-qa', true);
    expect(f.watch.mock.calls[0]![1].deadlineAt - Date.now()).toBeLessThanOrEqual(45_000);
    noWebWork();
  });
  it('reports an unavailable watch, without exposing details, fallback dispatch or a global sweep', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    f.deployment.mockReturnValueOnce(null);
    expect((await maintenanceGet(request('maintenance', 'GET'))).status).toBe(503);
    expect(f.container).not.toHaveBeenCalled();
    f.watch.mockRejectedValueOnce(Error('sensitive failure'));
    const response = await maintenance(request('maintenance'));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, failed: 1, skipped: 'independent-qa-worker' });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('sensitive failure');
    noWebWork();
  });
  it('never acknowledges a stale direct worker request as accepted, including recovery', async () => {
    for (const payload of [{ gameId }, { gameId, recovery: true }]) {
      const response = await worker(request('worker', 'POST', true, payload));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ accepted: false, skipped: 'independent-qa-worker' });
    }
    expect(f.container).not.toHaveBeenCalled();
    noWebWork();
  });
  it('retains QA access, cron authorization and input checks before the idle response', async () => {
    for (const [handler, route] of [[tick, 'tick'], [worker, 'worker'], [maintenance, 'maintenance']] as const) {
      f.denied.mockResolvedValueOnce(new Response(null, { status: 401 }));
      expect((await handler(request(route))).status).toBe(401);
      expect((await handler(request(route, 'POST', false))).status).toBe(403);
      expect((await handler(request(route + '?unexpected=1'))).status).toBe(400);
    }
    expect((await worker(request('worker', 'POST', true, { recovery: true }))).status).toBe(400);
    expect(f.container).not.toHaveBeenCalled();
    expect(f.watch).not.toHaveBeenCalled();
    noWebWork();
  });
  it('permits an owner status nudge without running a turn or revealing scoped identifiers', async () => {
    const named = 'tick?gameId=' + gameId;
    expect((await tick(request(named, 'POST', false))).status).toBe(403);
    f.user.mockResolvedValue({ id: 'synthetic-owner' });
    const response = await tick(request(named, 'POST', false));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deferred: true, skipped: 'independent-qa-worker' });
    expect((await tick(request(named + '&mode=review-existing'))).status).toBe(400);
    expect((await tick(request(named + '&restore=retained-window-v1'))).status).toBe(400);
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(gameId);
    noWebWork();
  });
  it.each(['qa', 'production'])('keeps the existing %s scheduler when no trial is configured', async app => {
    f.trial = undefined;
    f.app = app;
    expect((await tickGet(request('tick', 'GET'))).status).toBe(200);
    expect(f.scheduled).toHaveBeenCalledOnce();
    expect(f.heartbeat).toHaveBeenCalledOnce();
    expect((await tick(request('tick?gameId=' + gameId))).status).toBe(200);
    expect(f.turn).toHaveBeenCalledOnce();
    expect((await maintenanceGet(request('maintenance', 'GET'))).status).toBe(200);
    expect(f.recovery).toHaveBeenCalledOnce();
    expect(f.sweep).toHaveBeenCalled();
    expect((await worker(request('worker', 'POST', true, { gameId }))).status).toBe(202);
    expect(f.after).toHaveBeenCalledOnce();
    expect(f.network).not.toHaveBeenCalled();
  });
});

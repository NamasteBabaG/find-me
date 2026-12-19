import { c, db, draft, prepare, state } from './image26-fixture';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QA_WIZARD_MOCK_SCHEMA, QA_WIZARD_MOCK_STYLE } from '@/domain/generation/qa-wizard-mock';
import { composeGame, composeScene } from '@/domain/game/compose';
import { GameConfigSchema } from '@/domain/game/config';
import { MockAvatarProvider, NoopFaceDetector } from '@/infra/generation/mock';
import { NoPatchJudge } from '@/infra/generation/judge';
import { sceneBySlug } from '../../scene-catalog.service';
import { boardsOfWorlds } from '../../world-catalog.service';
import { enqueueLocalPatchNotifications } from '../../local-patch-notifications';
import { bill, seedApprovedGame } from './local-patch-fixtures';
import { boardWizardBudgetOf, boardWizardWorldId } from '../board-conditioned-wizard';
import * as assembler from '../local-patch-player';
import * as settings from '@/lib/env';
import { backgroundWorkForGames, CRON_HEARTBEAT_ID, recordCronHeartbeat } from '../../jobs-heartbeat.service';
import { qaWorkerCommand } from '../qa-worker-gate';
import { acquireQaWorkerLease, QA_WORKER_LEASE_ID, qaWorkerAvailability, qaWorkerRuntimeStatus } from '../qa-worker-lease';
import { qaWorkerJobs, qaWorkerPreflight } from '../qa-generation-worker';
import { runQaWorkerLoop, superviseQaWorker, type QaWorkerJobs } from '../qa-worker-loop';

const scope = { mode: 'authorized-qa', commit: 'e'.repeat(40) } as const;
const stop = () => new AbortController();
const empty = () => ({ generation: [] as string[], recovery: [] as string[], notices: [] as string[], failures: 0 });
const ownership = () => ({ renew: vi.fn(async () => true), release: vi.fn(async () => {}) });
function timer(controller: AbortController, until: number) {
  let now = 0;
  return { now: () => now, async pause(ms: number) {
    now += ms;
    await new Promise<void>(resolve => setImmediate(resolve));
    if (now >= until) controller.abort();
  } };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function ageLeaseBy(ms: number) {
  const where = { id: QA_WORKER_LEASE_ID };
  const row = await db.auditLog.findUniqueOrThrow({ where });
  const prior = JSON.parse(row.metaJson!);
  await db.auditLog.update({ where, data: { metaJson: JSON.stringify({ ...prior,
    at: prior.at - ms, expiresAt: prior.expiresAt - ms,
    discoveredAt: prior.discoveredAt === null ? null : prior.discoveredAt - ms }) } });
}

describe('QA process admission', () => {
  function configured(simulation = false) {
    const token = randomUUID();
    const config = { ...settings.env(), APP_URL: 'https://qa.findmeworlds.com', APP_COMMIT: scope.commit,
      DATABASE_URL: 'postgresql://db.example.invalid/db?schema=' + (simulation ? QA_WIZARD_MOCK_SCHEMA : 'qa'),
      STORAGE_PROVIDER: 'db', CRON_SECRET: token, QA_TESTER_EMAILS: 'tester@example.invalid',
      LOCAL_PATCH_VISUAL_REVIEW: 'dual-high-v3', LOCAL_PATCH_LEAN: 'lean-v1', SEARCH_LEVEL_CHOICE: 'on',
      DETECTIVES_WINDOW_RELEASE: 'v1',
      GENERATION_DAILY_CENTS: 1800, OPENAI_API_KEY: randomUUID(), RESEND_API_KEY: randomUUID(),
      ANTHROPIC_API_KEY: randomUUID(), EMAIL_FROM: 'worker@example.invalid',
      EMAIL_PROVIDER: simulation ? 'console' : 'resend', ...(simulation ? { GENERATION_PROVIDER: 'mock',
        QA_WIZARD_MOCK: 'on', QA_IMAGE26_TRIAL: undefined, QA_IMAGE26_SYNTHETIC_SHA256: undefined } : {}),
    } as ReturnType<typeof settings.env>;
    vi.spyOn(settings, 'env').mockReturnValue(config);
    for (const [key, value] of Object.entries({ NODE_ENV: 'production', APP_ENV: 'qa', QA_ACCESS_PASSWORD: randomUUID(),
      SESSION_SECRET: randomUUID(), CRON_SECRET: token, FINDME_QA_WORKER_TOKEN: token,
      FINDME_QA_WORKER: simulation ? 'simulation' : scope.mode, DATABASE_URL: config.DATABASE_URL })) vi.stubEnv(key, value);
    return config;
  }
  it('requires explicit command, deployment gates and a separately supplied scheduler credential', async () => {
    const config = configured();
    expect(await qaWorkerCommand([])).toBeNull();
    expect(await qaWorkerCommand(['--run', '--preflight'])).toBeNull();
    expect(await qaWorkerCommand(['--preflight'])).toEqual({ ...scope, action: 'preflight' });
    vi.stubEnv('FINDME_QA_WORKER_TOKEN', randomUUID());
    expect(await qaWorkerCommand(['--run'])).toBeNull();
    vi.stubEnv('FINDME_QA_WORKER_TOKEN', config.CRON_SECRET);
    vi.stubEnv('APP_ENV', 'production');
    expect(await qaWorkerCommand(['--run'])).toBeNull();
  });
  it('requires isolated simulation storage and refuses mixed provider modes', async () => {
    const config = configured(true);
    expect(await qaWorkerCommand(['--run'])).toMatchObject({ mode: 'simulation', action: 'run' });
    config.DATABASE_URL = 'postgresql://db.example.invalid/db?schema=qa';
    expect(await qaWorkerCommand(['--run'])).toBeNull();
  });
  it('permits a read-only preflight with the spend switch off while strictly rejecting a run', async () => {
    const config = configured();
    config.GENERATION_ENABLED = 'off';
    const command = await qaWorkerCommand(['--preflight']);
    expect(command).toEqual({ ...scope, action: 'preflight' });
    expect(await qaWorkerPreflight(c, command!)).toMatchObject({ generationEnabled: false, seats: 0 });
    expect(await qaWorkerCommand(['--run'])).toBeNull();
  });
  it('takes over after a killed process without a browser, keeping standby and readiness distinct', async () => {
    const config = configured();
    const local = { db, databaseUrl: 'file:synthetic' };
    const status = () => qaWorkerRuntimeStatus(local, scope);
    const controller = stop(), report = vi.fn();
    const abandoned = await acquireQaWorkerLease(local, scope);
    try {
      expect(await status()).toEqual({ scheduler: 'occupied', workerReady: false });
      await abandoned!.renew({ ok: true, active: [] });
      expect(await status()).toEqual({ scheduler: 'occupied', workerReady: true });
      config.GENERATION_ENABLED = 'off';
      expect((await status()).workerReady).toBe(false);
      config.GENERATION_ENABLED = 'on';
      for (const mismatch of [{ ...scope, commit: 'a'.repeat(40) }, { ...scope, mode: 'simulation' as const }])
        expect((await qaWorkerRuntimeStatus(local, mismatch)).workerReady).toBe(false);
      const originalSigner = config.SESSION_SECRET;
      config.SESSION_SECRET = randomUUID();
      expect((await status()).workerReady).toBe(false);
      config.SESSION_SECRET = originalSigner;
      expect((await status()).workerReady).toBe(true);
      const oldTrial = config.QA_IMAGE26_TRIAL;
      config.QA_IMAGE26_TRIAL = oldTrial + 'x';
      expect((await status()).workerReady).toBe(false);
      config.QA_IMAGE26_TRIAL = oldTrial;
      // A hard stop leaves the database row untouched. Age the database
      // timestamps across successive retry boundaries instead of sleeping.
      await ageLeaseBy(65_000);
      expect(await status()).toEqual({ scheduler: 'occupied', workerReady: false });
      const waits: number[] = [];
      let turns = 0;
      const result = await superviseQaWorker(async () => {
        if (!await qaWorkerCommand(['--run'])) return 'refused';
        await qaWorkerPreflight(c, scope);
        const lease = await acquireQaWorkerLease(local, scope);
        if (!lease) return 'standby';
        turns++;
        await abandoned!.release();
        const jobs = qaWorkerJobs(c, scope, lease.current, lease.admitted);
        return runQaWorkerLoop(jobs, lease, controller.signal, report, {
          now: () => 0, async pause() {
            expect(await lease.current()).toBe(true);
            expect((await status()).workerReady).toBe(true);
            controller.abort();
          },
        });
      }, controller.signal, report, { now: () => 0, async pause(ms) {
        waits.push(ms);
        if (waits.length > 3) throw Error('worker did not acquire expired lease');
        expect(turns).toBe(0);
        await ageLeaseBy(ms);
      } });
      expect(result).toBe('stopped');
      expect(waits).toEqual([10_000, 20_000, 40_000]);
      expect(turns).toBe(1);
      expect(await status()).toEqual({ scheduler: 'available', workerReady: false });
      expect(await db.auditLog.findUnique({ where: { id: CRON_HEARTBEAT_ID } })).toBeNull();
    } finally {
      await db.auditLog.deleteMany({ where: { id: QA_WORKER_LEASE_ID } });
    }
  });
  it('reports only a real admitted game with healthy discovery and the matching web deployment', async () => {
    const f = await prepare();
    await f.reserve();
    const config = configured();
    const id = f.gameId, requested = [id, 'unrelated-order'];
    const where = { id: QA_WORKER_LEASE_ID };
    const covered = (now?: number) => backgroundWorkForGames(db, requested, now);
    expect(await qaWorkerCommand(['--preflight'])).toBeTruthy();
    expect(await covered()).toEqual(new Set());
    const lease = (await acquireQaWorkerLease({ db, databaseUrl: 'file:synthetic' }, scope))!;
    try {
      expect(await covered()).toEqual(new Set());
      await lease.renew({ ok: true, active: [id] });
      expect(await covered()).toEqual(new Set());
      const jobs = qaWorkerJobs(c, scope, lease.current, lease.admitted);
      // The synthetic job already owns a fresh product lease. This exercises
      // admission and the scheduler recheck without launching a provider.
      await jobs.run(id, false);
      await lease.renew();
      vi.stubEnv('FINDME_QA_WORKER_TOKEN', undefined);
      vi.stubEnv('FINDME_QA_WORKER', undefined);
      expect(await covered()).toEqual(new Set([id]));
      expect(await db.auditLog.findUnique({ where: { id: CRON_HEARTBEAT_ID } })).toBeNull();
      const row = await db.auditLog.findUniqueOrThrow({ where });
      expect(row.metaJson).not.toContain(id);
      const meta = JSON.parse(row.metaJson!);
      expect(await covered(meta.expiresAt)).toEqual(new Set());
      expect(await covered(meta.at - 1)).toEqual(new Set());
      for (const changed of [{ APP_COMMIT: 'f'.repeat(40) }, { QA_IMAGE26_TRIAL: state.trial + 'x' },
        { QA_IMAGE26_SYNTHETIC_SHA256: 'f'.repeat(64) }, { GENERATION_ENABLED: 'off' }, { QA_WIZARD_MOCK: 'on' },
        { APP_ENV: 'production' }, { ANTHROPIC_API_KEY: '' }, { STORAGE_PROVIDER: 'local' }]) {
        const prior = { ...config };
        Object.assign(config, changed);
        expect(await covered()).toEqual(new Set());
        Object.assign(config, prior);
      }
      state.testers.length = 0;
      expect(await covered()).toEqual(new Set());
      state.testers.push(f.email);
      expect(await covered()).toEqual(new Set([id]));
      const photo = { id: f.claim.photoAssetId };
      await db.asset.update({ where: photo, data: { deletedAt: new Date() } });
      expect(await covered()).toEqual(new Set());
      await db.asset.update({ where: photo, data: { deletedAt: null } });
      await lease.renew({ ok: false, active: [] });
      expect(await covered()).toEqual(new Set());
      await lease.renew({ ok: true, active: [id] });
      expect(await covered()).toEqual(new Set());
      await jobs.run(id, false);
      await lease.renew();
      expect(await covered()).toEqual(new Set([id]));
      await db.order.update({ where: { id }, data: { refundedAt: new Date() } });
      expect(await covered()).toEqual(new Set());
    } finally {
      await lease.release();
      await db.auditLog.delete({ where });
    }
  });
  it('retains real cron support, refuses paused or stale QA and keeps the production heartbeat rule', async () => {
    const config = configured();
    const now = Date.now();
    const ids = ['test-game', 'test-sibling'];
    try {
      await recordCronHeartbeat(db, now, { commit: scope.commit, simulation: false, eligible: 2, accepted: 2, failed: 0 });
      // This same commit might have run a global scheduler just before
      // enabling the pilot. Only the scoped lease may speak for trial orders.
      expect(await backgroundWorkForGames(db, ids, now)).toEqual(new Set());
      config.QA_IMAGE26_TRIAL = undefined;
      config.QA_IMAGE26_SYNTHETIC_SHA256 = undefined;
      expect(await backgroundWorkForGames(db, ids, now)).toEqual(new Set(ids));
      config.GENERATION_ENABLED = 'off';
      expect(await backgroundWorkForGames(db, ids, now)).toEqual(new Set());
      config.GENERATION_ENABLED = 'on';
      config.APP_COMMIT = 'b'.repeat(40);
      expect(await backgroundWorkForGames(db, ids, now)).toEqual(new Set());
      config.APP_ENV = 'production';
      await recordCronHeartbeat(db, now);
      expect(await backgroundWorkForGames(db, ids, now + 1000)).toEqual(new Set(ids));
      expect(await backgroundWorkForGames(db, ids, now + 180_000)).toEqual(new Set());
    } finally { await db.auditLog.deleteMany({ where: { id: CRON_HEARTBEAT_ID } }); }
  });
  it.each([{ QA_IMAGE26_TRIAL: undefined }, { QA_IMAGE26_SYNTHETIC_SHA256: 'bad' }, { GENERATION_DAILY_CENTS: 0 },
    { APP_ENV: 'production' }, { APP_COMMIT: '' }, { GENERATION_ENABLED: 'off' }, { PAYMENT_PROVIDER: 'payplus' },
    { GENERATION_MODEL: 'gpt-image-2' }, { GENERATION_DAILY_CENTS: 1801 }, { LOCAL_PATCH_LEAN: 'off' },
    { ANTHROPIC_API_KEY: '' }, { EMAIL_FROM: 'noreply@example.com' },
    { EMAIL_PROVIDER: 'console' }, { QA_DELIVER_WITH_PROBLEMS: 'true' }, { QA_AUTO_APPROVE: 'true' }])(
    'blocks invalid provider pilot configuration %#', async override => {
      Object.assign(configured(), override);
      expect(await qaWorkerCommand(['--run'])).toBeNull();
    });
});

describe('bounded supervisor', () => {
  it('backs off occupied, lost and unavailable sessions, never retries refusal or exposes raw errors', async () => {
    const controller = stop(), report = vi.fn(), pauses: number[] = [];
    const attempt = vi.fn<() => Promise<'standby' | 'lease-lost' | 'refused'>>()
      .mockResolvedValueOnce('standby').mockRejectedValueOnce(Error('sensitive diagnostic'))
      .mockResolvedValueOnce('lease-lost').mockResolvedValueOnce('standby').mockResolvedValueOnce('standby')
      .mockResolvedValue('refused');
    const result = await superviseQaWorker(attempt, controller.signal, report,
      { now: () => 0, async pause(ms) { pauses.push(ms); } });
    expect(result).toBe('refused');
    expect(attempt).toHaveBeenCalledTimes(6);
    expect(pauses).toEqual([10_000, 20_000, 40_000, 60_000, 60_000]);
    expect(report).toHaveBeenCalledWith('unavailable', 20);
    expect(JSON.stringify(report.mock.calls)).not.toContain('sensitive');
  });
  it('accepts shutdown during standby without another claim', async () => {
    const controller = stop();
    const attempt = vi.fn(async () => 'standby' as const);
    expect(await superviseQaWorker(attempt, controller.signal, vi.fn(),
      { now: () => 0, async pause() { controller.abort(); } })).toBe('stopped');
    expect(attempt).toHaveBeenCalledOnce();
  });
  it('backs off failed discovery, keeps renewing and never retries the same turn inside a scan', async () => {
    const controller = stop(), clock = timer(controller, 200_000), calls: number[] = [];
    const owner = ownership();
    const jobs = { async discover() {
      calls.push(clock.now());
      if (calls.length <= 2) throw Error();
      return { ...empty(), generation: ['same', 'same'] };
    }, run: vi.fn(async () => { throw Error(); }), deliver: vi.fn() };
    const report = vi.fn();
    await runQaWorkerLoop(jobs, owner, controller.signal, report, clock);
    expect(calls).toEqual([0, 60_000, 180_000]);
    expect(jobs.run).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith('turn-failed');
    expect(owner.renew).toHaveBeenCalledWith({ ok: true, active: ['same', 'same'] });
    expect(owner.renew).toHaveBeenLastCalledWith({ ok: false, active: [] });
    expect(owner.renew.mock.calls.length).toBeGreaterThan(calls.length);
    expect(owner.release).toHaveBeenCalledOnce();
  });
  it('keeps a slow turn exclusive, lets siblings advance and drains before releasing ownership', async () => {
    const controller = stop(), clock = timer(controller, 80_000), owner = ownership();
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    const jobs: QaWorkerJobs = { async discover() {
      return { generation: ['slow', 'mail', 'slow'], recovery: ['slow', 'held'], notices: ['mail', 'mail'], failures: 0 };
    }, run: vi.fn(async id => { if (id === 'slow') await wait; }), deliver: vi.fn() };
    const draining = new Promise<void>(resolve => controller.signal.addEventListener('abort', () => resolve()));
    const task = runQaWorkerLoop(jobs, owner, controller.signal, vi.fn(), clock);
    await draining;
    expect(owner.release).not.toHaveBeenCalled();
    finish();
    expect(await task).toBe('stopped');
    expect(vi.mocked(jobs.run).mock.calls).toEqual([['held', true], ['slow', false], ['held', true]]);
    expect(jobs.deliver).toHaveBeenCalledTimes(2);
    expect(owner.release).toHaveBeenCalledOnce();
  });
  it('renews without readiness for a long drain and admits no new turns during shutdown', async () => {
    const controller = stop(), owner = ownership();
    let finish!: () => void, drainingMs = 0;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    const jobs: QaWorkerJobs = { discover: vi.fn(async () => ({ ...empty(), generation: ['one'] })),
      run: vi.fn(async () => { controller.abort(); await wait; }), deliver: vi.fn() };
    const result = await runQaWorkerLoop(jobs, owner, controller.signal, vi.fn(), {
      now: () => 0, async pause(ms, signal) {
        if (signal !== controller.signal) {
          expect(controller.signal.aborted).toBe(true);
          expect(owner.renew).toHaveBeenLastCalledWith({ ok: false, active: [] });
          expect(owner.release).not.toHaveBeenCalled();
          drainingMs += ms;
          if (drainingMs >= 140_000) finish();
        }
        await new Promise<void>(resolve => setImmediate(resolve));
      },
    });
    expect(result).toBe('stopped');
    expect(drainingMs).toBe(140_000);
    expect(jobs.discover).toHaveBeenCalledOnce();
    expect(jobs.run).toHaveBeenCalledOnce();
    expect(owner.release).toHaveBeenCalledOnce();
  });
  it('drops a stale snapshot when the lease is lost during discovery', async () => {
    const controller = stop(), owner = ownership();
    owner.renew.mockResolvedValueOnce(true).mockResolvedValue(false);
    const jobs = { discover: async () => ({ ...empty(), generation: ['a'], notices: ['b'] }), run: vi.fn(), deliver: vi.fn() };
    expect(await runQaWorkerLoop(jobs, owner, controller.signal, vi.fn(), timer(controller, 20_000))).toBe('lease-lost');
    expect(jobs.run).not.toHaveBeenCalled();
    expect(jobs.deliver).not.toHaveBeenCalled();
  });
});

describe('real queue, isolated SQLite and synthetic checkouts', () => {
  const local = { db, databaseUrl: 'file:synthetic' };
  const row = { id: QA_WORKER_LEASE_ID };
  it('prevents dual ownership and fences stale release after expiry', async () => {
    expect(await qaWorkerAvailability(local)).toBe('available');
    expect(await db.auditLog.findUnique({ where: row })).toBeNull();
    const first = await acquireQaWorkerLease(local, scope);
    expect(await qaWorkerAvailability(local)).toBe('occupied');
    expect(await first?.current()).toBe(true);
    expect(await acquireQaWorkerLease(local, scope)).toBeNull();
    await ageLeaseBy(125_000);
    const next = await acquireQaWorkerLease(local, scope);
    expect(await first?.current()).toBe(false);
    await first?.release();
    expect(await next?.renew()).toBe(true);
    await next?.release();
  });
  it('yields to a live generation tick while an independent maintenance event allows work', async () => {
    await db.auditLog.create({ data: { actorType: 'SYSTEM', id: 'maintenance', entityId: 'maintenance',
      action: 'jobs:maintenance', entityType: 'System', metaJson: JSON.stringify({ at: Date.now() }) } });
    const first = await acquireQaWorkerLease(local, scope);
    expect(await first?.current()).toBe(true);
    await recordCronHeartbeat(db);
    expect(await qaWorkerAvailability(local)).toBe('tick-blocked');
    expect(await first?.current()).toBe(false);
    expect(await first?.renew()).toBe(false);
    expect(await acquireQaWorkerLease(local, scope)).toBeNull();
    await db.auditLog.delete({ where: { id: CRON_HEARTBEAT_ID } });
    await db.auditLog.delete({ where: row });
  });
  it('preflights real pins and reserves without creating fresh ledger entries or admitting an older trial', async () => {
    const initial = await qaWorkerPreflight(c, scope);
    expect(initial).toMatchObject({ seats: 0, worldCapMicroUsd: 6_000_000, groupCapMicroUsd: 18_000_000 });
    const game = await prepare();
    expect(await qaWorkerPreflight(c, scope)).toMatchObject({ seats: 1, verified: 0, unavailableMicroUsd: 6_000_000 });
    await game.reserve();
    const proof = await qaWorkerPreflight(c, scope);
    expect(proof).toMatchObject({ seats: 1, verified: 1, settledMicroUsd: 0 });
    expect(proof.reservedMicroUsd).toBeGreaterThan(0);
    expect(await qaWorkerPreflight(c, scope)).toEqual(proof);
    const budget = boardWizardBudgetOf(c), world = boardWizardWorldId(game.gameId);
    await budget.reserve(world, { requestKey: 'charged', reserveMicroUsd: 50_000, scope: 'judge', operationFingerprint: 'e'.repeat(64) });
    await budget.settle(world, 'charged', bill('worker-charge', 33_500));
    await budget.reserve(world, { requestKey: 'uncertain', reserveMicroUsd: 40_000, scope: 'judge', operationFingerprint: 'a'.repeat(64) });
    await budget.markUnknown(world, 'uncertain', 'interruption');
    expect(await qaWorkerPreflight(c, scope)).toMatchObject({ reservedMicroUsd: proof.reservedMicroUsd + 40_000,
      settledMicroUsd: 33_500 });
    expect(JSON.stringify(proof)).not.toContain(game.gameId);
    state.trial += 'x';
    expect(await qaWorkerPreflight(c, scope)).toEqual(initial);
    expect(await qaWorkerJobs(c, scope, async () => true).discover()).toEqual(empty());
  });
  it('does not reuse a deleted seat and blocks a forged enrollment', async () => {
    const first = await draft('deleted-worker');
    await first.checkout();
    await db.game.update({ where: { id: first.gameId }, data: { deletedAt: new Date() } });
    expect(await qaWorkerPreflight(c, scope)).toMatchObject({ seats: 1, verified: 0, unavailableMicroUsd: 6_000_000 });
    const second = await draft('forged-worker');
    await second.checkout();
    await db.auditLog.update({ where: { id: 'aud_image26_' + second.gameId }, data: { metaJson: '{}' } });
    await expect(qaWorkerPreflight(c, scope)).rejects.toThrow('QA_WORKER_SCOPE_UNVERIFIED');
  });
  it('isolates corrupt scene selection while counting the entire seat, but stops on an unverified seal', async () => {
    const blocked = await draft('invalid-worker-selection');
    await blocked.checkout();
    await db.gameScene.updateMany({ where: { gameId: blocked.gameId }, data: { sceneVersion: 12 } });
    const good = await prepare();
    await good.reserve();
    await db.generationJob.update({ where: { id: good.claim.jobId }, data: { status: 'QUEUED' } });
    const proof = await qaWorkerPreflight(c, scope);
    expect(proof).toMatchObject({ seats: 2, verified: 1, invalidSelection: 1, unavailableMicroUsd: 6_000_000 });
    expect(proof.reservedMicroUsd).toBeGreaterThan(0);
    expect(JSON.stringify(proof)).not.toContain(blocked.gameId);
    const current = vi.fn(async () => false);
    const jobs = qaWorkerJobs(c, scope, current);
    expect((await jobs.discover()).generation).toEqual([good.gameId]);
    expect(await jobs.run(blocked.gameId, false)).toBe(false);
    expect(current).not.toHaveBeenCalled();
    await jobs.run(good.gameId, false);
    expect(current).toHaveBeenCalledOnce();
    await db.auditLog.update({ where: { id: 'aud_image26_' + blocked.gameId }, data: { metaJson: '{}' } });
    await expect(jobs.discover()).rejects.toThrow('QA_WORKER_SCOPE_UNVERIFIED');
    await expect(jobs.run(good.gameId, false)).rejects.toThrow('QA_WORKER_SCOPE_UNVERIFIED');
    expect(current).toHaveBeenCalledOnce();
  });
  it('uses real queue discovery then rechecks tester, webhook, retry window and lease before a turn', async () => {
    const f = await prepare();
    await f.reserve();
    const id = f.gameId, where = { id: f.claim.jobId };
    await db.generationJob.update({ where, data: { status: 'QUEUED' } });
    const current = vi.fn(async () => false);
    const jobs = qaWorkerJobs(c, scope, current);
    expect((await jobs.discover()).generation).toEqual([id]);
    await jobs.run(id, false);
    expect(current).toHaveBeenCalledOnce();
    state.testers.length = 0;
    await jobs.run(id, false);
    expect(current).toHaveBeenCalledOnce();
    state.testers.push(f.email);
    current.mockResolvedValue(true);
    await db.generationJob.update({ where, data: { nextEligibleAt: new Date(Date.now() + 60_000) } });
    await jobs.run(id, false);
    expect(current).toHaveBeenCalledTimes(2);
    expect((await jobs.discover()).generation).toEqual([]);
    await db.paymentEvent.delete({ where: { id } });
    await jobs.run(id, false);
    expect(current).toHaveBeenCalledTimes(2);
    expect(await db.generationJob.findUnique({ where })).toMatchObject({ attempts: 1, lastServedAt: null });
  });
  it('dispatches a real product turn in the isolated simulation lane', async () => {
    const gameId = 'worker-simulation';
    const sim = { ...scope, mode: 'simulation' } as const;
    configuredSimulation();
    const fake = { ...c, avatars: new MockAvatarProvider(), judge: new NoPatchJudge(), faces: new NoopFaceDetector(),
      secret: randomUUID(), appUrl: 'https://worker.example.invalid', autoApprove: true,
      email: { id: 'console' as const, send: vi.fn(async () => ({ id: 'simulated' })) } };
    const f = await seedApprovedGame(fake, db, { gameId, approved: false, styleVersion: QA_WIZARD_MOCK_STYLE,
      withJob: true, scenes: boardsOfWorlds(['journey']).map(slug => ({ slug, version: 13 })) });
    state.testers.push(f.email);
    const paidAt = new Date();
    await db.game.update({ where: { id: gameId }, data: { paidAt, searchLevel: 'detectives' } });
    await db.order.create({ data: { id: gameId, gameId, paidAt, userId: f.userId, amountAgorot: 3900, packageTier: 'ONE_WORLD',
      provider: 'mock', paymentStatus: 'PAID', events: { create: { id: gameId, provider: 'mock', providerEventId: gameId,
        kind: 'PAID', payloadJson: '{}' } } } });
    const jobs = qaWorkerJobs(fake, sim, async () => true);
    expect((await jobs.discover()).generation).toEqual([gameId]);
    await jobs.run(gameId, false);
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: 'job_' + gameId } });
    expect(job.lastServedAt).toBeInstanceOf(Date);
    expect(job.attempts).toBeGreaterThan(0);
    expect(job.status).toBe('DONE');
    expect(await db.targetInstance.count({ where: { gameScene: { gameId } } })).toBe(27);
  });
  it('refuses missing published assets, then sends a proven test notice through the real outbox exactly once', async () => {
    const f = await prepare();
    await f.reserve();
    const gameId = f.gameId;
    const fake = { ...c, appUrl: 'https://worker.example.invalid', secret: randomUUID(),
      email: { id: 'console' as const, send: vi.fn(async () => ({ id: 'synthetic-receipt' })) } };
    const child = { name: 'Synthetic', avatarUrl: '/api/assets/worker-avatar' };
    const scenes = boardsOfWorlds(['journey']).map(slug => {
      const def = sceneBySlug(slug, 13);
      return { ...composeScene(def, child, def.targets.map(target => {
        const sprite = { kind: 'image' as const, url: '/api/assets/worker-' + slug + '-' + target.id, width: 512, height: 768 };
        return { targetId: target.id, sprite, spriteByVariant: { A: sprite, B: sprite } };
      }), 'he'), playMode: 'find-any' as const, appearancesPerBoard: 3 as const, findsRequiredToAdvance: 3 as const };
    });
    const config = GameConfigSchema.parse(composeGame({ gameId, child, scenes, locale: 'he', packageTier: 'ONE_WORLD',
      styleVersion: 'local-patch-world-v1' }));
    const configJson = JSON.stringify(config);
    await db.game.update({ where: { id: gameId }, data: { status: 'READY', configJson, readyAt: new Date() } });
    await db.$transaction(tx => enqueueLocalPatchNotifications(fake, tx, gameId, config));
    const jobs = qaWorkerJobs(fake, scope, async () => true);
    expect((await jobs.discover()).notices).toEqual([gameId]);
    await expect(jobs.deliver(gameId)).rejects.toThrow('LOCAL_PATCH_PLAYER');
    expect(fake.email.send).not.toHaveBeenCalled();
    // Stub only a successful publication proof. The queue, outbox, immutable
    // payload, link, recipient checks, lease and receipt writes are real.
    const proof = vi.spyOn(assembler, 'composeLocalPatchGame').mockResolvedValue(config);
    const partial = structuredClone(config);
    partial.scenes[0]!.targets.pop();
    proof.mockResolvedValueOnce(partial);
    expect(await jobs.deliver(gameId)).toBe(false);
    expect(fake.email.send).not.toHaveBeenCalled();
    await jobs.deliver(gameId);
    await jobs.deliver(gameId);
    expect(fake.email.send).toHaveBeenCalledOnce();
    expect((await jobs.discover()).notices).toEqual([]);
    expect(await db.auditLog.count({ where: { action: 'local-patch:notification-sent', entityId: gameId } })).toBe(1);
  });
});

function configuredSimulation() {
  const config = { ...settings.env(), GENERATION_PROVIDER: 'mock', QA_WIZARD_MOCK: 'on', QA_AUTO_APPROVE: 'true', GENERATION_CONCURRENCY: 1,
    QA_IMAGE26_TRIAL: undefined, QA_IMAGE26_SYNTHETIC_SHA256: undefined } as ReturnType<typeof settings.env>;
  vi.spyOn(settings, 'env').mockReturnValue(config);
  vi.spyOn(settings, 'spendGuard').mockReturnValue({ appEnv: 'qa', realGeneration: false, testers: [] });
}

import { c, db, draft, photo, prepare, sqliteCheckoutWriter, state } from './image26-fixture';
import { Prisma } from '@prisma/client';
import { afterEach, expect, it, vi } from 'vitest';
import * as settings from '@/lib/env';
import { QA_PLANNER_FAULT, QA_PLANNER_NO_PATH, QA_STALL_AFTER_MS } from '@/domain/generation/qa-generation-watch';
import { QA_IDENTITY_SELECTION } from '@/domain/generation/qa-progress';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from '@/domain/generation/single-visual-review';
import { PrismaWorldBudgetStore } from '@/infra/db/prisma-world-budget-store';
import { OpenAiBackgroundReviews } from '@/infra/generation/openai-background-review';
import { boardWizardBudgetOf, boardWizardWorldId, reserveBoardWizardIdentity } from '../board-conditioned-wizard';
import { identityDispatch } from '../image26-dispatch';
import { acquireQaWorkerLease, QA_WORKER_LEASE_ID } from '../qa-worker-lease';
import { qaWorkerJobs, qaWorkerPreflight } from '../qa-generation-worker';
import { QA_TRIAL_STOP, qaTrialPurchasesOpen, qaTrialStopped, qaTrialStopReason, stopQaGameInTransaction,
  stopQaTrial, withQaTrialAuthority } from '../qa-trial-stop';
import { QA_WATCH_SERVICE_ACTION, watchQaTrial } from '../qa-generation-watch';
import { runScheduledGeneration } from '../queue';
import { runGenerationPipeline } from '../pipeline';
import { askContinuityInBackground } from '../continuity-background';
import { prepareVisualReview, visualReviewMaxCharge } from '../visual-review';
import { syntheticSydneyReview } from './structured-medium-fixture';
import { bill } from './local-patch-fixtures';

const scope = { mode: 'authorized-qa', commit: 'b'.repeat(40) } as const;
const current = async () => true;
afterEach(() => vi.restoreAllMocks());

async function sibling() {
  const f = await draft('sibling-' + state.trial, 'kingdom', false);
  await f.checkout();
  const { gameId, claim, userId } = f;
  await db.game.update({ where: { id: gameId }, data: { paidAt: new Date(), status: 'TARGETS_GENERATING' } });
  await db.order.create({ data: { id: gameId, gameId, userId, provider: 'mock', packageTier: 'ONE_WORLD',
    paymentStatus: 'PAID', paidAt: new Date(), amountAgorot: 3900,
    events: { create: { id: gameId, providerEventId: gameId, provider: 'mock', kind: 'PAID', payloadJson: '{}' } } } });
  await db.generationJob.create({ data: { id: claim.jobId, gameId, attempts: 1, currentStep: 'local-patch',
    status: 'RUNNING', stepsJson: '{}' } });
  await db.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, boardWizardWorldId(gameId)));
  return f;
}
const markers = () => db.auditLog.findMany({ where: { action: QA_TRIAL_STOP, entityId: state.trial } });
const setJob = (id: string, status: string, currentStep: string) =>
  db.generationJob.update({ where: { id }, data: { status, currentStep } });

function pause() {
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  return { pending, resume };
}

it('keeps old trial keys global even if their metadata named the single game that failed', async () => {
  const f = await prepare(), other = await sibling();
  await f.reserve();
  const trial = state.trial;
  await db.auditLog.create({ data: { id: 'aud_trial26_stop_' + trial, actorType: 'SYSTEM', action: QA_TRIAL_STOP,
    entityType: 'SyntheticTrial', entityId: trial, metaJson: JSON.stringify({ kind: 'HOLD', gameId: other.gameId }) } });
  await db.auditLog.create({ data: { id: 'synthetic-notice-' + trial, actorType: 'SYSTEM',
    entityType: 'Game', entityId: f.gameId, action: 'local-patch:notification-pending' } });
  expect(await qaTrialStopReason(db, trial)).toBe('HOLD');
  expect(await qaTrialStopReason(db, trial, other.gameId)).toBeNull();
  expect(await qaTrialStopped(db, trial, f.gameId)).toBe(true);
  expect(await qaTrialPurchasesOpen(db, trial, other.gameId)).toBe(false);
  expect(await qaWorkerJobs(c, scope, current).discover()).toMatchObject({
    generation: [], recovery: [], notices: [f.gameId],
  });
  await expect(f.dispatch.input.beforeImageSend!()).rejects.toThrow();
});

it('commits a stop with the owning HOLD only, never after rollback or on a sibling', async () => {
  const f = await prepare(), other = await sibling(), trial = state.trial;
  const write = (fail: boolean) => db.$transaction(async tx => {
    await stopQaGameInTransaction(tx, trial, f.gameId, 'HOLD');
    expect(await qaTrialStopped(tx, trial, f.gameId)).toBe(true);
    if (fail) throw Error('synthetic rollback');
  });
  await expect(write(true)).rejects.toThrow('synthetic rollback');
  expect(await qaTrialStopped(db, trial, f.gameId)).toBe(false);
  await write(false);
  await stopQaTrial(db, trial, { kind: 'FAULT', gameId: f.gameId });
  expect(await qaTrialStopReason(db, trial, f.gameId)).toBe('HOLD');
  expect(await qaTrialStopReason(db, trial, other.gameId)).toBeNull();
  expect(await qaTrialStopReason(db, trial)).toBeNull();
  expect(await qaTrialPurchasesOpen(db, trial, other.gameId)).toBe(true);
  const [record] = await markers();
  for (const data of [{ actorType: 'USER' }, { actorId: 'synthetic-writer' }, { action: 'different' }, { entityId: 'other' },
    { metaJson: JSON.stringify({ kind: 'HOLD', gameId: other.gameId }) }, { metaJson: '{}' },
    { metaJson: JSON.stringify({ kind: 'bogus', gameId: f.gameId }) }]) {
    await db.auditLog.update({ where: { id: record!.id }, data: {
      actorType: 'SYSTEM', actorId: null, action: QA_TRIAL_STOP, entityId: trial, metaJson: record!.metaJson, ...data,
    } });
    expect(await qaTrialStopReason(db, trial, f.gameId)).toBeNull();
    expect(await db.$transaction(tx => qaTrialStopped(tx, trial, f.gameId))).toBe(true);
  }
});

it('blocks only the identity with an elapsed payment deadline even after a later game timestamp and a fresh reserve', async () => {
  const f = await prepare(), good = await sibling(), trial = state.trial;
  await f.reserve();
  const paidAt = new Date(Date.now() - QA_STALL_AFTER_MS);
  await db.order.update({ where: { id: f.gameId }, data: { paidAt } });
  await expect(f.dispatch.input.beforeImageSend!()).rejects.toThrow('QA_TRIAL_PURCHASE_STOPPED');
  expect(await qaTrialStopReason(db, trial, f.gameId)).toBe('STALLED');
  expect(await qaTrialPurchasesOpen(db, trial, good.gameId)).toBe(true);
  expect((await boardWizardBudgetOf(c).audit(boardWizardWorldId(f.gameId))).pendingRequestKeys)
    .toEqual(['wizard:identity:1']);
});

it('fails closed on a future payment timestamp without withdrawing sibling authority', async () => {
  const f = await prepare(), other = await sibling();
  await db.order.update({ where: { id: other.gameId }, data: { paidAt: new Date(Date.now() + 60_000) } });
  expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(true);
  expect(await qaTrialStopReason(db, state.trial, other.gameId)).toBe('AUTHORITY');
});

it.each(['READY', 'DELIVERED'] as const)('recognizes a committed publication when the source-photo purge overlaps an authority read (%s)', async status => {
  const finished = await prepare(), other = await sibling(), trial = state.trial;
  let published = false;
  const reader = db.$extends({ query: { game: { async findMany({ args, query }) {
    const rows = await query(args);
    if (published || !rows.some(row => row.id === finished.gameId)) return rows;
    published = true;
    const now = new Date();
    await db.$transaction(async tx => {
      await tx.childProfile.update({ where: { id: finished.claim.childId }, data: { originalPhotoAssetId: null } });
      await tx.game.update({ where: { id: finished.gameId }, data: {
        status, readyAt: now, deliveredAt: status === 'DELIVERED' ? now : null, configJson: '{}',
      } });
    });
    // Simulate the original Game read followed by a relation read after publication committed.
    return rows.map(row => {
      if (row.id !== finished.gameId) return row;
      const seat = row as typeof row & { childProfile: { originalPhotoAssetId: string | null } };
      return { ...seat, childProfile: { ...seat.childProfile, originalPhotoAssetId: null } };
    });
  } } } });
  expect(await qaTrialPurchasesOpen(reader as unknown as typeof db, trial, other.gameId)).toBe(true);
  expect(published).toBe(true);
  expect(await qaTrialStopReason(db, trial, finished.gameId)).toBeNull();
  expect(await qaTrialPurchasesOpen(db, trial, finished.gameId)).toBe(false);
});

it('stops the seat if its source photo is missing while the game is still generating', async () => {
  const active = await prepare(), other = await sibling(), trial = state.trial;
  await db.childProfile.update({ where: { id: active.claim.childId }, data: { originalPhotoAssetId: null } });
  expect(await qaTrialPurchasesOpen(db, trial, other.gameId)).toBe(true);
  expect(await qaTrialStopReason(db, trial, active.gameId)).toBe('AUTHORITY');
});

it('does not write a stall when a game publishes between the seat snapshot and the progress read', async () => {
  const finished = await prepare(), other = await sibling(), trial = state.trial;
  const paidAt = new Date(Date.now() - QA_STALL_AFTER_MS - 1);
  await db.order.update({ where: { id: finished.gameId }, data: { paidAt } });
  let published = false;
  const reader = db.$extends({ query: { game: { async findMany({ args, query }) {
    const rows = await query(args);
    if (!published && rows.some(row => row.id === finished.gameId)) {
      published = true;
      await db.$transaction(async tx => {
        await tx.childProfile.update({ where: { id: finished.claim.childId }, data: { originalPhotoAssetId: null } });
        await tx.game.update({ where: { id: finished.gameId }, data: { status: 'READY', readyAt: new Date(), configJson: '{}' } });
      });
    }
    return rows;
  } } } });
  expect(await qaTrialPurchasesOpen(reader as unknown as typeof db, trial, other.gameId)).toBe(true);
  expect(published).toBe(true);
  expect(await qaTrialStopReason(db, trial, finished.gameId)).toBeNull();
  expect(await qaTrialPurchasesOpen(db, trial, finished.gameId)).toBe(false);
});

it.each(['absent', 'timely', 'late'])('rechecks only the sending seat when its deadline crosses during the last read (%s approval)', async approval => {
  const f = await prepare(), other = await sibling();
  const trial = state.trial, sheet = 'ast-sheet-' + f.gameId;
  let now = Date.now();
  const paidAt = new Date(now - QA_STALL_AFTER_MS + 1);
  await db.order.update({ where: { id: f.gameId }, data: { paidAt } });
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  let crossed = false;
  const scans: number[] = [];
  const client = db.$extends({ query: {
    game: { async findMany({ args, query }) {
      const rows = await query(args);
      scans.push(rows.length);
      return rows;
    } },
    auditLog: { async findFirst({ args, query }) {
      const result = await query(args);
      const id = args.where?.id;
      if (!crossed && typeof id === 'object' && id.in?.includes('aud_trial26_stop_' + trial)) {
        crossed = true;
        if (approval !== 'absent') {
          const digest = 'd'.repeat(64);
          await db.childProfile.update({ where: { id: f.claim.childId }, data: { identityAssetId: sheet } });
          await db.auditLog.create({ data: { id: 'approved-' + sheet, actorType: 'SYSTEM', entityType: 'Asset',
            action: QA_IDENTITY_SELECTION, entityId: sheet, createdAt: new Date(now + Number(approval === 'late')),
            metaJson: JSON.stringify({ identityAssetId: sheet, fingerprint: digest, sheetSha256: digest,
              approved: true, checks: { identity: 'pass', age: 'pass', paintedStyle: 'pass', sheetLayout: 'pass',
                sourceFaceVisible: 'pass', facialVolume: 'pass', viewConsistency: 'pass' },
              provenance: { photoAssetId: f.claim.photoAssetId }, automaticSelection: {
                policy: 'identity-best-of-two/v1', candidates: [sheet], selectedIdentityAssetId: sheet, sourceFingerprint: digest,
              } }) } });
        }
        now += 3_000;
      }
      return result;
    } },
  } });
  expect(await qaTrialPurchasesOpen(client as unknown as typeof db, trial, f.gameId)).toBe(approval === 'timely');
  expect(scans).toEqual([2, 1]);
  expect(await qaTrialStopReason(db, trial, f.gameId)).toBe(approval === 'timely' ? null : 'STALLED');
  expect(await qaTrialPurchasesOpen(db, trial, other.gameId)).toBe(true);
});

it('prevents direct pipeline re-entry after a failed trial job and after an apparently fresh queue status', async () => {
  const f = await prepare();
  const where = { id: f.claim.jobId };
  const initial = await setJob(where.id, 'FAILED', 'avatar');
  await runGenerationPipeline(c, f.gameId);
  expect(await qaTrialStopReason(db, state.trial, f.gameId)).toBe('HOLD');
  expect(await db.generationJob.findUniqueOrThrow({ where })).toEqual(initial);
  const queued = await setJob(where.id, 'QUEUED', 'avatar');
  const second = sqliteCheckoutWriter();
  try {
    await runGenerationPipeline({ ...c, db: second }, f.gameId);
    expect(await second.generationJob.findUniqueOrThrow({ where })).toEqual(queued);
    expect(await second.worldBudgetLedger.findUnique({ where: { worldId: boardWizardWorldId(f.gameId) } })).toBeNull();
  } finally { await second.$disconnect(); }
});

it('checks a stop that lands between direct pipeline admission and its first transactional claim', async () => {
  const f = await prepare(), second = sqliteCheckoutWriter();
  const where = { id: f.claim.jobId };
  const initial = await db.generationJob.update({ where, data: { attempts: 0, status: 'QUEUED' } });
  let stopped = false;
  const guarded = db.$extends({ query: { auditLog: { async findFirst({ args, query }) {
    const result = await query(args);
    const id = args.where?.id;
    if (!stopped && typeof id === 'object' && id.in?.includes('aud_trial26_stop_' + state.trial)) {
      stopped = true;
      await stopQaTrial(second, state.trial, { kind: 'STALLED', gameId: f.gameId });
    }
    return result;
  } } } });
  try {
    await runGenerationPipeline({ ...c, db: guarded as unknown as typeof db }, f.gameId);
    expect(stopped).toBe(true);
    expect(await db.generationJob.findUniqueOrThrow({ where })).toEqual(initial);
    expect(await db.worldBudgetLedger.findUnique({ where: { worldId: boardWizardWorldId(f.gameId) } })).toBeNull();
  } finally { await second.$disconnect(); }
});

it('keeps two concurrent authorizations open through confirmed rollbacks without a second supplier dispatch', async () => {
  const first = await prepare(), other = await sibling();
  await db.game.update({ where: { id: other.gameId }, data: { status: 'AVATAR_GENERATING' } });
  await setJob(other.claim.jobId, 'RUNNING', 'avatar');
  const sends: string[] = [];
  const authorizations = async (f: typeof first | typeof other) => {
    let injected = 0;
    const fault = db.$extends({ query: { auditLog: { async findFirst({ args, query }) {
      const result = await query(args);
      const id = args.where?.id;
      if (typeof id === 'object' && id.in?.includes('aud_trial26_stop_' + state.trial) && injected < 2) {
        injected++;
        throw new Prisma.PrismaClientKnownRequestError('Synthetic retryable abort', { code: 'P2034', clientVersion: 'test' });
      }
      return result;
    } } } });
    const claim = f.claim;
    const gate = await identityDispatch({ ...c, db: fault as unknown as typeof db }, claim,
      { ...first.provenance, photoAssetId: claim.photoAssetId }, photo, 1, { childId: claim.childId, name: claim.childName });
    await reserveBoardWizardIdentity(c, f.gameId, gate.fingerprint, 1);
    await gate.input.beforeImageSend!();
    sends.push(f.gameId);
    expect(injected).toBe(2);
  };
  await Promise.all([authorizations(first), authorizations(other)]);
  expect(sends.sort()).toEqual([first.gameId, other.gameId].sort());
  expect(await markers()).toHaveLength(0);
}, 30_000);

it.each([false, true])('does not invalidate a live heartbeat or leave a renewed token after concurrent release (%s)', async release => {
  const entered = pause(), leave = pause();
  let block = false;
  const guarded = db.$extends({ query: { auditLog: { async updateMany({ args, query }) {
    const result = await query(args);
    if (args.where?.id === QA_WORKER_LEASE_ID && block) {
      block = false;
      entered.resume();
      await leave.pending;
    }
    return result;
  } } } });
  const client = { db: guarded as unknown as typeof db, databaseUrl: 'file:isolated' };
  const a = (await acquireQaWorkerLease(client, scope))!;
  try {
    block = true;
    const renew = a.renew({ ok: true, active: [] });
    await entered.pending;
    const checked = a.current();
    const closing = release ? a.release() : Promise.resolve();
    leave.resume();
    expect(await renew).toBe(!release);
    expect(await checked).toBe(!release);
    await closing;
    expect(await a.current()).toBe(!release);
    if (release) {
      const b = (await acquireQaWorkerLease(client, scope))!;
      try {
        expect(await a.renew()).toBe(false);
        await a.release();
        expect(await b.current()).toBe(true);
      } finally { await b.release(); }
    }
  } finally { leave.resume(); await a.release(); }
});

it('retries aborted service and release writes with the original keys without replaying an operator notice', async () => {
  const f = await prepare();
  await setJob(f.claim.jobId, 'FAILED', QA_PLANNER_FAULT);
  vi.spyOn(settings, 'env').mockReturnValue({ ...settings.env(), EMAIL_PROVIDER: 'resend' });
  const tickets: unknown[] = [], leaseTokens: unknown[] = [];
  const abortOnce = (keys: unknown[], value: unknown) => {
    if (keys.push(value) === 1)
      throw new Prisma.PrismaClientKnownRequestError('Synthetic retryable abort', { code: 'P2034', clientVersion: 'test' });
  };
  const guarded = db.$extends({ query: { auditLog: {
    async create({ args, query }) {
      if (args.data.action === QA_WATCH_SERVICE_ACTION) abortOnce(tickets, args.data.id);
      return query(args);
    },
    async updateMany({ args, query }) {
      if (args.where?.id === QA_WORKER_LEASE_ID && args.data.metaJson === null) abortOnce(leaseTokens, args.where.metaJson);
      return query(args);
    },
  } } });
  const send = vi.fn(async () => ({ id: 'synthetic' }));
  const ctx = { ...c, db: guarded as unknown as typeof db, databaseUrl: 'file:isolated',
    email: { id: 'resend' as const, send }, alertEmails: ['ops@example.invalid'] };
  const lease = (await acquireQaWorkerLease(ctx, scope))!;
  try {
    expect(await watchQaTrial(ctx, { deadlineAt: Date.now() + 45_000 })).toEqual({ sent: 2, failed: 0 });
    expect(await watchQaTrial(ctx, { deadlineAt: Date.now() + 45_000 })).toEqual({ sent: 0, failed: 0 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(tickets).toEqual([expect.any(String), tickets[0]]);
  } finally { await lease.release(); }
  expect(leaseTokens).toEqual([expect.any(String), leaseTokens[0]]);
  expect((await db.auditLog.findUniqueOrThrow({ where: { id: QA_WORKER_LEASE_ID } })).metaJson).toBeNull();
});

it('survives an abrupt worker loss and blocks only the failed seat on a second client', async () => {
  const f = await prepare(), other = await sibling(), local = { db, databaseUrl: 'file:isolated' };
  await f.reserve();
  const previous = (await acquireQaWorkerLease(local, scope))!;
  const standby = sqliteCheckoutWriter(), replacement = { db: standby, databaseUrl: 'file:isolated' };
  const where = { id: QA_WORKER_LEASE_ID };
  try {
    expect(await acquireQaWorkerLease(replacement, scope)).toBeNull();
    // Model a process dying just after recording the failed job, with no
    // finally, no explicit stop call, no notification and no lease release.
    await setJob(other.claim.jobId, 'FAILED', 'local-patch:needs-release');
    expect(await markers()).toHaveLength(0);
    const row = await db.auditLog.findUniqueOrThrow({ where });
    const old = JSON.parse(row.metaJson!);
    await db.auditLog.update({ where, data: { metaJson: JSON.stringify({ ...old,
      at: old.at - 125_000, expiresAt: old.expiresAt - 125_000 }) } });
    const next = (await acquireQaWorkerLease(replacement, scope))!;
    try {
      const jobs = qaWorkerJobs({ ...c, ...replacement }, scope, next.current);
      expect(await jobs.run(other.gameId, true)).toBe(false);
      expect(await jobs.discover()).toMatchObject({ generation: [], recovery: [] });
      await f.dispatch.input.beforeImageSend!();
      expect(await qaTrialStopped(standby, state.trial, other.gameId)).toBe(true);
      expect(await qaTrialStopped(standby, state.trial, f.gameId)).toBe(false);
      expect(await markers()).toHaveLength(1);
      expect(await previous.current()).toBe(false);
      await previous.release();
      expect(await next.current()).toBe(true);
    } finally { await next.release(); }
  } finally {
    await previous.release();
    await standby.$disconnect();
  }
});

it.each([
  ['FAILED', 'local-patch:needs-release', 'HOLD'],
  ['FAILED', QA_PLANNER_FAULT, 'FAULT'],
  ['FAILED', QA_PLANNER_NO_PATH, 'NO_PATH'],
  ['QUEUED', QA_PLANNER_FAULT, 'FAULT'],
] as const)('isolates %s %s before dispatch and automatic recovery across a restart', async (status, step, code) => {
  const f = await prepare(), other = await sibling();
  await f.reserve();
  const jobs = qaWorkerJobs(c, scope, current);
  await setJob(other.claim.jobId, status, step);
  expect(await jobs.discover()).toMatchObject({ generation: [], recovery: [] });
  expect(await jobs.run(other.gameId, true)).toBe(false);
  expect(await runScheduledGeneration(c, other.gameId, 30_000, 270_000, true)).toMatchObject({ pending: false });
  expect(await db.generationJob.findUnique({ where: { id: other.claim.jobId } })).toMatchObject({ status, currentStep: step });
  expect(await markers()).toHaveLength(1);
  expect(JSON.parse((await markers())[0]!.metaJson!)).toEqual({ kind: code, gameId: other.gameId });
  await f.dispatch.input.beforeImageSend!();
  await setJob(f.claim.jobId, 'QUEUED', 'avatar');
  await setJob(other.claim.jobId, 'QUEUED', 'local-patch');
  const next = sqliteCheckoutWriter();
  try {
    expect(await qaTrialStopped(next, state.trial)).toBe(false);
    expect(await qaTrialStopped(next, state.trial, other.gameId)).toBe(true);
    const replacement = qaWorkerJobs({ ...c, db: next }, scope, current);
    expect(await replacement.run(other.gameId, false)).toBe(false);
    expect(await replacement.discover()).toMatchObject({ generation: [f.gameId], recovery: [] });
    expect(await qaTrialStopped(next, state.trial + 'other', other.gameId)).toBe(false);
  } finally { await next.$disconnect(); }
});

it('stops an already reserved identity between its financial transaction and the first POST on another machine', async () => {
  const f = await prepare(), other = await sibling();
  const wallet = boardWizardWorldId(f.gameId);
  await db.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, wallet));
  state.dailyLimit = 1800;
  const budget = boardWizardBudgetOf(c);
  await f.reserve();
  const before = await budget.audit(wallet);
  expect(before.pendingRequestKeys).toEqual(['wizard:identity:1']);
  const otherMachine = sqliteCheckoutWriter();
  const post = vi.fn();
  let checked = false;
  try {
    const duringSend = async () => {
      if (checked) return true;
      checked = true;
      await otherMachine.generationJob.update({ where: { id: f.claim.jobId }, data: { status: 'FAILED' } });
      await qaWorkerJobs({ ...c, db: otherMachine }, scope, current).discover();
      return true;
    };
    await expect(withQaTrialAuthority(state.trial, duringSend, async () => {
      await f.dispatch.input.beforeImageSend!();
      post();
    })).rejects.toThrow('QA_TRIAL_PURCHASE_STOPPED');
    expect(checked).toBe(true);
    expect(post).not.toHaveBeenCalled();
    expect(await markers()).toHaveLength(1);
    expect(await qaTrialPurchasesOpen(otherMachine, state.trial, other.gameId)).toBe(true);
    for (const scope of ['identity', 'image', 'judge'] as const) {
      await expect(budget.reserve(wallet, { requestKey: 'fresh-' + scope, operationFingerprint: 'b'.repeat(64),
        scope, reserveMicroUsd: 10_000 })).rejects.toThrow('QA_TRIAL_PURCHASE_STOPPED');
    }
    expect(await budget.audit(wallet)).toEqual(before);
  } finally { await otherMachine.$disconnect(); }
});

it('fences a lease takeover during the final read without shutting down the replacement worker', async () => {
  const f = await prepare(), good = await sibling();
  await f.reserve();
  const first = (await acquireQaWorkerLease({ db, databaseUrl: 'file:isolated' }, scope))!;
  const second = sqliteCheckoutWriter();
  const replacement = { db: second, databaseUrl: 'file:isolated' };
  const owners: typeof first[] = [];
  const guarded = db.$extends({ query: { game: { async findMany({ args, query }) {
    const result = await query(args);
    if (!owners.length) {
      await first.release();
      owners.push((await acquireQaWorkerLease(replacement, scope))!);
    }
    return result;
  } } } });
  try {
    const gate = await identityDispatch({ ...c, db: guarded as unknown as typeof db }, f.claim,
      f.provenance, photo, 1, { childId: f.claim.childId, name: f.claim.childName });
    expect(owners).toHaveLength(0);
    await expect(withQaTrialAuthority(state.trial, first.current, () => gate.input.beforeImageSend!()))
      .rejects.toThrow('QA_TRIAL_PURCHASE_STOPPED');
    expect(await qaTrialStopReason(second, state.trial, f.gameId)).toBe('AUTHORITY');
    expect(await qaTrialStopped(second, state.trial)).toBe(false);
    expect(await withQaTrialAuthority(state.trial, owners[0]!.current,
      () => qaTrialPurchasesOpen(second, state.trial, good.gameId))).toBe(true);
    expect(await owners[0]!.renew()).toBe(true);
  } finally {
    await first.release();
    await owners[0]?.release();
    await second.$disconnect();
  }
});

it.each([
  ['BILLING_CONFLICT', 2_000],
  ['BILLING_OVERRUN', 50_001],
  ['BUDGET_EXCEEDED', 6_000_001],
] as const)('isolates %s on a sibling before dispatch without dropping the charge', async (kind, cost) => {
  const f = await prepare(), other = await sibling();
  const worldId = boardWizardWorldId(other.gameId), receipt = 'synthetic-' + other.gameId;
  await db.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, boardWizardWorldId(f.gameId)));
  state.dailyLimit = 1800;
  await f.reserve();
  const second = sqliteCheckoutWriter(), post = vi.fn();
  try {
    const budget = boardWizardBudgetOf({ ...c, db: second });
    await budget.reserve(worldId, { scope: 'judge', operationFingerprint: 'd'.repeat(64),
      requestKey: 'baseline', reserveMicroUsd: 50_000 });
    if (kind === 'BILLING_CONFLICT') await budget.settle(worldId, 'baseline', bill(receipt, 1_000));
    expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(true);
    // Enter after the sending game's financial transaction, while both jobs
    // still read RUNNING. The other machine can commit before this POST.
    let committed = false;
    const afterApproval = async () => {
      if (committed) return true;
      committed = true;
      const payment = budget.settle(worldId, 'baseline', bill(receipt, cost));
      if (kind === 'BILLING_CONFLICT') await expect(payment).rejects.toMatchObject({ code: 'evidence_conflict' });
      else await payment;
      return true;
    };
    await withQaTrialAuthority(state.trial, afterApproval, async () => {
      await f.dispatch.input.beforeImageSend!();
      post();
    });
    expect(post).toHaveBeenCalledOnce();
    expect(await qaTrialStopped(second, state.trial)).toBe(false);
    expect(await qaTrialStopped(second, state.trial, other.gameId)).toBe(true);
    expect(await qaTrialPurchasesOpen(second, state.trial, f.gameId)).toBe(true);
    expect((await budget.audit(worldId)).settledMicroUsd).toBe(kind === 'BILLING_CONFLICT' ? 1_000 : cost);
    const stops = await markers();
    expect(stops).toHaveLength(1);
    expect(JSON.parse(stops[0]!.metaJson!)).toEqual({ kind, gameId: other.gameId });
  } finally { await second.$disconnect(); }
});

it.each(['pending', 'unknown'])('allows a healthy sibling send while an ordinary %s reserve is counted', async stateOfBill => {
  const f = await prepare(), other = await sibling(), post = vi.fn();
  const worldId = boardWizardWorldId(other.gameId), budget = boardWizardBudgetOf(c);
  await budget.reserve(worldId, { scope: 'judge', operationFingerprint: 'd'.repeat(64),
    requestKey: 'baseline', reserveMicroUsd: 50_000 });
  if (stateOfBill === 'unknown') await budget.markUnknown(worldId, 'baseline', 'unresolved synthetic response');
  await f.reserve();
  await withQaTrialAuthority(state.trial, current, async () => {
    await f.dispatch.input.beforeImageSend!();
    post();
  });
  expect(post).toHaveBeenCalledOnce();
  expect(await markers()).toHaveLength(0);
  expect((await budget.audit(worldId)).reservedMicroUsd).toBe(50_000);
});

it('closes only the expired seat without requiring an operator alert or a polling tick', async () => {
  const f = await prepare(), other = await sibling();
  await f.reserve();
  const stale = new Date(Date.now() - QA_STALL_AFTER_MS - 500);
  await db.game.update({ where: { id: other.gameId }, data: { paidAt: stale } });
  await db.order.update({ where: { id: other.gameId }, data: { paidAt: stale } });
  await f.dispatch.input.beforeImageSend!();
  expect(await qaTrialPurchasesOpen(db, state.trial, other.gameId)).toBe(false);
  expect(JSON.parse((await markers())[0]!.metaJson!)).toEqual({ kind: 'STALLED', gameId: other.gameId });
});

it('stops on a lost in-flight worker lease or a withdrawn sibling payment', async () => {
  const f = await prepare(), other = await sibling();
  await f.reserve();
  await expect(withQaTrialAuthority(state.trial, async () => false, () => f.dispatch.input.beforeImageSend!()))
    .rejects.toThrow('QA_TRIAL_PURCHASE_STOPPED');
  expect(JSON.parse((await markers())[0]!.metaJson!).kind).toBe('AUTHORITY');
  expect(await qaTrialPurchasesOpen(db, state.trial, other.gameId)).toBe(true);
  await db.order.update({ where: { id: other.gameId }, data: { refundedAt: new Date(), paymentStatus: 'REFUNDED' } });
  expect(await qaTrialPurchasesOpen(db, state.trial)).toBe(true);
  expect(await qaTrialPurchasesOpen(db, state.trial, other.gameId)).toBe(false);
  expect((await markers()).map(m => JSON.parse(m.metaJson!))).toEqual(expect.arrayContaining([
    { kind: 'AUTHORITY', gameId: f.gameId }, { kind: 'AUTHORITY', gameId: other.gameId },
  ]));
});

it('persists the trial stop before requesting the first notice, even when delivery fails', async () => {
  const f = await prepare();
  await f.reserve();
  await setJob(f.claim.jobId, 'FAILED', QA_PLANNER_FAULT);
  vi.spyOn(settings, 'env').mockReturnValue({ ...settings.env(), EMAIL_PROVIDER: 'resend' });
  const recorded: boolean[] = [];
  const send = vi.fn(async () => {
    recorded.push((await markers()).length === 1);
    throw Error('Synthetic mail transport unavailable');
  });
  const ctx = { ...c, email: { id: 'resend' as const, send }, alertEmails: ['ops@example.invalid'] };
  await watchQaTrial(ctx, { deadlineAt: Date.now() + 45_000 });
  expect(recorded).toEqual([true, true]);
  await expect(f.dispatch.input.beforeImageSend!()).rejects.toThrow();
});

it.each([false, true])('blocks the next structured POST and settles a paid GET (stop after second claim: %s)', async afterClaim => {
  const f = await prepare();
  const { gameId } = f, worldId = boardWizardWorldId(gameId);
  await db.game.update({ where: { id: gameId }, data: { status: 'TARGETS_GENERATING' } });
  const question = (n: number) => {
    const hideId = 'sydney-detectives-hide-' + n, imageSha256 = String(n).repeat(64);
    const { target, answer } = syntheticSydneyReview(gameId, imageSha256);
    const question = prepareVisualReview({ role: 'scene-quality', effort: 'medium', transport: 'responses-background',
      tier: 'flex', judge: 'gpt-6.1-sol', combined: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,
      prompt: 'Synthetic MEDIUM assessment of ' + hideId,
      images: [Buffer.from('89504e470d0a1a0a0000000d494844520000008000000080', 'hex')],
      labels: ['synthetic-' + n], structured: { ...target, hideId } });
    const bound = visualReviewMaxCharge(question);
    if (!bound.ok) throw Error('Unbounded test question');
    return { text: JSON.stringify(answer).replaceAll(target.hideId, hideId),
      ask: { gameId, worldId, question, requestKey: 'self-repair:board:sydney:' + question.fingerprint,
        reserveMicroUsd: bound.microUsd, fence: async () => {},
        binding: { hideId, variantId: 'synthetic-' + n, imageSha256, geometrySha256: 'b'.repeat(64),
          identitySha256: 'c'.repeat(64), authoredReviewBinding: '7'.repeat(64) } } };
  };
  const first = question(1), second = question(2);
  const methods: string[] = [];
  let complete = false;
  const transport = new OpenAiBackgroundReviews('synthetic', async (_url, init) => {
    methods.push(init?.method ?? 'OTHER');
    const id = 'resp_synthetic_qa_stop';
    if (init?.method === 'POST') return Response.json({ id, status: 'queued' });
    if (!complete) return Response.json({ id, status: 'in_progress' });
    return Response.json({ id, status: 'completed', model: 'gpt-6.1-sol', service_tier: 'flex',
      usage: { input_tokens: 2000, output_tokens: 500 }, output: [
        { type: 'reasoning', summary: [], content: [] },
        { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', annotations: [], text: first.text }] },
      ] });
  });
  const ctx = { ...c, backgroundReview: transport };
  expect(await askContinuityInBackground(ctx, first.ask)).toMatchObject({ kind: 'waiting', running: true });
  expect(methods).toEqual(['POST', 'GET']);
  const budget = boardWizardBudgetOf(ctx);
  const stop = () => stopQaTrial(db, state.trial, { kind: 'HOLD', gameId });
  if (!afterClaim) await stop();
  const active = async () => {
    // A competing stop can land after a committed reservation and claim.
    // The final send check must intercept it before the supplier sees a POST.
    if (afterClaim && (await budget.readRequest(worldId, second.ask.requestKey))?.state === 'pending') await stop();
    return true;
  };
  await expect(withQaTrialAuthority(state.trial, active, () => askContinuityInBackground(ctx, second.ask)))
    .resolves.toMatchObject({ kind: 'held' });
  expect(await markers()).toHaveLength(1);
  expect(methods).toEqual(['POST', 'GET']);
  complete = true;
  await qaWorkerJobs(ctx, scope, current).collect!();
  expect(methods).toEqual(['POST', 'GET', 'GET']);
  expect(await budget.readRequest(worldId, first.ask.requestKey)).toMatchObject({ state: 'settled' });
  const held = await budget.readRequest(worldId, second.ask.requestKey);
  if (afterClaim) expect(held).toMatchObject({ state: 'pending', reserveMicroUsd: second.ask.reserveMicroUsd });
  else expect(held).toBeFalsy();
}, 30_000);

it('rejects a pending insert if a different client stops this exact game after the first budget check', async () => {
  const f = await prepare(), second = sqliteCheckoutWriter();
  const worldId = boardWizardWorldId(f.gameId);
  await db.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, worldId));
  state.dailyLimit = 1800;
  let stopped = false;
  const client = db.$extends({ query: { auditLog: { async findFirst({ args, query }) {
    const result = await query(args);
    const id = args.where?.id;
    if (!stopped && typeof id === 'object' && id.in?.includes('aud_trial26_stop_' + state.trial)) {
      stopped = true;
      await stopQaTrial(second, state.trial, { kind: 'HOLD', gameId: f.gameId });
    }
    return result;
  } } } });
  try {
    const budget = boardWizardBudgetOf({ ...c, db: client as unknown as typeof db });
    await expect(budget.reserve(worldId, { scope: 'judge', operationFingerprint: '1'.repeat(64),
      requestKey: 'after-stop', reserveMicroUsd: 10_000 })).rejects.toThrow('QA_TRIAL_PURCHASE_STOPPED');
    expect(stopped).toBe(true);
    expect((await budget.audit(worldId)).committedMicroUsd).toBe(0);
    expect(await qaTrialStopReason(db, state.trial, f.gameId)).toBe('HOLD');
  } finally { await second.$disconnect(); }
});

it('rolls back excess group spend across a UTC day and stops all games on an actual aggregate breach', async () => {
  const f = await prepare(), other = await sibling();
  const firstWorld = boardWizardWorldId(f.gameId), otherWorld = boardWizardWorldId(other.gameId);
  await db.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, firstWorld));
  const prior = boardWizardBudgetOf(c);
  const request = { scope: 'judge' as const, requestKey: 'yesterday', operationFingerprint: '2'.repeat(64), reserveMicroUsd: 50_000 };
  await prior.reserve(otherWorld, request);
  await prior.settle(otherWorld, request.requestKey, bill('synthetic-breach', 17_999_999));
  await db.worldBudgetLedger.update({ where: { worldId: otherWorld }, data: { updatedAt: new Date(Date.now() - 86_400_000) } });
  state.dailyLimit = 1800;
  const budget = boardWizardBudgetOf(c);
  await expect(budget.reserve(firstWorld, { ...request, requestKey: 'today' })).rejects.toThrow('QA_TRIAL_PURCHASE_STOPPED');
  expect((await budget.audit(firstWorld)).committedMicroUsd).toBe(0);
  expect(await qaTrialStopped(db, state.trial)).toBe(false);
  await expect(budget.settle(otherWorld, request.requestKey, bill('synthetic-breach', 18_000_001)))
    .rejects.toMatchObject({ code: 'evidence_conflict' });
  await expect(qaWorkerPreflight(c, scope)).rejects.toThrow('QA_WORKER_SCOPE_UNVERIFIED');
  expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(false);
  expect(await qaTrialStopReason(db, state.trial)).toBe('BUDGET_EXCEEDED');
  expect(await qaTrialStopReason(db, state.trial, other.gameId)).toBe('BILLING_CONFLICT');
  expect(await qaTrialStopped(db, state.trial, f.gameId)).toBe(true);
  expect((await budget.audit(otherWorld)).settledMicroUsd).toBe(17_999_999);
});

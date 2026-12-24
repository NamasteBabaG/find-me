import type { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { qaGenerationIncident, qaProgressDeadline, QA_STALL_AFTER_MS } from '@/domain/generation/qa-generation-watch';
import { closeQaWorkerOutage, qaProgressWaits, qaWorkerOutageSince, recordQaProviderWait, recordQaTrafficWait, recordQaWorkerOutage } from '../qa-progress-waits';

const env = vi.hoisted(() => ({
  APP_ENV: 'qa', QA_IMAGE26_TRIAL: 'synthetictrial001', QA_WORKER_SETTLEMENT: 'v1',
}));
vi.mock('@/lib/env', () => ({ env: () => env }));

type Row = { id: string; actorType: string; actorId: string | null; action: string; entityType: string; entityId: string; metaJson: string | null };
type Db = Pick<Prisma.TransactionClient, 'auditLog'>;
function fakeAudit() {
  const rows = new Map<string, Row>();
  const match = (row: Row, where: Partial<Row>) => Object.entries(where)
    .every(([name, value]) => row[name as keyof Row] === value);
  // Each call can arrive from a different process, but all see the same
  // durable rows and CAS updates as the scheduler and watcher.
  const client = () => ({ auditLog: {
    findUnique: async ({ where }: { where: Pick<Row, 'id'> }) => rows.get(where.id) ?? null,
    upsert: async ({ where, create }: { where: Pick<Row, 'id'>; create: Omit<Row, 'actorId'> }) => {
      const existing = rows.get(where.id);
      if (existing) return existing;
      const row = { ...create, actorId: null };
      rows.set(row.id, row);
      return row;
    },
    updateMany: async ({ where, data }: { where: Row; data: Pick<Row, 'metaJson'> }) => {
      const row = rows.get(where.id);
      if (!row || !match(row, where)) return { count: 0 };
      rows.set(row.id, { ...row, ...data });
      return { count: 1 };
    },
    findMany: async ({ where }: { where: Partial<Row> & { OR: Partial<Row>[] } }) => {
      const { OR: scopes, ...audit } = where;
      return [...rows.values()].filter(row => match(row, audit) && scopes.some(scope => match(row, scope)));
    },
  } }) as unknown as Db;
  return { client, rows };
}

const minute = 60_000;
const paid = Date.UTC(2026, 0, 1);
const trial = 'synthetictrial001';
const game = 'synthetic-game';

beforeEach(() => {
  Object.assign(env, { APP_ENV: 'qa', QA_IMAGE26_TRIAL: trial, QA_WORKER_SETTLEMENT: 'v1' });
});

describe('durable QA worker outage clock', () => {
  it('extends one row through process restarts, then resumes the clock at exact standalone takeover', async () => {
    const f = fakeAudit();
    const since = paid + minute;
    for (let n = 0; n < 31; n++) await recordQaWorkerOutage(f.client(), trial, since + n * minute);
    const now = since + 30 * minute;
    const seen = await qaProgressWaits(f.client(), game, now, paid);
    expect(seen).toEqual([{ from: since, until: now + 2 * minute }]);
    expect(qaGenerationIncident({ gameStatus: 'TARGETS_GENERATING', lastProgressAt: paid, now, waits: seen })).toBeNull();
    expect(f.rows.size).toBe(1);
    expect(await qaWorkerOutageSince(f.client(), now)).toBe(since);
    expect(await qaWorkerOutageSince(f.client(), now + 2 * minute)).toBeNull();

    const takenOver = now + 500;
    env.QA_WORKER_SETTLEMENT = 'off';
    await closeQaWorkerOutage(f.client(), trial, takenOver);
    await closeQaWorkerOutage(f.client(), trial, takenOver + 1);
    expect(await qaWorkerOutageSince(f.client(), takenOver)).toBeNull();
    const after = await qaProgressWaits(f.client(), game, takenOver, paid);
    expect(after).toEqual([{ from: since, until: takenOver }]);
    const deadline = paid + QA_STALL_AFTER_MS + takenOver - since;
    expect(qaProgressDeadline(paid, after)).toBe(deadline);
    expect(qaGenerationIncident({ gameStatus: 'TARGETS_GENERATING', lastProgressAt: paid, now: deadline, waits: after }))
      .toMatchObject({ kind: 'STALLED' });
  });

  it('leaves an unobserved gap uncredited and cannot erase a stall that preceded an outage', async () => {
    const f = fakeAudit();
    const early = paid + minute;
    const late = paid + 21 * minute;
    await recordQaWorkerOutage(f.client(), trial, early);
    await recordQaWorkerOutage(f.client(), trial, late);
    const waits = await qaProgressWaits(f.client(), game, late, paid);
    expect(waits).toEqual([{ from: early, until: early + 2 * minute }, { from: late, until: late + 2 * minute }]);
    expect(qaProgressDeadline(paid, waits)).toBe(paid + QA_STALL_AFTER_MS + 2 * minute);
    expect(qaGenerationIncident({ gameStatus: 'TARGETS_GENERATING', lastProgressAt: paid, now: late, waits }))
      .toMatchObject({ kind: 'STALLED' });
    expect(f.rows.size).toBe(1);
  });

  it('counts one overlap with a traffic drain and excludes provider waits for other games', async () => {
    const f = fakeAudit();
    const worker = paid + minute;
    await recordQaWorkerOutage(f.client(), trial, worker);
    await recordQaProviderWait(f.client(), { gameId: game, reason: 'judge-capacity', from: paid + 2 * minute, until: paid + 6 * minute });
    await recordQaTrafficWait(f.client(), trial, 'b1c5da82-7625-4fd4-a247-75bdce3dd001', { from: paid + 3 * minute, until: paid + 5 * minute });
    const now = paid + 7 * minute;
    expect(qaProgressDeadline(paid, await qaProgressWaits(f.client(), game, now, paid))).toBe(paid + QA_STALL_AFTER_MS + 5 * minute);
    expect(qaProgressDeadline(paid, await qaProgressWaits(f.client(), 'other-game', now, paid))).toBe(paid + QA_STALL_AFTER_MS + 4 * minute);
  });

  it('observes a long absence in one interval and caps its cumulative progress credit at six hours', async () => {
    const f = fakeAudit();
    for (let n = 0; n < 365; n++) await recordQaWorkerOutage(f.client(), trial, paid + minute + n * minute);
    const now = paid + 365 * minute;
    const waits = await qaProgressWaits(f.client(), game, now, paid);
    expect(waits).toEqual([{ from: paid + minute, until: paid + 361 * minute }]);
    expect(f.rows.size).toBe(1);
    expect(JSON.parse(f.rows.values().next().value!.metaJson!).waits).toHaveLength(1);
    const deadline = paid + QA_STALL_AFTER_MS + 360 * minute;
    expect(qaProgressDeadline(paid, waits)).toBe(deadline);
    expect(qaGenerationIncident({ gameStatus: 'PAID', lastProgressAt: paid, now: deadline, waits }))
      .toMatchObject({ kind: 'STALLED' });
  });

  it('shares the six-hour allowance across provider delay, a partly overlapping worker outage and a drain', async () => {
    const f = fakeAudit();
    const providerStart = paid + minute;
    await recordQaProviderWait(f.client(), { gameId: game, reason: 'judge-capacity',
      from: providerStart, until: providerStart + 180 * minute });
    const outageStart = providerStart + 170 * minute;
    for (let n = 0; n < 205; n++) await recordQaWorkerOutage(f.client(), trial, outageStart + n * minute);
    const drainStart = providerStart + 250 * minute;
    await recordQaTrafficWait(f.client(), trial, 'b1c5da82-7625-4fd4-a247-75bdce3dd001',
      { from: drainStart, until: drainStart + 2 * minute });
    const deadline = paid + QA_STALL_AFTER_MS + 360 * minute;
    const waits = await qaProgressWaits(f.client(), game, outageStart + 205 * minute, paid);
    expect(qaProgressDeadline(paid, waits)).toBe(deadline);
    expect(qaGenerationIncident({ gameStatus: 'TARGETS_GENERATING', lastProgressAt: paid, now: deadline, waits }))
      .toMatchObject({ kind: 'STALLED' });
  });

  it('honors only opted-in QA observations and an exact SYSTEM receipt from the current trial', async () => {
    const f = fakeAudit(), now = paid + minute;
    env.QA_WORKER_SETTLEMENT = 'off';
    await recordQaWorkerOutage(f.client(), trial, now);
    expect(f.rows.size).toBe(0);
    env.QA_WORKER_SETTLEMENT = 'v1';
    await recordQaWorkerOutage(f.client(), 'anothertrial00001', now);
    expect(f.rows.size).toBe(0);
    await recordQaWorkerOutage(f.client(), trial, now);
    const saved = f.rows.values().next().value!;
    f.rows.set(saved.id, { ...saved, actorType: 'ADMIN' });
    expect(await qaProgressWaits(f.client(), game, now, paid)).toEqual([]);
    expect(await qaWorkerOutageSince(f.client(), now)).toBeNull();
    await expect(recordQaWorkerOutage(f.client(), trial, now)).rejects.toThrow('QA_PROGRESS_WAIT_CONFLICT');
    f.rows.set(saved.id, saved);
    env.APP_ENV = 'production';
    await recordQaWorkerOutage(f.client(), trial, now + minute);
    await closeQaWorkerOutage(f.client(), trial, now + minute);
    expect(f.rows.get(saved.id)).toEqual(saved);
    expect(await qaProgressWaits(f.client(), game, now, paid)).toEqual([]);
  });
});

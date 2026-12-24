import { createHash } from 'node:crypto';
import type { AuditLog, Prisma } from '@prisma/client';
import { z } from 'zod';
import { capQaProviderWaits, QA_PROVIDER_WAIT_DISCOUNT_MS, type QaProgressWait } from '@/domain/generation/qa-generation-watch';
import { env } from '@/lib/env';

const action = 'generation:qa-progress-wait/v1';
const trialId = z.string().regex(/^[a-z0-9]{16,48}$/);
const stamp = z.number().int().positive();
const interval = z.object({
  trial: trialId,
  reason: z.enum(['sandbox-traffic', 'image-capacity', 'judge-capacity']),
  from: stamp,
  until: stamp,
  owner: z.string().uuid().nullable(),
}).strict().refine(r => r.until > r.from && r.until - r.from <= QA_PROVIDER_WAIT_DISCOUNT_MS &&
  (r.owner !== null) === (r.reason === 'sandbox-traffic'));
type Wait = z.infer<typeof interval>;
type Db = Pick<Prisma.TransactionClient, 'auditLog'>;
type ProviderWaitReason = 'image-capacity' | 'judge-capacity';
const decode = (value: string | null) => {
  try { return interval.safeParse(JSON.parse(value ?? 'null')).data; }
  catch { return undefined; }
};

function identity(wait: Wait, gameId: string | null) {
  const key = createHash('sha256').update(JSON.stringify([
    wait.trial, gameId, wait.reason, wait.from, wait.owner, wait.owner === null ? wait.until : null,
  ])).digest('hex');
  return { id: 'aud_qa_wait_' + key, actorType: 'SYSTEM', action,
    entityType: gameId ? 'Game' : 'SyntheticTrial', entityId: gameId ?? wait.trial };
}

async function storeWait(tx: Db, wait: Wait, gameId: string | null) {
  const key = identity(wait, gameId), metaJson = JSON.stringify(wait);
  const row = await tx.auditLog.upsert({ where: { id: key.id }, update: {}, create: { ...key, metaJson } });
  if (row.actorType !== key.actorType || row.actorId !== null || row.action !== action ||
      row.entityType !== key.entityType || row.entityId !== key.entityId) throw Error('QA_PROGRESS_WAIT_CONFLICT');
  if (row.metaJson === metaJson) return;
  const saved = decode(row.metaJson);
  if (!saved || wait.owner === null || identity(saved, gameId).id !== key.id) throw Error('QA_PROGRESS_WAIT_CONFLICT');
  const updated = await tx.auditLog.updateMany({ where: { ...key, actorId: null, metaJson: row.metaJson }, data: { metaJson } });
  if (updated.count !== 1) throw Error('QA_PROGRESS_WAIT_CONFLICT');
}

/** Called in the same transaction that proves a capacity refusal and writes
 * its retry date. Repeated reads of that refusal cannot extend the interval. */
export async function recordQaProviderWait(tx: Db, input: QaProgressWait & { gameId: string; reason: ProviderWaitReason }) {
  const e = env();
  if (e.APP_ENV !== 'qa' || !e.QA_IMAGE26_TRIAL) return;
  const { gameId, ...wait } = input;
  if (!gameId) throw Error('QA_PROGRESS_WAIT_SCOPE');
  await storeWait(tx, interval.parse({ trial: e.QA_IMAGE26_TRIAL, owner: null, ...wait }), gameId);
}

/** Only the exact scheduler lease transaction may write or extend a drain. */
export function recordQaTrafficWait(tx: Db, trial: string, owner: string, wait: QaProgressWait) {
  return storeWait(tx, interval.parse({ trial, owner, reason: 'sandbox-traffic', ...wait }), null);
}

// Admit only the next short scheduler interval. Another observation must
// prove an extension, and real-worker takeover can truncate it immediately.
const WORKER_OBSERVATION_MS = 120_000;
const MAX_WORKER_INTERVALS = 360;
const outageInterval = z.strictObject({ from: stamp, until: stamp })
  .refine(wait => wait.until > wait.from);
const workerOutage = z.strictObject({
  trial: trialId, reason: z.literal('worker-outage'), open: z.boolean(),
  waits: z.array(outageInterval).max(MAX_WORKER_INTERVALS),
}).refine(value => (!value.open || value.waits.length > 0) &&
  value.waits.every((wait, i) => i === 0 || value.waits[i - 1]!.until <= wait.from));
type WorkerOutage = z.infer<typeof workerOutage>;
function decodeWorkerOutage(value: string | null) {
  try { return workerOutage.safeParse(JSON.parse(value ?? 'null')).data; }
  catch { return undefined; }
}

function outageIdentity(trial: string) {
  const key = createHash('sha256').update(trial).digest('hex');
  return { id: 'aud_qa_worker_outage_' + key, actorType: 'SYSTEM', action, entityType: 'SyntheticTrial', entityId: trial };
}

function authenticatedOutage(row: AuditLog, key: ReturnType<typeof outageIdentity>) {
  if (row.id !== key.id || row.actorType !== key.actorType || row.actorId !== null ||
      row.action !== key.action || row.entityType !== key.entityType || row.entityId !== key.entityId) return undefined;
  const saved = decodeWorkerOutage(row.metaJson);
  return saved?.trial === key.entityId ? saved : undefined;
}

async function changeWorkerOutage(tx: Db, trial: string, now: number, absent: boolean) {
  const e = env();
  if (e.APP_ENV !== 'qa' || e.QA_IMAGE26_TRIAL !== trial || absent && e.QA_WORKER_SETTLEMENT !== 'v1') return;
  trialId.parse(trial);
  stamp.parse(now + WORKER_OBSERVATION_MS);
  stamp.parse(now);
  const key = outageIdentity(trial);
  const empty: WorkerOutage = { trial, reason: 'worker-outage', open: false, waits: [] };
  const row = absent ? await tx.auditLog.upsert({ where: { id: key.id }, update: {}, create: { ...key, metaJson: JSON.stringify(empty) } })
    : await tx.auditLog.findUnique({ where: { id: key.id } });
  if (!row) return;
  const saved = authenticatedOutage(row, key);
  if (!saved) throw Error('QA_PROGRESS_WAIT_CONFLICT');
  const { waits } = saved, last = waits.at(-1);
  if (last && now < last.from) throw Error('QA_PROGRESS_WAIT_CLOCK');
  if (absent) {
    const mayExtend = saved.open && last && now <= last.until;
    if (mayExtend) {
      last.until = Math.max(last.until, now + WORKER_OBSERVATION_MS);
    } else {
      // Never bridge an unverified gap or discard history needed to read the
      // game's earlier milestones. Extreme churn gets normal stall handling.
      if (waits.length === MAX_WORKER_INTERVALS || last && now < last.until) return;
      waits.push({ from: now, until: now + WORKER_OBSERVATION_MS });
    }
  } else {
    if (!saved.open || !last) return;
    if (now === last.from) waits.pop();
    else last.until = Math.min(last.until, now);
  }
  const metaJson = JSON.stringify({ ...saved, open: absent });
  if (metaJson === row.metaJson) return;
  const updated = await tx.auditLog.updateMany({ where: { ...key, actorId: null, metaJson: row.metaJson }, data: { metaJson } });
  if (updated.count !== 1) throw Error('QA_PROGRESS_WAIT_CONFLICT');
}

/** Called with the same DB clock and in the same transaction that proved
 * the standalone scheduler absent and acquired the maintenance lease. */
export function recordQaWorkerOutage(tx: Db, trial: string, now: number) {
  return changeWorkerOutage(tx, trial, now, true);
}

/** Called in the fenced standalone worker's acquisition transaction. Retain
 * exactly the elapsed verified wait for subsequent progress reads. */
export function closeQaWorkerOutage(tx: Db, trial: string, now: number) {
  return changeWorkerOutage(tx, trial, now, false);
}

/** The current independently observed episode, for an operator alert. A
 * stale historical outage or an interval closed by the real worker is quiet. */
export async function qaWorkerOutageSince(db: Db, now: number) {
  const e = env(), trial = e.QA_IMAGE26_TRIAL;
  if (e.APP_ENV !== 'qa' || !trial || !stamp.safeParse(now).success) return null;
  const key = outageIdentity(trial);
  const row = await db.auditLog.findUnique({ where: { id: key.id } });
  const saved = row && authenticatedOutage(row, key);
  const interval = saved?.open ? saved.waits.at(-1) : undefined;
  return interval && interval.from <= now && now < interval.until && interval.until <= now + WORKER_OBSERVATION_MS
    ? interval.from : null;
}

/** The maintenance deployment shares the trial DB with the worker. It needs
 * neither the worker's meter file nor its credentials to read the pause. */
export async function qaProgressWaits(db: Db, gameId: string, now: number, paidAt = 0): Promise<QaProgressWait[]> {
  const e = env(), trial = e.QA_IMAGE26_TRIAL;
  if (e.APP_ENV !== 'qa' || !trial) return [];
  const rows = await db.auditLog.findMany({ where: { actorType: 'SYSTEM', actorId: null, action,
    OR: [{ entityType: 'SyntheticTrial', entityId: trial }, { entityType: 'Game', entityId: gameId }] },
    select: { id: true, entityType: true, metaJson: true } });
  const traffic: QaProgressWait[] = [], provider: QaProgressWait[] = [];
  const outageKey = outageIdentity(trial);
  const outage: QaProgressWait[] = [];
  for (const row of rows) {
    if (row.id === outageKey.id && row.entityType === outageKey.entityType) {
      const saved = decodeWorkerOutage(row.metaJson);
      if (saved?.trial === trial)
        outage.push(...saved.waits.filter(wait => wait.from <= now && wait.until <= now + WORKER_OBSERVATION_MS));
      continue;
    }
    const wait = decode(row.metaJson);
    if (!wait || wait.trial !== trial || wait.from > now ||
        (row.entityType === 'SyntheticTrial') !== (wait.reason === 'sandbox-traffic') ||
        row.id !== identity(wait, row.entityType === 'Game' ? gameId : null).id) continue;
    (wait.reason === 'sandbox-traffic' ? traffic : provider).push({ from: wait.from, until: wait.until });
  }
  // Preserve observations for diagnostics. Overlapping and successive causes
  // share one allowance on each game's progress clock.
  return capQaProviderWaits(paidAt, [...traffic, ...outage, ...provider]);
}

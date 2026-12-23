import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { capQaProviderWaits, QA_PROVIDER_WAIT_DISCOUNT_MS, type QaProgressWait } from '@/domain/generation/qa-generation-watch';
import { env } from '@/lib/env';

const action = 'generation:qa-progress-wait/v1';
const interval = z.object({
  trial: z.string().regex(/^[a-z0-9]{16,48}$/),
  reason: z.enum(['sandbox-traffic', 'image-capacity', 'judge-capacity']),
  from: z.number().int().positive(),
  until: z.number().int().positive(),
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

/** The maintenance deployment shares the trial DB with the worker. It needs
 * neither the worker's meter file nor its credentials to read the pause. */
export async function qaProgressWaits(db: Db, gameId: string, now: number, paidAt = 0): Promise<QaProgressWait[]> {
  const e = env(), trial = e.QA_IMAGE26_TRIAL;
  if (e.APP_ENV !== 'qa' || !trial) return [];
  const rows = await db.auditLog.findMany({ where: { actorType: 'SYSTEM', actorId: null, action,
    OR: [{ entityType: 'SyntheticTrial', entityId: trial }, { entityType: 'Game', entityId: gameId }] },
    select: { id: true, entityType: true, metaJson: true } });
  const traffic: QaProgressWait[] = [], provider: QaProgressWait[] = [];
  for (const row of rows) {
    const wait = decode(row.metaJson);
    if (!wait || wait.trial !== trial || wait.from > now ||
        (row.entityType === 'SyntheticTrial') !== (wait.reason === 'sandbox-traffic') ||
        row.id !== identity(wait, row.entityType === 'Game' ? gameId : null).id) continue;
    (wait.reason === 'sandbox-traffic' ? traffic : provider).push({ from: wait.from, until: wait.until });
  }
  return [...traffic, ...capQaProviderWaits(paidAt, provider)];
}

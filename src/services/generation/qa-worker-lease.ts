import { retryDatabaseWrite, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { createHmac, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { QA_WIZARD_MOCK_STYLE } from '@/domain/generation/qa-wizard-mock';
import { verifiedRetryOrder, spendAllowedFor } from '@/domain/spend-policy';
import { env, spendGuard } from '@/lib/env';
import type { Container } from '../container';
import { CRON_HEARTBEAT_FRESH_MS, CRON_HEARTBEAT_ID } from '../jobs-heartbeat.service';
import { qaWorkerDeployment } from './qa-worker-gate';
import type { DiscoveryHealth } from './qa-worker-loop';
import { image26EnrollmentOf, image26TrialGameIds } from './image26-enrollment';
import type { QaProgressWait } from '@/domain/generation/qa-generation-watch';
import { qaSandboxTrafficSample } from './qa-sandbox-traffic';
import { closeQaWorkerOutage, recordQaTrafficWait, recordQaWorkerOutage } from './qa-progress-waits';

export const QA_WORKER_LEASE_ID = 'aud_qa_generation_worker_v1';
const identity = { id: QA_WORKER_LEASE_ID, actorType: 'SYSTEM', action: 'jobs:qa-generation-worker',
  entityType: 'System', entityId: 'qa-generation-worker' };
const ttl = 120_000;
export type QaWorkerScope = { mode: 'simulation' | 'authorized-qa'; commit: string };

// Only transient, lease-specific tags go in the scheduler row. No order,
// owner, child or source identifiers or synthetic digests leave this process.
function gameTag(owner: string, game: string, source: string) {
  const settings = env();
  // A mismatched web/worker signing secret produces unusable game links.
  // Bind readiness to the shared signer without persisting a key or a link.
  return createHmac('sha256', settings.SESSION_SECRET)
    .update(JSON.stringify(['qa-worker/lease/v2', owner, game, source, settings.QA_IMAGE26_SYNTHETIC_SHA256])).digest('hex');
}

function validLease(value: unknown): value is { version: 1; owner: string; at: number; expiresAt: number;
    mode: string; commit: string; trial: string | null; sourceTag?: string; discoveredAt: number | null; games: string[] } {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return row.version === 1 && typeof row.owner === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.owner) &&
    (row.mode === 'simulation' || row.mode === 'authorized-qa') &&
    typeof row.commit === 'string' && /^[a-f0-9]{40}$/.test(row.commit) &&
    (row.mode === 'simulation' ? row.trial === null : typeof row.trial === 'string' && /^[a-z0-9]{16,48}$/.test(row.trial)) &&
    Number.isSafeInteger(row.at) && Number.isSafeInteger(row.expiresAt) && Number(row.at) > 0 &&
    Number(row.expiresAt) - Number(row.at) === ttl &&
    (row.discoveredAt === null || Number.isSafeInteger(row.discoveredAt) && Number(row.discoveredAt) <= Number(row.at)) &&
    Array.isArray(row.games) && (row.mode === 'simulation' || row.games.length <= 3) &&
    row.games.every((tag: unknown) => typeof tag === 'string' && /^[a-f0-9]{64}$/.test(tag)) &&
    new Set(row.games).size === row.games.length;
}

function healthyLease(raw: unknown, scope: QaWorkerScope, now: number) {
  if (!validLease(raw) || raw.mode !== scope.mode || raw.commit !== scope.commit ||
      raw.trial !== (env().QA_IMAGE26_TRIAL ?? null) || raw.sourceTag !== gameTag(raw.owner, '', '') ||
      raw.at > now || now >= raw.expiresAt || now - raw.at >= 60_000 ||
      raw.discoveredAt === null || now - raw.discoveredAt >= ttl) return null;
  return raw;
}

/** One scheduler lookup for a family, followed by a batch ownership and
 * payment check. A healthy worker never speaks for unrelated QA orders. */
export async function qaWorkerCoveredGames(db: Pick<Prisma.TransactionClient, 'auditLog' | 'game' | 'asset'>,
    requested: readonly string[], now: number) {
  const eligible = new Set<string>();
  const settings = env();
  const simulation = settings.QA_WIZARD_MOCK === 'on';
  const current = qaWorkerDeployment(simulation ? 'simulation' : 'authorized-qa');
  if (!current || !requested.length || !Number.isSafeInteger(now)) return eligible;
  const row = await db.auditLog.findFirst({ where: { ...identity, actorId: null }, select: { metaJson: true } });
  const lease = healthyLease(JSON.parse(row?.metaJson ?? 'null'), current, now);
  if (!lease?.games.length) return eligible;
  const seats = simulation ? requested : await image26TrialGameIds(db);
  const ids = requested.filter(id => seats.includes(id));
  if (!ids.length) return eligible;
  const games = await db.game.findMany({ where: { id: { in: ids }, deletedAt: null, paidAt: { not: null },
    styleVersion: simulation ? QA_WIZARD_MOCK_STYLE : 'local-patch-world-v1',
    status: { in: ['PAID', 'AVATAR_GENERATING', 'TARGETS_GENERATING', 'SCENES_COMPOSING', 'NEEDS_REGENERATION', 'GENERATION_FAILED'] } },
    select: { id: true, ownerId: true, owner: { select: { email: true } },
      childProfile: { select: { ownerId: true, deletedAt: true, originalPhotoAssetId: true } },
      orders: { select: { userId: true, provider: true, providerPaymentId: true, paymentStatus: true,
        paidAt: true, refundedAt: true, events: { select: { provider: true, providerEventId: true, kind: true } } } },
    } });
  const sources = games.flatMap(g => g.childProfile?.originalPhotoAssetId ? [g.childProfile.originalPhotoAssetId] : []);
  if (!sources.length) return eligible;
  const available = new Map((await db.asset.findMany({ where: { id: { in: sources }, deletedAt: null,
    type: 'ORIGINAL_PHOTO', visibility: 'PRIVATE', status: 'READY' }, select: { id: true, ownerId: true } }))
    .map(asset => [asset.id, asset.ownerId]));
  await Promise.all(games.map(async game => {
    const child = game.childProfile;
    if (!game.ownerId || !game.owner || !child || child.deletedAt || child.ownerId !== game.ownerId ||
        !child.originalPhotoAssetId || available.get(child.originalPhotoAssetId) !== game.ownerId ||
        !lease.games.includes(gameTag(lease.owner, game.id, child.originalPhotoAssetId)) ||
        !spendAllowedFor(spendGuard(), game.owner.email) || !verifiedRetryOrder(game.orders, game.ownerId, 'mock')) return;
    if (!simulation && (await image26EnrollmentOf(db, game.id))?.trial !== settings.QA_IMAGE26_TRIAL) return;
    eligible.add(game.id);
  }));
  return eligible;
}

// Compare both schedulers with the DB clock. These expressions have no table
// references. All schema-qualified data access goes through Prisma.
async function admissionTime(tx: Prisma.TransactionClient, sqlite: boolean) {
  const clock = sqlite
    ? await tx.$queryRaw<{ ms: bigint }[]>`SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS ms`
    : await tx.$queryRaw<{ ms: bigint }[]>`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms`;
  const now = Number(clock[0]?.ms);
  if (!Number.isSafeInteger(now) || now <= 0) return null;
  // Only the generation tick writes this heartbeat. Maintenance can keep
  // handling unrelated sweeps without starving the independent worker.
  const cron = await tx.auditLog.findUnique({ where: { id: CRON_HEARTBEAT_ID }, select: { actorType: true, metaJson: true } });
  if (cron) {
    const heartbeat = JSON.parse(cron.metaJson ?? 'null');
    if (cron.actorType !== 'SYSTEM' || heartbeat?.version !== 'jobs-cron-heartbeat/v1' ||
        !Number.isSafeInteger(heartbeat.at) || now - heartbeat.at < CRON_HEARTBEAT_FRESH_MS) return null;
  }
  return now;
}

/** Occupancy alone does not indicate healthy work. This read-only check
 * neither acquires a lease nor refreshes a stopped process. */
export function qaWorkerRuntimeStatus(c: Pick<Container, 'db' | 'databaseUrl'>, scope?: QaWorkerScope) {
  return withTransactionRetry(c.db, async tx => {
    const now = await admissionTime(tx, c.databaseUrl?.startsWith('file:') === true);
    if (!now) return { scheduler: 'tick-blocked', workerReady: false };
    const row = await tx.auditLog.findUnique({ where: { id: identity.id } });
    if (!row) return { scheduler: 'available', workerReady: false };
    if (row.action !== identity.action || row.actorType !== identity.actorType || row.actorId !== null ||
        row.entityType !== identity.entityType || row.entityId !== identity.entityId)
      return { scheduler: 'invalid-lease', workerReady: false };
    if (row.metaJson === null) return { scheduler: 'available', workerReady: false };
    let prior: unknown;
    try { prior = JSON.parse(row.metaJson); } catch { return { scheduler: 'invalid-lease', workerReady: false }; }
    if (!validLease(prior) || prior.at > now) return { scheduler: 'invalid-lease', workerReady: false };
    return { scheduler: prior.expiresAt > now ? 'occupied' : 'available',
      workerReady: !!scope && qaWorkerDeployment(scope.mode)?.commit === scope.commit && !!healthyLease(prior, scope, now) };
  });
}

export async function qaWorkerAvailability(c: Pick<Container, 'db' | 'databaseUrl'>) {
  return (await qaWorkerRuntimeStatus(c)).scheduler;
}

/** This lock covers scheduler admission only. No job lease, purchase or mail
 * receipt is edited here. Transactions never wait for a provider. */
export async function acquireQaWorkerLease(c: Pick<Container, 'db' | 'databaseUrl'>, scope: QaWorkerScope,
    purpose: 'standalone' | 'settlement' = 'standalone') {
  const owner = randomUUID();
  const sqlite = c.databaseUrl?.startsWith('file:') === true;
  let held: string | null = null;
  const trial = env().QA_IMAGE26_TRIAL ?? null;
  if (purpose === 'settlement' && (scope.mode !== 'authorized-qa' || !trial || env().QA_WORKER_SETTLEMENT !== 'v1')) return null;
  const covered = new Map<string, string>();
  let discoveredAt: number | null = null;
  let trafficWait: QaProgressWait | null = null;

  async function refresh(initial: boolean, scan?: DiscoveryHealth) {
    const savedLease = await withTransactionRetry(c.db, async tx => {
      if (initial) await tx.auditLog.upsert({ where: { id: identity.id }, update: {}, create: identity });
      const row = await tx.auditLog.findFirst({ where: { ...identity, actorId: null }, select: { metaJson: true } });
      if (!row || (!initial && (!held || row.metaJson !== held))) return null;
      const now = await admissionTime(tx, sqlite);
      if (!now) return null;
      if (row.metaJson !== null) {
        const prior = JSON.parse(row.metaJson);
        if (!validLease(prior) || prior.at > now ||
            (initial ? prior.expiresAt > now : prior.owner !== owner || prior.expiresAt <= now)) return null;
      }
      const nextDiscovery = scan ? (scan.ok ? now : null) : discoveredAt;
      const games = nextDiscovery === null ? [] : [...covered]
        .filter(([id]) => !scan || scan.active.includes(id)).map(([, tag]) => tag);
      const metaJson = JSON.stringify({ version: 1, owner, ...scope, trial, sourceTag: gameTag(owner, '', ''), at: now, expiresAt: now + ttl,
        discoveredAt: nextDiscovery, games });
      const saved = await tx.auditLog.updateMany({ where: { ...identity, metaJson: row.metaJson }, data: { metaJson } });
      if (saved.count !== 1) return null;
      let nextTrafficWait = trafficWait;
      if (scope.mode === 'authorized-qa' && trial && purpose === 'settlement') {
        await recordQaWorkerOutage(tx, trial, now);
      } else if (scope.mode === 'authorized-qa' && trial) {
        if (initial) await closeQaWorkerOutage(tx, trial, now);
        const meter = await qaSandboxTrafficSample();
        if (meter?.draining && meter.deadline * 1000 > now) {
          // Don't bridge an expired interval after the meter or the worker
          // was unavailable. A new lease starts a new fenced interval.
          nextTrafficWait = { from: trafficWait && trafficWait.until >= now ? trafficWait.from : now,
            until: Math.min(now + ttl, meter.deadline * 1000) };
          await recordQaTrafficWait(tx, trial, owner, nextTrafficWait);
        } else if (meter && trafficWait && trafficWait.until > now) {
          await recordQaTrafficWait(tx, trial, owner, { ...trafficWait, until: Math.max(now, trafficWait.from + 1) });
          nextTrafficWait = null;
        }
      }
      return { metaJson, nextDiscovery, nextTrafficWait };
    });
    if (!savedLease) return null;
    trafficWait = savedLease.nextTrafficWait;
    if (scan) {
      discoveredAt = savedLease.nextDiscovery;
      for (const id of covered.keys()) if (!scan.ok || !scan.active.includes(id)) covered.delete(id);
    }
    return savedLease.metaJson;
  }

  held = await refresh(true);
  if (!held) return null;
  // A heartbeat changes the exact CAS token even for the same owner.
  // Serialize local reads and renewals until COMMIT and the in-memory
  // handoff both finish. Other processes must still match the full token.
  let closed = false;
  let tail = Promise.resolve();
  function ordered<T>(work: () => Promise<T>) {
    const next = tail.then(work);
    tail = next.then(() => undefined, () => undefined);
    return next;
  }
  return {
    async fence(tx: Prisma.TransactionClient) {
      const snapshot = held;
      if (closed || !snapshot) throw Error('QA_WORKER_LEASE_LOST');
      const now = await admissionTime(tx, sqlite);
      if (now === null || JSON.parse(snapshot).expiresAt <= now) throw Error('QA_WORKER_LEASE_LOST');
      const row = await tx.auditLog.updateMany({ where: { ...identity, metaJson: snapshot }, data: { metaJson: snapshot } });
      if (row.count !== 1) throw Error('QA_WORKER_LEASE_LOST');
    },
    async current() {
      if (closed || !held) return false;
      return ordered(async () => {
        if (closed || !held) return false;
        const snapshot = held;
        const valid = await withTransactionRetry(c.db, async tx => {
          const row = await tx.auditLog.findFirst({ where: { ...identity, metaJson: snapshot }, select: { metaJson: true } });
          const now = await admissionTime(tx, sqlite);
          return !!row && !!now && JSON.parse(snapshot).expiresAt > now;
        });
        return !closed && held === snapshot && valid;
      });
    },
    admitted(id: string, source: string) {
      if (held && discoveredAt !== null) covered.set(id, gameTag(owner, id, source));
    },
    forget(id: string) { covered.delete(id); },
    async renew(scan?: DiscoveryHealth) {
      if (closed || !held) return false;
      return ordered(async () => {
        if (closed || !held) return false;
        held = await refresh(false, scan);
        return !closed && held !== null;
      });
    },
    async release() {
      closed = true;
      return ordered(async () => {
        if (!held) return;
        const metaJson = held;
        held = null;
        await retryDatabaseWrite(() => c.db.auditLog.updateMany({ where: { ...identity, metaJson }, data: { metaJson: null } }));
      });
    },
  };
}

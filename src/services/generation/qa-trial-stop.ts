import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma } from '@prisma/client';
import { isQaPlannerStop, QA_PLANNER_NO_PATH, qaGenerationIncident, QA_ACTIVE_GAME_STATES, QA_STALL_AFTER_MS,
  qaTrialOperatorsConfigured, type QaGenerationIncident } from '@/domain/generation/qa-generation-watch';
import { auditWorldBudget } from '@/domain/generation/world-budget';
import { spendAllowedFor, verifiedRetryOrder } from '@/domain/spend-policy';
import { retainedPurchaseKeysFor } from '@/infra/db/prisma-retained-purchase-store';
import { PrismaWorldBudgetStore } from '@/infra/db/prisma-world-budget-store';
import { retryDatabaseWrite } from '@/infra/db/retry-write-conflict';
import { env, spendGuard } from '@/lib/env';
import { image26TrialGameIds } from './image26-enrollment';
import { WORLD_COST_RULE_CEILING_MICRO_USD as trialCap } from './world-cost-rule';

type Db = Prisma.TransactionClient;
type Stop = { kind: QaGenerationIncident['kind'] | 'AUTHORITY' | 'BILLING_CONFLICT' | 'BILLING_OVERRUN' | 'BUDGET_EXCEEDED'; gameId?: string };
export const QA_TRIAL_STOP = 'generation:trial26-purchases-stopped/v1';
const stopId = (trial: string) => 'aud_trial26_stop_' + trial;
const scheduler = new AsyncLocalStorage<{ trial: string; current: () => Promise<boolean> }>();
const stopping = new WeakMap<object, Map<string, { reason: Stop; stored: boolean }>>();

export function withQaTrialAuthority<T>(trial: string, current: () => Promise<boolean>, work: () => Promise<T>) {
  return scheduler.run({ trial, current }, work);
}

// The original hold is immutable and survives takeover, notification failure,
// a later successful GET, a repaired job and the removal of a single game.
// An unreadable or conflicting record also closes admission.
export async function qaTrialStopped(db: Pick<Db, 'auditLog'>, trial: string) {
  if (stopping.get(db)?.has(trial)) return true;
  const held = await db.auditLog.findUnique({ where: { id: stopId(trial) }, select: { id: true } });
  return !!held || !!stopping.get(db)?.has(trial);
}

export async function stopQaTrial(db: Pick<Db, 'auditLog'>, trial: string, trigger: Stop) {
  // Block local sends before waiting for a connection. Never write this inside
  // a purchase transaction that will roll back when the purchase is refused.
  if (!/^[a-z0-9]{16,48}$/.test(trial)) throw Error('QA_TRIAL_ID_INVALID');
  let stopped = stopping.get(db);
  if (!stopped) stopping.set(db, stopped = new Map());
  const latch = stopped.get(trial) ?? { reason: trigger, stored: false };
  if (latch.stored) return;
  stopped.set(trial, latch);
  const id = stopId(trial);
  try {
    await retryDatabaseWrite(() => db.auditLog.upsert({ where: { id }, update: {}, create: {
      id, actorType: 'SYSTEM', action: QA_TRIAL_STOP, entityType: 'SyntheticTrial', entityId: trial,
      metaJson: JSON.stringify({ kind: latch.reason.kind, gameId: latch.reason.gameId ?? null }),
    } }));
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'P2002' &&
        await db.auditLog.findUnique({ where: { id }, select: { id: true } }))) throw error;
  }
  latch.stored = true;
}

// Calendar shared with the independent notice clock. Only a paid, retained
// result or an actual identity/board output resets it. Polls never do.
async function receipts(db: Db, gameId: string) {
  const worldId = gameId + ':board-wizard';
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
  if (!ledger || ledger.snapshot.worldId !== worldId) return null;
  const audit = auditWorldBudget(ledger.snapshot, trialCap);
  const settled = ledger.snapshot.requests.filter(r => r.state === 'settled' && r.evidence.amountMicroUsd > 0)
    .map(r => r.requestKey);
  const latest = settled.length && await db.fileBlob.findFirst({
    where: { key: { in: retainedPurchaseKeysFor(worldId, settled) } },
    orderBy: { createdAt: 'desc' }, select: { createdAt: true },
  });
  return { at: latest ? latest.createdAt.getTime() : 0, unknown: audit.unknownRequestKeys.length,
    pending: audit.pendingRequestKeys.length, remainingMicroUsd: audit.remainingMicroUsd };
}

export async function qaTrialProgress(db: Db, gameId: string, ownerId: string, identityAssetId: string | null,
    paidAt: number, notification = false) {
  // The local patch renderer stores a real crop at GENERATED. Both it and
  // APPROVED can then receive metadata changes without a new image or bill.
  const rows = await db.targetVariantAsset.findMany({ where: { targetInstance: { gameScene: { gameId } },
    variant: 'A', status: { in: ['GENERATED', 'APPROVED'] }, assetId: { not: null } },
    select: { status: true, assetId: true } });
  const sprites = rows.map(r => r.assetId).filter((id): id is string => !!id);
  const newest = (identityAssetId || sprites.length) && await db.asset.findFirst({
    where: { ownerId, deletedAt: null, status: 'READY', OR: [
      ...(identityAssetId ? [{ id: identityAssetId, type: 'IDENTITY_SHEET', visibility: 'PRIVATE' }] : []),
      { id: { in: sprites }, type: 'TARGET_SPRITE', visibility: 'GAME', providerRequestId: gameId },
    ] },
    orderBy: { createdAt: 'desc' }, select: { createdAt: true },
  });
  const approved = rows.filter(r => r.status === 'APPROVED');
  const output = Math.max(paidAt, newest ? newest.createdAt.getTime() : 0);
  // A recent output already rules out a stall. Avoid parsing a board's
  // entire ledger at every send. The watch still reports the latest bill.
  const ledger = notification ? await receipts(db, gameId).catch(() => null)
    : Date.now() - output < QA_STALL_AFTER_MS ? null : await receipts(db, gameId);
  return { ledger, approved: approved.length, progress: Math.max(output, ledger?.at ?? 0) };
}

async function inspectSeats(db: Db, trial: string, requiredId?: string): Promise<Stop | null> {
  const settings = env();
  if (settings.APP_ENV !== 'qa' || settings.QA_IMAGE26_TRIAL !== trial || settings.GENERATION_ENABLED !== 'on' ||
      settings.GENERATION_PROVIDER !== 'openai' || settings.PAYMENT_PROVIDER !== 'mock' ||
      !qaTrialOperatorsConfigured(settings.ALERT_EMAILS)) return { kind: 'AUTHORITY' };
  const ids = await image26TrialGameIds(db);
  if (requiredId && !ids.includes(requiredId)) return { kind: 'AUTHORITY', gameId: requiredId };
  if (!ids.length) return null;
  const games = await db.game.findMany({ where: { id: { in: ids } }, select: {
    id: true, status: true, ownerId: true, paidAt: true, readyAt: true, deliveredAt: true, deletedAt: true,
    owner: { select: { email: true } },
    childProfile: { select: { identityAssetId: true, originalPhotoAssetId: true, ownerId: true, deletedAt: true } },
    orders: { select: { userId: true, provider: true, providerPaymentId: true, paymentStatus: true, paidAt: true, refundedAt: true,
      events: { select: { kind: true, provider: true, providerEventId: true } } } },
    jobs: { select: { id: true, status: true, currentStep: true } },
  } });
  if (games.length !== ids.length) return { kind: 'AUTHORITY' };
  for (const game of games) {
    const gameId = game.id;
    // A sealed but unpaid checkout has no purchase authority to withdraw.
    if (!game.paidAt && !game.orders.some(o => o.paidAt || o.paymentStatus === 'PAID') &&
        ['PACKAGE_SELECTED', 'CHECKOUT_PENDING', 'PAYMENT_FAILED'].includes(game.status)) continue;
    const order = game.orders[0], child = game.childProfile;
    if (!game.ownerId || !game.paidAt || !order?.paidAt || game.deletedAt || !game.owner ||
        !spendAllowedFor({ ...spendGuard(), realGeneration: true }, game.owner.email) ||
        !verifiedRetryOrder(game.orders, game.ownerId, 'mock')) return { kind: 'AUTHORITY', gameId };
    if (game.readyAt && ['READY', 'DELIVERED'].includes(game.status)) continue;
    if (game.deliveredAt || game.readyAt || !QA_ACTIVE_GAME_STATES.some(s => s === game.status) ||
        !child?.originalPhotoAssetId || child.deletedAt || child.ownerId !== game.ownerId)
      return { kind: 'AUTHORITY', gameId };
    const job = game.jobs.find(j => j.id === 'job_' + gameId);
    if (isQaPlannerStop(job?.currentStep))
      return { kind: job?.currentStep === QA_PLANNER_NO_PATH ? 'NO_PATH' : 'FAULT', gameId };
    const paidAt = Math.max(game.paidAt.getTime(), order.paidAt.getTime());
    const now = Date.now();
    // Avoid loading retained receipt keys while even the oldest possible
    // progress timestamp is recent. FAILED and planner stops never wait.
    const immediate = qaGenerationIncident({ gameStatus: game.status, job, lastProgressAt: paidAt, now });
    if (immediate && immediate.kind !== 'STALLED') return { kind: immediate.kind, gameId };
    if (now - paidAt < QA_STALL_AFTER_MS) continue;
    const { progress } = await qaTrialProgress(db, gameId, game.ownerId, child.identityAssetId, paidAt);
    const incident = qaGenerationIncident({ gameStatus: game.status, job, lastProgressAt: progress, now: Date.now() });
    if (incident) return { kind: incident.kind, gameId };
  }
  // A different worker can settle a charge after scheduler admission, even
  // after this game's financial check. Recheck all sealed wallets immediately
  // before dispatch. Pending and unknown reserves retain their existing rules.
  const store = PrismaWorldBudgetStore.forReadOnlyTransaction(db);
  for (const gameId of ids) {
    const wallet = await store.read(gameId + ':board-wizard');
    if (!wallet) continue; // A checkout may not yet have made its first claim.
    const audit = auditWorldBudget(wallet.snapshot, trialCap);
    if (audit.conflictRequestKeys.length) return { kind: 'BILLING_CONFLICT', gameId };
    if (audit.overCapMicroUsd) return { kind: 'BUDGET_EXCEEDED', gameId };
    if (audit.overrunRequestKeys.length) return { kind: 'BILLING_OVERRUN', gameId };
  }
  return null;
}

/** For new spending only. Run outside the claim transaction and after every
 * slow preflight. A different worker may have stopped the trial in the gap. */
export async function qaTrialPurchasesOpen(db: Db, trial: string, gameId?: string): Promise<boolean> {
  const local = stopping.get(db)?.get(trial);
  if (local) {
    if (!local.stored) await stopQaTrial(db, trial, local.reason);
    return false;
  }
  const active = scheduler.getStore();
  const reason = active && (active.trial !== trial || gameId && !await active.current())
    ? { kind: 'AUTHORITY' as const, gameId } : await retryDatabaseWrite(() => inspectSeats(db, trial, gameId));
  if (reason) {
    await stopQaTrial(db, trial, reason);
    return false;
  }
  return !await retryDatabaseWrite(() => qaTrialStopped(db, trial));
}

export async function requireQaTrialSend(db: Db, trial: string, gameId: string) {
  if (!await qaTrialPurchasesOpen(db, trial, gameId)) throw Error('QA_TRIAL_PURCHASE_STOPPED');
}

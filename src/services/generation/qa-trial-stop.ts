import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { OWNER_ART_DECIDED, ownerAnsweredAt, ownerArtProof, ownerArtWaitActive, parseOwnerArtAudit } from './owner-art-choice-record';
import { isQaPlannerStop, QA_PLANNER_NO_PATH, qaGenerationIncident, QA_ACTIVE_GAME_STATES, QA_STALL_AFTER_MS,
  QA_AVATAR_CAPACITY_EXPIRED, qaAvatarCapacityDeadline, qaPaidAt, qaProgressDeadline, qaTrialOperatorsConfigured, type QaProgressWait } from '@/domain/generation/qa-generation-watch';
import { auditWorldBudget, type WorldBudgetSnapshot } from '@/domain/generation/world-budget';
import { spendAllowedFor, verifiedRetryOrder } from '@/domain/spend-policy';
import { QA_HIDE_PUBLICATION, QA_IDENTITY_SELECTION, qaMilestones, type QaOwnerArtResume } from '@/domain/generation/qa-progress';
import { PrismaWorldBudgetStore } from '@/infra/db/prisma-world-budget-store';
import { retryDatabaseWrite } from '@/infra/db/retry-write-conflict';
import { env, spendGuard } from '@/lib/env';
import { image26TrialGameIds } from './image26-enrollment';
import { dailyGenerationSpend } from './daily-generation-spend';
import { qaProgressWaits } from './qa-progress-waits';
import { observeAvatarCapacity, type AvatarCapacityState } from './local-patch-image-capacity';
import { WORLD_COST_RULE_CEILING_MICRO_USD as trialCap } from './world-cost-rule';

type Db = Prisma.TransactionClient;
const stopKinds = ['HOLD', 'FAULT', 'NO_PATH', 'STALLED', QA_AVATAR_CAPACITY_EXPIRED, 'AUTHORITY', 'BILLING_CONFLICT', 'BILLING_OVERRUN', 'BUDGET_EXCEEDED'] as const;
export type QaTrialStopKind = typeof stopKinds[number];
type Stop = { kind: QaTrialStopKind; gameId?: string };
export const QA_TRIAL_STOP = 'generation:trial26-purchases-stopped/v1';
// Old whole-trial records sometimes named the triggering game in metaJson.
// Their original primary key (not their metadata) still stops every seat.
const stopId = (trial: string, gameId?: string) => gameId === undefined ? 'aud_trial26_stop_' + trial
  : 'aud_trial26_game_stop_' + createHash('sha256').update(JSON.stringify([trial, gameId])).digest('hex');
const scheduler = new AsyncLocalStorage<{ trial: string; current: () => Promise<boolean> }>();
const stopping = new WeakMap<object, Map<string, { reason: Stop; stored: boolean }>>();

export function withQaTrialAuthority<T>(trial: string, current: () => Promise<boolean>, work: () => Promise<T>) {
  return scheduler.run({ trial, current }, work);
}

// The original hold is immutable and survives takeover, notification failure,
// a later successful GET, a repaired job and the removal of a single game.
// An unreadable or conflicting record also closes admission.
export async function qaTrialStopped(db: Pick<Db, 'auditLog'>, trial: string | null, gameId?: string) {
  // image26-production/v1: an enrollment without a trial holds no trial seat, so every trial-only path stays closed.
  if (trial === null) return true;
  const global = stopId(trial), seat = stopId(trial, gameId);
  const closed = () => !!(stopping.get(db)?.has(global) || stopping.get(db)?.has(seat));
  if (closed() || gameId !== undefined && !gameId) return true;
  const held = gameId === undefined
    ? await db.auditLog.findUnique({ where: { id: global }, select: { id: true } })
    : await db.auditLog.findFirst({ where: { id: { in: [global, seat] } }, select: { id: true } });
  return !!held || closed();
}

/** Notification evidence is stricter than admission. An occupied key always
 * blocks spending, but only an exact, immutable SYSTEM record explains why.
 * Callers explicitly choose the game or trial key. No fallback between them. */
export async function qaTrialStopReason(db: Pick<Db, 'auditLog'>, trial: string, gameId?: string): Promise<QaTrialStopKind | null> {
  if (!/^[a-z0-9]{16,48}$/.test(trial) || gameId !== undefined && !gameId) return null;
  const id = stopId(trial, gameId);
  const row = await db.auditLog.findUnique({ where: { id } });
  if (!row || row.id !== id || row.actorType !== 'SYSTEM' || row.actorId !== null || row.action !== QA_TRIAL_STOP ||
      row.entityType !== 'SyntheticTrial' || row.entityId !== trial || !row.metaJson) return null;
  let data: unknown;
  try { data = JSON.parse(row.metaJson); } catch { return null; }
  if (!data || typeof data !== 'object' || !('gameId' in data) || !('kind' in data)) return null;
  const { gameId: source, kind } = data;
  if (gameId !== undefined ? source !== gameId : source !== null && (typeof source !== 'string' || !source)) return null;
  if (row.metaJson !== JSON.stringify({ kind, gameId: source })) return null;
  return stopKinds.find(k => k === kind) ?? null;
}

function validateStop(trial: string, trigger: Stop) {
  if (!/^[a-z0-9]{16,48}$/.test(trial) || !stopKinds.includes(trigger.kind) || trigger.gameId !== undefined && !trigger.gameId)
    throw Error('QA_TRIAL_ID_INVALID');
}

async function writeStop(db: Pick<Db, 'auditLog'>, trial: string, trigger: Stop) {
  const id = stopId(trial, trigger.gameId);
  await db.auditLog.upsert({ where: { id }, update: {}, create: {
    id, actorType: 'SYSTEM', action: QA_TRIAL_STOP, entityType: 'SyntheticTrial', entityId: trial,
    metaJson: JSON.stringify({ kind: trigger.kind, gameId: trigger.gameId ?? null }),
  } });
}

/** Only for a durable HOLD transition in its owning transaction. The caller
 * retries the transaction. A rollback must not leave a phantom local stop. */
export async function stopQaGameInTransaction(tx: Db, trial: string, gameId: string, kind: Stop['kind']) {
  if (!gameId) throw Error('QA_TRIAL_ID_INVALID');
  validateStop(trial, { kind, gameId });
  await writeStop(tx, trial, { kind, gameId });
}

export async function stopQaTrial(db: Pick<Db, 'auditLog'>, trial: string, trigger: Stop) {
  // Block local sends before waiting for a connection. Never write this inside
  // a purchase transaction that will roll back when the purchase is refused.
  validateStop(trial, trigger);
  let stopped = stopping.get(db);
  if (!stopped) stopping.set(db, stopped = new Map());
  const id = stopId(trial, trigger.gameId);
  const latch = stopped.get(id) ?? { reason: trigger, stored: false };
  if (latch.stored) return;
  stopped.set(id, latch);
  try {
    await retryDatabaseWrite(() => writeStop(db, trial, latch.reason));
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'P2002' &&
        await db.auditLog.findUnique({ where: { id }, select: { id: true } }))) throw error;
  }
  latch.stored = true;
}

// Billing explains a hold to the operator. It never resets the stall clock.
async function receipts(db: Db, gameId: string) {
  const worldId = gameId + ':board-wizard';
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
  if (!ledger || ledger.snapshot.worldId !== worldId) return null;
  const audit = auditWorldBudget(ledger.snapshot, trialCap);
  return { unknown: audit.unknownRequestKeys.length, pending: audit.pendingRequestKeys.length,
    remainingMicroUsd: audit.remainingMicroUsd };
}

export async function qaTrialProgress(db: Db, gameId: string, ownerId: string, paidAt: number, notification = false) {
  const ledger = notification ? await receipts(db, gameId).catch(() => null) : null;
  const now = Date.now();
  const [waits, avatarCapacity, answeredAt] = await Promise.all([qaProgressWaits(db, gameId, now, paidAt),
    now - paidAt >= QA_STALL_AFTER_MS ? observeAvatarCapacity(db, gameId, now) : null, ownerAnsweredAt(db, gameId, now)]);
  const waiting = { ledger, waits, avatarCapacity, progress: Math.max(paidAt, answeredAt), identityApproved: false, approved: 0 };
  // A candidate may have won during the earlier order / wallet scan. Never
  // freeze a sibling using the old (possibly null) candidate pointer.
  const profile = await db.game.findFirst({ where: { id: gameId, ownerId, deletedAt: null,
    childProfile: { ownerId, deletedAt: null } },
    select: { childProfile: { select: { originalPhotoAssetId: true, identityAssetId: true } } } });
  const { originalPhotoAssetId: photoAssetId, identityAssetId } = profile?.childProfile ?? {};
  if (!photoAssetId || !identityAssetId) return waiting;

  // Read decisions and their publication records before the current variants.
  // Seeing an atomic owner approval then requires seeing its committed variant.
  const events = await db.auditLog.findMany({ where: { actorType: 'SYSTEM', actorId: null, createdAt: { gte: new Date(paidAt) },
    OR: [
      { entityType: 'Asset', entityId: identityAssetId, action: QA_IDENTITY_SELECTION },
      { entityType: 'Game', entityId: gameId, action: { in: [QA_HIDE_PUBLICATION, OWNER_ART_DECIDED] } },
    ] }, select: { id: true, actorType: true, actorId: true, action: true, entityType: true, entityId: true,
      metaJson: true, createdAt: true } });
  // Both GENERATED and APPROVED can carry the publication receipt. The
  // variant state alone does not establish an approval or its timestamp.
  const rows = await db.targetVariantAsset.findMany({ where: { targetInstance: { gameScene: { gameId } },
    variant: 'A', status: { in: ['GENERATED', 'APPROVED'] }, assetId: { not: null } },
    select: { id: true, assetId: true, attempts: true,
      targetInstance: { select: { gameScene: { select: { sceneVersion: true } } } } } });
  const sprites = rows.flatMap(r => r.assetId ? [r.assetId] : []);
  const assets = await db.asset.findMany({
    where: { ownerId, deletedAt: null, status: 'READY', OR: [
      { id: identityAssetId, type: 'IDENTITY_SHEET', visibility: 'PRIVATE' },
      { id: { in: sprites }, type: 'TARGET_SPRITE', visibility: 'GAME', providerRequestId: gameId },
    ] }, select: { id: true, type: true },
  });
  if (!assets.some(a => a.id === identityAssetId && a.type === 'IDENTITY_SHEET')) return waiting;
  const active = new Set(assets.filter(a => a.type === 'TARGET_SPRITE').map(a => a.id));
  const slots = rows.flatMap(r => r.assetId && active.has(r.assetId) ? [{ id: r.id, attempts: r.attempts,
    assetId: r.assetId, version: r.targetInstance.gameScene.sceneVersion }] : []);
  const decisions = events.flatMap(event => {
    if (event.action !== OWNER_ART_DECIDED) return [];
    const choice = parseOwnerArtAudit(event)?.choice, decision = choice?.decision;
    if (!choice || !decision || typeof decision.action !== 'number' || decision.waitStartedAt === undefined) return [];
    return [{ choice, decision, waitStartedAt: decision.waitStartedAt }];
  });
  const ownerArtResumes: QaOwnerArtResume[] = [];
  if (decisions.length) {
    const { localPatchPublicationGeometryHash } = await import('./local-patch-publication-policy');
    const slotsById = new Map(slots.map(slot => [slot.id, slot]));
    const chosen = await db.targetVariantAsset.findMany({ where: { variant: 'A', status: { in: ['GENERATED', 'APPROVED'] },
      id: { in: decisions.map(({ choice }) => choice.variantId) }, targetInstance: { gameScene: { gameId } } },
      select: { id: true, assetId: true, attempts: true, rectJson: true, hitRectJson: true, headAnchorJson: true, judgeJson: true } });
    const chosenById = new Map(chosen.map(row => [row.id, row]));
    for (const { choice, decision, waitStartedAt } of decisions) {
      const slot = slotsById.get(choice.variantId), row = chosenById.get(choice.variantId);
      const candidate = choice.candidates.find(candidate => candidate.attempt === decision.action);
      if (!candidate || !slot || !row?.judgeJson || slot.version !== choice.sceneVersion ||
          slot.attempts !== choice.attempts || row.attempts !== choice.attempts ||
          slot.assetId !== candidate.assetId || row.assetId !== candidate.assetId ||
          candidate.geometrySha256 !== localPatchPublicationGeometryHash(row)) continue;
      try { if (JSON.parse(row.judgeJson)?.ownerArtChoice !== ownerArtProof(choice)) continue; }
      catch { continue; }
      ownerArtResumes.push({ variantId: choice.variantId, hideId: choice.hideId, identitySha256: choice.identitySha256,
        imageSha256: candidate.imageSha256,
        geometrySha256: candidate.geometrySha256, judgeSha256: createHash('sha256').update(row.judgeJson).digest('hex'),
        at: decision.at, waitStartedAt });
    }
  }
  return { ledger, waits, avatarCapacity, ...qaMilestones({ gameId, paidAt, now: Date.now(), slots, events, waits,
    avatarResumeUntil: avatarCapacity?.resumeUntil, ownerArtResumes, ownerAnsweredAt: answeredAt,
    identity: { id: identityAssetId, photoAssetId } }) };
}

export const QA_TRIAL_CAP_MICRO_USD = 18_000_000;

// A disputed bill cannot be silently priced at the lower receipt. Count
// distinct provider charges separately and use the highest price for each.
// Pending and UNKNOWN continue to consume their full reservation.
export function qaTrialWalletAudit(snapshot: WorldBudgetSnapshot) {
  const audit = auditWorldBudget(snapshot, trialCap);
  const hold = audit.conflictRequestKeys.length ? 'BILLING_CONFLICT' : audit.overCapMicroUsd ? 'BUDGET_EXCEEDED'
    : audit.overrunRequestKeys.length ? 'BILLING_OVERRUN' : null;
  if (hold !== 'BILLING_CONFLICT') return { audit, hold, additionalMicroUsd: 0 } as const;
  const bills = new Map<string, number>();
  for (const request of snapshot.requests) {
    const evidence = request.conflicts.map(c => c.evidence);
    if (request.state === 'settled') evidence.push(request.evidence);
    for (const bill of evidence) {
      const key = JSON.stringify([bill.providerNamespace, bill.providerRequestId]);
      bills.set(key, Math.max(bills.get(key) ?? 0, bill.amountMicroUsd));
    }
  }
  const additionalMicroUsd = [...bills.values()].reduce((sum, amount) => sum + amount, 0) - audit.settledMicroUsd;
  return { audit, hold, additionalMicroUsd } as const;
}

async function walletStops(db: Db, ids: string[]): Promise<Stop[]> {
  const store = PrismaWorldBudgetStore.forReadOnlyTransaction(db);
  const holds: Stop[] = [];
  let total = 0, disputed = 0;
  const missing: string[] = [];
  for (const gameId of ids) {
    const wallet = await store.read(gameId + ':board-wizard');
    if (!wallet) { missing.push(gameId); continue; }
    const { audit, hold, additionalMicroUsd } = qaTrialWalletAudit(wallet.snapshot);
    total += audit.committedMicroUsd;
    disputed += additionalMicroUsd;
    if (hold) holds.push({ kind: hold, gameId });
  }
  // A deleted wallet must not create new spending room. An unclaimed
  // checkout, on the other hand, legitimately has no ledger yet.
  if (missing.length && total + disputed + missing.length * trialCap > QA_TRIAL_CAP_MICRO_USD) {
    const fresh = await db.game.count({ where: { id: { in: missing }, deletedAt: null,
      status: { in: ['PACKAGE_SELECTED', 'CHECKOUT_PENDING', 'PAYMENT_FAILED', 'PAID'] },
      jobs: { none: { attempts: { gt: 0 } } } } });
    total += (missing.length - fresh) * trialCap;
  }
  const limit = env().GENERATION_DAILY_CENTS;
  if (total + disputed > QA_TRIAL_CAP_MICRO_USD ||
      holds.length && limit > 0 && Math.round((await dailyGenerationSpend(db)).totalCents * 10_000) + disputed > limit * 10_000)
    holds.unshift({ kind: 'BUDGET_EXCEEDED' });
  return holds;
}

/** Inside the existing Serializable transaction, after inserting a new
 * pending row. Check aggregate exposure across midnight and simultaneous
 * reservations in different wallets. A denied pending row rolls back. */
export async function qaTrialReservationOpen(tx: Db, trial: string, gameId: string) {
  if (trial !== env().QA_IMAGE26_TRIAL || await qaTrialStopped(tx, trial, gameId)) return false;
  const ids = await image26TrialGameIds(tx);
  return ids.includes(gameId) && !(await walletStops(tx, ids)).some(s => !s.gameId || s.gameId === gameId);
}

type Inspection = { reasons: Stop[]; deadline?: number };
async function inspectSeats(db: Db, trial: string, requiredId?: string, refresh = false): Promise<Inspection> {
  const settings = env();
  if (settings.APP_ENV !== 'qa' || settings.QA_IMAGE26_TRIAL !== trial || settings.GENERATION_ENABLED !== 'on' ||
      settings.GENERATION_PROVIDER !== 'openai' || settings.PAYMENT_PROVIDER !== 'mock' ||
      !qaTrialOperatorsConfigured(settings.ALERT_EMAILS)) return { reasons: [{ kind: 'AUTHORITY' }] };
  const roster = await image26TrialGameIds(db);
  if (requiredId && !roster.includes(requiredId)) return { reasons: [{ kind: 'AUTHORITY', gameId: requiredId }] };
  if (!roster.length) return { reasons: [] };
  const ids = refresh && requiredId ? [requiredId] : roster;
  const games = await db.game.findMany({ where: { id: { in: ids } }, select: {
    id: true, status: true, ownerId: true, childProfileId: true, paidAt: true, readyAt: true, deliveredAt: true, deletedAt: true,
    owner: { select: { email: true } },
    childProfile: { select: { originalPhotoAssetId: true, ownerId: true, deletedAt: true } },
    orders: { select: { userId: true, provider: true, providerPaymentId: true, paymentStatus: true, paidAt: true, refundedAt: true,
      events: { select: { kind: true, provider: true, providerEventId: true } } } },
    jobs: { select: { id: true, status: true, currentStep: true } },
  } });
  // Never return at the first local failure. All other seats still need
  // independent spending checks, including any group-wide budget threat.
  const reasons = await walletStops(db, ids);
  let deadline: number | undefined;
  async function inspectGame(game: typeof games[number]): Promise<Stop | undefined> {
    const gameId = game.id;
    // A sealed but unpaid checkout has no purchase authority to withdraw.
    if (!game.paidAt && !game.orders.some(o => o.paidAt || o.paymentStatus === 'PAID') &&
        ['PACKAGE_SELECTED', 'CHECKOUT_PENDING', 'PAYMENT_FAILED'].includes(game.status)) return;
    const order = game.orders[0], child = game.childProfile;
    if (!game.ownerId || !game.paidAt || !order?.paidAt || game.deletedAt || !game.owner ||
        !spendAllowedFor({ ...spendGuard(), realGeneration: true }, game.owner.email) ||
        !verifiedRetryOrder(game.orders, game.ownerId, 'mock')) return { kind: 'AUTHORITY', gameId };
    if (game.readyAt && ['READY', 'DELIVERED'].includes(game.status)) return;
    if (game.deliveredAt || game.readyAt || !QA_ACTIVE_GAME_STATES.some(s => s === game.status) ||
        !child || child.deletedAt || child.ownerId !== game.ownerId)
      return { kind: 'AUTHORITY', gameId };
    const ownerId = game.ownerId;
    // The publication transaction commits READY and purges the original together.
    // A seat snapshot and a later child or progress read may straddle that write.
    const confirmedPublication = () => db.game.findFirst({ where: {
      id: gameId, ownerId, childProfileId: game.childProfileId,
      deletedAt: null, status: { in: ['READY', 'DELIVERED'] }, readyAt: { not: null },
      configJson: { not: null }, paidAt: game.paidAt,
      childProfile: { ownerId, deletedAt: null, originalPhotoAssetId: null },
      orders: { some: { userId: ownerId, provider: 'mock', providerPaymentId: order.providerPaymentId,
        paymentStatus: 'PAID', paidAt: order.paidAt, refundedAt: null } },
    }, select: { id: true } });
    if (!child.originalPhotoAssetId) {
      if (await confirmedPublication()) return;
      return { kind: 'AUTHORITY', gameId };
    }
    const job = game.jobs.find(j => j.id === 'job_' + gameId);
    if (isQaPlannerStop(job?.currentStep))
      return { kind: job?.currentStep === QA_PLANNER_NO_PATH ? 'NO_PATH' : 'FAULT', gameId };
    const now = Date.now();
    const paidAt = qaPaidAt(game.paidAt, order.paidAt, now);
    if (paidAt === null) return { kind: 'AUTHORITY', gameId };
    // Avoid a milestone lookup while even the earliest verified payment
    // is recent. FAILED and planner stops never wait.
    const immediate = qaGenerationIncident({ gameStatus: game.status, job, lastProgressAt: paidAt, now });
    if (immediate && immediate.kind !== 'STALLED') return { kind: immediate.kind, gameId };
    if (await ownerArtWaitActive(db, gameId, job)) return;
    let progress = paidAt;
    let waits: readonly QaProgressWait[] = [];
    let avatarCapacity: AvatarCapacityState | null = null;
    if (now - paidAt >= QA_STALL_AFTER_MS) {
      const observe = (currentJob: typeof job) => qaGenerationIncident({ gameStatus: game.status, job: currentJob,
        lastProgressAt: progress, now: Date.now(), waits,
        avatarCapacityUntil: avatarCapacity?.waiting ? qaAvatarCapacityDeadline(avatarCapacity.waiting.since) : null,
        avatarResumeUntil: avatarCapacity?.resumeUntil });
      ({ progress, waits, avatarCapacity } = await qaTrialProgress(db, gameId, game.ownerId, paidAt));
      let incident = observe(job);
      if (incident?.kind === 'STALLED' && settings.LOCAL_PATCH_OWNER_ART_CHOICE !== 'off') {
        // The first job snapshot can predate a hold or its atomic approval.
        // Recheck just this seat before freezing it on the absence of work.
        const currentJob = await db.generationJob.findUnique({ where: { id: 'job_' + gameId },
          select: { id: true, status: true, currentStep: true } });
        if (await ownerArtWaitActive(db, gameId, currentJob)) return;
        ({ progress, waits, avatarCapacity } = await qaTrialProgress(db, gameId, game.ownerId, paidAt));
        incident = observe(currentJob ?? undefined);
      }
      if (incident?.kind === 'STALLED' && await confirmedPublication()) return;
      if (incident) return { kind: incident.kind, gameId };
    }
    if (gameId === requiredId) {
      const stallDeadline = qaProgressDeadline(progress, waits);
      const capacityDeadline = avatarCapacity?.waiting ? qaAvatarCapacityDeadline(avatarCapacity.waiting.since) : 0;
      deadline = game.status === 'AVATAR_GENERATING'
        ? Math.max(stallDeadline, capacityDeadline, avatarCapacity?.resumeUntil ?? 0) : stallDeadline;
    }
  }
  for (const gameId of ids) {
    const game = games.find(g => g.id === gameId);
    const reason = game ? await inspectGame(game) : { kind: 'AUTHORITY' as const, gameId };
    if (reason) reasons.push(reason);
  }
  return { reasons, deadline };
}

/** For new spending only. Run outside the claim transaction and after every
 * slow preflight. A different worker may have stopped the trial in the gap. */
export async function qaTrialPurchasesOpen(db: Db, trial: string, gameId?: string): Promise<boolean> {
  const local = stopping.get(db)?.get(stopId(trial)) ?? stopping.get(db)?.get(stopId(trial, gameId));
  if (local) {
    if (!local.stored) await stopQaTrial(db, trial, local.reason);
    return false;
  }
  const active = scheduler.getStore();
  if (active && (active.trial !== trial || gameId && !await active.current())) {
    await stopQaTrial(db, trial, { kind: 'AUTHORITY', gameId });
    return false;
  }
  // The final lease and database reads can cross the game's deadline.
  // Refresh only this seat once, so a timely approval committed during the
  // first pass is honored. Never dispatch on an expired snapshot.
  for (const refresh of [false, true]) {
    const { reasons, deadline } = await retryDatabaseWrite(() => inspectSeats(db, trial, gameId, refresh));
    for (const reason of reasons) await stopQaTrial(db, trial, reason);
    if (active && gameId && !await active.current()) {
      await stopQaTrial(db, trial, { kind: 'AUTHORITY', gameId });
      return false;
    }
    if (await retryDatabaseWrite(() => qaTrialStopped(db, trial, gameId))) return false;
    if (gameId === undefined) return true;
    if (!deadline) return false; // Unpaid, already delivered, or waiting for the owner.
    if (Date.now() < deadline) return true;
  }
  return false;
}

export async function requireQaTrialSend(db: Db, trial: string | null, gameId: string) {
  if (trial === null || !await qaTrialPurchasesOpen(db, trial, gameId)) throw Error('QA_TRIAL_PURCHASE_STOPPED');
}

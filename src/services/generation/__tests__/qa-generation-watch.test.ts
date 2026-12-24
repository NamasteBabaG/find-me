import { c, db, draft, photo, prepare, state } from './image26-fixture';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailMessage, EmailProvider } from '@/infra/email/types';
import { QA_AVATAR_CAPACITY_EXPIRED, QA_PROVIDER_WAIT_DISCOUNT_MS, QA_STALL_AFTER_MS, qaGenerationIncident } from '@/domain/generation/qa-generation-watch';
import { decide } from '@/domain/generation/planner/decide';
import { RETAINED_PURCHASE_VERSION, retainedPayloadDigest } from '@/domain/generation/retained-purchase';
import { PrismaRetainedPurchaseStore, retainedPurchaseKey } from '@/infra/db/prisma-retained-purchase-store';
import { boardWizardBudgetOf, boardWizardWorldId } from '../board-conditioned-wizard';
import { bill } from './local-patch-fixtures';
import * as settings from '@/lib/env';
import * as collector from '../collect-submitted-reviews';
import * as capacityWatch from '../provider-capacity-watch';
import { qaWorkerJobs } from '../qa-generation-worker';
import { QA_WATCH_SERVICE_ACTION, watchQaTrial } from '../qa-generation-watch';
import { deliverWatchNotice, watchDigest } from '../qa-watch-notice';
import { qaTrialProgress, qaTrialPurchasesOpen, qaTrialStopReason, stopQaTrial } from '../qa-trial-stop';
import { recordQaProviderWait, recordQaTrafficWait, recordQaWorkerOutage } from '../qa-progress-waits';
import { fenceBoardWizardIdentityClaim, queueBoardWizardIdentityCapacity, withBoardWizardIdentityClaim } from '../board-wizard-identity-lifecycle';
import { localPatchImageCapacity, observeAvatarCapacity } from '../local-patch-image-capacity';
import { QA_HIDE_PUBLICATION, QA_IDENTITY_SELECTION } from '@/domain/generation/qa-progress';
import { runQaWorkerLoop, type QaWorkerJobs } from '../qa-worker-loop';
import { resolveLocalPatchBoardsForGame } from '../source-placement-release';

const scope = { mode: 'authorized-qa', commit: 'c'.repeat(40) } as const;
const ops = 'alerts@example.invalid';
const minute = 60_000;
let now: number;
beforeEach(() => {
  now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const baseline = settings.env;
  vi.spyOn(settings, 'env').mockImplementation(() => ({ ...baseline(), EMAIL_PROVIDER: 'resend' }));
});
afterEach(() => vi.restoreAllMocks());

function sender() {
  // A synthetic provider that accepts by key and can lose the first ACK.
  const accepted = new Map<string, EmailMessage>();
  const accept: EmailProvider['send'] = async mail => {
    const key = mail.idempotencyKey!;
    if (!key) throw Error('Unkeyed notice');
    if (accepted.has(key)) expect(accepted.get(key)).toEqual(mail);
    accepted.set(key, mail);
    return { id: 'synthetic-' + key };
  };
  const send = vi.fn(accept);
  const ctx = { ...c, email: { id: 'resend' as const, send }, alertEmails: [ops, ops.toUpperCase()], adminEmails: ['not-alerts@example.invalid'] };
  const watch = () => watchQaTrial(ctx, { deadlineAt: now + 45_000 });
  const jobs = (current = async () => true) => qaWorkerJobs(ctx, scope, current);
  const inbox = (tag: EmailMessage['tag']) => [...accepted.values()].filter(mail => mail.tag === tag);
  return { accept, send, ctx, jobs, watch, inbox };
}

async function order(locale: 'he' | 'en' = 'he', detectives = true) {
  const f = await prepare(photo, 'journey', detectives);
  const paidAt = new Date(now);
  const where = { id: f.gameId };
  await db.game.update({ where, data: { paidAt, locale } });
  await db.order.update({ where, data: { paidAt } });
  const job = { id: f.claim.jobId };
  const hold = (step: string) => db.generationJob.update({ where: job, data: {
    status: 'FAILED', currentStep: step, updatedAt: new Date(now), lastError: 'private provider error NO_PATH' } });
  const serviceItems = () => db.auditLog.findMany({ where: { action: QA_WATCH_SERVICE_ACTION, entityId: f.gameId } });
  return { ...f, where, job, hold, serviceItems };
}

type Fixture = Awaited<ReturnType<typeof order>>;
const digest = 'f'.repeat(64);
const sheetId = (f: Fixture) => 'ast-sheet-' + f.gameId;
async function selectIdentity(f: Fixture, at = now) {
  const id = sheetId(f);
  await db.childProfile.update({ where: { id: f.claim.childId }, data: { identityAssetId: id } });
  await db.auditLog.create({ data: { id: 'select-' + id, actorType: 'SYSTEM', entityType: 'Asset',
    action: QA_IDENTITY_SELECTION, entityId: id, createdAt: new Date(at), metaJson: JSON.stringify({
      approved: true, checks: { identity: 'pass', age: 'pass', sheetLayout: 'pass', paintedStyle: 'pass',
        facialVolume: 'pass', viewConsistency: 'pass', sourceFaceVisible: 'pass' },
      identityAssetId: id, fingerprint: digest, sheetSha256: digest, provenance: { photoAssetId: f.claim.photoAssetId },
      automaticSelection: { policy: 'identity-best-of-two/v1', candidates: [id],
        selectedIdentityAssetId: id, sourceFingerprint: digest },
    }) } });
}

function approvedReceipt(f: Fixture, variantId: string, assetId: string, attempts = 1) {
  return { id: 'release-' + variantId, actorType: 'SYSTEM', entityType: 'Game',
    entityId: f.gameId, action: QA_HIDE_PUBLICATION, createdAt: new Date(now), metaJson: JSON.stringify({
      gameId: f.gameId, decision: 'allowed-by-policy', policy: 'synthetic-review', hideId: 'hide-' + variantId,
      identityAssetId: sheetId(f), identitySha256: digest, imageSha256: digest, judgeSha256: digest, geometrySha256: digest,
      sceneVersion: 13, variantId, assetId, attempts,
    }) };
}

describe('two independent clocks, one durable notification per recipient', () => {
  it('caps cumulative provider discount for unrelated progress across overlapping waits', async () => {
    const f = await order(), m = sender(), paid = now;
    await db.game.update({ where: f.where, data: { status: 'TARGETS_GENERATING' } });
    await selectIdentity(f);
    await recordQaProviderWait(db, { gameId: f.gameId, reason: 'judge-capacity', from: paid + minute, until: paid + 300 * minute });
    await recordQaProviderWait(db, { gameId: f.gameId, reason: 'image-capacity', from: paid + 100 * minute, until: paid + 430 * minute });
    now += QA_PROVIDER_WAIT_DISCOUNT_MS + QA_STALL_AFTER_MS;
    expect(await m.watch()).toEqual({ sent: 2, failed: 0 });
    expect(m.inbox('game-delayed')).toHaveLength(1);
    expect(m.inbox('admin-alert')[0]?.subject).toContain('STALLED');
  });

  it.each(['identity', 'judge'] as const)('keeps a vetoed %s queued while it has QA authority and drops stale photo authority', async scope => {
    const f = await order(), m = sender(), started = now;
    const claim = scope === 'identity' ? f.claim : { ...f.claim, identityAssetId: sheetId(f) };
    if (scope === 'judge') await selectIdentity(f);
    const request = { operationFingerprint: digest, scope,
      requestKey: scope === 'identity' ? 'wizard:identity:1' : `wizard:identity-style:1:${claim.identityAssetId}`,
      reserveMicroUsd: 500_000 };
    const binding = { worldId: boardWizardWorldId(f.gameId), ...request };
    const budget = boardWizardBudgetOf(c);
    await budget.reserve(binding.worldId, request);
    const permitOf = (current: typeof claim) => localPatchImageCapacity(c, f.gameId, tx => fenceBoardWizardIdentityClaim(tx, current),
      (tx, retryAt) => queueBoardWizardIdentityCapacity(tx, current, retryAt), current);
    await permitOf(claim).defer(binding, 0, true);
    now += 20 * minute;
    expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(true);
    expect(await m.watch()).toEqual({ sent: 1, failed: 0 });
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
    expect(m.inbox('game-delayed')).toHaveLength(0);
    expect((await observeAvatarCapacity(db, f.gameId, now)).waiting).toMatchObject({ since: started, veto: true });

    now += 60 * minute;
    const next = { ...claim, jobAttempt: 2 }, expected = now + 30 * minute;
    await db.generationJob.update({ where: f.job, data: { attempts: 2, status: 'RUNNING', currentStep: 'avatar', nextEligibleAt: null } });
    expect(await permitOf(next).claim(binding)).toEqual({ retryAt: expected });
    await withBoardWizardIdentityClaim(c, next, tx => queueBoardWizardIdentityCapacity(tx, next, expected));
    expect(await budget.readRequest(binding.worldId, binding.requestKey)).toMatchObject({ state: 'pending', reserveMicroUsd: 500_000 });
    expect((await observeAvatarCapacity(db, f.gameId, now)).waiting).toMatchObject({ since: started, retryAt: expected });

    const replacement = 'synthetic-replacement-photo';
    await db.childProfile.update({ where: { id: claim.childId }, data: { originalPhotoAssetId: replacement } });
    expect((await observeAvatarCapacity(db, f.gameId, now)).waiting).toBeNull();
    expect(await permitOf({ ...next, photoAssetId: replacement }).claim(binding)).toBeNull();
    expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(false);
    expect(await budget.readRequest(binding.worldId, binding.requestKey)).toMatchObject({ state: 'pending', reserveMicroUsd: 500_000 });
  });

  it.each(['identity', 'judge'] as const)('expires only the QA seat after six hours of a vetoed %s, with one operator notice', async scope => {
    const f = await order(), m = sender(), started = now;
    const claim = scope === 'identity' ? f.claim : { ...f.claim, identityAssetId: sheetId(f) };
    if (scope === 'judge') await selectIdentity(f);
    const requestKey = scope === 'identity' ? 'wizard:identity:1' : 'wizard:identity-style:1:' + claim.identityAssetId;
    const request = { requestKey, operationFingerprint: digest, scope, reserveMicroUsd: 500_000 };
    const binding = { worldId: boardWizardWorldId(f.gameId), ...request };
    const budget = boardWizardBudgetOf(c);
    await budget.reserve(binding.worldId, request);
    const permit = localPatchImageCapacity(c, f.gameId, tx => fenceBoardWizardIdentityClaim(tx, claim),
      (tx, retryAt) => queueBoardWizardIdentityCapacity(tx, claim, retryAt), claim);
    await permit.defer(binding, 0, true);
    now += 20 * minute;
    expect(await m.watch()).toEqual({ sent: 1, failed: 0 });
    now = started + QA_PROVIDER_WAIT_DISCOUNT_MS - 1;
    expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(true);
    now++;
    expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(false);
    expect(await qaTrialStopReason(db, state.trial, f.gameId)).toBe(QA_AVATAR_CAPACITY_EXPIRED);
    expect(await qaTrialStopReason(db, state.trial)).toBeNull();
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
    expect(m.inbox('admin-alert')).toHaveLength(1);
    expect(m.inbox('game-delayed')).toHaveLength(0);
    expect(await f.serviceItems()).toHaveLength(1);
    expect(await db.generationJob.findUnique({ where: f.job })).toMatchObject({ status: 'QUEUED' });
    expect(await budget.readRequest(binding.worldId, binding.requestKey)).toMatchObject({ state: 'pending', reserveMicroUsd: 500_000 });
  });

  it('alerts only the operator once for a long provider wait without stopping the game', async () => {
    const f = await order(), m = sender(), started = now;
    await db.game.update({ where: f.where, data: { status: 'TARGETS_GENERATING' } });
    await selectIdentity(f);
    await recordQaProviderWait(db, { gameId: f.gameId, reason: 'image-capacity', from: started, until: started + 45 * minute });
    vi.spyOn(capacityWatch, 'providerCapacitySince').mockResolvedValue(started);
    now += 19 * minute;
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
    now += minute;
    await Promise.all([m.watch(), m.watch()]);
    expect(m.send).toHaveBeenCalledOnce();
    expect(m.inbox('admin-alert')).toMatchObject([{ to: ops, subject: expect.stringContaining('Provider capacity wait') }]);
    expect(await f.serviceItems()).toEqual([]);
    expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(true);
  });

  it('does not freeze or mail the family during a verified drain and measures the next approval after resuming', async () => {
    const f = await order(), m = sender(), started = now;
    now += minute;
    await recordQaTrafficWait(db, state.trial, randomUUID(), { from: now, until: now + 20 * minute });
    now = started + 18 * minute;
    expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(true);
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
    await m.jobs().watch!();
    expect(m.send).not.toHaveBeenCalled();
    expect(await f.serviceItems()).toEqual([]);

    now = started + 22 * minute;
    await selectIdentity(f);
    expect(await qaTrialProgress(db, f.gameId, f.claim.ownerId, started))
      .toMatchObject({ identityApproved: true, progress: now });
    now = started + 37 * minute - 1;
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
    now++;
    expect(await m.watch()).toEqual({ sent: 2, failed: 0 });
    expect(m.inbox('game-delayed')).toHaveLength(1);
  });

  it.each(['STALLED', 'FAULT'] as const)('does not let a provider wait suppress %s', async kind => {
    const f = await order(), m = sender();
    now += (kind === 'STALLED' ? 16 : 1) * minute;
    await recordQaProviderWait(db, {
      gameId: f.gameId, reason: 'judge-capacity', from: now, until: now + 20 * minute,
    });
    if (kind === 'FAULT') await f.hold('local-patch:planner-fault');
    expect(await m.watch()).toEqual({ sent: 2, failed: 0 });
    expect(m.inbox('admin-alert')[0]?.subject).toContain(kind);
    expect(m.inbox('game-delayed')).toHaveLength(1);
  });

  it('keeps the service record and one owner notice if alerts disappear after checkout, then catches up the operator', async () => {
    const f = await order(), m = sender();
    await f.hold('local-patch:planner-no-path');
    m.ctx.alertEmails = [];
    expect(await m.watch()).toEqual({ sent: 1, failed: 1 });
    expect(await f.serviceItems()).toHaveLength(1);
    expect(m.inbox('admin-alert')).toHaveLength(0);
    expect(m.inbox('game-delayed')).toHaveLength(1);
    m.ctx.alertEmails = [ops];
    expect(await m.watch()).toEqual({ sent: 1, failed: 0 });
    expect(m.inbox('admin-alert')).toHaveLength(1);
    expect(m.inbox('game-delayed')).toHaveLength(1);
  });
  it.each(['he', 'en'] as const)('sends once in %s after a genuine stall despite heartbeats and concurrent worker restarts', async locale => {
    const f = await order(locale, locale === 'he'), m = sender();
    now += QA_STALL_AFTER_MS - 1;
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
    await db.generationJob.update({ where: f.job, data: { attempts: { increment: 1 }, updatedAt: new Date(now), lastServedAt: new Date(now) } });
    now++;
    const snapshot = await db.generationJob.findUniqueOrThrow({ where: f.job });
    await Promise.all([m.watch(), m.jobs().watch!(), m.jobs().watch!()]);
    now += minute * 5;
    await m.jobs().watch!();
    expect(m.send).toHaveBeenCalledTimes(2);
    expect(m.inbox('admin-alert').map(x => x.to)).toEqual([ops]);
    expect(m.inbox('game-delayed')).toHaveLength(1);
    const mail = m.inbox('game-delayed')[0]!;
    expect(mail.to).toBe(f.email);
    expect(mail.subject).toContain(locale === 'he' ? 'מתעכבת' : 'taking longer');
    expect(mail.text).toContain(locale === 'he' ? 'אין צורך להזמין שוב' : 'no need to order again');
    expect(mail.html).toContain(locale === 'he' ? 'dir="rtl"' : 'dir="ltr"');
    expect(mail.text + mail.html).not.toContain(f.claim.childName);
    const stored = await db.auditLog.findMany({ where: { entityId: f.gameId, action: { startsWith: 'generation:qa-' } } });
    expect(JSON.stringify(stored)).not.toContain(f.email);
    expect(JSON.stringify(stored)).not.toContain(ops);
    expect(await f.serviceItems()).toHaveLength(1);
    expect(await db.generationJob.findUnique({ where: f.job })).toEqual(snapshot);
  });

  it('immediately pages a frozen seat, never infers NO_PATH and keeps one delay across job churn', async () => {
    const f = await order(), m = sender();
    await f.hold('local-patch:needs-release');
    expect(await m.watch()).toEqual({ sent: 2, failed: 0 });
    expect(m.inbox('admin-alert')[0]!.subject).toContain('HOLD');
    expect(JSON.stringify(m.inbox('admin-alert'))).not.toContain('private provider error');
    expect(m.inbox('game-delayed')).toHaveLength(1);
    now += QA_STALL_AFTER_MS;
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
    await db.generationJob.update({ where: f.job, data: { status: 'QUEUED', currentStep: 'local-patch', lastError: null } });
    now += minute;
    await f.hold('local-patch:needs-release');
    await m.jobs().watch!();
    await m.watch();
    expect(m.inbox('admin-alert')).toHaveLength(1);
    expect(m.inbox('game-delayed')).toHaveLength(1);
    expect(await f.serviceItems()).toHaveLength(1);
  });

  it('immediately assigns explicit NO_PATH to order service without spending or issuing a refund', async () => {
    const f = await order('en'), m = sender();
    await f.hold('local-patch:planner-no-path');
    await m.jobs().watch!();
    expect(m.inbox('admin-alert')).toHaveLength(1);
    expect(m.inbox('game-delayed')).toHaveLength(1);
    const [item] = await f.serviceItems();
    expect(JSON.parse(item!.metaJson!)).toMatchObject({ code: 'NO_PATH', orderId: f.gameId, owner: 'order-service' });
    expect(await db.order.findUnique({ where: f.where })).toMatchObject({ paymentStatus: 'PAID', refundedAt: null });
    expect(await db.worldBudgetLedger.findUnique({ where: { worldId: f.gameId + ':board-wizard' } })).toBeNull();
  });

  it('stops at Sydney 26/27 only after reconciliation and proven exhaustion, then alerts both recipients once across restart', async () => {
    const f = await order(), gameId = f.gameId, hideId = 'sydney-detectives-hide-3';
    const worldId = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(c);
    // Synthetic reviewed rows, no artwork. This v13 order has no spare pin.
    await selectIdentity(f);
    const placement = await resolveLocalPatchBoardsForGame(db, gameId, 13);
    expect(placement.spares ?? []).toHaveLength(0);
    const scenes = await db.gameScene.findMany({ where: { gameId } });
    const targets = scenes.flatMap(scene => placement.boards.find(board => board.board === scene.sceneSlug)!.hides
      .map(hide => ({ id: gameId + '-' + hide.id, gameSceneId: scene.id, targetId: hide.targetId,
        targetType: 'CHILD', slotAId: 'a', slotBId: 'b', status: hide.id === hideId ? 'FAILED' : 'APPROVED',
        attempts: hide.id === hideId ? 2 : 1 })));
    expect(targets).toHaveLength(27);
    await db.game.update({ where: f.where, data: { status: 'TARGETS_GENERATING' } });
    await db.targetInstance.createMany({ data: targets });
    await db.targetVariantAsset.createMany({ data: targets.map(t => ({ id: 'variant-' + t.id, targetInstanceId: t.id,
      slotId: 'a', variant: 'A', assetId: 'synthetic-' + t.id, status: t.status, attempts: t.attempts, updatedAt: new Date(now) })) });

    const passed = targets.filter(t => t.status === 'APPROVED');
    await db.asset.createMany({ data: passed.map(t => ({ id: 'synthetic-' + t.id, type: 'TARGET_SPRITE', visibility: 'GAME',
      providerRequestId: gameId, ownerId: f.claim.ownerId, storagePath: 'test/' + t.id, mimeType: 'image/png' })) });
    await db.auditLog.createMany({ data: passed.map(t =>
      approvedReceipt(f, 'variant-' + t.id, 'synthetic-' + t.id, t.attempts)) });

    // Reproduce aggregate exposure, then model a *hypothetical* full bill
    // for the hold. A reservation cannot be silently treated as settled.
    await budget.reserve(worldId, { requestKey: 'prior', reserveMicroUsd: 4_530_218,
      scope: 'image', operationFingerprint: 'a'.repeat(64) });
    await budget.settle(worldId, 'prior', bill('synthetic-prior', 4_530_218));
    await budget.reserve(worldId, { requestKey: 'held', reserveMicroUsd: 454_803,
      scope: 'judge', operationFingerprint: 'b'.repeat(64) });
    await budget.markUnknown(worldId, 'held', 'synthetic unresolved receipt');
    // The terminal review and exhausted repair inventory are fixture inputs,
    // not judgments of artwork. The planner must account for each option.
    const remaining = [{ hideId, rest: 'spent', routeProof: { version: 13, attempts: 2, spare: 'NOT_ENROLLED',
      historical: false, qualityRejected: true, noReviewOwed: true, noRepairLeft: true } }] as const;
    const plan = async () => decide({ mode: 'VERIFIED_WORLD', active: true, now, remaining, pendingReviews: 0,
      ledger: await budget.audit(worldId) });
    expect(await budget.audit(worldId)).toMatchObject({ settledMicroUsd: 4_530_218, reservedMicroUsd: 454_803,
      remainingMicroUsd: 1_014_979 });
    expect(await plan()).toMatchObject({ kind: 'FAULT', reason: 'FAULT UNBOUND_RESERVATION' });
    await budget.settle(worldId, 'held', bill('synthetic-held', 454_803));
    const decision = await plan();
    expect(decision).toMatchObject({ kind: 'NO_PATH', owner: 'order-service', runnable: [],
      reason: expect.stringMatching(/^NO_PATH EXHAUSTED_APPROVED_ROUTES/) });
    expect(decision.alternatives).toMatchObject([{ hideId, complete: true, maxNewSpendMicroUsd: 0,
      options: [
        { route: 'EXISTING', status: 'EXCLUDED', reason: 'REVIEWED_REJECTION_NO_SAVED_PASS' },
        { route: 'RECOMPOSE', status: 'EXCLUDED', reason: 'NO_REMAINING_AUTHORIZED_TRANSFORM' },
        { route: 'SPARE', status: 'EXCLUDED', reason: 'NO_SPARE_IN_PINNED_RELEASE' },
        { route: 'NEW_STRATEGY', status: 'EXCLUDED', reason: 'NO_DISTINCT_REMAINING_RECIPE' },
      ] }]);
    // Model only the scheduler's terminal write. Discovery, watch, durable
    // SQLite outbox and worker loop are real. Lease, clock and mail are fake.
    const stopped = await db.generationJob.update({ where: f.job, data: { status: 'FAILED',
      currentStep: 'local-patch:planner-no-path', lastError: decision.reason, updatedAt: new Date(now) } });
    const ledger = () => db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } });
    const before = await ledger();
    async function oneScan() {
      const m = sender(), jobs = m.jobs(), stop = new AbortController(), report = vi.fn();
      const run = vi.spyOn(jobs, 'run').mockRejectedValue(Error('No new generation turn is authorized'));
      await runQaWorkerLoop(jobs, { renew: async () => true, release: async () => {} }, stop.signal, report, {
        now: () => now, async pause(_ms, signal) {
          if (!stop.signal.aborted) stop.abort();
          else if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        },
      });
      expect(report.mock.calls.map(([event]) => event)).toEqual(['active', 'draining', 'stopped']);
      expect(run).not.toHaveBeenCalled();
      return m;
    }
    const first = await oneScan();
    expect(first.send).toHaveBeenCalledTimes(2);
    expect(first.inbox('admin-alert')).toEqual([expect.objectContaining({ to: ops, subject: expect.stringContaining('NO_PATH') })]);
    expect(first.inbox('game-delayed')).toEqual([expect.objectContaining({ to: f.email })]);
    const items = await f.serviceItems();
    expect(items).toHaveLength(1);
    expect(JSON.parse(items[0]!.metaJson!)).toMatchObject({ orderId: gameId, code: 'NO_PATH', owner: 'order-service',
      approved: 26, remainingMicroUsd: 1_014_979, pending: 0, unknown: 0 });
    await db.$disconnect(); // next worker has a new sender, no in-memory deduplication
    now += QA_STALL_AFTER_MS + minute;
    const restarted = await oneScan();
    expect(restarted.send).not.toHaveBeenCalled();
    expect(await f.serviceItems()).toEqual(items);
    expect(await db.auditLog.count({ where: { entityId: gameId, action: 'generation:qa-watch-sent/v1' } })).toBe(2);
    expect(await db.generationJob.findUnique({ where: f.job })).toEqual(stopped);
    expect(await ledger()).toEqual(before);
    expect(await db.order.findUnique({ where: f.where })).toMatchObject({ paymentStatus: 'PAID', refundedAt: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends an operational FAULT and one delay on immediate terminal failure', async () => {
    const f = await order(), m = sender();
    await f.hold('local-patch:planner-fault');
    expect(await m.watch()).toEqual({ sent: 2, failed: 0 });
    expect(m.inbox('admin-alert')[0]!.subject).toContain('FAULT');
    expect(m.inbox('game-delayed')).toHaveLength(1);
  });

  it('pages operations for a damaged world in a verified paid seat without granting customer mail access', async () => {
    const f = await order(), m = sender();
    await db.gameScene.deleteMany({ where: { gameId: f.gameId, sceneSlug: 'sydney' } });
    expect(await m.watch()).toEqual({ sent: 1, failed: 0 });
    expect(m.inbox('admin-alert')[0]?.subject).toContain('FAULT');
    expect(m.inbox('game-delayed')).toHaveLength(0);
    expect(await f.serviceItems()).toHaveLength(1);
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
    expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(false);
  });

  it('does not exhaust transport retries when authorization fails before send', async () => {
    const f = await order(), m = sender();
    const message = { key: watchDigest(f.gameId, 'ops'), mail: {
      tag: 'admin-alert' as const, to: ops, subject: 'Test', text: 'Test', html: '<p>Test</p>',
    } };
    const attempt = (allowed: () => Promise<boolean>) =>
      deliverWatchNotice(m.ctx, f.gameId, message, now + 45_000, allowed);
    for (let i = 0; i < 6; ++i) {
      expect(await attempt(async () => {
        if (i === 0) throw Error('Unavailable before transport');
        if (i === 1) { now += 44_000; return true; }
        return false;
      })).toBe('failed');
      now += minute;
    }
    expect(m.send).not.toHaveBeenCalled();
    expect(await attempt(async () => true)).toBe('sent');
    expect(await attempt(async () => true)).toBe('skipped');
    expect(m.send).toHaveBeenCalledTimes(1);
  });

  it('uses exactly the same keys and bytes after both provider acknowledgements were lost', async () => {
    await order();
    const m = sender();
    now += QA_STALL_AFTER_MS;
    m.send.mockImplementation(async mail => { await m.accept(mail); throw Error('lost ACK'); });
    expect(await m.watch()).toEqual({ sent: 0, failed: 2 });
    m.send.mockImplementation(m.accept);
    await m.jobs().watch!();
    expect(m.send).toHaveBeenCalledTimes(2);
    now += minute;
    await m.jobs().watch!();
    expect(m.send).toHaveBeenCalledTimes(4);
    expect(m.inbox('admin-alert')).toHaveLength(1);
    expect(m.inbox('game-delayed')).toHaveLength(1);
    await m.watch();
    expect(m.send).toHaveBeenCalledTimes(4);
  });

  it('requires reconciliation after the bounded idempotency window instead of issuing new mail', async () => {
    const f = await order(), m = sender();
    now += QA_STALL_AFTER_MS;
    m.send.mockRejectedValue(Error('synthetic network loss'));
    await m.watch();
    now += 24 * 60 * minute;
    expect(await m.watch()).toEqual({ sent: 0, failed: 2 });
    expect(m.send).toHaveBeenCalledTimes(2);
    expect(await db.auditLog.count({ where: { entityId: f.gameId, action: 'generation:qa-watch-reconcile/v1' } })).toBe(2);
  });

  it.each(['HOLD', 'BILLING_CONFLICT', 'AUTHORITY'] as const)('catches a committed %s even if the worker died before reporting it', async kind => {
    const f = await order(), m = sender();
    await stopQaTrial(db, state.trial, { gameId: f.gameId, kind });
    await db.$disconnect();
    expect(await m.watch()).toEqual({ sent: 2, failed: 0 });
    expect(m.inbox('admin-alert')[0]?.subject).toContain(kind);
    expect(m.inbox('game-delayed')).toHaveLength(1);
    now += QA_STALL_AFTER_MS;
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
  });

  it('charges and rejected sheets leave the original deadline in force even if a later approval arrives before the next scan', async () => {
    const f = await order(), m = sender(), start = now;
    const id = sheetId(f);
    const worldId = boardWizardWorldId(f.gameId), budget = boardWizardBudgetOf(c);
    now += QA_STALL_AFTER_MS - 1;
    await db.asset.update({ where: { id }, data: { createdAt: new Date(now) } });
    await db.childProfile.update({ where: { id: f.claim.childId }, data: { identityAssetId: id } });
    await db.auditLog.create({ data: { id: 'rejected-' + id, actorType: 'SYSTEM', entityType: 'Asset',
      entityId: id, action: QA_IDENTITY_SELECTION, createdAt: new Date(now),
      metaJson: JSON.stringify({ identityAssetId: id, approved: false, checks: { identity: 'fail' } }) } });
    const requestKey = 'synthetic:rejected', operationFingerprint = 'c'.repeat(64);
    const bytes = Buffer.from('refused artwork'), evidence = bill('synthetic-rejected', 12_000);
    await budget.reserve(worldId, { requestKey, operationFingerprint, scope: 'image', reserveMicroUsd: 50_000 });
    await new PrismaRetainedPurchaseStore(db).put(worldId, requestKey, { version: RETAINED_PURCHASE_VERSION,
      worldId, requestKey, scope: 'image', operationFingerprint, bytes, evidence, unknownReason: null,
      payloadSha256: retainedPayloadDigest(bytes) });
    await budget.settle(worldId, requestKey, evidence);
    await db.fileBlob.update({ where: { key: retainedPurchaseKey(worldId, requestKey) }, data: { createdAt: new Date(now) } });
    await db.game.update({ where: f.where, data: { paidAt: new Date(now) } });
    expect(await qaTrialProgress(db, f.gameId, f.claim.ownerId, start, true))
      .toMatchObject({ identityApproved: false, progress: start, approved: 0 });
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
    now++;
    expect(await qaTrialPurchasesOpen(db, state.trial, f.gameId)).toBe(false);
    now += minute;
    await selectIdentity(f);
    expect(await m.watch()).toEqual({ sent: 2, failed: 0 });
    expect(JSON.parse((await f.serviceItems())[0]!.metaJson!))
      .toMatchObject({ code: 'STALLED', identityApproved: false, lastProgressAt: start });
  });

  it.each(['GENERATED', 'APPROVED'])('counts policy-authorized %s once and ignores metadata and duplicate approvals', async status => {
    const f = await order(), m = sender(), start = now;
    now += QA_STALL_AFTER_MS - minute;
    await selectIdentity(f);
    const identityAt = now;
    const { gameId } = f, assetId = 'sprite-' + gameId, id = 'variant-' + gameId;
    const targetInstanceId = 'target-' + gameId;
    now += QA_STALL_AFTER_MS - minute;
    await db.asset.create({ data: { id: assetId, type: 'TARGET_SPRITE', visibility: 'GAME', provider: 'local-patch',
      providerRequestId: gameId, ownerId: f.claim.ownerId, mimeType: 'image/png', storagePath: 'game/' + assetId + '.png',
      createdAt: new Date(now) } });
    await db.targetInstance.create({ data: { id: targetInstanceId, gameSceneId: 'gsc-' + gameId + '-sydney',
      targetId: 'synthetic-child', targetType: 'CHILD', slotAId: 'a', slotBId: 'b', status } });
    await db.targetVariantAsset.create({ data: { id, targetInstanceId, assetId, slotId: 'a', variant: 'A', status,
      updatedAt: new Date(now) } });
    const read = () => qaTrialProgress(db, f.gameId, f.claim.ownerId, start);
    expect(await read()).toMatchObject({ identityApproved: true, progress: identityAt, approved: 0 });
    const approval = approvedReceipt(f, id, assetId, 0);
    await db.auditLog.create({ data: approval });
    const approvedAt = now;
    now += QA_STALL_AFTER_MS - 1;
    await db.auditLog.create({ data: { ...approval, id: 'again-' + id, createdAt: new Date(now) } });
    expect(await read()).toMatchObject({ identityApproved: true, progress: approvedAt, approved: 1 });
    expect(await qaTrialPurchasesOpen(db, state.trial, gameId)).toBe(true);
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
    await db.targetVariantAsset.update({ where: { id }, data: { durationMs: 17, updatedAt: new Date(now) } });
    now++;
    expect(await qaTrialPurchasesOpen(db, state.trial, gameId)).toBe(false);
    expect(await m.watch()).toEqual({ sent: 2, failed: 0 });
  });

  it('never restarts the clock from a fresh zero-charge pre-creation refusal', async () => {
    const f = await order(), m = sender();
    now += QA_STALL_AFTER_MS;
    const budget = boardWizardBudgetOf(c), worldId = boardWizardWorldId(f.gameId);
    const operationFingerprint = 'b'.repeat(64), requestKey = 'self-repair:board:sydney:' + operationFingerprint;
    const bytes = Buffer.from(JSON.stringify({ backgroundState: 'refused', status: 429 }));
    const evidence = { ...bill('unsent/synthetic', 0), model: 'gpt-6.1-sol', rawUsage: { status: 429 } };
    await budget.reserve(worldId, { requestKey, operationFingerprint, scope: 'judge', reserveMicroUsd: 50_000 });
    await new PrismaRetainedPurchaseStore(db).put(worldId, requestKey, { version: RETAINED_PURCHASE_VERSION,
      worldId, requestKey, scope: 'judge', operationFingerprint, bytes, evidence, unknownReason: null,
      payloadSha256: retainedPayloadDigest(bytes) });
    await budget.settle(worldId, requestKey, evidence);
    await db.fileBlob.update({ where: { key: retainedPurchaseKey(worldId, requestKey) }, data: { createdAt: new Date(now) } });
    expect(await m.watch()).toEqual({ sent: 2, failed: 0 });
  });

  it('does not let the owner notice overtake an in-flight authorization for the same refunded order', async () => {
    const f = await order(), m = sender();
    now += QA_STALL_AFTER_MS;
    let checking = false, refunded = false, overlap = false;
    await watchQaTrial(m.ctx, { deadlineAt: now + minute, current: async () => {
      if (checking) { overlap = true; return true; }
      if (refunded) return true;
      const where = { entityId: f.gameId, action: 'generation:qa-watch-pending/v1' };
      const active = await db.auditLog.count({ where });
      if (!active) return true;
      if (checking || refunded) { overlap = true; return true; }
      checking = true;
      // Both recipients may claim their notices. The second authorization
      // must wait for the previous check even if its notice is already leased.
      await vi.waitFor(async () => {
        const rows = await db.auditLog.findMany({ where, select: { metaJson: true } });
        expect(rows.filter(r => JSON.parse(r.metaJson!).attempts === 1)).toHaveLength(2);
      }, { timeout: 5_000, interval: 10 });
      await db.order.update({ where: f.where, data: { paymentStatus: 'REFUNDED', refundedAt: new Date(now) } });
      checking = false;
      refunded = true;
      return true;
    } });
    expect(refunded).toBe(true);
    expect(overlap).toBe(false);
    expect(m.send).not.toHaveBeenCalled();
    now += 2 * minute;
    await m.watch();
    expect(m.send).not.toHaveBeenCalled();
  });

  it('rechecks fresh ownership and payment after claiming mail and again before a later attempt', async () => {
    const f = await order(), m = sender();
    now += QA_STALL_AFTER_MS;
    let changed = false;
    await watchQaTrial(m.ctx, { deadlineAt: now + minute, current: async () => {
      if (!changed && await db.auditLog.count({ where: { entityId: f.gameId, action: 'generation:qa-watch-pending/v1' } })) {
        changed = true;
        await db.order.update({ where: f.where, data: { paymentStatus: 'REFUNDED', refundedAt: new Date(now) } });
      }
      return true;
    } });
    now += 2 * minute;
    await m.watch();
    expect(changed).toBe(true);
    expect(m.send).not.toHaveBeenCalled();
  });

  it('excludes unverified events, withdrawn testers, altered sources, mismatched ownership, ready and deleted games', async () => {
    const f = await order(), m = sender();
    now += QA_STALL_AFTER_MS;
    state.testers.length = 0;
    await m.watch();
    state.testers.push(f.email);
    const digest = state.source;
    state.source = 'a'.repeat(64);
    await m.watch();
    state.source = digest;
    await db.childProfile.update({ where: { id: f.claim.childId }, data: { ownerId: null } });
    await m.watch();
    await db.childProfile.update({ where: { id: f.claim.childId }, data: { ownerId: f.userId } });
    await db.game.update({ where: f.where, data: { readyAt: new Date(now) } });
    await m.watch();
    await db.game.update({ where: f.where, data: { readyAt: null, deletedAt: new Date(now) } });
    await m.watch();
    await db.game.update({ where: f.where, data: { deletedAt: null } });
    await db.paymentEvent.update({ where: f.where, data: { kind: 'FAILED' } });
    await m.watch();
    expect(m.send).not.toHaveBeenCalled();
    expect(await f.serviceItems()).toHaveLength(0);
  });

  it('isolates one broken enrollment, excludes historical orders, and reaches every configured inbox', async () => {
    const f = await order(), m = sender();
    const other = await draft('watch-broken');
    await other.checkout();
    await db.game.update({ where: { id: other.gameId }, data: { status: 'PAID', paidAt: new Date(now) } });
    await db.order.create({ data: { id: other.gameId, gameId: other.gameId, userId: other.userId, provider: 'mock', packageTier: 'ONE_WORLD',
      paymentStatus: 'PAID', paidAt: new Date(now), amountAgorot: 3900, events: { create: { id: other.gameId, providerEventId: other.gameId,
        provider: 'mock', kind: 'PAID', payloadJson: '{}' } } } });
    await db.auditLog.update({ where: { id: 'aud_image26_' + other.gameId }, data: { metaJson: '{}' } });
    now += QA_STALL_AFTER_MS;
    m.ctx.alertEmails.push('ops2@example.invalid');
    expect(await m.watch()).toEqual({ sent: 3, failed: 1 });
    expect(m.inbox('game-delayed').map(mail => mail.to)).toEqual([f.email]);
    state.trial = 'anotheractivetrial';
    expect(await m.watch()).toEqual({ sent: 0, failed: 0 });
  });
});

describe('worker watch and retention clocks', () => {
  it('alerts only operations once during a verified scheduler outage and leaves the order open', async () => {
    const f = await order(), m = sender();
    vi.spyOn(settings, 'env').mockReturnValue({ ...settings.env(), QA_WORKER_SETTLEMENT: 'v1' });
    for (let elapsed = 0; elapsed <= 20; elapsed++) {
      await recordQaWorkerOutage(db, state.trial, now);
      now += minute;
      if (elapsed === 4 || elapsed >= 18) expect((await m.watch()).failed).toBe(0);
    }
    expect(m.inbox('admin-alert')).toHaveLength(1);
    expect(m.inbox('admin-alert')[0]?.subject).toContain('Worker unavailable');
    expect(m.inbox('game-delayed')).toHaveLength(0);
    expect(await qaTrialStopReason(db, state.trial, f.gameId)).toBeNull();
    expect(await f.serviceItems()).toHaveLength(0);
  });

  it('sweeps only admitted, paid games on a live trial lease even when the job is parked', async () => {
    const f = await order(), m = sender();
    await f.reserve();
    await db.game.update({ where: f.where, data: { status: 'TARGETS_GENERATING' } });
    await f.hold('local-patch:needs-release');
    const collect = vi.spyOn(collector, 'collectSubmittedReviews').mockResolvedValue(1);
    await m.jobs().collect!();
    expect(collect).toHaveBeenCalledTimes(1);
    expect(collect.mock.calls[0]![1]).toBe(f.gameId);
    expect(collect.mock.calls[0]![2].deadlineAt).toBe(now + 45_000);
    await m.jobs(async () => false).collect!();
    await m.jobs(async () => false).watch!();
    state.testers.length = 0;
    await m.jobs().collect!();
    await db.paymentEvent.update({ where: f.where, data: { kind: 'FAILED' } });
    state.testers.push(f.email);
    await m.jobs().collect!();
    expect(collect).toHaveBeenCalledTimes(1);
    expect(m.send).not.toHaveBeenCalled();
    const simulation = qaWorkerJobs(m.ctx, { ...scope, mode: 'simulation' }, async () => true);
    expect(simulation.collect).toBeUndefined();
    expect(simulation.watch).toBeUndefined();
  });

  it('keeps both clocks independent of full slots, discovery backoff and a slow collector', async () => {
    const controller = new AbortController();
    let elapsed = 0;
    let release!: () => void;
    const parked = new Promise<void>(resolve => { release = resolve; });
    const watch = vi.fn(async () => {}).mockRejectedValueOnce(Error('private diagnostic'));
    const collect = vi.fn(async () => { await parked; });
    const jobs: QaWorkerJobs = { watch, collect, run: vi.fn(async () => { await parked; }),
      deliver: vi.fn(), discover: vi.fn(async () => ({ generation: ['one', 'two', 'three'], recovery: [], notices: [], failures: 1 })) };
    const report = vi.fn();
    await runQaWorkerLoop(jobs, { renew: async () => true, release: async () => {} }, controller.signal, report, {
      now: () => elapsed, async pause(ms) {
        elapsed += ms;
        await new Promise<void>(resolve => setImmediate(resolve));
        if (elapsed >= 180_000) { release(); controller.abort(); }
      },
    });
    expect(jobs.run).toHaveBeenCalledTimes(3);
    expect(jobs.discover).toHaveBeenCalledTimes(2);
    expect(watch).toHaveBeenCalledTimes(3);
    expect(collect).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith('watch-failed');
    expect(JSON.stringify(report.mock.calls)).not.toContain('private diagnostic');
  });

  it('never treats a waiting job as a terminal planner result', () => {
    expect(qaGenerationIncident({ gameStatus: 'TARGETS_GENERATING', job: { status: 'QUEUED', currentStep: 'local-patch:planner-no-path' },
      lastProgressAt: now, now })).toBeNull();
    expect(qaGenerationIncident({ gameStatus: 'DELIVERED', lastProgressAt: now - QA_STALL_AFTER_MS, now })).toBeNull();
  });
});

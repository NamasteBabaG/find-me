import { c, db, draft, prepare, state } from './image26-fixture';
import { afterEach, expect, it, vi } from 'vitest';
import * as settings from '@/lib/env';
import * as container from '../../container';
import * as gate from '../qa-worker-gate';
import * as loop from '../qa-worker-loop';
import * as queue from '../queue';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from '@/domain/generation/single-visual-review';
import { WorldBudget } from '@/domain/generation/world-budget';
import { PrismaRetainedPurchaseStore, RetainedPurchaseError } from '@/infra/db/prisma-retained-purchase-store';
import { OpenAiBackgroundReviews } from '@/infra/generation/openai-background-review';
import { boardWizardBudgetOf, boardWizardWorldId } from '../board-conditioned-wizard';
import { collectSubmittedReviews } from '../collect-submitted-reviews';
import { askContinuityInBackground, backgroundRoundOfKey } from '../continuity-background';
import { LocalPatchRetainedPurchaseStore } from '../local-patch-lifecycle';
import { runLocalPatchWorldSlice } from '../local-patch-world';
import { qaWorkerJobs, qaWorkerPreflight, startQaGenerationWorker } from '../qa-generation-worker';
import { qaTrialStopped, stopQaTrial } from '../qa-trial-stop';
import * as traffic from '../qa-sandbox-traffic';
import { bill } from './local-patch-fixtures';
import { prepareVisualReview, visualReviewMaxCharge } from '../visual-review';
import { syntheticSydneyReview } from './structured-medium-fixture';

const scope = { mode: 'authorized-qa', commit: '2'.repeat(40) } as const;
afterEach(() => vi.restoreAllMocks());

async function baseline(worldId: string) {
  const budget = boardWizardBudgetOf(c);
  await budget.reserve(worldId, { requestKey: 'baseline', reserveMicroUsd: 50_000,
    scope: 'judge', operationFingerprint: 'e'.repeat(64) });
  await budget.settle(worldId, 'baseline', bill('baseline-' + worldId, 1_000));
}

async function conflict(worldId: string) {
  await expect(boardWizardBudgetOf(c).settle(worldId, 'baseline', bill('baseline-' + worldId, 2_000)))
    .rejects.toMatchObject({ code: 'evidence_conflict' });
}

/** Real synthetic checkout, transport parser, retained receipts and budget.
 * Only the provider's HTTP boundary is replaced. No visual generation model. */
async function submitted(withBaseline = false, failThird = true) {
  const { gameId, claim } = await prepare();
  await db.game.update({ where: { id: gameId }, data: { status: 'TARGETS_GENERATING' } });
  const worldId = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(c);
  if (withBaseline) await baseline(worldId);
  const questions = [1, 2, 3].map(n => {
    const hideId = 'sydney-detectives-hide-' + n;
    const imageSha256 = String(n).repeat(64);
    const { target, answer } = syntheticSydneyReview(gameId, imageSha256);
    const question = prepareVisualReview({ role: 'scene-quality', effort: 'medium', transport: 'responses-background',
      tier: 'flex', judge: 'gpt-6.1-sol', combined: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,
      prompt: 'Synthetic MEDIUM assessment of ' + hideId,
      images: [Buffer.from('89504e470d0a1a0a0000000d494844520000008000000080', 'hex')],
      labels: ['synthetic-' + n], structured: { ...target, hideId } });
    const bound = visualReviewMaxCharge(question);
    if (!bound.ok) throw Error('Unbounded synthetic question');
    return {
      text: JSON.stringify(answer).replaceAll(target.hideId, hideId),
      ask: { gameId, worldId, question, requestKey: 'self-repair:board:sydney:' + question.fingerprint,
        reserveMicroUsd: bound.microUsd, fence: async () => {},
        binding: { hideId, variantId: 'synthetic-' + n, imageSha256, geometrySha256: 'b'.repeat(64),
          identitySha256: 'c'.repeat(64), authoredReviewBinding: '7'.repeat(64) } },
    };
  });
  const calls = { posts: 0, gets: [] as string[], unexpected: 0 };
  let parked = false;
  const transport = new OpenAiBackgroundReviews('synthetic', async (url, init) => {
    if (init?.method === 'POST' && !parked) return Response.json({ id: 'resp_synthetic_' + ++calls.posts, status: 'queued' });
    const id = String(url).split('/').at(-1);
    if (init?.method !== 'GET' || !id) {
      calls.unexpected++;
      throw Error('Unexpected dispatch');
    }
    calls.gets.push(id);
    if (failThird && id.endsWith('_3')) return Response.json({ id, status: 'failed', model: 'gpt-6.1-sol', service_tier: 'flex',
      usage: null, output: [], error: { code: 'server_error', message: 'Synthetic failure' } });
    if (!parked) return Response.json({ id, status: 'in_progress' });
    const text = questions[Number(id.slice(-1)) - 1]!.text;
    return Response.json({ id, status: 'completed', model: 'gpt-6.1-sol', service_tier: 'flex',
      usage: { input_tokens: 2000, output_tokens: 500 }, output: [
        { type: 'reasoning', summary: [], content: [] },
        { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', annotations: [], text }] },
      ] });
  });
  const ctx = { ...c, backgroundReview: transport };
  for (const [index, item] of questions.entries()) {
    const reply = await askContinuityInBackground(ctx, item.ask);
    expect(reply).toMatchObject(failThird && index === 2 ? { kind: 'proceed' } : { kind: 'waiting', running: true });
  }
  parked = true;
  const where = { id: claim.jobId };
  const held = await db.generationJob.update({ where, data: { status: 'FAILED', currentStep: 'local-patch:needs-release',
    lastError: 'synthetic operation held', nextEligibleAt: new Date(Date.now() + 60 * 60_000) } });
  const audit = () => budget.audit(worldId);
  const store = new PrismaRetainedPurchaseStore(db);
  const key = (n: number) => questions[n - 1]!.ask.requestKey;
  const job = () => db.generationJob.findUniqueOrThrow({ where });
  expect((await audit()).pendingRequestKeys.sort()).toEqual((failThird ? [key(1), key(2)] : [key(1), key(2), key(3)]).sort());
  expect((await audit()).unknownRequestKeys).toEqual(failThird ? [key(3)] : []);
  expect(calls.posts).toBe(3);
  calls.gets.length = 0;
  return { gameId, worldId, ctx, questions, key, job, held, calls, audit, store };
}

// Interrupt only the ledger write after the paid GET and its terminal event.
// The next worker has no regular generation turn because this trial is stopped.
async function terminalWithoutSettlement() {
  const f = await submitted();
  await stopQaTrial(db, state.trial, { kind: 'FAULT', gameId: f.gameId });
  const collect = (current = async () => true) => collectSubmittedReviews(f.ctx, f.gameId, { deadlineAt: Date.now() + 45_000, current });
  const fault = vi.spyOn(WorldBudget.prototype, 'settle').mockRejectedValueOnce(Error('interrupted settlement'));
  await expect(collect()).rejects.toThrow('interrupted settlement');
  fault.mockRestore();
  expect(f.calls.gets).toHaveLength(1);
  const first = Number(f.calls.gets[0]!.slice(-1)), key = f.key(first);
  const round = await backgroundRoundOfKey(db, f.gameId, f.worldId, key);
  expect(round?.terminal).toMatchObject({ kind: 'outcome', state: 'answered', responseId: f.calls.gets[0] });
  expect((await f.audit()).pendingRequestKeys).toContain(key);
  const receipt = await f.store.original(f.worldId, key);
  if (!receipt?.evidence) throw Error('Expected a synthetic billed reply');
  return { ...f, collect, first, charged: key, receipt };
}

it('drains already sent responses after the meter closes admission and rolls back the next reservation', async () => {
  const f = await submitted(false, false);
  await db.generationJob.update({ where: { id: f.held.id }, data: { status: 'QUEUED',
    currentStep: 'local-patch', lastError: null, nextEligibleAt: null } });
  // Match the positive daily ceiling required by the hosted trial contract.
  vi.spyOn(settings, 'env').mockReturnValue({ ...settings.env(), GENERATION_DAILY_CENTS: 1800 });
  const meter = vi.spyOn(traffic, 'qaSandboxTrafficOpen').mockResolvedValue(false);
  const turn = vi.spyOn(queue, 'runScheduledGeneration').mockResolvedValue({
    gameId: f.gameId, status: 'TARGETS_GENERATING', pending: true,
  });
  const report = vi.fn();
  const jobs = qaWorkerJobs(f.ctx, scope, async () => true, undefined, report);
  expect(await jobs.discover()).toMatchObject({ generation: [f.gameId] });
  await jobs.run(f.gameId, false);
  expect(turn.mock.calls.map(([, ...args]) => args)).toEqual([[f.gameId, 30_000, 270_000, false]]);
  expect(report.mock.calls).toEqual([['traffic-drain']]);
  const budget = boardWizardBudgetOf(f.ctx);
  const request = { requestKey: 'synthetic-next-purchase', reserveMicroUsd: 25_000,
    scope: 'judge', operationFingerprint: '9'.repeat(64) } as const;
  const before = await f.audit();
  await expect(budget.reserve(f.worldId, request)).rejects.toMatchObject({ name: 'GenerationPaused', why: 'qa-traffic-drain' });
  expect(await budget.readRequest(f.worldId, request.requestKey)).toBeNull();
  expect(await f.audit()).toEqual(before);
  await jobs.collect!();
  await jobs.collect!();
  expect(f.calls).toEqual({ posts: 3, gets: expect.arrayContaining(['resp_synthetic_1', 'resp_synthetic_2', 'resp_synthetic_3']), unexpected: 0 });
  expect(f.calls.gets).toHaveLength(3);
  expect((await f.audit()).pendingRequestKeys).toEqual([]);
  expect((await f.audit()).unknownRequestKeys).toEqual([]);
  expect((await f.store.original(f.worldId, f.key(1)))?.evidence?.providerRequestId).toBe('resp_synthetic_1');
  expect((await f.store.original(f.worldId, f.key(2)))?.evidence?.providerRequestId).toBe('resp_synthetic_2');
  expect(await qaTrialStopped(db, state.trial, f.gameId)).toBe(false);
  meter.mockResolvedValue(true);
  expect(await budget.reserve(f.worldId, request)).toMatchObject({ acquired: true });
  expect(await budget.reserve(f.worldId, request)).toMatchObject({ acquired: false });
  expect((await f.audit()).pendingRequestKeys).toEqual([request.requestKey]);
});

it.each(['preflight', 'run'] as const)('refuses authorized %s with no trustworthy meter sample', async action => {
  vi.spyOn(gate, 'qaWorkerCommand').mockResolvedValue({ ...scope, action });
  vi.spyOn(traffic, 'qaSandboxTrafficSample').mockResolvedValue(null);
  const read = vi.spyOn(container, 'getContainer');
  expect(await startQaGenerationWorker(['--' + action], new AbortController().signal, vi.fn()))
    .toEqual({ kind: 'refused' });
  expect(read).not.toHaveBeenCalled();
});

it('collects the expiring GET first, then settles the proven terminal bill once on a stopped trial', async () => {
  const f = await terminalWithoutSettlement();
  const jobs = qaWorkerJobs(f.ctx, scope, async () => true);
  expect(await jobs.discover()).toMatchObject({ generation: [], recovery: [] });
  const forbidden = vi.fn(async () => { throw Error('unexpected generation'); });
  const slice = await runLocalPatchWorldSlice(f.ctx, { renderPolicySha256: 'b'.repeat(64),
    render: forbidden, readBoardArt: forbidden }, f.gameId);
  expect(slice).toMatchObject({ claimed: false, paused: true, pending: false, attention: 'QA_TRIAL_PURCHASE_STOPPED' });
  expect(forbidden).not.toHaveBeenCalled();
  expect(f.calls.gets).toHaveLength(1);
  const settle = vi.spyOn(WorldBudget.prototype, 'settle');
  await jobs.collect!();
  expect(settle.mock.calls.map(call => call[1])).toEqual([f.key(3 - f.first), f.charged]);
  expect(settle.mock.calls[1]?.slice(2)).toEqual([f.receipt.evidence, { onlyPending: true }]);
  const after = await f.audit();
  expect(after).toMatchObject({ pendingRequestKeys: [], unknownRequestKeys: [f.key(3)],
    reservedMicroUsd: f.questions[2]!.ask.reserveMicroUsd });
  expect(await f.store.original(f.worldId, f.charged)).toEqual(f.receipt);
  const original = vi.spyOn(PrismaRetainedPurchaseStore.prototype, 'original');
  await jobs.collect!();
  expect(original).not.toHaveBeenCalled();
  expect(settle).toHaveBeenCalledTimes(2);
  expect(await f.audit()).toEqual(after);
  expect(await f.job()).toEqual(f.held);
  expect(await qaTrialStopped(db, state.trial)).toBe(false);
  expect(await qaTrialStopped(db, state.trial, f.gameId)).toBe(true);
  expect(f.calls).toEqual({ posts: 3, gets: ['resp_synthetic_' + f.first, 'resp_synthetic_' + (3 - f.first)], unexpected: 0 });
});

it('keeps the entire reserve after a proven unpriced outcome and never changes an existing unknown', async () => {
  const f = await submitted(), budget = boardWizardBudgetOf(c);
  await stopQaTrial(db, state.trial, { kind: 'FAULT', gameId: f.gameId });
  const prior = await budget.readRequest(f.worldId, f.key(3));
  let unpriced = '';
  vi.spyOn(f.ctx.backgroundReview, 'retrieve').mockImplementationOnce(async id => {
    unpriced = f.key(Number(id.slice(-1)));
    f.calls.gets.push(id);
    return { status: 'failed', reading: { responseId: id, model: 'gpt-6.1-sol', serviceTier: 'flex',
      raw: null, usage: null, finishReason: null, providerError: { code: 'server_error', message: null } } };
  });
  const collect = () => collectSubmittedReviews(f.ctx, f.gameId, { deadlineAt: Date.now() + 45_000, current: async () => true });
  const fault = vi.spyOn(WorldBudget.prototype, 'markUnknown').mockRejectedValueOnce(Error('interrupted accounting'));
  await expect(collect()).rejects.toThrow('interrupted accounting');
  fault.mockRestore();
  const pending = await budget.readRequest(f.worldId, unpriced);
  expect(pending?.state).toBe('pending');
  await collect();
  const held = await budget.readRequest(f.worldId, unpriced);
  expect(held).toMatchObject({ state: 'unknown', reserveMicroUsd: pending!.reserveMicroUsd });
  expect(await collect()).toBe(0);
  expect(await budget.readRequest(f.worldId, unpriced)).toEqual(held);
  expect(await budget.readRequest(f.worldId, f.key(3))).toEqual(prior);
  expect((await f.audit()).reservedMicroUsd).toBe(pending!.reserveMicroUsd + prior!.reserveMicroUsd);
  expect(f.calls.posts).toBe(3);
  expect(f.calls.gets).toHaveLength(2);
});

it.each(['missing', 'price', 'usage', 'fingerprint'] as const)('keeps the reserve on a %s receipt fault after polling its sibling', async issue => {
  const f = await terminalWithoutSettlement();
  const original = PrismaRetainedPurchaseStore.prototype.original;
  vi.spyOn(PrismaRetainedPurchaseStore.prototype, 'original').mockImplementation(async function (
    this: PrismaRetainedPurchaseStore, world, key
  ) {
    const kept = await original.call(this, world, key);
    if (key !== f.charged || !kept?.evidence) return kept;
    if (issue === 'missing') return null;
    if (issue === 'fingerprint') return { ...kept, operationFingerprint: 'e'.repeat(64) };
    return { ...kept, evidence: { ...kept.evidence, ...(issue === 'price' ? { amountMicroUsd: 1 }
      : { rawUsage: { input_tokens: 1, output_tokens: 1 } }) } };
  });
  await expect(f.collect()).rejects.toThrow('BACKGROUND_REVIEW');
  expect(await f.audit()).toMatchObject({ pendingRequestKeys: [f.charged], unknownRequestKeys: [f.key(3)] });
  expect(f.calls).toEqual({ posts: 3, gets: ['resp_synthetic_' + f.first, 'resp_synthetic_' + (3 - f.first)], unexpected: 0 });
});

it.each(['lease', 'refund', 'hold'] as const)('preserves a concurrent %s decision after terminal receipt lookup', async reason => {
  const f = await terminalWithoutSettlement();
  const budget = boardWizardBudgetOf(c);
  let valid = true, checked = false;
  const original = PrismaRetainedPurchaseStore.prototype.original;
  vi.spyOn(PrismaRetainedPurchaseStore.prototype, 'original').mockImplementation(async function (
    this: PrismaRetainedPurchaseStore, world, key
  ) {
    const kept = await original.call(this, world, key);
    if (key === f.charged) {
      checked = true;
      if (reason === 'lease') valid = false;
      if (reason === 'refund') await db.order.update({ where: { id: f.gameId }, data: { paymentStatus: 'REFUNDED', refundedAt: new Date() } });
      if (reason === 'hold') await budget.markUnknown(world, key, 'synthetic concurrent hold');
    }
    return kept;
  });
  await f.collect(async () => valid);
  expect(checked).toBe(true);
  expect(await budget.readRequest(f.worldId, f.charged)).toMatchObject(reason === 'hold'
    ? { state: 'unknown', unknownReasons: ['synthetic concurrent hold'] } : { state: 'pending' });
  expect(await f.job()).toEqual(f.held);
  expect(f.calls.posts).toBe(3);
  expect(f.calls.gets).toHaveLength(2);
});

it('collects two paid replies inside the worker while a third has failed and the job remains parked', async () => {
  const f = await submitted();
  // An operator configuration loss after checkout may not strand paid GETs.
  vi.spyOn(settings, 'env').mockReturnValue({ ...settings.env(), ALERT_EMAILS: '' });
  const original = await f.store.original(f.worldId, f.key(3));
  const jobs = qaWorkerJobs(f.ctx, scope, async () => true);
  await jobs.collect!();
  expect(f.calls.gets.sort()).toEqual(['resp_synthetic_1', 'resp_synthetic_2']);
  expect(await f.audit()).toMatchObject({ held: true, unknownRequestKeys: [f.key(3)], pendingRequestKeys: [],
    reservedMicroUsd: f.questions[2]!.ask.reserveMicroUsd });
  for (const n of [1, 2]) {
    const bill = await f.store.original(f.worldId, f.key(n));
    expect(bill?.evidence?.amountMicroUsd).toBeGreaterThan(0);
    expect(JSON.parse(bill!.bytes.toString()).raw).toBe(f.questions[n - 1]!.text);
    expect((await backgroundRoundOfKey(db, f.gameId, f.worldId, f.key(n)))?.terminal?.kind).toBe('outcome');
  }
  const after = await f.audit();
  await qaWorkerJobs(f.ctx, scope, async () => true).collect!();
  expect(f.calls).toMatchObject({ posts: 3, unexpected: 0 });
  expect(f.calls.gets).toHaveLength(2);
  expect(await f.audit()).toEqual(after);
  expect(await f.job()).toEqual(f.held);
  expect(await f.store.original(f.worldId, f.key(3))).toEqual(original);
});

it('restarts with a conflicting V12 seat and continues healthy V13 GETs while both seats are held', async () => {
  const f = await submitted();
  const sibling = await draft('sibling-' + state.trial, 'journey', false);
  await sibling.checkout();
  const worldId = boardWizardWorldId(sibling.gameId);
  await baseline(worldId);
  const where = { worldId };
  const ledger = () => db.worldBudgetLedger.findUniqueOrThrow({ where });
  const clean = await ledger();
  await conflict(worldId);
  const held = await ledger();
  expect(held).not.toEqual(clean);
  const databaseUrl = 'file:synthetic';
  vi.spyOn(settings, 'env').mockReturnValue({ ...settings.env(), DATABASE_URL: databaseUrl, EMAIL_PROVIDER: 'resend' });
  vi.spyOn(container, 'getContainer').mockReturnValue({ ...f.ctx, databaseUrl, deliverWithProblems: false,
    avatars: { ...f.ctx.avatars, id: 'openai' }, email: { ...f.ctx.email, id: 'resend' } });
  vi.spyOn(gate, 'qaWorkerCommand').mockResolvedValue({ action: 'run', ...scope });
  // One real lease, without the supervisor's production retry delays.
  vi.spyOn(loop, 'superviseQaWorker').mockImplementationOnce(async attempt => {
    const result = await attempt();
    expect(result).toBe('stopped');
    return 'stopped';
  });
  expect(await qaWorkerPreflight(c, scope)).toMatchObject({ seats: 2, verified: 1 });
  const run = vi.spyOn(loop, 'runQaWorkerLoop').mockImplementationOnce(async (jobs, lease) => {
    try {
      expect(await jobs.discover()).toMatchObject({ generation: [], recovery: [] });
      expect(await qaTrialStopped(db, state.trial)).toBe(false);
      expect(await qaTrialStopped(db, state.trial, f.gameId)).toBe(true);
      expect(await qaTrialStopped(db, state.trial, sibling.gameId)).toBe(true);
      expect(await jobs.run(f.gameId, false)).toBe(false);
      expect(await jobs.run(sibling.gameId, true)).toBe(false);
      expect(await jobs.deliver(f.gameId)).toBe(false);
      await jobs.collect!();
      expect(f.calls.gets.sort()).toEqual(['resp_synthetic_1', 'resp_synthetic_2']);
      expect(await ledger()).toEqual(held);
      expect(await f.job()).toEqual(f.held);
      // Synthetic reconciliation from the known clean snapshot only.
      await db.worldBudgetLedger.update({ where, data: { snapshotJson: clean.snapshotJson, revision: { increment: 1 } } });
      expect(await qaWorkerPreflight(c, scope)).toMatchObject({ seats: 2, verified: 2 });
      expect(await qaTrialStopped(db, state.trial, sibling.gameId)).toBe(true);
      await expect(jobs.discover()).resolves.toHaveProperty('generation');
      await jobs.collect!();
    } finally { await lease.release(); }
    return 'stopped';
  });
  const report = vi.fn();
  vi.spyOn(traffic, 'qaSandboxTrafficSample').mockResolvedValue({
    version: 1, at: Math.floor(Date.now() / 1000), deadline: Math.floor(Date.now() / 1000) + 120,
    bytes: 1, cap: 12_000_000_000, drainAt: 9_000_000_000, draining: false,
  });
  expect(await startQaGenerationWorker(['--run'], new AbortController().signal, report)).toEqual({ kind: 'stopped' });
  expect(run).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledWith('scope-unverified');
  expect(f.calls).toEqual({ posts: 3, gets: ['resp_synthetic_1', 'resp_synthetic_2'], unexpected: 0 });
});

it('skips GETs and financial writes if the target ledger conflicts after the retained lookup', async () => {
  const f = await submitted(true);
  const ledger = () => db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: f.worldId } });
  let held: Awaited<ReturnType<typeof ledger>> | undefined;
  const get = LocalPatchRetainedPurchaseStore.prototype.get;
  vi.spyOn(LocalPatchRetainedPurchaseStore.prototype, 'get').mockImplementationOnce(async function (
    this: LocalPatchRetainedPurchaseStore, worldId, key
  ) {
    const value = await get.call(this, worldId, key);
    await conflict(f.worldId);
    held = await ledger();
    return value;
  });
  const jobs = qaWorkerJobs(f.ctx, scope, async () => true);
  await jobs.collect!();
  expect(held).toBeDefined();
  await jobs.collect!();
  expect(await collectSubmittedReviews(f.ctx, f.gameId, { deadlineAt: Date.now() + 45_000, current: async () => true })).toBe(0);
  expect(await ledger()).toEqual(held);
  expect(await f.job()).toEqual(f.held);
  expect(f.calls).toEqual({ posts: 3, gets: [], unexpected: 0 });
  expect(await f.audit()).toMatchObject({ conflictRequestKeys: ['baseline'] });
});

it('denies GETs when the lease, deadline, payment or trial authorization has expired', async () => {
  const f = await submitted();
  const before = await f.audit();
  const window = { deadlineAt: Date.now() + 45_000, current: async () => true };
  const poll = (opts = window) => collectSubmittedReviews(f.ctx, f.gameId, opts);
  expect(await poll({ ...window, deadlineAt: Date.now() - 1 })).toBe(0);
  let valid = true;
  expect(await poll({ ...window, current: async () => { const granted = valid; valid = false; return granted; } })).toBe(0);
  const trial = state.trial;
  state.trial += 'closed';
  expect(await poll()).toBe(0);
  state.trial = trial;
  await db.order.update({ where: { id: f.gameId }, data: { paymentStatus: 'REFUNDED', refundedAt: new Date() } });
  expect(await poll()).toBe(0);
  expect(f.calls).toEqual({ posts: 3, gets: [], unexpected: 0 });
  expect(await f.audit()).toEqual(before);
  expect(await f.job()).toEqual(f.held);
});

it.each(['lease', 'deadline', 'refund'] as const)('rechecks %s after the retained lookup before the actual GET', async reason => {
  const f = await submitted();
  const before = await f.audit();
  const deadlineAt = Date.now() + 45_000;
  let lookedUp = false;
  const get = LocalPatchRetainedPurchaseStore.prototype.get;
  vi.spyOn(LocalPatchRetainedPurchaseStore.prototype, 'get').mockImplementationOnce(async function (
    this: LocalPatchRetainedPurchaseStore, worldId, key
  ) {
    const value = await get.call(this, worldId, key);
    if (reason === 'refund') await db.order.update({ where: { id: f.gameId },
      data: { paymentStatus: 'REFUNDED', refundedAt: new Date() } });
    lookedUp = true;
    return value;
  });
  const current = async () => {
    if (lookedUp && reason === 'deadline') vi.spyOn(Date, 'now').mockReturnValue(deadlineAt);
    return !lookedUp || reason !== 'lease';
  };
  expect(await collectSubmittedReviews(f.ctx, f.gameId, { deadlineAt, current })).toBe(0);
  expect(lookedUp).toBe(true);
  expect(f.calls).toEqual({ posts: 3, gets: [], unexpected: 0 });
  expect(await f.audit()).toEqual(before);
  expect(await f.job()).toEqual(f.held);
});

it.each(['storage-unavailable', 'invalid-scope', 'conflict'] as const)('stops the collection immediately on %s', async code => {
  const f = await submitted(), before = await f.audit();
  const error = new RetainedPurchaseError(code, 'synthetic interruption');
  vi.spyOn(LocalPatchRetainedPurchaseStore.prototype, 'get').mockRejectedValueOnce(error);
  await expect(collectSubmittedReviews(f.ctx, f.gameId, { deadlineAt: Date.now() + 45_000,
    current: async () => true })).rejects.toBe(error);
  expect(f.calls).toEqual({ posts: 3, gets: [], unexpected: 0 });
  expect(await f.audit()).toEqual(before);
});

it('retains an in-flight paid answer on lease loss and leaves the next ID for the new worker', async () => {
  const f = await submitted();
  const retrieve = f.ctx.backgroundReview.retrieve.bind(f.ctx.backgroundReview);
  let current = true;
  vi.spyOn(f.ctx.backgroundReview, 'retrieve').mockImplementationOnce(async (...args) => {
    current = false;
    return retrieve(...args);
  });
  const collect = () => collectSubmittedReviews(f.ctx, f.gameId, { deadlineAt: Date.now() + 45_000, current: async () => current });
  expect(await collect()).toBe(1);
  expect(f.calls.gets).toHaveLength(1);
  const first = Number(f.calls.gets[0]!.slice(-1));
  expect((await f.store.original(f.worldId, f.key(first)))?.evidence?.amountMicroUsd).toBeGreaterThan(0);
  expect(await f.audit()).toMatchObject({ pendingRequestKeys: [f.key(3 - first)], unknownRequestKeys: [f.key(3)] });
  current = true;
  expect(await collect()).toBe(1);
  expect(f.calls).toEqual({ posts: 3, gets: ['resp_synthetic_' + first, 'resp_synthetic_' + (3 - first)], unexpected: 0 });
  expect(await f.job()).toEqual(f.held);
});

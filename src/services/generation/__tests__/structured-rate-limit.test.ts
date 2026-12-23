import { c, db, prepare, sqliteCheckoutWriter, state } from './image26-fixture';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { IMAGE26 } from '@/domain/generation/planner/image26';
import { PLAYER_ART_FAULT_DIRECTION } from '@/domain/generation/player-art-faults';
import { structuredCapacityRetryAt, structuredRateLimitDirection } from '@/domain/generation/structured-review-capacity';
import { WorldBudget } from '@/domain/generation/world-budget';
import { DbStorage } from '@/infra/storage/db';
import { openAiCapacityTiming } from '@/infra/generation/openai-capacity-response';
import { OpenAiBackgroundReviews } from '@/infra/generation/openai-background-review';
import { OpenAiAvatarProvider } from '@/infra/generation/openai';
import { BackgroundReviewRefused } from '@/infra/generation/types';
import { PrismaRetainedPurchaseStore, retainedPurchaseKey } from '@/infra/db/prisma-retained-purchase-store';
import { boardWizardBudgetOf, boardWizardWorldId } from '../board-conditioned-wizard';
import { STRUCTURED_RATE_LIMIT_DIRECTION, structuredRateLimit26 } from '../continuity-background';
import { reviewLocalPatchBoard } from '../local-patch-board-review';
import { localPatchPainterForGame, runLocalPatchWorldSlice } from '../local-patch-world';
import { runGenerationPipeline } from '../pipeline';
import { syntheticImage26Wire } from './image26-complete-wire';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const limit = { error: { type: 'tokens', code: 'rate_limit_exceeded', message: 'Rate limit reached', param: null } };
const flexUnavailable = { error: { type: 'server_error', code: 'flex_unavailable', message: 'Resource unavailable', param: null } };

async function oneImage(world: string, version: 12 | 13, options: {
  refusals?: number;
  response?: typeof limit;
  headers?: Record<string, string>;
  waitMs?: number;
  interruptSettlement?: boolean;
} = {}) {
  const { refusals = 1, response = limit, headers, waitMs = 60_000, interruptSettlement = false } = options;
  const picture = await sharp({ create: { width: 384, height: 384, channels: 4, background: '#8755aa' } }).png().toBuffer();
  state.face = true;
  state.review = 'soft-v2';
  const { gameId, claim } = await prepare(picture, world, version === 13);
  const wire = syntheticImage26Wire(version);
  const never = vi.fn(async () => { throw Error('Unexpected alternate dispatch'); });
  const sent: string[] = [];
  const send: typeof fetch = async (url, init) => {
    if (init?.method === 'POST' && new URL(String(url)).pathname === '/v1/responses') {
      sent.push(String(init.body));
      if (sent.length <= refusals) return Response.json(response, { status: 429, headers });
    }
    return wire.send(url, init);
  };
  vi.stubGlobal('fetch', send);
  const ctx = { ...c, visualReview: { request: never }, backgroundReview: new OpenAiBackgroundReviews('synthetic', send),
    avatars: new OpenAiAvatarProvider('synthetic', { model: IMAGE26, quality: 'medium' }) };
  const worldId = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(ctx);
  await db.game.update({ where: { id: gameId }, data: { status: 'PAID' } });
  await db.generationJob.update({ where: { id: claim.jobId }, data: { status: 'QUEUED', attempts: 0, currentStep: null } });
  await runGenerationPipeline(ctx, gameId, { hardDeadlineAt: Date.now() + 290_000 });
  const painter = (await localPatchPainterForGame(ctx, gameId, version))!;
  expect(await runLocalPatchWorldSlice(ctx, painter, gameId, { maxHides: 1, diagnose: never }))
    .toMatchObject({ claimed: true, pending: true, attention: null });
  const current = () => db.targetVariantAsset.findFirstOrThrow({
    where: { assetId: { not: null }, targetInstance: { gameScene: { gameId } } }, include: { targetInstance: true } });
  const image = await current(), sceneId = image.targetInstance.gameSceneId;
  const { hide: hideId, judgedSha256 } = JSON.parse(image.judgeJson!);
  const review = (worker = ctx) => reviewLocalPatchBoard(worker, { gameId, sceneId }, { fence: async () => {} }, { onlyHideId: hideId });
  vi.useFakeTimers({ toFake: ['Date'] });
  const before = await budget.audit(worldId);
  if (interruptSettlement) {
    vi.spyOn(WorldBudget.prototype, 'settle').mockRejectedValueOnce(new Error('Synthetic worker exited before settling refusal'));
    await expect(review()).rejects.toThrow('Synthetic worker exited before settling refusal');
  } else {
    expect(await review()).toMatchObject({ state: 'pending', costCents: 0 });
    expect(await budget.audit(worldId)).toMatchObject({ held: false, settledMicroUsd: before.settledMicroUsd, pendingRequestKeys: [] });
  }
  expect(sent).toHaveLength(1);
  const rests = () => structuredRateLimit26(db, gameId).then(m => m.get(image.id + ':' + judgedSha256));
  if (!interruptSettlement) expect(await rests()).toMatchObject({ kind: 'wait', retryAt: Date.now() + waitMs });
  const keys = await db.auditLog.findMany({ where: { entityId: gameId, id: { startsWith: 'aud_sb_', endsWith: '_intent' } } });
  const key = JSON.parse(keys[0]!.metaJson!).intent.requestKey;
  const original = () => new PrismaRetainedPurchaseStore(db).original(worldId, key);
  expect((await original())?.evidence).toMatchObject({ amountMicroUsd: 0, rawUsage: { status: 429, verifiedRateLimit: true } });
  return { gameId, budget, worldId, before, sent, current, image, review, original, rests, key, never, wire,
    async onFreshWorker(check: (next: () => ReturnType<typeof review>) => Promise<void>) {
      const coldDb = sqliteCheckoutWriter();
      const worker = { ...ctx, db: coldDb, storage: new DbStorage(coldDb),
        backgroundReview: new OpenAiBackgroundReviews('synthetic', send) };
      try { await check(() => review(worker)); } finally { await coldDb.$disconnect(); }
    } };
}

it.each([['journey', 12], ['journey', 13], ['kingdom', 12], ['kingdom', 13]] as const)(
  'rebuilds one authorized %s v%i structured create after a proved zero 429', async (world, version) => {
    const f = await oneImage(world, version);
    const prior = await f.original();
    vi.setSystemTime(Date.now() + 59_999);
    expect(await f.review()).toMatchObject({ state: 'pending', costCents: 0 });
    expect(f.sent).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1);
    expect(await f.rests()).toBeUndefined();
    const next = await f.review();
    expect(next.reason ?? '').not.toContain('does not prove');
    expect(f.sent).toHaveLength(2);
    expect(JSON.parse(f.sent[0]!).input[0].content[0].text.endsWith(PLAYER_ART_FAULT_DIRECTION)).toBe(true);
    expect(JSON.parse(f.sent[1]!).input[0].content[0].text.endsWith(STRUCTURED_RATE_LIMIT_DIRECTION)).toBe(true);
    expect(f.sent[1]!.replace(JSON.stringify(STRUCTURED_RATE_LIMIT_DIRECTION).slice(1, -1), '') === f.sent[0]).toBe(true);
    await f.review();
    await f.review();
    expect(f.sent).toHaveLength(2);
    expect((await f.budget.audit(f.worldId)).settledMicroUsd).toBeGreaterThan(f.before.settledMicroUsd);
    expect(await f.original()).toEqual(prior);
    const current = await f.current();
    expect(current.assetId).toBe(f.image.assetId);
    expect(current.attempts).toBe(f.image.attempts);
    expect(JSON.parse(current.judgeJson!).boardReview.dual.quality.raw).toBeTruthy();
    expect(f.wire.stats()).toMatchObject({ reviews: 1, errors: [] });
    expect(f.never).not.toHaveBeenCalled();
  }, 120_000);

it.each([limit, flexUnavailable])('queues two verified 429s then completes the same paint and tier %#', async response => {
  const f = await oneImage('journey', 13, { refusals: 2, response, headers: { 'retry-after': '180' }, waitMs: 180_000 });
  expect(JSON.parse(f.sent[0]!).service_tier).toBe('flex');
  vi.setSystemTime(Date.now() + 179_999);
  expect(await f.review()).toMatchObject({ state: 'pending', costCents: 0 });
  expect(f.sent).toHaveLength(1);
  vi.setSystemTime(Date.now() + 1);
  expect(await f.review()).toMatchObject({ state: 'pending', costCents: 0 });
  expect(await f.rests()).toMatchObject({ kind: 'wait', retryAt: Date.now() + 180_000, since: expect.any(Number) });
  expect(await f.budget.audit(f.worldId)).toMatchObject({ held: false, settledMicroUsd: f.before.settledMicroUsd, pendingRequestKeys: [] });
  vi.setSystemTime(Date.now() + 179_999);
  expect(await f.review()).toMatchObject({ state: 'pending' });
  expect(f.sent).toHaveLength(2);
  vi.setSystemTime(Date.now() + 1);
  expect((await f.review()).state).not.toBe('held');
  expect(f.sent).toHaveLength(3);
  const last = JSON.parse(f.sent[2]!);
  expect(last.service_tier).toBe('flex');
  expect(last.input[0].content[0].text.endsWith(structuredRateLimitDirection(2))).toBe(true);
  expect(f.sent[2]!.replace(JSON.stringify(structuredRateLimitDirection(2)).slice(1, -1), '')).toBe(f.sent[0]);
  await f.review();
  await f.review();
  expect(f.sent).toHaveLength(3);
  expect(f.wire.stats()).toMatchObject({ reviews: 1, errors: [] });
  const current = await f.current();
  expect(current).toMatchObject({ assetId: f.image.assetId, attempts: f.image.attempts });
  expect(JSON.parse(current.judgeJson!).boardReview.dual.quality.raw).toBeTruthy();
}, 120_000);

it('reconciles the exact old reservation after a cold restart and makes one paid create', async () => {
  const f = await oneImage('journey', 12, { response: flexUnavailable, interruptSettlement: true });
  expect(await f.budget.readRequest(f.worldId, f.key)).toMatchObject({ state: 'pending' });
  vi.setSystemTime(Date.now() + 59_999);
  await f.onFreshWorker(async review => {
    expect(await review()).toMatchObject({ state: 'pending' });
    expect(f.sent).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1);
    expect((await review()).state).not.toBe('held');
    await review();
    await review();
  });
  expect(await f.budget.readRequest(f.worldId, f.key)).toMatchObject({ state: 'settled', evidence: { amountMicroUsd: 0 } });
  expect(await f.budget.audit(f.worldId)).toMatchObject({ held: false, pendingRequestKeys: [] });
  expect(f.sent).toHaveLength(2);
  expect(f.wire.stats()).toMatchObject({ reviews: 1, errors: [] });
  expect(await f.current()).toMatchObject({ assetId: f.image.assetId, attempts: f.image.attempts });
}, 120_000);

it('keeps a provider veto for operations without another send or charge', async () => {
  const f = await oneImage('journey', 13, { response: flexUnavailable, headers: { 'x-should-retry': 'false' }, waitMs: 30 * 60_000 });
  vi.setSystemTime(Date.now() + 60 * 60_000);
  expect(await f.review()).toMatchObject({ state: 'pending', reason: expect.stringContaining('explicitly disabled retries') });
  expect(f.sent).toHaveLength(1);
  expect(await f.budget.audit(f.worldId)).toMatchObject({ held: false, settledMicroUsd: f.before.settledMicroUsd, pendingRequestKeys: [] });
}, 120_000);

it('keeps a bounded scheduled probe after each burst of refusals', () => {
  const at = 10_000, refusal = { at };
  expect(structuredCapacityRetryAt(refusal, 7, 'dead0000')).toBe(at + 5 * 60_000);
  expect(structuredCapacityRetryAt(refusal, 8, 'dead0000')).toBe(at + 30 * 60_000);
  expect(structuredCapacityRetryAt(refusal, 9, 'dead0000')).toBe(at + 5 * 60_000);
  expect(structuredCapacityRetryAt({ ...refusal, retryAfterMs: 3_600_000 }, 8, 'dead0000')).toBe(at + 3_600_000);
});

it('does not reconstruct permission from a 429 after its retained zero is lost', async () => {
  const f = await oneImage('journey', 12);
  await db.fileBlob.delete({ where: { key: retainedPurchaseKey(f.worldId, f.key) } });
  expect(await f.rests()).toBeUndefined();
  vi.setSystemTime(Date.now() + 60_000);
  expect(await f.review()).toMatchObject({ state: 'held' });
  expect(f.sent).toHaveLength(1);
}, 120_000);

it.each([{ ...limit, id: 'resp_claimed' }, { ...limit, output: [] }, { ...limit, usage: { input_tokens: 1 } },
  { error: [] }, { error: { id: 'resp_claimed', code: 'rate_limit_exceeded' } }])(
  'never turns a mixed structured 429 envelope into a documented zero %#', async body => {
    const transport = new OpenAiBackgroundReviews('synthetic', async () => Response.json(body, { status: 429 }));
    const refusal = await transport.create({ background: true, store: false, text: { format: { type: 'json_schema' } } })
      .catch(error => error);
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal).not.toBeInstanceOf(BackgroundReviewRefused);
  });

it.each([{ code: 'insufficient_quota', type: 'rate_limit_error' }, { type: 'insufficient_quota', code: 'rate_limit_exceeded' },
  { type: 'rate_limit_error', message: 'billing account' }, { code: 'content_filter' }])(
  'does not admit quota, billing or safety refusals %#', async error => {
    const transport = new OpenAiBackgroundReviews('synthetic', async () => Response.json({ error }, { status: 429 }));
    const refusal = await transport.create({ background: true, store: false, text: { format: { type: 'json_schema' } } })
      .catch(value => value);
    expect(refusal).toBeInstanceOf(BackgroundReviewRefused);
    expect(refusal.verifiedRateLimit).toBeUndefined();
  });

it('proves a documented Flex refusal only on the Flex tier and preserves typed retry timing', async () => {
  const transport = new OpenAiBackgroundReviews('synthetic', async () => Response.json(flexUnavailable, {
    status: 429, headers: { 'retry-after-ms': '123000', 'Retry-After': '90' },
  }));
  const question = { background: true, store: false, text: { format: { type: 'json_schema' } } };
  await expect(transport.create({ ...question, service_tier: 'flex' })).rejects.toMatchObject({
    errorType: 'flex_unavailable', verifiedRateLimit: true, capacityTiming: { retryAfterMs: 123_000 },
  });
  const refusedDefault = await transport.create({ ...question, service_tier: 'default' }).catch(error => error);
  expect(refusedDefault).toBeInstanceOf(BackgroundReviewRefused);
  expect(refusedDefault.verifiedRateLimit).toBeUndefined();
});

it('interprets the supported delay formats without retaining any raw response headers', () => {
  const now = Date.UTC(2026, 11, 23);
  expect(openAiCapacityTiming(new Headers({ 'Retry-After': new Date(now + 720_000).toUTCString() }), now)).toEqual({ retryAfterMs: 720_000 });
  expect(openAiCapacityTiming(new Headers({ 'Retry-After': '1.0015' }), now)).toEqual({ retryAfterMs: 1002 });
  expect(openAiCapacityTiming(new Headers({ 'Retry-After': '12', 'x-should-retry': 'false' }), now)).toEqual({ retryProhibited: true });
  expect(openAiCapacityTiming(new Headers({ 'Retry-After': 'invalid' }), now)).toEqual({});
  expect(openAiCapacityTiming(new Headers({ 'retry-after-ms': '8800000000000000' }), now)).toEqual({ retryProhibited: true });
});

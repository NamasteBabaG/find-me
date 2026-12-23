import { c, db, prepare, state } from './image26-fixture';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { IMAGE26 } from '@/domain/generation/planner/image26';
import { PLAYER_ART_FAULT_DIRECTION } from '@/domain/generation/player-art-faults';
import { OpenAiBackgroundReviews } from '@/infra/generation/openai-background-review';
import { OpenAiAvatarProvider } from '@/infra/generation/openai';
import { BackgroundReviewRefused } from '@/infra/generation/types';
import { PrismaRetainedPurchaseStore, retainedPurchaseKey } from '@/infra/db/prisma-retained-purchase-store';
import { boardWizardBudgetOf, boardWizardWorldId } from '../board-conditioned-wizard';
import { STRUCTURED_RATE_LIMIT_DIRECTION, STRUCTURED_RATE_LIMIT_EXHAUSTED, structuredRateLimit26 } from '../continuity-background';
import { reviewLocalPatchBoard } from '../local-patch-board-review';
import { localPatchPainterForGame, runLocalPatchWorldSlice } from '../local-patch-world';
import { runGenerationPipeline } from '../pipeline';
import { syntheticImage26Wire } from './image26-complete-wire';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const limit = { error: { type: 'tokens', code: 'rate_limit_exceeded', message: 'Rate limit reached', param: null } };
async function oneImage(world: string, version: 12 | 13, refusals = 1) {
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
      if (sent.length <= refusals) return Response.json(limit, { status: 429 });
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
  const review = () => reviewLocalPatchBoard(ctx, { gameId, sceneId }, { fence: async () => {} }, { onlyHideId: hideId });
  vi.useFakeTimers({ toFake: ['Date'] });
  const before = await budget.audit(worldId);
  const result = await review();
  expect(result).toMatchObject({ state: 'pending', costCents: 0 });
  expect(sent).toHaveLength(1);
  expect(await budget.audit(worldId)).toMatchObject({ held: false, settledMicroUsd: before.settledMicroUsd, pendingRequestKeys: [] });
  const rests = () => structuredRateLimit26(db, gameId).then(m => m.get(image.id + ':' + judgedSha256));
  expect(await rests()).toMatchObject({ kind: 'wait', retryAt: Date.now() + 60_000 });
  const keys = await db.auditLog.findMany({ where: { entityId: gameId, id: { startsWith: 'aud_sb_', endsWith: '_intent' } } });
  const key = JSON.parse(keys[0]!.metaJson!).intent.requestKey;
  const original = () => new PrismaRetainedPurchaseStore(db).original(worldId, key);
  expect((await original())?.evidence).toMatchObject({ amountMicroUsd: 0, rawUsage: { status: 429, verifiedRateLimit: true } });
  return { gameId, budget, worldId, before, sent, current, image, review, original, rests, key, never, wire };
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

it('exhausts the single rate retry without another POST, charge or assessment', async () => {
  const f = await oneImage('journey', 13, 2);
  vi.setSystemTime(Date.now() + 60_000);
  expect(await f.review()).toMatchObject({ state: 'held', reason: STRUCTURED_RATE_LIMIT_EXHAUSTED });
  expect(await f.rests()).toEqual({ kind: 'exhausted' });
  vi.setSystemTime(Date.now() + 60 * 60_000);
  await f.review();
  expect(f.sent).toHaveLength(2);
  expect(await f.budget.audit(f.worldId)).toMatchObject({ held: false, settledMicroUsd: f.before.settledMicroUsd, pendingRequestKeys: [] });
}, 120_000);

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

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyTestSchema } from '@/lib/test-schema';
import { DbStorage } from '@/infra/storage/db';
import { PrismaRetainedPurchaseStore } from '@/infra/db/prisma-retained-purchase-store';
import { PrismaWorldBudgetStore } from '@/infra/db/prisma-world-budget-store';
import { OpenAiBackgroundReviews } from '@/infra/generation/openai-background-review';
import { DETECTIVES_OPERATIONAL_RELEASE } from '@/domain/generation/detectives-operational-policy';
import { SAME_PIXEL_DIRECTION, SAME_PIXEL_REVIEW, noStructuredVerdict } from '@/domain/generation/structured-medium-review';
import { STRUCTURED_RATE_LIMIT_DIRECTION } from '@/domain/generation/structured-review-capacity';
import { PLAYER_ART_FAULT_DIRECTION } from '@/domain/generation/player-art-faults';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from '@/domain/generation/single-visual-review';
import { KINGDOM_UNREADABLE_RECOVERY } from '@/domain/generation/kingdom-unreadable-recovery';
import { singleTransportCandidate } from '@/domain/generation/single-transport-continuation';
import { localPatchBoardForVersion } from '@/domain/scene/local-patch-catalog';
import type { Container } from '../../container';
import { boardsOfWorlds } from '../../world-catalog.service';
import { LOCAL_PATCH_SUNBURST_PAINTER, pinLocalPatchPainter } from '../painter-release';
import { LOCAL_PATCH_LEAN_RELEASE, pinLeanRelease } from '../lean-release';
import { pinIdentitySourceRelease } from '../identity-source-release';
import { pinDetectiveSourceScope, sealDetectiveSourceFamily } from '../source-family-scope';
import { DUAL_VISUAL_REVIEW_V3, pinVisualReviewRelease } from '../visual-review-release';
import { pinWorldCostRule, WORLD_COST_RULE } from '../world-cost-rule';
import { boardWizardBudgetOf, boardWizardWorldId } from '../board-conditioned-wizard';
import { askContinuityInBackground, backgroundRoundOfKey, type BackgroundAsk } from '../continuity-background';
import { localPatchEvidenceRecovery } from '../local-patch-review-recovery';
import { recoverPreparedLocalPatchReviews } from '../local-patch-review-interruption-recovery';
import { localPatchPublicationGeometryHash } from '../local-patch-publication-policy';
import { prepareVisualReview, visualReviewMaxCharge, type PreparedVisualReview } from '../visual-review';
import { admitSamePixelReview, samePixelPurchaseProof } from '../same-pixel-review';
import { qaTrialStopped } from '../qa-trial-stop';
import { sha256Bytes } from '../fixed-sprite';
import * as enrollment from '../image26-enrollment';
import * as policy from '../single-medium-policy';
import { syntheticSydneyReview } from './structured-medium-fixture';
import { seedApprovedGame } from './local-patch-fixtures';

const trial = vi.hoisted(() => ({ source: '' }));
vi.mock('../../../lib/env', () => ({ env: () => ({ APP_ENV: 'qa', GENERATION_ENABLED: 'on', GENERATION_DAILY_CENTS: 1800,
  GENERATION_PROVIDER: 'openai', GENERATION_MODEL: 'gpt-image-2.6-sunburst', GENERATION_QUALITY: 'medium',
  PAYMENT_PROVIDER: 'mock', QA_IMAGE26_TRIAL: 'syntheticreview26', LOCAL_PATCH_IDENTITY_SOURCE: 'face-crop-v1',
  QA_IMAGE26_SYNTHETIC_SHA256: trial.source, ALERT_EMAILS: 'ops@example.invalid', LOCAL_PATCH_PAINTER: 'sunburst-v1',
  QA_AUTO_APPROVE: 'false', QA_DELIVER_WITH_PROBLEMS: 'false', QA_WIZARD_MOCK: 'off', LOCAL_PATCH_PROMPT_RELEASE: 'v19' }),
  spendGuard: () => ({ appEnv: 'qa', realGeneration: true, testers: ['synthetic-review-once@example.com'] }),
  flag: () => false, adminEmails: () => [] }));
const gameId = 'synthetic-review-once', worldId = boardWizardWorldId(gameId), variantId = 'synthetic-variant';
let pin: enrollment.Image26Enrollment;
const pixels = Buffer.from('89504e470d0a1a0a0000000d494844520000008000000080', 'hex');
const geometry = { rectJson: '{"x":0}', hitRectJson: '{"x":0}', headAnchorJson: '{"x":0}' };
const f = syntheticSydneyReview(gameId, sha256Bytes(pixels)), hideId = f.target.hideId;
const binding = { hideId, variantId, imageSha256: sha256Bytes(pixels), geometrySha256: localPatchPublicationGeometryHash(geometry),
  identitySha256: f.proof.headEvidence.identitySha256 };
const first = prepareVisualReview({ role: 'scene-quality', effort: 'medium', transport: 'responses-background', tier: 'flex',
  judge: 'gpt-6.1-sol', combined: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, prompt: 'Synthetic Sydney MEDIUM JSON' + PLAYER_ART_FAULT_DIRECTION,
  images: [pixels], labels: ['synthetic-sydney'], structured: f.target });
const second = prepareVisualReview({ ...first, prompt: first.prompt + SAME_PIXEL_DIRECTION });
function ask(question: PreparedVisualReview): BackgroundAsk {
  const bound = visualReviewMaxCharge(question);
  if (!bound.ok) throw Error('Unbounded synthetic question');
  return { gameId, worldId, requestKey: 'self-repair:board:sydney:' + question.fingerprint, question,
    reserveMicroUsd: bound.microUsd, binding, fence: async () => {} };
}
const receipt = (attempt: number, issue = 'no-verdict') => {
  const q = attempt === 1 ? first : second;
  const common = { requestKey: ask(q).requestKey, fingerprint: q.fingerprint, raw: '{}' };
  return { reviewState: 'board-review-complete', verdict: null, wireFault: 'schema', hide: hideId, judgedSha256: binding.imageSha256,
    geometrySha256: binding.geometrySha256, boardReview: { ...common, evidenceReviewAttempt: attempt, dual: { ...binding,
      single: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, quality: { ...common, attempt, policy: q.policy, wireFault: null,
        structuredFault: { code: issue, path: '' } } } } };
};
const row = (attempt: number, issue?: string) => ({ status: 'FAILED', lastError: 'quality-unresolved: missing verdict',
  judgeJson: JSON.stringify({ ...receipt(attempt, issue), unreadableRecovery: KINGDOM_UNREADABLE_RECOVERY }) });
let db: PrismaClient, c: Container, directory: string;
const posts: Record<string, unknown>[] = [];
beforeAll(async () => {
  directory = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), 'findme-same-pixel-')));
  db = new PrismaClient({ datasources: { db: { url: 'file:' + path.join(directory, 'test.db').replaceAll('\\', '/') } } });
  await applyTestSchema(db);
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('Network forbidden'); }));
  vi.spyOn(policy, 'singleMediumReviewPolicyOf').mockResolvedValue({ gameId, worldId, version: 'single-medium-policy/v1', sceneVersion: 13,
    authorizationSha256: 'a'.repeat(64), priorAuthorizationSha256: 'b'.repeat(64), identitySha256: binding.identitySha256,
    reviewMode: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, model: 'gpt-6.1-sol', effort: 'medium', initialTier: 'flex',
    oneUsableAssessmentPerImage: true, worldCapMicroUsd: 6_000_000, automaticBudgetExtension: false });
  ({ c, pin } = await firstReview(db, posts));
}, 120_000);

async function firstReview(db: PrismaClient, posts: Record<string, unknown>[], capacity = false) {
  const transport = new OpenAiBackgroundReviews('offline', (async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      if (capacity && posts.length === 2) return Response.json({
        error: { type: 'server_error', code: 'flex_unavailable', message: 'Synthetic capacity unavailable' },
      }, { status: 429 });
      return new Response(JSON.stringify({ id: 'resp_once_' + posts.length, status: 'queued' }));
    }
    if (init?.method !== 'GET') throw Error('Unexpected transport');
    return new Response(JSON.stringify({ id: 'resp_once_' + posts.length, status: 'completed', model: 'gpt-6.1-sol',
      service_tier: 'flex', usage: { input_tokens: 2000, output_tokens: 500 },
      output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '{}' }] }] }));
  }) as typeof fetch);
  const c = { db, storage: new DbStorage(db), backgroundReview: transport, payment: { id: 'mock' }, analytics: { track: vi.fn() } } as unknown as Container;
  const { userId } = await seedApprovedGame(c, db, { gameId, styleVersion: 'local-patch-world-v1', status: 'DRAFT',
    approved: false, scenes: boardsOfWorlds(['journey']).map(slug => ({ slug, version: 13 })) });
  trial.source = sha256Bytes(await c.storage.get('private/photo-' + gameId + '.jpg'));
  const child = { id: 'chl-' + gameId };
  await db.$transaction(async tx => {
    await tx.childProfile.update({ where: child, data: { originalPhotoAssetId: null, identityAssetId: null } });
    await tx.game.update({ where: { id: gameId }, data: { searchLevel: 'detectives' } });
    await pinVisualReviewRelease(tx, gameId, DUAL_VISUAL_REVIEW_V3);
    await pinLeanRelease(tx, gameId, LOCAL_PATCH_LEAN_RELEASE);
    await pinIdentitySourceRelease(tx, gameId);
    await pinDetectiveSourceScope(tx, gameId, DETECTIVES_OPERATIONAL_RELEASE, c.storage.id);
    await pinWorldCostRule(tx, gameId, WORLD_COST_RULE);
    await pinLocalPatchPainter(tx, gameId, LOCAL_PATCH_SUNBURST_PAINTER);
    await tx.game.update({ where: { id: gameId }, data: { status: 'PACKAGE_SELECTED' } });
    await tx.childProfile.update({ where: child, data: { originalPhotoAssetId: 'ast-photo-' + gameId,
      photoCropJson: JSON.stringify({ x: .25, y: .25, w: .5, h: .5 }) } });
  });
  const paidAt = new Date();
  await db.$transaction(async tx => {
    await sealDetectiveSourceFamily(tx, gameId);
    await enrollment.sealImage26(tx, gameId, 'mock');
    await tx.game.update({ where: { id: gameId }, data: { status: 'TARGETS_GENERATING', searchLevel: 'detectives', paidAt } });
    await tx.order.create({ data: { id: 'synthetic-order', gameId, userId, provider: 'mock', packageTier: 'ONE_WORLD', amountAgorot: 1,
      paymentStatus: 'PAID', paidAt, events: { create: { id: 'synthetic-event', kind: 'PAID', provider: 'mock', providerEventId: 'synthetic-event', payloadJson: '{}' } } } });
    await tx.generationJob.create({ data: { id: 'job_' + gameId, gameId, attempts: 1, currentStep: 'local-patch', status: 'RUNNING' } });
    await PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, worldId);
  });
  const pin = await enrollment.image26EnrollmentOf(db, gameId);
  if (!pin) throw Error('Missing checkout seal');
  expect(pin).toMatchObject({ gameId, trial: 'syntheticreview26', version: 13, source: 'face-crop-v1',
    world: 'journey', level: 'detectives', structuredReview: true, samePixelReview: SAME_PIXEL_REVIEW });
  await c.storage.put('game/synthetic.png', pixels, 'image/png');
  await db.asset.create({ data: { id: 'synthetic-asset', ownerId: userId, type: 'TARGET_SPRITE', visibility: 'GAME', status: 'READY',
    provider: 'local-patch', providerRequestId: gameId, storagePath: 'game/synthetic.png', mimeType: 'image/png', bytes: pixels.length } });
  const targetId = localPatchBoardForVersion('sydney', pin.version)!.hides.find(h => h.id === hideId)!.targetId;
  await db.targetInstance.create({ data: { id: 'synthetic-instance', gameSceneId: 'gsc-' + gameId + '-sydney', targetId,
    targetType: 'CHILD', slotAId: 'a', slotBId: 'b', status: 'FAILED', variants: { create: { id: variantId, variant: 'A',
      slotId: 'a', assetId: 'synthetic-asset', provider: 'local-patch', attempts: 1, ...geometry, ...row(1) } } } });
  expect(await askContinuityInBackground(c, ask(first))).toEqual({ kind: 'proceed' });
  return { c, pin };
}
afterAll(async () => {
  vi.restoreAllMocks(); vi.unstubAllGlobals(); await db.$disconnect();
  if (path.dirname(directory) === realpathSync(tmpdir()) && path.basename(directory).startsWith('findme-same-pixel-'))
    rmSync(directory, { recursive: true });
});

describe('settled same-pixel evidence allowance', () => {
  it('permits only a retained unanswered final message, never a negative, malformed or ambiguous opinion', () => {
    const raw = JSON.stringify(f.answer), omitted = raw.replace('"verdict":"pass",', '');
    for (const input of ['{}', ' ', omitted]) expect(noStructuredVerdict(input, f.target)).toBe(true);
    for (const input of [null, '{', raw, '{"status":"pass"}', omitted.replace('"pictureWhole":"pass"', '"pictureWhole":"fail"'),
      omitted.replace('"doubt":false', '"doubt":true'), omitted.replace('"doubt":false', '"doubt":true,"doubt":false'),
      omitted.replace(hideId, 'another'), omitted.replace('other-person', 'source-child')])
      expect(noStructuredVerdict(input, f.target)).toBe(false);
  });
  it('shares one allowance including a prior Kingdom marker and excludes legacy transport continuation', () => {
    expect(localPatchEvidenceRecovery(row(1))).toMatchObject({ retry: true, nextAttempt: 2 });
    for (const candidate of [row(2), row(1, 'wire'), row(1, 'syntax'), row(1, 'contradiction')]) {
      expect(localPatchEvidenceRecovery(candidate)).toMatchObject({ retry: false, exhausted: true });
      expect(singleTransportCandidate(candidate)).toBeNull();
    }
  });
  it('does not issue a legacy unknown-charge approval on the new cohort', async () => {
    const why: { reason?: string } = {};
    const prepared = { game: { id: gameId } } as Parameters<typeof recoverPreparedLocalPatchReviews>[1];
    expect(await recoverPreparedLocalPatchReviews(c, prepared, [{ requestKey: ask(first).requestKey,
      fingerprint: first.fingerprint, role: 'quality', strategy: 'standard/v1', single: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION }],
      undefined, { why, admitProviderFailed: true, releaseParkedJob: false })).toBe(false);
    expect(why.reason).toContain('original settled receipt');
    expect(posts).toHaveLength(1);
  });
  it('authenticates the original retained purchase, world capacity, explicit pin, body and immutable binding', async () => {
    const key = ask(first).requestKey, budget = boardWizardBudgetOf(c);
    const round = (await backgroundRoundOfKey(db, gameId, worldId, key))!;
    const request = (await budget.readRequest(worldId, key))!, audit = await budget.audit(worldId);
    const kept = (await new PrismaRetainedPurchaseStore(db).get(worldId, key))!;
    const check = (over: Partial<{ next: BackgroundAsk; auth: enrollment.Image26Enrollment; prior: typeof round; bill: typeof request | null;
      receipt: typeof kept | null; funds: typeof audit }>) => {
      const { next, auth, prior, bill, receipt, funds } = { next: ask(second), auth: pin, prior: round, bill: request, receipt: kept, funds: audit, ...over };
      return samePixelPurchaseProof(next, auth, prior, bill, receipt, funds);
    };
    expect(check({})).toMatchObject({ key, raw: '{}' });
    expect(check({ auth: { ...pin, samePixelReview: undefined } as unknown as enrollment.Image26Enrollment })).toBeNull();
    expect(check({ next: ask(prepareVisualReview({ ...second, labels: ['changed'] })) })).toBeNull();
    expect(check({ prior: { ...round, terminal: null } })).toBeNull();
    expect(check({ prior: { ...round, intent: { ...round.intent, bodySha256: 'a'.repeat(64) } } })).toBeNull();
    expect(check({ bill: null })).toBeNull();
    expect(check({ bill: { ...request, state: 'unknown' } })).toBeNull();
    expect(check({ receipt: null })).toBeNull();
    expect(check({ receipt: { ...kept, bytes: Buffer.from('{}') } })).toBeNull();
    for (const changes of [{ held: true }, { remainingMicroUsd: 1 }, { unknownRequestKeys: ['another'] },
      { overrunRequestKeys: ['another'] }, { conflictRequestKeys: ['another'] }])
      expect(check({ funds: { ...audit, ...changes } })).toBeNull();
  });
  it('counts the exact pending second reservation once after interruption, even at the cap', async () => {
    const key = ask(first).requestKey, budget = boardWizardBudgetOf(c), next = ask(second);
    const round = (await backgroundRoundOfKey(db, gameId, worldId, key))!;
    const request = await budget.readRequest(worldId, key), audit = await budget.audit(worldId);
    const kept = await new PrismaRetainedPurchaseStore(db).get(worldId, key);
    const full = { ...audit, state: 'exhausted' as const, canReserve: false, remainingMicroUsd: 0, committedMicroUsd: audit.capMicroUsd,
      settledMicroUsd: audit.capMicroUsd - next.reserveMicroUsd, reservedMicroUsd: next.reserveMicroUsd, pendingRequestKeys: [next.requestKey] };
    const pending = { requestKey: next.requestKey, operationFingerprint: second.fingerprint, reserveMicroUsd: next.reserveMicroUsd,
      scope: 'judge', origin: 'reserved', state: 'pending', unknownReasons: [], conflicts: [] } as const;
    expect(samePixelPurchaseProof(next, pin, round, request, kept, full, pending)).toMatchObject({ key });
    expect(samePixelPurchaseProof(next, pin, round, request, kept, full)).toBeNull();
    expect(samePixelPurchaseProof(next, pin, round, request, kept, full, { ...pending, operationFingerprint: first.fingerprint })).toBeNull();
    expect(samePixelPurchaseProof(next, pin, round, request, kept, full, { ...pending, state: 'unknown' })).toBeNull();
    expect(samePixelPurchaseProof(next, pin, round, request, kept, { ...full, held: true }, pending)).toBeNull();
  });
  it('does not spend the next paint and review coverage on a second assessment', async () => {
    const budget = boardWizardBudgetOf(c), key = 'synthetic-sibling-work';
    const amount = (await budget.audit(worldId)).remainingMicroUsd - ask(second).reserveMicroUsd - 399_999;
    await budget.reserve(worldId, { scope: 'image', requestKey: key, operationFingerprint: 'e'.repeat(64), reserveMicroUsd: amount });
    try {
      expect(await askContinuityInBackground(c, ask(second))).toMatchObject({ kind: 'held' });
      expect(await budget.readRequest(worldId, ask(second).requestKey)).toBeNull();
      expect(posts).toHaveLength(1);
    } finally {
      await budget.settle(worldId, key, { providerNamespace: 'mock', providerRequestId: key, usageId: 'mock-zero', rawUsage: { synthetic: true },
        model: 'synthetic', amountMicroUsd: 0, costBasis: 'provider-billed' });
    }
  });
  it('stops a revoked trial before a second reservation and does not reopen when PAID reappears', async () => {
    // Separate disposable DB: a revoked trial is intentionally terminal.
    const revoked = new PrismaClient({ datasources: { db: { url: 'file:' + path.join(directory, 'revoked.db').replaceAll('\\', '/') } } });
    const sends: Record<string, unknown>[] = [];
    try {
      await applyTestSchema(revoked);
      const subject = await firstReview(revoked, sends);
      const prior = (await backgroundRoundOfKey(revoked, gameId, worldId, ask(first).requestKey))!;
      await revoked.paymentEvent.update({ where: { id: 'synthetic-event' }, data: { kind: 'FAILED' } });
      await expect(admitSamePixelReview(subject.c, ask(second), subject.pin, prior)).rejects.toThrow('payment authority');
      expect(await askContinuityInBackground(subject.c, ask(second))).toMatchObject({ kind: 'held', reason: expect.stringContaining('trial was stopped') });
      expect(await qaTrialStopped(revoked, subject.pin.trial)).toBe(false);
      expect(await qaTrialStopped(revoked, subject.pin.trial, subject.pin.gameId)).toBe(true);
      await revoked.paymentEvent.update({ where: { id: 'synthetic-event' }, data: { kind: 'PAID' } });
      expect(await askContinuityInBackground(subject.c, ask(second))).toMatchObject({ kind: 'held' });
      expect(await boardWizardBudgetOf(subject.c).readRequest(worldId, ask(second).requestKey)).toBeNull();
      expect(sends).toHaveLength(1);
    } finally { await revoked.$disconnect(); }
  }, 30_000);
  it('allows one new POST on the original pixels after payment proof, then only replays, without changing the painting', async () => {
    const changes = { ...second, images: [Buffer.concat([pixels, Buffer.from('changed')])] };
    expect(await askContinuityInBackground(c, ask(prepareVisualReview(changes)))).toMatchObject({ kind: 'held' });
    const instance = await db.targetInstance.update({ where: { id: 'synthetic-instance' }, data: { targetId: 'wrong-synthetic-target' } });
    expect(await askContinuityInBackground(c, ask(second))).toMatchObject({ kind: 'held' });
    await db.targetInstance.update({ where: { id: instance.id }, data: { targetId:
      localPatchBoardForVersion('sydney', pin.version)!.hides.find(h => h.id === hideId)!.targetId } });
    expect(posts).toHaveLength(1);
    expect(await askContinuityInBackground(c, ask(second))).toEqual({ kind: 'proceed' });
    expect(await askContinuityInBackground(c, ask(second))).toEqual({ kind: 'proceed' });
    expect(await askContinuityInBackground(c, ask(prepareVisualReview({ ...second, prompt: second.prompt + SAME_PIXEL_DIRECTION })))).toMatchObject({ kind: 'held' });
    expect(await askContinuityInBackground(c, ask(prepareVisualReview({ ...first,
      prompt: 'Synthetic Sydney MEDIUM JSON' + SAME_PIXEL_DIRECTION + PLAYER_ART_FAULT_DIRECTION })))).toMatchObject({ kind: 'held' });
    expect(await askContinuityInBackground(c, ask(prepareVisualReview({ ...first, prompt: 'another opinion' })))).toMatchObject({ kind: 'held' });
    expect(posts).toHaveLength(2);
    expect(JSON.stringify(posts[1]).replace(JSON.stringify(SAME_PIXEL_DIRECTION).slice(1, -1), '')).toBe(JSON.stringify(posts[0]));
    const audit = await boardWizardBudgetOf(c).audit(worldId);
    expect(audit).toMatchObject({ capMicroUsd: 6_000_000, committedMicroUsd: 10_000, reservedMicroUsd: 0 });
    expect(await db.targetVariantAsset.findUnique({ where: { id: variantId } })).toMatchObject({ assetId: 'synthetic-asset', attempts: 1 });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('queues a verified same-pixel refusal after the original paid answer and preserves both purchases', async () => {
    const cold = new PrismaClient({ datasources: { db: { url: 'file:' + path.join(directory, 'capacity.db').replaceAll('\\', '/') } } });
    const sends: Record<string, unknown>[] = [];
    try {
      await applyTestSchema(cold);
      vi.useFakeTimers({ toFake: ['Date'] });
      const { c: worker } = await firstReview(cold, sends, true);
      const budget = boardWizardBudgetOf(worker), before = await budget.audit(worldId);
      const retained = new PrismaRetainedPurchaseStore(cold);
      const primary = await retained.original(worldId, ask(first).requestKey);
      const repeat = prepareVisualReview({ ...second, prompt: second.prompt + STRUCTURED_RATE_LIMIT_DIRECTION });
      expect(await askContinuityInBackground(worker, ask(second))).toMatchObject({ kind: 'waiting' });
      vi.setSystemTime(Date.now() + 59_999);
      expect(await askContinuityInBackground(worker, ask(repeat))).toMatchObject({ kind: 'waiting' });
      expect(sends).toHaveLength(2);
      vi.setSystemTime(Date.now() + 1);
      expect(await askContinuityInBackground(worker, ask(repeat))).toEqual({ kind: 'proceed' });
      expect(await askContinuityInBackground(worker, ask(repeat))).toEqual({ kind: 'proceed' });
      expect(sends).toHaveLength(3);
      expect(JSON.stringify(sends[2]).replace(JSON.stringify(STRUCTURED_RATE_LIMIT_DIRECTION).slice(1, -1), '')).toBe(JSON.stringify(sends[1]));
      expect(await retained.original(worldId, ask(first).requestKey)).toEqual(primary);
      expect((await retained.original(worldId, ask(second).requestKey))?.evidence?.amountMicroUsd).toBe(0);
      expect(await budget.audit(worldId)).toMatchObject({ held: false, pendingRequestKeys: [], settledMicroUsd: before.settledMicroUsd * 2 });
      expect(await cold.targetVariantAsset.findUnique({ where: { id: variantId } })).toMatchObject({ assetId: 'synthetic-asset', attempts: 1 });
    } finally { vi.useRealTimers(); await cold.$disconnect(); }
  });

});

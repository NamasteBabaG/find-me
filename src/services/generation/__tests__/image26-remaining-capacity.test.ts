import { c, db, prepare, state } from './image26-fixture';
import { expect, it } from 'vitest';
import { IMAGE26 } from '../../../domain/generation/planner/image26';
import { localPatchBoardForVersion } from '../../../domain/scene/local-patch-catalog';
import { SAME_PIXEL_DIRECTION } from '../../../domain/generation/structured-medium-review';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from '../../../domain/generation/single-visual-review';
import { BACKGROUND_REVIEW_ROUND_VERSION, type BackgroundReviewEvent } from '../../../domain/generation/background-review-round';
import { boardWizardBudgetOf, boardWizardWorldId, trialComparisonBudgetOf } from '../board-conditioned-wizard';
import { image26EnrollmentOf } from '../image26-enrollment';
import { coversOtherWork, samePixelReservationFits } from '../same-pixel-review';
import { trialRemainingCapacity, sunburstRequiredPaintCapacity } from '../sunburst-review-capacity';
import * as background from '../continuity-background';
import { prepareVisualReview, visualReviewMaxCharge } from '../visual-review';
import { localPatchPublicationGeometryHash } from '../local-patch-publication-policy';
import { sha256Bytes } from '../fixed-sprite';
import { bill } from './local-patch-fixtures';
import { syntheticSydneyReview } from './structured-medium-fixture';

async function fixture(world: string, detectives: boolean) {
  state.face = true;
  const { gameId, userId } = await prepare(undefined, world, detectives);
  await db.game.update({ where: { id: gameId }, data: { status: 'TARGETS_GENERATING' } });
  const pin = (await image26EnrollmentOf(db, gameId))!;
  const scene = await db.gameScene.findFirstOrThrow({ where: { gameId, orderIndex: 4 } });
  const hides = localPatchBoardForVersion(scene.sceneSlug, pin.version)!.hides;
  const pixels = Buffer.from('89504e470d0a1a0a0000000d494844520000008000000080', 'hex');
  const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c);
  const synthetic = syntheticSydneyReview(gameId, sha256Bytes(pixels));
  const question = prepareVisualReview({ role: 'scene-quality', effort: 'medium', transport: 'responses-background', tier: 'flex',
    judge: 'gpt-6.1-sol', combined: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, prompt: 'Synthetic MEDIUM JSON' + SAME_PIXEL_DIRECTION,
    images: [pixels], labels: ['synthetic'], structured: synthetic.target });
  const bound = visualReviewMaxCharge(question);
  if (!bound.ok) throw Error('unpriced synthetic question');
  const binding = { hideId: hides[0]!.id, variantId: 'variant-' + gameId, identitySha256: 'c'.repeat(64),
    imageSha256: sha256Bytes(pixels), geometrySha256: 'e'.repeat(64) };
  const ask = { gameId, worldId, requestKey: 'self-repair:board:' + scene.sceneSlug + ':' + question.fingerprint,
    question, binding, reserveMicroUsd: bound.microUsd, fence: async () => {} };
  const first = (n: number, attempt = 1) => hides[n]!.id + ':' + hides[n]!.pose + ':render:' + attempt;
  async function paint(n: number, attempt = 1) {
    const key = first(n, attempt);
    await ledger.reserve(worldId, { requestKey: key, scope: 'image', reserveMicroUsd: 150_000, operationFingerprint: 'a'.repeat(64) });
    await ledger.settle(worldId, key, { ...bill('paid-' + gameId + '-' + n + '-' + attempt, 50_000), model: IMAGE26 });
  }
  const covers = async (pending = false) => coversOtherWork(db, ask, await ledger.audit(worldId), pending,
    key => ledger.readRequest(worldId, key), pin);
  return { ledger, pin, gameId, worldId, userId, scene, hides, paint, ask, covers, first };
}

it.each([['journey', false], ['kingdom', false], ['journey', true], ['kingdom', true]] as const)(
  'protects all unstarted %s paints (detectives=%s) without stranding a retry or duplicating its hold', async (world, detectives) => {
    const { ledger, pin, gameId, worldId, paint, ask, covers, first } = await fixture(world, detectives);
    const cost = async (owed: number) => trialRemainingCapacity(db, pin, await ledger.audit(worldId), owed);
    await ledger.reserve(worldId, { requestKey: 'initial', scope: 'judge', reserveMicroUsd: 1, operationFingerprint: '1'.repeat(64) });
    await ledger.settle(worldId, 'initial', bill('seed-' + gameId, 1));
    expect(await cost(0)).toBe(4_300_000);
    await paint(0);
    await paint(0, 2);
    expect(await cost(0)).toBe(4_150_000);
    expect(await cost(1)).toBe(4_400_000);
    const topUp = (await ledger.audit(worldId)).remainingMicroUsd - 4_150_000 - ask.reserveMicroUsd - 1;
    await ledger.reserve(worldId, { requestKey: 'prior', scope: 'judge', reserveMicroUsd: topUp, operationFingerprint: '2'.repeat(64) });
    await ledger.settle(worldId, 'prior', bill('prior-' + gameId, topUp));
    expect(await covers()).toBe(true);
    const guarded = trialComparisonBudgetOf(c, async tx => {
      if (!await samePixelReservationFits(tx, ask, pin)) throw Error('deferred');
    });
    const reserve = () => guarded.reserve(worldId, { requestKey: ask.requestKey, scope: 'judge',
      reserveMicroUsd: ask.reserveMicroUsd, operationFingerprint: ask.question.fingerprint });
    await ledger.reserve(worldId, { requestKey: 'sibling', scope: 'judge', reserveMicroUsd: 2, operationFingerprint: '3'.repeat(64) });
    const before = await ledger.audit(worldId);
    expect(await covers()).toBe(false);
    await expect(reserve()).rejects.toThrow('deferred');
    expect(await ledger.audit(worldId)).toEqual(before);
    expect(await ledger.readRequest(worldId, ask.requestKey)).toBeNull();
    await ledger.settle(worldId, 'sibling', bill('sibling-' + gameId, 1));
    expect(await covers()).toBe(true);
    expect((await reserve()).acquired).toBe(true);
    expect((await reserve()).acquired).toBe(false);
    expect((await ledger.audit(worldId)).remainingMicroUsd).toBe(4_150_000);
    expect(await covers(true)).toBe(true);
    await ledger.reserve(worldId, { requestKey: first(1), scope: 'image', reserveMicroUsd: 150_000, operationFingerprint: 'd'.repeat(64) });
    const held = (await ledger.audit(worldId)).remainingMicroUsd;
    expect(await cost(0)).toBeNull();
    await ledger.markUnknown(worldId, first(1), 'synthetic interrupted first painting');
    expect((await ledger.audit(worldId)).remainingMicroUsd).toBe(held);
    expect(await cost(0)).toBeNull();
    expect(await sunburstRequiredPaintCapacity(c, gameId, ask.binding.variantId)).toBe(400_000);
  }, 60_000);

it('credits only an exactly submitted sibling and preserves its full hold if its answer disappears', async () => {
  const { ledger, gameId, worldId, userId, scene, hides, paint, ask, covers } = await fixture('journey', false);
  await paint(0);
  await paint(1);
  const sibling = hides[1]!, pixels = Buffer.from('synthetic-sibling'), imageSha256 = sha256Bytes(pixels);
  const assetId = 'asset-' + gameId, variantId = 'sibling-' + gameId, storagePath = 'game/' + assetId + '.png';
  const geometry = { rectJson: '{"x":0}', hitRectJson: '{"x":0}', headAnchorJson: '{"x":0}' };
  await c.storage.put(storagePath, pixels, 'image/png');
  await db.asset.create({ data: { id: assetId, ownerId: userId, type: 'TARGET_SPRITE', visibility: 'GAME', status: 'READY',
    provider: 'local-patch', providerRequestId: gameId, storagePath, mimeType: 'image/png', bytes: pixels.length } });
  await db.targetInstance.create({ data: { id: 'instance-' + gameId, gameSceneId: scene.id, targetId: sibling.targetId,
    targetType: 'CHILD', slotAId: 'a', slotBId: 'b', status: 'GENERATED', variants: { create: { id: variantId, variant: 'A',
      slotId: 'a', assetId, provider: 'local-patch', attempts: 1, ...geometry, status: 'GENERATED',
      judgeJson: JSON.stringify({ judgedSha256: imageSha256 }) } } } });
  const fingerprint = '3'.repeat(64), requestKey = 'self-repair:board:' + scene.sceneSlug + ':' + fingerprint;
  const roundId = background.backgroundRoundIdOf(worldId, requestKey), responseId = 'resp_synthetic';
  const save = (event: BackgroundReviewEvent) => db.auditLog.create({ data: { id: 'aud_sb_' + roundId + '_' + event.kind,
    actorType: 'SYSTEM', action: background.SOL_BACKGROUND_ACTION, entityType: 'Game', entityId: gameId, metaJson: JSON.stringify(event) } });
  await save({ kind: 'intent', intent: { gameId, worldId, roundId, requestKey, fingerprint, bodySha256: '5'.repeat(64),
    reserveMicroUsd: 100_000, version: BACKGROUND_REVIEW_ROUND_VERSION, policyVersion: ask.question.policy.version,
    binding: { hideId: sibling.id, variantId, imageSha256, geometrySha256: localPatchPublicationGeometryHash(geometry),
      identitySha256: ask.binding.identitySha256 } } });
  await ledger.reserve(worldId, { requestKey, scope: 'judge', operationFingerprint: fingerprint, reserveMicroUsd: 100_000 });
  const expense = (await ledger.audit(worldId)).remainingMicroUsd - 4_000_000 - ask.reserveMicroUsd;
  await ledger.reserve(worldId, { requestKey: 'prior', scope: 'judge', reserveMicroUsd: expense, operationFingerprint: '4'.repeat(64) });
  await ledger.settle(worldId, 'prior', bill('prior-' + gameId, expense));
  const at = Date.now();
  expect(await covers()).toBe(false);
  await save({ kind: 'claim', at });
  expect(await covers()).toBe(false);
  await save({ kind: 'submitted', at, responseId });
  expect(await covers()).toBe(true);
  await db.fileBlob.update({ where: { key: storagePath }, data: { data: Buffer.from('changed') } });
  expect(await covers()).toBe(false);
  await db.fileBlob.update({ where: { key: storagePath }, data: { data: pixels } });
  expect(await covers()).toBe(true);
  await save({ kind: 'outcome', responseId, at: at + 700_000, state: 'missing', providerStatus: 'missing' });
  expect(await covers()).toBe(false);
  const held = (await ledger.audit(worldId)).remainingMicroUsd;
  await ledger.markUnknown(worldId, requestKey, 'synthetic missing response');
  expect((await ledger.audit(worldId)).remainingMicroUsd).toBe(held);
  expect(await covers()).toBe(false);
}, 60_000);

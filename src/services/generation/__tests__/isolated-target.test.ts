import { c, db, prepare, state } from './image26-fixture';
import { afterEach, expect, it, vi } from 'vitest';
import * as settings from '@/lib/env';
import { BACKGROUND_REVIEW_ROUND_VERSION } from '@/domain/generation/background-review-round';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from '@/domain/generation/single-visual-review';
import { RETAINED_PURCHASE_VERSION, retainedPayloadDigest as sha } from '@/domain/generation/retained-purchase';
import type { WorldBudgetRequest, WorldBudgetSnapshot, WorldReservationInput } from '@/domain/generation/world-budget';
import { SELF_REPAIR_VERSION } from '@/domain/scene/local-patch-self-repair';
import { AUTHORED_RECOVERY_CONTEXT_VERSION } from '@/domain/scene/local-patch-authored-recovery';
import { localPatchBoardForVersion } from '@/domain/scene/local-patch-catalog';
import { sourcePlacementCanonical as canonical, sourcePlacementSha256 as hash } from '@/domain/scene/source-placement-release';
import { PrismaRetainedPurchaseStore } from '@/infra/db/prisma-retained-purchase-store';
import { CURRENT_JUDGE_PRICING_VERSION, judgeCharge } from '@/infra/generation/judge';
import { DISTINCT_SPARE_PAIR } from "@/domain/generation/spare-choice";
import { cropOf } from "@/domain/scene/local-patch-hides";
import { KINGDOM_FALLBACK_PLACEMENT } from "../../../../content/detectives/kingdom/fallback-placement-v1";
import { AUTHORED_BOARD_SPARES, pinBoardSpareRelease } from "../board-spare-release";
import { QA_SPARES } from '../../../../content/detectives/spare-release';
import { backgroundRoundIdOf, SOL_BACKGROUND_ACTION } from '../continuity-background';
import { pinnedImageRequest } from "../pinned-image-request";
import { isolatedTarget } from '../isolated-target';
import { inventorySelfRepairRequest } from '../local-patch-self-repair';
import * as medium from '../single-medium-policy';
import { BOARD_SPARE_CHOICE, SPARE_CHOICE, SPARE_FIRST } from '../spare-choice';

afterEach(() => vi.restoreAllMocks());
const h = (n: number) => n.toString(16).repeat(64);
const release = QA_SPARES.find(r => r.profile.boardId === 'sydney')!;
const request = (requestKey: string, scope: 'image' | 'judge', operationFingerprint = h(9)): WorldReservationInput =>
  ({ scope, requestKey, operationFingerprint, reserveMicroUsd: scope === 'image' ? 150_000 : 250_000 });
const pending = (input: WorldReservationInput) =>
  ({ ...input, state: 'pending', origin: 'reserved', unknownReasons: [], conflicts: [] } as const);
const paid = (input: WorldReservationInput) => ({
  ...pending(input), state: 'settled', evidence: { model: input.scope === 'image' ? 'gpt-image-2.6-sunburst' : 'gpt-6.1-sol',
    providerNamespace: 'openai:find-me-existing', providerRequestId: 'synthetic-' + input.operationFingerprint,
    rawUsage: {}, usageId: hash({}), amountMicroUsd: 111, costBasis: 'conservative-upper-estimate' }
} as const);

async function fixture(version: 12 | 13 = 13, spare: boolean | "v2" = false, which = release, world = "journey") {
  if (spare) {
    const env = settings.env;
    vi.spyOn(settings, 'env').mockImplementation(() => ({ ...env(), LOCAL_PATCH_SPARE_SPOTS: spare === 'v2' ? 'v2' : 'v1' }));
  }
  const { gameId } = await prepare(undefined, world, version === 13);
  const worldId = gameId + ':board-wizard';
  const board = localPatchBoardForVersion(which.profile.boardId, version)!;
  const hide = board.hides.find(h => h.targetId === which.profile.targetId)!;
  const id = 'target-' + gameId, variantId = 'row-' + gameId;
  await db.game.update({ where: { id: gameId }, data: { status: 'TARGETS_GENERATING' } });
  await db.targetInstance.create({ data: { id, targetId: hide.targetId, gameSceneId: 'gsc-' + gameId + '-' + which.profile.boardId,
    targetType: 'CHILD', slotAId: 'a', slotBId: 'b', variants: { create: {
      id: variantId, provider: 'local-patch', slotId: 'a', variant: 'A', attempts: 1, status: 'PENDING' } } } });
  const set = async (status: string, attempts: number, value: unknown) =>
    db.targetVariantAsset.update({ where: { id: variantId }, data: { status, attempts, judgeJson: JSON.stringify(value) } });
  const read = (next: WorldReservationInput, requests: WorldBudgetRequest[] = []) =>
    isolatedTarget(db, { worldId, requests }, next);
  const expected = { hideId: hide.id, variantId, imageSha256: h(1) };
  const base = hide.id + ':' + hide.pose + ':render:';
  const inventory = (key: string) => inventorySelfRepairRequest(c, gameId, key, async () => {});
  return { read, worldId, gameId, set, inventory, expected, hide, base, variantId };
}

it.each([true, "v2"] as const)("recovers only the pose sealed in the Paris draft %s", async flag => {
  const f = await fixture(13, flag, QA_SPARES[0]!);
  const standing = f.hide.id + ":standing:render:";
  const [allowed, wrong] = flag === "v2" ? [standing, f.base] : [f.base, standing];
  expect(allowed).not.toEqual(wrong);
  for (const attempt of [1, 2]) {
    if (attempt === 2) await f.set("PENDING", 2, {});
    expect(await f.read(request(allowed + attempt, "image"))).toEqual({ ...f.expected, imageSha256: "" });
    expect(await f.read(request(wrong + attempt, "image"))).toBeNull();
    expect((await pinnedImageRequest(db, f.gameId, allowed + attempt))?.attempt).toBe(attempt);
    expect(await pinnedImageRequest(db, f.gameId, wrong + attempt)).toBeNull();
  }
  expect(await pinnedImageRequest(db, f.gameId, allowed + "3")).toBeNull();
  expect(await f.read(request(allowed + 3, "image"))).toBeNull();
});

it.each([12, 13] as const)('binds the exact pending render, row and structured round v%i', async version => {
  const f = await fixture(version);
  const paint = request(f.base + 1, 'image');
  expect(await f.read(paint)).toEqual({ ...f.expected, imageSha256: '' });
  expect(await f.read(request(f.base + 2, 'image'))).toBeNull();
  expect(await f.read(request(f.base + 3, 'image'))).toBeNull();
  expect(await f.read(paint, [pending({ ...paint, operationFingerprint: h(3) })])).toBeNull();
  expect(await f.read(paint, [paid(paint)])).toBeNull();
  const next = request('self-repair:board:sydney:' + h(9), 'judge');
  const roundId = backgroundRoundIdOf(f.worldId, next.requestKey);
  const intent = { version: BACKGROUND_REVIEW_ROUND_VERSION, roundId, gameId: f.gameId, worldId: f.worldId,
    requestKey: next.requestKey, fingerprint: next.operationFingerprint, reserveMicroUsd: next.reserveMicroUsd,
    bodySha256: h(5), binding: { ...f.expected, identitySha256: h(4), geometrySha256: h(6) } };
  expect(await f.read(next)).toBeNull();
  await db.auditLog.create({ data: { id: 'aud_sb_' + roundId + '_intent', actorType: 'SYSTEM', entityType: 'Game',
    entityId: f.gameId, action: SOL_BACKGROUND_ACTION, metaJson: JSON.stringify({ kind: 'intent', intent }) } });
  expect(await f.read(next, [pending(next)])).toEqual(f.expected);
  expect(await f.read({ ...next, reserveMicroUsd: 1 })).toBeNull();
  expect(await f.read({ ...next, operationFingerprint: h(2) })).toBeNull();
  await db.auditLog.create({ data: { id: 'aud_sb_' + roundId + '_claim', actorType: 'SYSTEM', entityType: 'Game',
    entityId: f.gameId, action: SOL_BACKGROUND_ACTION, metaJson: JSON.stringify({ kind: 'claim', at: Date.now() }) } });
  expect(await f.read(next, [pending(next)])).toBeNull();
});

it.each(["historical Sydney", "Paris stall", "Sweet Workshop tray"] as const)("maps only the selected spare from %s", async mode => {
  const isLegacy = mode === "historical Sydney";
  const kingdom = mode === "Sweet Workshop tray";
  const hideId = kingdom ? KINGDOM_FALLBACK_PLACEMENT.hideId : QA_SPARES[0]!.profile.hideId;
  const releaseForTest = isLegacy ? release : AUTHORED_BOARD_SPARES.find(entry => entry.profile.hideId === hideId)!;
  if (!isLegacy) {
    state.face = true;
    state.review = "soft-v2";
  }
  const f = await fixture(13, isLegacy, releaseForTest, kingdom ? "kingdom" : "journey");
  if (!isLegacy) await db.$transaction(tx => pinBoardSpareRelease(tx, f.gameId));
  const primaryPose = isLegacy ? f.hide.pose : kingdom ? KINGDOM_FALLBACK_PLACEMENT.fallback.pose : QA_SPARES[0]!.profile.replacement.pose;
  const primaryKey = [f.hide.id, primaryPose, "render", 1].join(":");
  expect(cropOf((await pinnedImageRequest(db, f.gameId, primaryKey))!.hide)).toEqual(releaseForTest.profile.originalCrop);
  if (!isLegacy) expect(await pinnedImageRequest(db, f.gameId, f.base + "1")).toBeNull();
  const identity = h(7);
  vi.spyOn(medium, 'singleMediumReviewPolicyOf').mockResolvedValue({ version: 'single-medium-policy/v1', gameId: f.gameId,
    worldId: f.worldId, sceneVersion: 13, priorAuthorizationSha256: h(8), identitySha256: identity,
    reviewMode: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, model: 'gpt-6.1-sol', effort: 'medium', initialTier: 'flex',
    oneUsableAssessmentPerImage: true, worldCapMicroUsd: 6_000_000, automaticBudgetExtension: false, authorizationSha256: h(9) });
  const failure = (attempt: 1 | 2) => ({
    hideId: f.hide.id, rowId: f.variantId, attempt, contractSha256: h(6), edge: 'top', kind: 'seam',
    imageSha256: h(3 - attempt), receiptSha256: h(3 + attempt), identitySha256: identity,
    renderRequestKey: [f.hide.id, primaryPose, "render", attempt].join(":"), renderFingerprint: h(9 + attempt), reviewFingerprint: h(11 + attempt),
    reviewRequestKey: 'self-repair:board:' + releaseForTest.profile.boardId + ':' + h(11 + attempt) });
  const first = failure(1), second = failure(2);
  const next = request(f.hide.id + ':' + releaseForTest.profile.replacement.pose + ':render:3', 'image');
  const body = { first, second, gameId: f.gameId, requestKey: next.requestKey,
    placementId: releaseForTest.profile.placementId, releaseSha256: releaseForTest.sha256,
    ...(isLegacy ? {} : { pairPolicy: DISTINCT_SPARE_PAIR }) };
  const choice = { ...body, choiceSha256: hash(body) };
  const bills = [first, second].flatMap(row => [
    paid(request(row.renderRequestKey, 'image', row.renderFingerprint)),
    paid(request(row.reviewRequestKey, 'judge', row.reviewFingerprint)),
  ]);
  const receipt = { hide: f.hide.id, judgedSha256: h(1), spareChoiceSha256: choice.choiceSha256 };
  await f.set('PENDING', 3, receipt);
  expect(await f.read(next, bills)).toBeNull();
  if (!isLegacy) await db.auditLog.create({ data: { id: "aud_board_spare_used_" + hash([f.gameId, 13, releaseForTest.profile.boardId]),
    actorType: "SYSTEM", entityType: "Game", entityId: f.gameId, action: BOARD_SPARE_CHOICE,
    metaJson: canonical({ digest: choice.choiceSha256 }) } });
  for (const [action, value] of [[SPARE_FIRST, first], [SPARE_CHOICE, choice]] as const) {
    await db.auditLog.create({ data: { id: 'aud_spare_' + hash([f.gameId, action, releaseForTest.sha256, f.hide.id]),
      actorType: 'SYSTEM', entityType: 'Game', entityId: f.gameId, action, metaJson: canonical(value) } });
  }
  expect(await f.read(next, bills)).toEqual(f.expected);
  expect(await f.read(next, [...bills, pending(next)])).toEqual(f.expected);
  expect(await f.read(next, [...bills, paid(next)])).toBeNull();
  expect(await f.read(next, bills.slice(1))).toBeNull();
  expect(await f.read(next, [...bills.slice(1), pending(bills[0]!)])).toBeNull();
  expect(await f.read({ ...next, requestKey: f.hide.id + ':other:render:3' }, bills)).toBeNull();
  await f.set('PENDING', 3, { ...receipt, spareChoiceSha256: h(0) });
  expect(await f.read(next, bills)).toBeNull();
  await f.set('APPROVED', 3, receipt);
  expect(await f.read(next, bills)).toBeNull();
});

it.each([12, 13] as const)('v%i diagnosis and redraw require the same frozen inventory, source and paid plan', async version => {
  const f = await fixture(version);
  const diagnosis = request('self-repair:' + f.hide.id + ':diagnosis:1', 'judge');
  const image = request(f.hide.id + ':' + f.hide.pose + ':self-repair:1', 'image', h(8));
  const render = paid(request(f.base + 1, 'image', h(2)));
  const context = { version: AUTHORED_RECOVERY_CONTEXT_VERSION, parentSha256: h(5), sourcePngSha256: h(3) };
  const state = { version: SELF_REPAIR_VERSION, phase: 'diagnosing', contextSha256: h(5), cycle: 1, subjectV2Cycles: 1,
    ...(version === 13 ? { authoredContext: context } : {}), sourceKeys: [f.base + 1], history: [], decision: null,
    imageCostCents: 0, diagnosisCostCents: 0, feedback: 'synthetic' };
  const save = (selfRepair: unknown) => f.set('FAILED', 1, { hide: f.hide.id, judgedSha256: h(1), selfRepair });
  await save(state);
  expect(await f.read(diagnosis, [render])).toBeNull();
  await f.inventory(diagnosis.requestKey);
  expect(await f.read(diagnosis, [render])).toEqual(f.expected);
  expect(await f.read(diagnosis, [render, pending(diagnosis)])).toEqual(f.expected);
  expect(await f.read(diagnosis, [pending(render)])).toBeNull();
  expect(await f.read(diagnosis, [render, paid(diagnosis)])).toBeNull();
  expect(await f.read(diagnosis, [])).toBeNull();
  await save({ ...state, sourceKeys: ['other:pose:render:1'] });
  expect(await f.read(diagnosis, [render])).toBeNull();
  await save({ ...state, cycle: 2 });
  expect(await f.read(diagnosis, [render])).toBeNull();
  const decision = { cause: 'drawing-defect', action: 'redraw-with-new-placement', explanation: 'Synthetic placement correction',
    sourceKey: f.base + 1, returnWindow: { left: 30, top: 40, width: 400, height: 600 },
    protectedCore: { left: 60, top: 80, width: 270, height: 470 }, faceRect: { left: 105, top: 135, width: 60, height: 60 } };
  const raw = JSON.stringify(decision);
  const rawUsage = { prompt_tokens: 1000, completion_tokens: 120 }, model = 'gpt-5.6-sol';
  const amountMicroUsd = Math.ceil(10_000 * judgeCharge(model, rawUsage, CURRENT_JUDGE_PRICING_VERSION).costCents);
  const evidence = { ...paid(diagnosis).evidence, usageId: sha(Buffer.from(JSON.stringify(rawUsage))), rawUsage, model, amountMicroUsd };
  const bill = { ...paid(diagnosis), evidence };
  const bytes = Buffer.from(JSON.stringify({ verdict: null, model, raw, usage: rawUsage, finishReason: 'stop', requestId: evidence.providerRequestId,
    wireFault: null, costUnknown: false, ...(version === 13 ? { authoredRecoveryContext: context } : {}) }));
  const applying = { ...state, phase: 'applying', decision, diagnosisCostCents: amountMicroUsd / 10_000,
    ...(version === 13 ? { authoredDiagnosis: { requestKey: diagnosis.requestKey, operationFingerprint: diagnosis.operationFingerprint,
      rawSha256: sha(Buffer.from(raw)) } } : {}) };
  await save(applying);
  await f.inventory(image.requestKey);
  expect(await f.read(diagnosis, [render])).toBeNull();
  expect(await f.read(image, [render, bill])).toBeNull();
  await new PrismaRetainedPurchaseStore(db).put(f.worldId, diagnosis.requestKey, {
    version: RETAINED_PURCHASE_VERSION, worldId: f.worldId, requestKey: diagnosis.requestKey, scope: 'judge',
    operationFingerprint: diagnosis.operationFingerprint, payloadSha256: sha(bytes), bytes, evidence, unknownReason: null });
  expect(await f.read(image, [render, bill])).toEqual(f.expected);
  expect(await f.read(image, [render, bill, pending(image)])).toEqual(f.expected);
  expect(await f.read(image, [render, pending(diagnosis)])).toBeNull();
  expect(await f.read(image, [render, { ...bill, evidence: { ...evidence, amountMicroUsd: 0 } }])).toBeNull();
  expect(await f.read(image, [bill])).toBeNull();
  await save({ ...applying, decision: { ...decision, action: 'recompose-retained' } });
  expect(await f.read(image, [render, bill])).toBeNull();
  await save({ ...applying, decision: { ...decision, explanation: 'Different retained answer' } });
  expect(await f.read(image, [render, bill])).toBeNull();
  const other: WorldBudgetSnapshot = { worldId: 'other:board-wizard', requests: [render, bill] };
  expect(await isolatedTarget(db, other, image)).toBeNull();
});

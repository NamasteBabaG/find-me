import { isPaintingKey } from "../../domain/generation/owner-image-interruption";
import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { env } from '../../lib/env';
import { FACE_CROP, IMAGE26 } from '../../domain/generation/planner/image26';
import { BOARDS_PER_WORLD, MISSIONS_PER_BOARD } from '../../domain/package';
import { localPatchBoardForVersion } from '../../domain/scene/local-patch-catalog';
import { localPatchReadyReviewOwed } from '../../domain/scene/local-patch-progress';
import { SUNBURST_REVIEW_COVERAGE_MICRO_USD, sunburstPaintRequiredCapacity } from '../../domain/generation/sunburst-painter';
import { SAME_PIXEL_DIRECTION, SAME_PIXEL_REVIEW, noStructuredVerdict } from '../../domain/generation/structured-medium-review';
import { structuredRateLimitDirection, structuredRateLimitOrdinal } from '../../domain/generation/structured-review-capacity';
import { isStructuredMediumPolicy } from '../../domain/generation/visual-review-policy';
import type { BackgroundReviewRound } from '../../domain/generation/background-review-round';
import { auditWorldBudget, type WorldBudgetAudit, type WorldBudgetRequest } from '../../domain/generation/world-budget';
import { RETAINED_PURCHASE_VERSION, retainedPayloadDigest, type RetainedPurchase } from '../../domain/generation/retained-purchase';
import { solBackgroundReviewBody } from '../../infra/generation/openai-background-review';
import { visualReviewCharge } from '../../infra/generation/visual-review-pricing';
import { PrismaRetainedPurchaseStore } from '../../infra/db/prisma-retained-purchase-store';
import { PrismaWorldBudgetStore } from '../../infra/db/prisma-world-budget-store';
import type { Container } from '../container';
import { image26PinCurrent, type Image26Enrollment } from './image26-enrollment';
import { boardWizardBudgetOf, assertGenerationSpendAllowed } from './board-conditioned-wizard';
import { backgroundRoundOfKey, type BackgroundAsk } from './continuity-background';
import { structuredReceiptMatches } from './local-patch-dual-evidence';
import { localPatchEvidenceRecovery } from './local-patch-review-recovery';
import { localPatchPublicationGeometryHash } from './local-patch-publication-policy';
import { authoredLocalPatchReviewBinding } from './local-patch-authored-return';
import { trialRemainingCapacity } from './sunburst-review-capacity';
import { singleMediumReviewPolicyOf } from './single-medium-policy';
import { rebuildStructuredReview } from './visual-review';
import { sameChargeEvidence } from './world-budget';
import { sha256Bytes } from './fixed-sprite';

const sha = (v: unknown) => sha256Bytes(Buffer.from(JSON.stringify(v)));

/** A different hide's approved, fully reserved structured interruption may
 * coexist with a paid first answer here. Never discount it from capacity. */
export async function approvedSiblingReservations26(db: Prisma.TransactionClient, gameId: string,
    target: Pick<BackgroundAsk['binding'], 'hideId' | 'variantId' | 'imageSha256'>, supplied?: WorldBudgetAudit) {
  return reviewReservations(db, gameId, target, supplied);
}

/** Not a sibling exception. Only a funded, unchanged second paint can have
 * a failed first paint of its own. This path is for a reread, never a paint. */
export async function samePixelReservations26(db: Prisma.TransactionClient, ask: BackgroundAsk, supplied?: WorldBudgetAudit) {
  if (!samePixelDirection(ask.question.prompt) || ask.worldId !== ask.gameId + ':board-wizard' ||
      ask.question.structured?.candidateSha256 !== ask.binding.imageSha256 ||
      ask.question.structured.hideId !== ask.binding.hideId) return false;
  return reviewReservations(db, ask.gameId, ask.binding, supplied, ask.binding);
}

async function reviewReservations(db: Prisma.TransactionClient, gameId: string,
    target: Pick<BackgroundAsk['binding'], 'hideId' | 'variantId' | 'imageSha256'>, supplied?: WorldBudgetAudit,
    reread?: BackgroundAsk['binding']) {
  const worldId = gameId + ':board-wizard';
  if (!target.hideId || !target.variantId || !/^[0-9a-f]{64}$/.test(target.imageSha256)) return false;
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
  if (!ledger) return false;
  const counted = await (await import('./isolated-failures')).countIsolated(db, ledger.snapshot, target);
  const audit = auditWorldBudget(ledger.snapshot, 6_000_000, counted);
  if (supplied && !isDeepStrictEqual(audit, supplied) || audit.held || audit.overCapMicroUsd ||
      audit.overrunRequestKeys.length || audit.conflictRequestKeys.length) return false;
  if (!audit.unknownRequestKeys.length) return true;
  const { structuredServerReservation26 } = await import('./structured-server-recovery');
  for (const key of audit.unknownRequestKeys) {
    if (counted.has(key)) continue;
    if (isPaintingKey(key)) {
      const { confirmedImageReservation } = await import('./image-interruption-reservation');
      if (reread && key.endsWith(':render:1') && key.split(':')[0] === target.hideId) {
        if (!await confirmedImageReservation(db, gameId, ledger.snapshot, key) ||
            !await replacementMatches(db, gameId, reread, key, ledger.snapshot.requests)) return false;
      } else if (!await confirmedImageReservation(db, gameId, ledger.snapshot, key, target)) return false;
      continue;
    }
    const round = await backgroundRoundOfKey(db, gameId, worldId, key);
    const sibling = round?.intent.binding;
    if (!sibling || sibling.hideId === target.hideId || sibling.variantId === target.variantId ||
        sibling.imageSha256 === target.imageSha256 || !await structuredServerReservation26({ db }, gameId, worldId, key)) return false;
  }
  return true;
}

async function replacementMatches(db: Prisma.TransactionClient, gameId: string, binding: BackgroundAsk['binding'],
    original: string, requests: readonly WorldBudgetRequest[]) {
  const key = original.slice(0, -1) + '2';
  const paid = requests.find(r => r.requestKey === key);
  if (paid?.state !== 'settled' || paid.scope !== 'image' || paid.origin !== 'reserved' ||
      paid.unknownReasons.length || paid.conflicts.length || paid.evidence.amountMicroUsd <= 0 ||
      paid.evidence.amountMicroUsd > paid.reserveMicroUsd || paid.evidence.model !== IMAGE26) return false;
  const row = await db.targetVariantAsset.findFirst({ where: { id: binding.variantId, attempts: 2, provider: 'local-patch',
    variant: 'A', targetInstance: { gameScene: { gameId } } }, include: { targetInstance: { include: { gameScene: true } } } });
  if (!row?.assetId || !row.judgeJson || !localPatchEvidenceRecovery(row)?.retry ||
      localPatchPublicationGeometryHash(row) !== binding.geometrySha256) return false;
  const { gameScene, targetId } = row.targetInstance;
  const hide = localPatchBoardForVersion(gameScene.sceneSlug, gameScene.sceneVersion)?.hides.find(h => h.targetId === targetId);
  if (!hide || hide.id !== binding.hideId || key !== hide.id + ':' + hide.pose + ':render:2') return false;
  const kept = await new PrismaRetainedPurchaseStore(db).get(gameId + ':board-wizard', key);
  if (!kept?.evidence || kept.scope !== 'image' || kept.unknownReason !== null ||
      kept.operationFingerprint !== paid.operationFingerprint || !sameChargeEvidence(kept.evidence, paid.evidence) ||
      retainedPayloadDigest(kept.bytes) !== kept.payloadSha256) return false;
  const { RETAINED_RENDER_VERSION } = await import('./local-patch-render');
  try {
    const receipt = JSON.parse(row.judgeJson), paint = JSON.parse(kept.bytes.toString());
    return receipt.judgedSha256 === binding.imageSha256 && receipt.hide === hide.id && receipt.pose === hide.pose &&
      paint.version === RETAINED_RENDER_VERSION && paint.rejected === null && !paint.failureReceipt &&
      typeof paint.bytesBase64 === 'string' && !!paint.bytesBase64;
  } catch { return false; }
}

// Only the live reader below can attest to the audit it just authenticated.
const siblingProof = Symbol('verified-sibling-reservations');
type CapacityHistory = { primary: number; secondary: number };
const noCapacityHistory: CapacityHistory = { primary: 0, secondary: 0 };

function samePixelDirection(prompt: string) {
  const offset = prompt.indexOf(SAME_PIXEL_DIRECTION);
  return offset >= 0 && structuredRateLimitOrdinal(prompt.slice(offset + SAME_PIXEL_DIRECTION.length)) !== null;
}

/** This is a paid evidence question. Never use an unknown-charge disposition,
 * a second image, or a score inferred from a partial document to qualify it.
 * Removing the single suffix must restore the very same paid request. */
export function samePixelPurchaseProof(ask: BackgroundAsk, pin: Image26Enrollment, prior: BackgroundReviewRound,
    request: WorldBudgetRequest | null, retained: RetainedPurchase | null, audit: WorldBudgetAudit,
    reserved: WorldBudgetRequest | null = null, siblings?: typeof siblingProof, capacity = noCapacityHistory) {
  try {
    const { gameId, worldId, question, binding } = ask;
    const suffix = SAME_PIXEL_DIRECTION + structuredRateLimitDirection(capacity.secondary);
    if (pin.gameId !== gameId || pin.model !== IMAGE26 || !pin.structuredReview || pin.samePixelReview !== SAME_PIXEL_REVIEW ||
        worldId !== gameId + ':board-wizard' || !question.structured || !isStructuredMediumPolicy(question.policy) ||
        !question.prompt.endsWith(suffix) || question.structured.hideId !== binding.hideId ||
        question.structured.candidateSha256 !== binding.imageSha256 || ask.ownerBudgetAuthorizationSha256 !== undefined) return null;
    const prompt = question.prompt.slice(0, -suffix.length) + structuredRateLimitDirection(capacity.primary);
    if (prompt.includes(SAME_PIXEL_DIRECTION)) return null;
    const { question: original, bound: initial } = rebuildStructuredReview({ ...question, prompt });
    const { question: rebuilt, bound: next } = rebuildStructuredReview(question);
    const key = ask.requestKey.slice(0, -64) + original.fingerprint;
    const { intent, terminal, submitted } = prior;
    if (!initial.ok || !next.ok || next.microUsd !== ask.reserveMicroUsd || next.microUsd > 250_000 ||
        rebuilt.fingerprint !== question.fingerprint || !ask.requestKey.endsWith(':' + question.fingerprint) ||
        key === ask.requestKey || intent.requestKey !== key || intent.gameId !== gameId || intent.worldId !== worldId ||
        intent.policyVersion !== original.policy.version || intent.fingerprint !== original.fingerprint ||
        intent.reserveMicroUsd !== initial.microUsd || intent.bodySha256 !== sha(solBackgroundReviewBody(original)) ||
        !isDeepStrictEqual(intent.binding, binding) || !submitted || prior.claimAt === null || prior.cancelAt !== null ||
        terminal?.kind !== 'outcome' || terminal.state !== 'answered' || terminal.providerStatus !== 'completed' ||
        terminal.errorCode !== undefined || terminal.responseId !== submitted.responseId ||
        request?.state !== 'settled' || request.origin !== 'reserved' || request.requestKey !== key || request.scope !== 'judge' ||
        request.reserveMicroUsd !== initial.microUsd || request.operationFingerprint !== original.fingerprint ||
        request.conflicts.length || request.unknownReasons.length ||
        request.evidence.model !== original.policy.model || request.evidence.providerRequestId !== submitted.responseId ||
        request.evidence.providerNamespace !== 'openai:find-me-existing' || request.evidence.amountMicroUsd > initial.microUsd ||
        request.evidence.costBasis !== 'conservative-upper-estimate' ||
        !retained?.evidence || retained.unknownReason !== null || retained.version !== RETAINED_PURCHASE_VERSION ||
        retained.worldId !== worldId || retained.requestKey !== key || retained.scope !== 'judge' ||
        retained.operationFingerprint !== original.fingerprint || !sameChargeEvidence(request.evidence, retained.evidence) ||
        retainedPayloadDigest(retained.bytes) !== retained.payloadSha256 ||
        !structuredReceiptMatches(retained.bytes, original.policy, original.fingerprint, submitted.responseId)) return null;
    const wire = JSON.parse(retained.bytes.toString());
    const charge = visualReviewCharge(original.policy, wire.model, wire.usage, wire.servedServiceTier);
    if (charge.costUnknown || !['default', 'flex'].includes(wire.servedServiceTier) || !wire.usage?.input_tokens ||
        !wire.usage.output_tokens || request.evidence.amountMicroUsd !== Math.ceil(charge.costCents * 10_000) ||
        request.evidence.usageId !== sha(wire.usage) || !isDeepStrictEqual(wire.usage, request.evidence.rawUsage) ||
        wire.verdict !== null || wire.authoredReviewBinding !== binding.authoredReviewBinding ||
        !noStructuredVerdict(wire.raw, question.structured)) return null;
    // A crash between reserving the second key and claiming its POST must
    // neither require a second allowance nor authorize a different key.
    if (reserved && (reserved.state !== 'pending' || reserved.origin !== 'reserved' || reserved.scope !== 'judge' ||
        reserved.requestKey !== ask.requestKey || reserved.operationFingerprint !== question.fingerprint ||
        reserved.reserveMicroUsd !== next.microUsd || reserved.conflicts.length || reserved.unknownReasons.length ||
        !audit.pendingRequestKeys.includes(ask.requestKey) || audit.reservedMicroUsd < next.microUsd)) return null;
    const additional = reserved ? 0 : next.microUsd;
    if (audit.worldId !== worldId || audit.held || !reserved && !audit.canReserve || audit.capMicroUsd !== 6_000_000 ||
        audit.overCapMicroUsd || audit.conflictRequestKeys.length || audit.overrunRequestKeys.length ||
        audit.unknownRequestKeys.length && (siblings !== siblingProof || !(pin.version === 13 && pin.level === 'detectives' ||
          pin.version === 12 && pin.level === 'explorers')) ||
        audit.remainingMicroUsd < additional ||
        audit.committedMicroUsd + additional > audit.capMicroUsd) return null;
    return { key, fingerprint: original.fingerprint, raw: wire.raw as string };
  } catch { return null; }
}

/** Protect the other paid sprites' outstanding reviews and the next ordinary
 * painting with its assessment when a hide still needs one. A sibling's
 * pending reservation already covers only its own exact bound question. */
export async function coversOtherWork(db: Prisma.TransactionClient, ask: BackgroundAsk, audit: WorldBudgetAudit,
    pendingSelf: boolean, readRequest: (key: string) => Promise<WorldBudgetRequest | null | undefined>, pin?: Image26Enrollment,
    newReservation = false) {
  const { gameId, worldId, binding } = ask;
  const scoped = pin?.source === FACE_CROP;
  // image26-production/v1: a production enrollment (no trial, never beside one) is scoped the same way.
  if (scoped && (pin.gameId !== gameId || pin.model !== IMAGE26 || !image26PinCurrent(pin) ||
      worldId !== gameId + ':board-wizard' || !samePixelDirection(ask.question.prompt))) return false;
  const rows = await db.targetVariantAsset.findMany({ where: {
    id: { not: binding.variantId }, variant: 'A', provider: 'local-patch', targetInstance: { gameScene: { gameId } } },
    select: { id: true, assetId: true, status: true, judgeJson: true, lastError: true, rectJson: true, hitRectJson: true, headAnchorJson: true,
      targetInstance: { select: { targetId: true, gameScene: { select: { sceneSlug: true, sceneVersion: true, game: { select: { ownerId: true } } } } } } } });
  const other = BOARDS_PER_WORLD * MISSIONS_PER_BOARD - 1;
  if (rows.length > other) return false;
  const ready = rows.filter(row => row.assetId && (row.status === 'GENERATED' || localPatchEvidenceRecovery(row)?.retry));
  const owed = new Map(ready.filter(row => row.status !== 'GENERATED' ||
    localPatchReadyReviewOwed(row, { required: true, identitySha256: binding.identitySha256 })).map(row => [row.id, row]));
  for (const key of audit.pendingRequestKeys) {
    if (key === ask.requestKey || !owed.size) continue;
    const round = await backgroundRoundOfKey(db, gameId, worldId, key), intent = round?.intent;
    if (!intent || round?.terminal || intent.requestKey !== key || intent.worldId !== worldId ||
        !intent.policyVersion || !isStructuredMediumPolicy({ version: intent.policyVersion })) continue;
    const row = owed.get(intent.binding.variantId);
    if (!row || intent.binding.identitySha256 !== binding.identitySha256 ||
        intent.binding.geometrySha256 !== localPatchPublicationGeometryHash(row)) continue;
    try { if (JSON.parse(row.judgeJson ?? 'null')?.judgedSha256 !== intent.binding.imageSha256) continue; }
    catch { continue; }
    const pending = await readRequest(key);
    if (scoped) {
      // Only credit a second sprite's exact submitted question. An unclaimed
      // reservation, a lost response or an amended crop still owes a review.
      const { gameScene, targetId } = row.targetInstance;
      if (!row.assetId || !round?.submitted || round.claimAt === null || round.cancelAt !== null ||
          intent.gameId !== gameId || gameScene.sceneVersion !== pin.version ||
          !localPatchBoardForVersion(gameScene.sceneSlug, pin.version)?.hides.some(h => h.id === intent.binding.hideId && h.targetId === targetId) ||
          !key.endsWith(':' + intent.fingerprint) || pending?.requestKey !== key || pending.origin !== 'reserved' ||
          pending.unknownReasons.length || intent.reserveMicroUsd > SUNBURST_REVIEW_COVERAGE_MICRO_USD) continue;
      const receipt = JSON.parse(row.judgeJson!);
      try {
        if (authoredLocalPatchReviewBinding({ ...intent.binding, authoredReturn: receipt.authoredReturn,
          authoredRecovery: receipt.authoredRecovery }) !== intent.binding.authoredReviewBinding) continue;
      } catch { continue; }
      const asset = await db.asset.findUnique({ where: { id: row.assetId } });
      if (!asset || asset.ownerId !== gameScene.game.ownerId || asset.providerRequestId !== gameId || asset.type !== 'TARGET_SPRITE' ||
          asset.provider !== 'local-patch' || asset.status !== 'READY' || asset.deletedAt || asset.visibility !== 'GAME') continue;
      const blob = await db.fileBlob.findUnique({ where: { key: asset.storagePath }, select: { data: true } });
      if (!blob || sha256Bytes(Buffer.from(blob.data)) !== intent.binding.imageSha256) continue;
    }
    if (pending?.scope === 'judge' && pending.state === 'pending' && pending.operationFingerprint === intent.fingerprint &&
        pending.reserveMicroUsd === intent.reserveMicroUsd && !pending.conflicts.length) owed.delete(row.id);
  }
  let floor = ready.length === other ? owed.size * SUNBURST_REVIEW_COVERAGE_MICRO_USD : sunburstPaintRequiredCapacity(owed.size);
  // Only a fresh discretionary comparison can be deferred for new paintings.
  // Do not strand a previously authorized reservation after a crash or change
  // mandatory reviews, outage retries or the historical family of contracts.
  if (scoped && (!pendingSelf || newReservation) && ready.length < other) {
    const all = await trialRemainingCapacity(db, pin, audit, owed.size);
    if (all === null) return false;
    floor = Math.max(floor, all);
  }
  return audit.remainingMicroUsd >= floor + (pendingSelf ? 0 : ask.reserveMicroUsd);
}

/** Called inside the ledger CAS, after writing a *new* hold. The transaction
 * rolls back if a sibling got its reservation first. The ask has already
 * reduced the available balance at this point, so do not subtract it again. */
export async function samePixelReservationFits(tx: Prisma.TransactionClient, ask: BackgroundAsk, pin: Image26Enrollment,
    rt?: { paymentId: string; storageId: string }) {
  // image26-production/v1: the trial rule beside a QA trial, the production rule without one.
  const { image26SpendConfirmed } = await import('./image26-financial');
  if (pin.source !== FACE_CROP || pin.gameId !== ask.gameId || ask.ownerBudgetAuthorizationSha256 !== undefined ||
      !await image26SpendConfirmed(tx, ask.gameId, 'TARGETS_GENERATING', { scope: 'judge', requestKey: ask.requestKey,
        operationFingerprint: ask.question.fingerprint, reserveMicroUsd: ask.reserveMicroUsd }, rt)) return false;
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(ask.worldId);
  if (!ledger) return false;
  const audit = auditWorldBudget(ledger.snapshot, 6_000_000);
  if (audit.unknownRequestKeys.length && !await samePixelReservations26(tx, ask, audit)) return false;
  return coversOtherWork(tx, ask, audit, true, async key => ledger.snapshot.requests.find(r => r.requestKey === key), pin, true);
}

/** The board has already reconstructed the shipping bytes, identity, geometry
 * and source registration. Also verify the live game, its owner, fresh QA
 * authority and the unmodified row before admitting this one new intent. */
export async function admitSamePixelReview(c: Container, ask: BackgroundAsk, pin: Image26Enrollment, prior: BackgroundReviewRound,
    capacity = noCapacityHistory) {
  const { gameId, worldId, binding } = ask;
  if (!image26PinCurrent(pin) || env().GENERATION_MODEL !== IMAGE26 || pin.authority.kind !== 'production' && env().APP_ENV !== 'qa') return false;
  const game = await c.db.game.findUnique({ where: { id: gameId } });
  if (!game?.ownerId || game.status !== 'TARGETS_GENERATING' || !game.paidAt || game.deletedAt || game.readyAt ||
      game.deliveredAt || game.configJson || game.styleVersion !== 'local-patch-world-v1') return false;
  const heldJudge = { scope: 'judge' as const, requestKey: ask.requestKey, operationFingerprint: ask.question.fingerprint };
  await assertGenerationSpendAllowed(c, game.ownerId, gameId, heldJudge);
  const policy = await singleMediumReviewPolicyOf(c.db, gameId);
  if (policy?.sceneVersion !== pin.version || policy.identitySha256 !== binding.identitySha256 ||
      policy.worldCapMicroUsd !== 6_000_000 || policy.automaticBudgetExtension) return false;
  const budget = boardWizardBudgetOf(c), key = prior.intent.requestKey;
  const [request, retained, audit, row, reserved] = await Promise.all([
    budget.readRequest(worldId, key), new PrismaRetainedPurchaseStore(c.db).get(worldId, key), budget.audit(worldId),
    c.db.targetVariantAsset.findUnique({ where: { id: binding.variantId },
      include: { targetInstance: { select: { targetId: true, gameScene: { select: { gameId: true, sceneVersion: true, sceneSlug: true } } } } } }),
    budget.readRequest(worldId, ask.requestKey),
  ]);
  const verifiedSiblings = audit.unknownRequestKeys.length &&
    await samePixelReservations26(c.db, ask, audit) ? siblingProof : undefined;
  const proof = samePixelPurchaseProof(ask, pin, prior, request, retained, audit, reserved, verifiedSiblings, capacity);
  const board = ask.requestKey.split(':')[2];
  const hide = board && localPatchBoardForVersion(board, pin.version)?.hides.find(h => h.id === binding.hideId);
  if (!proof || !row?.judgeJson || !row.assetId || row.variant !== 'A' || row.provider !== 'local-patch' || row.attempts < 1 ||
      !hide || row.targetInstance.gameScene.sceneSlug !== board || row.targetInstance.targetId !== hide.targetId ||
      localPatchPublicationGeometryHash(row) !== binding.geometrySha256 || row.targetInstance.gameScene.gameId !== gameId ||
      row.targetInstance.gameScene.sceneVersion !== pin.version || !localPatchEvidenceRecovery(row)?.retry) return false;
  if (!await coversOtherWork(c.db, ask, audit, !!reserved, key => budget.readRequest(worldId, key), pin)) return false;
  const asset = await c.db.asset.findUnique({ where: { id: row.assetId } });
  if (!asset || asset.ownerId !== game.ownerId || asset.providerRequestId !== gameId || asset.type !== 'TARGET_SPRITE' ||
      asset.provider !== 'local-patch' || asset.status !== 'READY' || asset.deletedAt || asset.visibility !== 'GAME' ||
      sha256Bytes(await c.storage.get(asset.storagePath)) !== binding.imageSha256) return false;
  const receipt = JSON.parse(row.judgeJson), dual = receipt.boardReview.dual;
  return dual.hideId === binding.hideId && dual.imageSha256 === binding.imageSha256 && dual.geometrySha256 === binding.geometrySha256 &&
    dual.identitySha256 === binding.identitySha256 && dual.quality.requestKey === proof.key && dual.quality.fingerprint === proof.fingerprint &&
    dual.quality.raw === proof.raw && dual.quality.structuredFault?.code === 'no-verdict';
}

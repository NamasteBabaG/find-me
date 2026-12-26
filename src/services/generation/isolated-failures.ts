import { boardReviewKey } from "../../domain/scene/board-review-key";
import { explorerHideOnBoard } from "../../domain/scene/patch-hide-id";
import type { Prisma } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import { IMAGE26 } from '../../domain/generation/planner/image26';
import { diagnose, type Incident } from '../../domain/generation/planner/decide';
import { BACKGROUND_REVIEW_TRANSPORT, type BackgroundReviewBinding } from '../../domain/generation/background-review-round';
import { sanitizeProviderError } from '../../domain/generation/background-provider-error';
import { retainedPayloadDigest } from '../../domain/generation/retained-purchase';
import { isStructuredMediumPolicy } from '../../domain/generation/visual-review-policy';
import { auditWorldBudget, getMatchingUnknownContinuationApproval, WorldBudgetError, type WorldBudgetSnapshot,
  type WorldReservationInput } from '../../domain/generation/world-budget';
import { verifiedRetryOrder } from '../../domain/spend-policy';
import { pinnedImageRequest } from "./pinned-image-request";
import { localPatchBoardForVersion } from '../../domain/scene/local-patch-catalog';
import { PrismaRetainedPurchaseStore } from '../../infra/db/prisma-retained-purchase-store';
import { env } from '../../lib/env';
import { backgroundPolicyOfIntent, backgroundRoundOfKey } from './continuity-background';
import { image26EnrollmentOf, image26Selection } from './image26-enrollment';
import { verifiedEmptyImage } from './local-patch-empty-image';
import { singleMediumReviewPolicyOf } from './single-medium-policy';
import { structuredServerProof26, structuredServerReservation26 } from './structured-server-recovery';

type Reader = Prisma.TransactionClient;
type Item = Pick<BackgroundReviewBinding, 'hideId' | 'variantId' | 'imageSha256'>;
type Hold = { subject: Item; diagnosis: ReturnType<typeof diagnose> };
const digest = /^[0-9a-f]{64}$/;
const worldSuffix = ':board-wizard';
const valid = (s: string) => digest.test(s);
const distinct = (a: Item, b: Item) => a.hideId !== b.hideId &&
  (!a.variantId || !b.variantId || a.variantId !== b.variantId) &&
  (!a.imageSha256 || !b.imageSha256 || a.imageSha256 !== b.imageSha256);

/** This is NOT continuation authority. Re-read provenance for each key at
 * reservation and inside the final claim. Retain the original liability and
 * refuse a new action on either the same slot or the same pixels. */
export async function isolatedFailures(db: Reader, snapshot: WorldBudgetSnapshot) {
  const holds = new Map<string, Hold>();
  const worldId = snapshot.worldId;
  if (!worldId.endsWith(worldSuffix)) return holds;
  const gameId = worldId.slice(0, -worldSuffix.length);
  const audit = auditWorldBudget(snapshot, 6_000_000);
  const settings = env();
  if (!audit.unknownRequestKeys.length || audit.overCapMicroUsd || audit.overrunRequestKeys.length ||
    audit.conflictRequestKeys.length || !settings.QA_IMAGE26_TRIAL || settings.APP_ENV !== 'qa' ||
    settings.PAYMENT_PROVIDER !== 'mock' || settings.GENERATION_MODEL !== IMAGE26) return holds;
  const pin = await image26EnrollmentOf(db, gameId);
  if (!pin?.structuredReview || pin.trial !== settings.QA_IMAGE26_TRIAL || pin.gameId !== gameId) return holds;
  const game = await db.game.findUnique({ where: { id: gameId }, include: { scenes: true, orders: { include: { events: true } } } });
  if (!game?.ownerId || game.status !== 'TARGETS_GENERATING' || !game.paidAt || game.readyAt || game.deletedAt ||
    game.configJson || game.deliveredAt || game.styleVersion !== 'local-patch-world-v1' ||
    !verifiedRetryOrder(game.orders, game.ownerId, 'mock')) return holds;
  const selection = image26Selection(game.scenes, game.searchLevel);
  const policy = await singleMediumReviewPolicyOf(db, gameId);
  if (selection.world !== pin.world || selection.level !== pin.level) return holds;
  if (policy) {
    if (policy.worldCapMicroUsd !== 6_000_000 || policy.sceneVersion !== pin.version) return holds;
  } else {
    // The medium review receipt is created on the first question. A lost
    // first painting predates it. Authenticate the frozen artist and subject
    // instead, without ever admitting a review on that proof.
    const { singleLowReviewAuthorization } = await import('./single-low-policy');
    const { worldCeilingMicroUsdOf } = await import('./world-cost-rule');
    const { localPatchPainterRelease } = await import('./painter-release');
    const initial = await singleLowReviewAuthorization(db, gameId);
    if (initial?.kind !== 'from-birth' || initial.sceneVersion !== pin.version ||
        await worldCeilingMicroUsdOf(db, gameId) !== 6_000_000 ||
        await localPatchPainterRelease(db, gameId) !== pin.painter) return holds;
  }
  const store = new PrismaRetainedPurchaseStore(db);
  for (const key of audit.unknownRequestKeys) {
    const request = snapshot.requests.find(r => r.requestKey === key);
    if (request?.state !== 'unknown' || request.origin !== 'reserved' || request.conflicts.length ||
        request.unknownReasons.length !== 1 || 'evidence' in request) return new Map<string, Hold>();
    const approval = getMatchingUnknownContinuationApproval(snapshot, key);
    if (approval) {
      if (request.scope === 'judge' && !await structuredServerReservation26({ db }, gameId, worldId, key))
        return new Map<string, Hold>();
      continue;
    }
    const kept = await store.original(worldId, key);
    if (kept && (kept.evidence || kept.operationFingerprint !== request.operationFingerprint ||
        kept.scope !== request.scope || retainedPayloadDigest(kept.bytes) !== kept.payloadSha256)) continue;
    if (request.scope === 'image') {
      if (key.endsWith(':render:3') && policy && kept) {
        const subject = await (await import('./isolated-spare-image')).isolatedThirdImage(
          db, snapshot, request, kept, pin, policy, game.ownerId);
        if (subject) holds.set(key, { subject, diagnosis: diagnose('PARTIAL', 'RESERVED', false) });
        continue;
      }
      const image = await pinnedImageRequest(db, gameId, key);
      if (!image || (image.sceneVersion ?? 12) !== pin.version) continue;
      const scene = game.scenes.find(s => s.sceneSlug === image.board.board && s.sceneVersion === pin.version);
      if (!scene) continue;
      const row = await db.targetVariantAsset.findFirst({ where: { variant: 'A',
        targetInstance: { gameSceneId: scene.id, targetId: image.hide.targetId } } });
      if (row?.provider !== 'local-patch' || row.attempts !== image.attempt || row.assetId) continue;
      const validReceipt = kept ? verifiedEmptyImage(request, kept)
        : await (await import('./local-patch-pending-image')).abandonedLocalPatchImageProof(
          { db: db as import('../container').Container['db'] }, gameId, request, row.id);
      if (!validReceipt) continue;
      holds.set(key, { subject: { variantId: row.id, hideId: image.hide.id, imageSha256: '' },
        diagnosis: diagnose(kept ? 'PARTIAL' : 'NO_ACK', 'RESERVED', false) });
      continue;
    }
    if (!policy || !kept || request.scope !== 'judge') continue;
    const round = await backgroundRoundOfKey(db, gameId, worldId, key);
    if (!round?.terminal || !round.claimAt || round.terminal.at < round.claimAt || round.cancelAt !== null) continue;
    const { intent, terminal, submitted } = round;
    const binding = intent.binding, contract = backgroundPolicyOfIntent(intent);
    const board = boardReviewKey(key)?.board;
    const explorer = pin.version === 12 && binding.authoredReviewBinding === undefined &&
      explorerHideOnBoard(binding.hideId, board);
    if (!board || !isStructuredMediumPolicy(contract) || intent.gameId !== gameId || intent.worldId !== worldId ||
      intent.fingerprint !== request.operationFingerprint || intent.requestKey !== key || !key.endsWith(':' + intent.fingerprint) ||
      intent.reserveMicroUsd !== request.reserveMicroUsd || intent.reserveMicroUsd > 250_000 ||
      binding.identitySha256 !== policy.identitySha256 || ![binding.imageSha256, binding.geometrySha256,
        intent.bodySha256].every(valid) || !explorer && !valid(binding.authoredReviewBinding ?? '')) continue;
    const scene = game.scenes.find(s => s.sceneSlug === board && s.sceneVersion === pin.version);
    const row = await db.targetVariantAsset.findUnique({ where: { id: binding.variantId }, include: { targetInstance: true } });
    if (!scene || !row?.assetId || row.provider !== 'local-patch' || row.variant !== 'A' ||
      row.targetInstance.gameSceneId !== scene.id || !localPatchBoardForVersion(board, pin.version)?.hides.some(h =>
        h.id === binding.hideId && h.targetId === row.targetInstance.targetId)) continue;
    let wire;
    try { wire = JSON.parse(kept.bytes.toString()); } catch { continue; }
    if (!wire || wire.costUnknown !== true || wire.transport !== BACKGROUND_REVIEW_TRANSPORT ||
        wire.fingerprint !== intent.fingerprint || wire.authoredReviewBinding !== binding.authoredReviewBinding ||
        !isDeepStrictEqual(wire.policy, contract)) continue;
    let incident: Incident;
    if (terminal.kind === 'lost') {
      if (submitted || wire.backgroundState !== 'lost' || wire.requestId !== null || wire.raw !== null ||
        wire.usage !== null || wire.verdict !== null || wire.wireFault !== 'timeout' ||
        kept.unknownReason !== 'Grouped review charge could not be verified' ||
        request.unknownReasons[0] !== key + ": the background create's answer was lost; the charge is unknown and kept in full") continue;
      if (await structuredServerProof26({ db }, gameId, worldId, key)) continue;
      incident = 'NO_ACK';
    } else if (terminal.kind === 'outcome') {
      const id = submitted?.responseId;
      if (!id || !/^resp_[A-Za-z0-9_-]{1,200}$/.test(id) || terminal.responseId !== id ||
          wire.responseId !== id || wire.requestId !== id || submitted.at < round.claimAt || terminal.at < submitted.at) continue;
      const code = sanitizeProviderError(wire.providerError)?.code;
      if (terminal.state === 'missing') {
        if (wire.backgroundState !== 'missing' || kept.unknownReason !== 'The background response expired before its result was read' ||
            request.unknownReasons[0] !== key + ': background response ' + id + ' is no longer available; the charge is unknown and kept in full') continue;
        incident = 'MISSING';
      } else if (terminal.state === 'unpriced') {
        if (wire.providerStatus !== terminal.providerStatus || (terminal.errorCode ?? null) !== (code ?? null) ||
            kept.unknownReason !== 'Background review charge could not be verified' || request.unknownReasons[0] !==
            key + ': background response ' + id + ' ended ' + terminal.providerStatus + (code ? ' (' + code + ')' : '') + ' without a charge that can be stated') continue;
        incident = code === 'content_filter' ? 'SAFETY' : code === 'server_error' || code === 'rate_limit_exceeded' ?
          'TEMPORARY' : terminal.providerStatus === 'incomplete' ? 'PARTIAL' : 'TERMINAL';
      } else continue;
      // Preserve the one separately authorized same-image recovery. Its
      // existing admission path validates the reconstructed question.
      if (await structuredServerProof26({ db }, gameId, worldId, key)) continue;
    } else continue;
    holds.set(key, { subject: binding, diagnosis: diagnose(incident, 'RESERVED', false) });
  }
  return holds;
}

export async function isolatedByGame(db: Reader, gameId: string) {
  const { PrismaWorldBudgetStore } = await import('../../infra/db/prisma-world-budget-store');
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(gameId + worldSuffix);
  return ledger ? isolatedFailures(db, ledger.snapshot) : new Map<string, Hold>();
}

/** A ledger approval binds its immutable fields but cannot attest that the
 * separate recovery receipt still exists. Verify it before every new spend,
 * including when there are zero unapproved unknowns. */
async function verifyApprovals(db: Reader, snapshot: WorldBudgetSnapshot) {
  const worldId = snapshot.worldId, gameId = worldId.slice(0, -worldSuffix.length);
  for (const r of snapshot.requests) {
    if (r.state !== 'unknown') continue;
    const a = getMatchingUnknownContinuationApproval(snapshot, r.requestKey);
    if (!a) continue;
    if (r.scope === 'judge' && await structuredServerReservation26({ db }, gameId, worldId, r.requestKey)) continue;
    if (a.version === 'world-automatic-image-recovery/v1' && r.scope === 'image' &&
        a.approvalId === 'auto-image-' + a.authorizationSha256) {
      const receipt = await db.auditLog.findUnique({ where: { id: a.approvalId } });
      if (receipt?.actorType === 'SYSTEM' && receipt.actorId === null && receipt.entityType === 'Game' &&
          receipt.entityId === gameId && receipt.action === a.policyId && receipt.metaJson &&
          retainedPayloadDigest(Buffer.from(receipt.metaJson)) === a.authorizationSha256) {
        const proof = JSON.parse(receipt.metaJson);
        if (proof?.gameId === gameId && proof.policyId === a.policyId && proof.requestKey === r.requestKey &&
            proof.operationFingerprint === r.operationFingerprint && isDeepStrictEqual(proof.unknownReasons, r.unknownReasons))
          continue;
      }
    }
    throw new WorldBudgetError('world_held', 'The original trial authorization cannot be verified');
  }
}

export async function countIsolated(db: Reader, snapshot: WorldBudgetSnapshot, next?: WorldReservationInput | Item) {
  const empty = new Set<string>();
  if (!snapshot.requests.some(r => r.state === 'unknown') || !snapshot.worldId.endsWith(worldSuffix)) return empty;
  const enrollment = await image26EnrollmentOf(db, snapshot.worldId.slice(0, -worldSuffix.length));
  if (!enrollment) return empty;
  if (next && 'requestKey' in next) {
    if (enrollment.trial !== env().QA_IMAGE26_TRIAL || env().APP_ENV !== 'qa')
      throw new WorldBudgetError('world_held', 'Inactive trial');
    await verifyApprovals(db, snapshot);
  }
  const holds = await isolatedFailures(db, snapshot);
  if (!holds.size) return empty;
  if (next) {
    const target = 'hideId' in next ? next : await (await import('./isolated-target')).isolatedTarget(db, snapshot, next);
    if (!target?.hideId || [...holds.values()].some(h => !distinct(h.subject, target))) return empty;
  }
  return new Set(holds.keys());
}

export async function isolatedAudit(db: Reader, snapshot: WorldBudgetSnapshot, target: Item) {
  return auditWorldBudget(snapshot, 6_000_000, await countIsolated(db, snapshot, target));
}

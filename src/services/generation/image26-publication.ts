import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { auditWorldBudget } from '../../domain/generation/world-budget';
import { productionPaidOrder, spendAllowedFor, verifiedRetryOrder } from '../../domain/spend-policy';
import { PrismaWorldBudgetStore } from '../../infra/db/prisma-world-budget-store';
import { env, spendGuard } from '../../lib/env';
import type { Container } from '../container';
import { image26Runtime, productionAuthorityLive, productionEnrollment } from './image26-financial';
import { image26EnrollmentOf, image26Selection, image26SeatRetained, permittedSyntheticSource, type Image26Enrollment } from './image26-enrollment';
import { WORLD_COST_RULE_CEILING_MICRO_USD, worldCeilingMicroUsdOf } from './world-cost-rule';

type Publication = { ownerId: string | null } & (
  { kind: 'publish' } |
  { kind: 'ready-mail'; recipient: string; viaFallback: boolean; configJson: string }
);

/** An ordinary turn can commit READY and send the notice without ever
 * re-entering worker delivery. Revalidate the paid trial at both boundaries.
 * A historical game with no trial authority keeps its existing contract. */
export async function image26PublicationAllowed(c: Container, db: Prisma.TransactionClient,
    gameId: string, phase: Publication): Promise<boolean> {
  const pin = await image26EnrollmentOf(db, gameId);
  if (!pin) return !await image26SeatRetained(db, gameId);
  const production = productionEnrollment(pin);
  if (production) return productionPublicationAllowed(c, db, gameId, phase, production);
  const cfg = env(), guard = spendGuard();
  if (cfg.APP_ENV !== 'qa' || guard.appEnv !== 'qa' || !guard.realGeneration || cfg.QA_WIZARD_MOCK === 'on' ||
      cfg.QA_IMAGE26_TRIAL !== pin.trial || cfg.PAYMENT_PROVIDER !== 'mock' || c.payment.id !== 'mock' ||
      c.storage.id !== 'db' || !phase.ownerId ||
      await worldCeilingMicroUsdOf(db, gameId) !== WORLD_COST_RULE_CEILING_MICRO_USD) return false;

  const read = () => db.game.findUnique({ where: { id: gameId }, select: {
    ownerId: true, paidAt: true, status: true, deletedAt: true, readyAt: true, deliveredAt: true, configJson: true,
    styleVersion: true, searchLevel: true, owner: { select: { email: true } },
    childProfile: { select: { id: true, ownerId: true, deletedAt: true, originalPhotoAssetId: true, retainOriginalPhoto: true,
      identityAssetId: true, ageYears: true } },
    scenes: { orderBy: { id: 'asc' }, select: { sceneSlug: true, sceneVersion: true } },
    orders: { orderBy: { id: 'asc' }, select: { id: true, userId: true, provider: true, providerPaymentId: true, paymentStatus: true, paidAt: true,
      refundedAt: true, events: { orderBy: { id: 'asc' }, select: { provider: true, providerEventId: true, kind: true } } } },
  } });
  const game = await read();
  const child = game?.childProfile, email = game?.owner?.email;
  if (!game || game.ownerId !== phase.ownerId || !game.paidAt || game.deletedAt ||
      game.styleVersion !== 'local-patch-world-v1' || !child || child.deletedAt || child.ownerId !== game.ownerId ||
      !email || !spendAllowedFor(guard, email) || !verifiedRetryOrder(game.orders, game.ownerId, 'mock')) return false;
  const selection = image26Selection(game.scenes, game.searchLevel);
  if (selection.world !== pin.world || selection.level !== pin.level) return false;
  if (phase.kind === 'publish') {
    if (game.status !== 'TARGETS_GENERATING' || game.readyAt || game.deliveredAt || game.configJson) return false;
  } else {
    if (!game.readyAt || game.status !== 'READY' || game.deliveredAt || game.configJson !== phase.configJson ||
        phase.viaFallback || phase.recipient.toLowerCase() !== email.toLowerCase()) return false;
  }
  if (child.originalPhotoAssetId) {
    const photo = await db.asset.findFirst({ where: { id: child.originalPhotoAssetId, ownerId: phase.ownerId,
      type: 'ORIGINAL_PHOTO', visibility: 'PRIVATE', status: 'READY', deletedAt: null }, select: { storagePath: true } });
    if (!photo) return false;
    const blob = await db.fileBlob.findUnique({ where: { key: photo.storagePath }, select: { data: true } });
    if (!blob || !permittedSyntheticSource(blob.data)) return false;
  } else {
    if (phase.kind !== 'ready-mail') return false;
    const { image26PurgedDelivery } = await import('./image26-delivery');
    if (!await image26PurgedDelivery(c, gameId, phase.ownerId, child, pin.version, phase.configJson)) return false;
  }
  // Source and purge proofs can be slow. A refund, reassignment or edit
  // during those reads invalidates the attempt even after the outbox claim.
  if (phase.kind === 'publish') return true; // already in the publication transaction
  if (!isDeepStrictEqual(pin, await image26EnrollmentOf(db, gameId))) return false;
  const current = await read(), active = spendGuard();
  return isDeepStrictEqual(game, current) && env().QA_IMAGE26_TRIAL === pin.trial &&
    active.appEnv === 'qa' && active.realGeneration && spendAllowedFor(active, email);
}

/**
 * image26-production/v1 (enrollment step 8): the production twin of the trial check above, at both boundaries. The
 * enrolled authority holds on this runtime (the live child grant, PayPlus, durable storage, generation on, no QA trial
 * here); the production seal and pin read back; the webhook's PayPlus sale is the order (`productionPaidOrder`: a
 * declined card then a paid order holds); the owner is the parent the ready mail goes to, never a fallback inbox; and
 * the world's $6 ledger is complete: nothing pending, conflicted, overrun or held, and any proven first transport
 * failure remains reserved in full. There is no tester list and no synthetic source: a production photo
 * is a real family photo, so it is proven present and private before publication and proven purged before the mail.
 *
 * Enrollment step 9: the refusal is named (null when the world may publish), so a held production world is recorded
 * and told with its reason. A code, never a name or an address.
 */
export type ProductionPublicationRefusal = 'environment' | 'authority' | 'owner' | 'ceiling-rule' | 'game' | 'order' |
  'selection' | 'ledger-missing' | 'ledger-unresolved' | 'ledger-over-cap' | 'phase' | 'photo' | 'purge' | 'changed';

async function productionPublicationAllowed(c: Container, db: Prisma.TransactionClient, gameId: string,
    phase: Publication, pin: Image26Enrollment): Promise<boolean> {
  return await productionPublicationRefusal(c, db, gameId, phase, pin) === null;
}

export async function productionPublicationRefusal(c: Container, db: Prisma.TransactionClient, gameId: string,
    phase: Publication, pin: Image26Enrollment): Promise<ProductionPublicationRefusal | null> {
  const cfg = env(), rt = image26Runtime(c);
  if (cfg.APP_ENV !== 'production' || cfg.QA_IMAGE26_TRIAL || cfg.QA_IMAGE26_SYNTHETIC_SHA256 || cfg.QA_WIZARD_MOCK === 'on' ||
      cfg.PAYMENT_PROVIDER !== 'payplus') return 'environment';
  if (!productionAuthorityLive(pin, rt) || c.storage.id !== 'db') return 'authority';
  if (!phase.ownerId) return 'owner';
  if (await worldCeilingMicroUsdOf(db, gameId) !== WORLD_COST_RULE_CEILING_MICRO_USD) return 'ceiling-rule';
  const read = () => db.game.findUnique({ where: { id: gameId }, select: {
    ownerId: true, paidAt: true, status: true, deletedAt: true, readyAt: true, deliveredAt: true, configJson: true,
    styleVersion: true, searchLevel: true, owner: { select: { email: true } },
    childProfile: { select: { id: true, ownerId: true, deletedAt: true, originalPhotoAssetId: true, retainOriginalPhoto: true,
      identityAssetId: true, ageYears: true } },
    scenes: { orderBy: { id: 'asc' }, select: { sceneSlug: true, sceneVersion: true } },
    orders: { orderBy: { id: 'asc' }, select: { id: true, userId: true, provider: true, providerPaymentId: true, paymentStatus: true, paidAt: true,
      refundedAt: true, events: { orderBy: { id: 'asc' }, select: { provider: true, providerEventId: true, kind: true } } } },
  } });
  const game = await read();
  const child = game?.childProfile, email = game?.owner?.email;
  if (!game || game.ownerId !== phase.ownerId || !game.paidAt || game.deletedAt ||
      game.styleVersion !== 'local-patch-world-v1' || !child || child.deletedAt || child.ownerId !== game.ownerId || !email) return 'game';
  if (!productionPaidOrder(game.orders, game.ownerId)) return 'order';
  const selection = image26Selection(game.scenes, game.searchLevel);
  if (selection.world !== pin.world || selection.level !== pin.level || game.scenes[0]?.sceneVersion !== pin.version) return 'selection';
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(gameId + ':board-wizard');
  if (!ledger) return 'ledger-missing';
  const audit = auditWorldBudget(ledger.snapshot, WORLD_COST_RULE_CEILING_MICRO_USD);
  if (audit.held || audit.pendingRequestKeys.length || audit.conflictRequestKeys.length ||
      audit.unknownRequestKeys.length &&
        !await (await import('./structured-server-recovery')).productionReviewReservesConfirmed(db, gameId, audit.unknownRequestKeys))
    return 'ledger-unresolved';
  if (audit.overCapMicroUsd || audit.overrunRequestKeys.length || audit.settledMicroUsd > WORLD_COST_RULE_CEILING_MICRO_USD)
    return 'ledger-over-cap';
  if (phase.kind === 'publish') {
    if (game.status !== 'TARGETS_GENERATING' || game.readyAt || game.deliveredAt || game.configJson) return 'phase';
  } else {
    if (!game.readyAt || game.status !== 'READY' || game.deliveredAt || game.configJson !== phase.configJson ||
        phase.viaFallback || phase.recipient.toLowerCase() !== email.toLowerCase()) return 'phase';
  }
  if (child.originalPhotoAssetId) {
    // After publication the photo survives only when the parent chose to keep it.
    if (phase.kind === 'ready-mail' && !child.retainOriginalPhoto) return 'photo';
    const photo = await db.asset.findFirst({ where: { id: child.originalPhotoAssetId, ownerId: phase.ownerId,
      type: 'ORIGINAL_PHOTO', visibility: 'PRIVATE', status: 'READY', deletedAt: null }, select: { storagePath: true } });
    if (!photo || !await db.fileBlob.count({ where: { key: photo.storagePath } })) return 'photo';
  } else {
    if (phase.kind !== 'ready-mail') return 'photo';
    const { image26PurgedDelivery } = await import('./image26-delivery');
    if (!await image26PurgedDelivery(c, gameId, phase.ownerId, child, pin.version, phase.configJson, { production: true })) return 'purge';
  }
  if (phase.kind === 'publish') return null; // already in the publication transaction
  if (!isDeepStrictEqual(pin, await image26EnrollmentOf(db, gameId))) return 'changed';
  if (!isDeepStrictEqual(game, await read())) return 'changed';
  return !env().QA_IMAGE26_TRIAL && productionAuthorityLive(pin, image26Runtime(c)) ? null : 'authority';
}

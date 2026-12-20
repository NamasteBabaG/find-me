import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { spendAllowedFor, verifiedRetryOrder } from '../../domain/spend-policy';
import { env, spendGuard } from '../../lib/env';
import type { Container } from '../container';
import { image26EnrollmentOf, image26Selection, image26SeatRetained, permittedSyntheticSource } from './image26-enrollment';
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

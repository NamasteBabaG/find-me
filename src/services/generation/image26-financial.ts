import { isPaintingKey } from "../../domain/generation/owner-image-interruption";
import type { Prisma } from '@prisma/client';
import { ImageCapacityRefusal } from '../../domain/generation/image-capacity';
import { IMAGE26 } from '../../domain/generation/planner/image26';
import { auditWorldBudget, type WorldReservationInput } from '../../domain/generation/world-budget';
import { productionPaidOrder, spendAllowedFor, verifiedRetryOrder } from '../../domain/spend-policy';
import { FACE_CROP } from '../../domain/generation/child-image-policy';
import { PrismaWorldBudgetStore } from '../../infra/db/prisma-world-budget-store';
import { env, spendGuard } from '../../lib/env';
import { enrolledAuthorityLive } from '../../lib/engine-env';
import { dailyGenerationSpend } from './daily-generation-spend';
import { image26EnrollmentOf, image26Selection, type Image26Enrollment } from './image26-enrollment';
import { worldCeilingMicroUsdOf } from './world-cost-rule';
import { qaTrialStopped } from './qa-trial-stop';

// A sibling can lose its response between this reservation and the
// adapter's final pre-POST fence. Defer this *unsent* request under its own
// pending key. Never treat a denial as permission to send or buy a replacement.
function deferUnsentPaint(audit: ReturnType<typeof auditWorldBudget>, request: WorldReservationInput) {
  if (request.scope === 'image' && audit.held && !audit.overCapMicroUsd && !audit.overrunRequestKeys.length &&
      !audit.conflictRequestKeys.length && audit.unknownRequestKeys.some(k => isPaintingKey(k) && k !== request.requestKey))
    throw new ImageCapacityRefusal(0);
}

/** Final financial check for a new trial POST. Run in the same transaction as
 * the stage's ownership/claim check, never while polling or settling a charge.
 * Pending exposure already includes this exact key, even at the daily limit. */
export async function trialSpendConfirmed(tx: Prisma.TransactionClient, gameId: string,
    stage: 'AVATAR_GENERATING' | 'TARGETS_GENERATING', request: WorldReservationInput, beforePaintPost = false) {
  const settings = env(), pin = await image26EnrollmentOf(tx, gameId);
  if (!pin || pin.gameId !== gameId || pin.trial !== settings.QA_IMAGE26_TRIAL || settings.APP_ENV !== 'qa' ||
      settings.GENERATION_ENABLED !== 'on' || settings.GENERATION_PROVIDER !== 'openai' ||
      settings.GENERATION_MODEL !== IMAGE26 || settings.PAYMENT_PROVIDER !== 'mock' ||
      pin.source !== settings.LOCAL_PATCH_IDENTITY_SOURCE) return false;
  const game = await tx.game.findUnique({ where: { id: gameId }, select: {
    ownerId: true, deletedAt: true, status: true, paidAt: true, configJson: true, readyAt: true, deliveredAt: true,
    searchLevel: true, styleVersion: true, owner: { select: { email: true } },
    orders: { include: { events: true } }, scenes: { select: { sceneSlug: true, sceneVersion: true } },
  } });
  if (!game?.ownerId || !game.owner || !game.paidAt || game.deletedAt || game.configJson || game.readyAt || game.deliveredAt ||
      game.status !== stage || game.styleVersion !== 'local-patch-world-v1' ||
      !spendAllowedFor({ ...spendGuard(), realGeneration: true }, game.owner.email) ||
      !verifiedRetryOrder(game.orders, game.ownerId, 'mock')) return false;
  const selection = image26Selection(game.scenes, game.searchLevel);
  if (pin.version !== game.scenes[0]?.sceneVersion || pin.world !== selection.world || pin.level !== selection.level ||
      await worldCeilingMicroUsdOf(tx, gameId) !== 6_000_000) return false;
  const world = gameId + ':board-wizard';
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(world);
  const pending = ledger?.snapshot.requests.find(r => r.requestKey === request.requestKey);
  if (!ledger || pending?.state !== 'pending' || pending.origin !== 'reserved' || pending.scope !== request.scope ||
      pending.operationFingerprint !== request.operationFingerprint || pending.reserveMicroUsd !== request.reserveMicroUsd ||
      pending.conflicts.length || pending.unknownReasons.length) return false;
  const snapshot = ledger.snapshot;
  const excluded = stage === 'TARGETS_GENERATING' && snapshot.requests.some(r => r.state === 'unknown')
    ? await (await import('./isolated-failures')).countIsolated(tx, snapshot, request) : undefined;
  const audit = auditWorldBudget(snapshot, 6_000_000, excluded);
  if (beforePaintPost && stage === 'TARGETS_GENERATING') deferUnsentPaint(audit, request);
  if (audit.held || audit.overCapMicroUsd || audit.overrunRequestKeys.length) return false;
  return (settings.GENERATION_DAILY_CENTS === 0 ||
    (await dailyGenerationSpend(tx)).totalCents <= settings.GENERATION_DAILY_CENTS) &&
    !await qaTrialStopped(tx, pin.trial, gameId);
}

/**
 * image26-production/v1: the hold reason of a production world whose enrolled authority does not hold on this
 * deployment (no grant, another grant version, not PayPlus, not durable storage, generation off). The world spends
 * nothing and resumes on its own when the authority returns.
 * The hold is a GenerationPaused (job QUEUED, nothing changed) or a refused admission, both logged with this name;
 * enrollment step 9's minute watch (production-holds.ts) records it and alerts once per hold episode.
 */
export const PRODUCTION_AUTHORITY_HOLD = "production-authority-not-live" as const;

/** The enrollment, when it is a production one. A QA trial enrollment, or none, is null. */
export const productionEnrollment = (pin: Image26Enrollment | null) => pin?.authority.kind === "production" ? pin : null;

/** Whether a production enrollment's authority holds on this runtime (its payment and storage providers). */
export const productionAuthorityLive = (pin: Image26Enrollment, rt: { paymentId: string; storageId: string }) =>
  pin.authority.kind === "production" && enrolledAuthorityLive(pin.authority, rt);

/**
 * image26-production/v1: the final financial check for a new production POST, in the same transaction as the stage's
 * claim check (the production twin of `trialSpendConfirmed`). The enrolled authority holds on this runtime; the
 * webhook's PayPlus order is the sale (`productionPaidOrder`: a declined card then a paid order holds); the world is
 * the $6 world and this exact request is its pending, unconflicted reservation; nothing is over the $6 cap; and the
 * day is within GENERATION_DAILY_CENTS, which a production must have (zero is closed, not unlimited). No trial seat,
 * no QA stop ledger, no $18 group cap. Prior unanswered structured reviews keep their full charge reserved.
 */
export async function productionSpendConfirmed(tx: Prisma.TransactionClient, gameId: string,
    stage: 'AVATAR_GENERATING' | 'TARGETS_GENERATING', request: WorldReservationInput,
    rt: { paymentId: string; storageId: string } = { paymentId: env().PAYMENT_PROVIDER, storageId: env().STORAGE_PROVIDER },
    beforePaintPost = false) {
  const settings = env(), pin = productionEnrollment(await image26EnrollmentOf(tx, gameId));
  if (!pin || pin.gameId !== gameId || settings.QA_IMAGE26_TRIAL || !productionAuthorityLive(pin, rt) ||
      settings.GENERATION_PROVIDER !== 'openai' || settings.GENERATION_MODEL !== IMAGE26 ||
      pin.source !== FACE_CROP || pin.source !== settings.LOCAL_PATCH_IDENTITY_SOURCE) return false;
  const game = await tx.game.findUnique({ where: { id: gameId }, select: {
    ownerId: true, deletedAt: true, status: true, paidAt: true, configJson: true, readyAt: true, deliveredAt: true,
    searchLevel: true, styleVersion: true, orders: { include: { events: true } }, scenes: { select: { sceneSlug: true, sceneVersion: true } },
  } });
  if (!game?.ownerId || !game.paidAt || game.deletedAt || game.configJson || game.readyAt || game.deliveredAt ||
      game.status !== stage || game.styleVersion !== 'local-patch-world-v1' || !productionPaidOrder(game.orders, game.ownerId)) return false;
  const selection = image26Selection(game.scenes, game.searchLevel);
  if (pin.version !== game.scenes[0]?.sceneVersion || pin.world !== selection.world || pin.level !== selection.level ||
      await worldCeilingMicroUsdOf(tx, gameId) !== 6_000_000) return false;
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(gameId + ':board-wizard');
  const pending = ledger?.snapshot.requests.find(r => r.requestKey === request.requestKey);
  if (!ledger || pending?.state !== 'pending' || pending.origin !== 'reserved' || pending.scope !== request.scope ||
      pending.operationFingerprint !== request.operationFingerprint || pending.reserveMicroUsd !== request.reserveMicroUsd ||
      pending.conflicts.length || pending.unknownReasons.length) return false;
  const audit = auditWorldBudget(ledger.snapshot, 6_000_000);
  if (beforePaintPost && stage === 'TARGETS_GENERATING') deferUnsentPaint(audit, request);
  if (audit.held || audit.overCapMicroUsd || audit.overrunRequestKeys.length) return false;
  if (audit.unknownRequestKeys.length &&
      !await (await import('./structured-server-recovery')).productionReviewReservesConfirmed(tx, gameId, audit.unknownRequestKeys)) return false;
  return settings.GENERATION_DAILY_CENTS > 0 && (await dailyGenerationSpend(tx)).totalCents <= settings.GENERATION_DAILY_CENTS;
}

type Runtime = { paymentId: string; storageId: string };

/**
 * image26-production/v1 (enrollment steps 6 and 7): the final financial check of a painting or review POST of
 * either authority. With a QA trial on this deployment it is exactly `trialSpendConfirmed`; without one, exactly
 * `productionSpendConfirmed` (which refuses every enrollment that is not a production one). Every unknown request
 * stays counted against the $6 world.
 */
export async function image26SpendConfirmed(tx: Prisma.TransactionClient, gameId: string,
    stage: 'AVATAR_GENERATING' | 'TARGETS_GENERATING', request: WorldReservationInput, rt?: Runtime) {
  return env().QA_IMAGE26_TRIAL ? trialSpendConfirmed(tx, gameId, stage, request)
    : productionSpendConfirmed(tx, gameId, stage, request, rt);
}

/**
 * Whether an image26 enrollment's new purchases are closed here. A QA trial: its stop ledger, exactly as before
 * (`qaTrialStopped`). A production enrollment: its enrolled authority on this runtime, never beside a QA trial. A
 * closed production world is the named, resumable PRODUCTION_AUTHORITY_HOLD, logged here; nothing is written.
 */
export async function image26PurchasesClosed(db: Pick<Prisma.TransactionClient, 'auditLog'>, pin: Image26Enrollment,
    gameId: string, rt: Runtime) {
  if (pin.authority.kind !== 'production') return qaTrialStopped(db, pin.trial, gameId);
  if (!env().QA_IMAGE26_TRIAL && productionAuthorityLive(pin, rt)) return false;
  console.warn(`[generate] ${gameId}: ${PRODUCTION_AUTHORITY_HOLD} - no new purchase`);
  return true;
}

/**
 * The last check before a painting or review is sent, outside any transaction. A QA trial: `requireQaTrialSend`,
 * exactly as before. A production enrollment: its authority on this runtime, as a resumable GenerationPaused (the
 * reservation stays pending and the world resumes when the authority returns; it never fails the world).
 */
export async function requireImage26Send(db: Prisma.TransactionClient, pin: Image26Enrollment, gameId: string, rt: Runtime) {
  if (pin.authority.kind !== 'production') return (await import('./qa-trial-stop')).requireQaTrialSend(db, pin.trial, gameId);
  if (!env().QA_IMAGE26_TRIAL && productionAuthorityLive(pin, rt)) return;
  console.warn(`[generate] ${gameId}: ${PRODUCTION_AUTHORITY_HOLD} - nothing sent`);
  throw new (await import('./board-conditioned-wizard')).GenerationPaused('production-authority');
}

/** The runtime an image26 gate reads: the container's own payment and storage providers. A container without one
 * (a narrow QA or test context) reads as no provider, which no production authority accepts: closed, never a crash. */
export const image26Runtime = (c: { payment?: { id: string }; storage?: { id: string } }): Runtime =>
  ({ paymentId: c.payment?.id ?? "", storageId: c.storage?.id ?? "" });

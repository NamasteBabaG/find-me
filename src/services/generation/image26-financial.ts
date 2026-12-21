import type { Prisma } from '@prisma/client';
import { IMAGE26 } from '../../domain/generation/planner/image26';
import { auditWorldBudget, type WorldReservationInput } from '../../domain/generation/world-budget';
import { spendAllowedFor, verifiedRetryOrder } from '../../domain/spend-policy';
import { PrismaWorldBudgetStore } from '../../infra/db/prisma-world-budget-store';
import { env, spendGuard } from '../../lib/env';
import { dailyGenerationSpend } from './daily-generation-spend';
import { image26EnrollmentOf, image26Selection } from './image26-enrollment';
import { worldCeilingMicroUsdOf } from './world-cost-rule';
import { qaTrialStopped } from './qa-trial-stop';

/** Final financial check for a new trial POST. Run in the same transaction as
 * the stage's ownership/claim check, never while polling or settling a charge.
 * Pending exposure already includes this exact key, even at the daily limit. */
export async function trialSpendConfirmed(tx: Prisma.TransactionClient, gameId: string,
    stage: 'AVATAR_GENERATING' | 'TARGETS_GENERATING', request: WorldReservationInput) {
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
  if (audit.held || audit.overCapMicroUsd || audit.overrunRequestKeys.length) return false;
  return (settings.GENERATION_DAILY_CENTS === 0 ||
    (await dailyGenerationSpend(tx)).totalCents <= settings.GENERATION_DAILY_CENTS) &&
    !await qaTrialStopped(tx, pin.trial, gameId);
}

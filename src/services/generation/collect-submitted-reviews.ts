import type { Prisma } from '@prisma/client';
import { auditWorldBudget } from '../../domain/generation/world-budget';
import { productionPaidOrder, verifiedRetryOrder } from '../../domain/spend-policy';
import { PrismaWorldBudgetStore } from '../../infra/db/prisma-world-budget-store';
import { env } from '../../lib/env';
import type { Container } from '../container';
import { boardWizardWorldId } from './board-conditioned-wizard';
import { advanceContinuityInBackground } from './continuity-background';
import { image26EnrollmentOf, image26Selection } from './image26-enrollment';
import { image26Runtime, productionAuthorityLive } from './image26-financial';
import { isStructuredReviewCollectionHold } from './structured-server-marker';
import { WORLD_COST_RULE_CEILING_MICRO_USD } from './world-cost-rule';

type CollectionWindow = { deadlineAt: number; current: () => Promise<boolean>; turn?: number;
  fence?: (tx: Prisma.TransactionClient) => Promise<void> };

/** A failed or sleeping job may still own submitted responses. The QA worker
 * verifies the tester and synthetic source; production requires a parked job and a live paid enrollment.
 * No new claims, releases, cancellations, retries or changes to job scheduling here. */
export async function collectSubmittedReviews(c: Container, gameId: string, options: CollectionWindow) {
  const cfg = env();
  const production = cfg.APP_ENV === 'production' && !cfg.QA_IMAGE26_TRIAL && cfg.PAYMENT_PROVIDER === 'payplus';
  const trial = cfg.APP_ENV === 'qa' && cfg.PAYMENT_PROVIDER === 'mock' ? cfg.QA_IMAGE26_TRIAL : undefined;
  if ((!production && !trial) || cfg.GENERATION_ENABLED !== 'on' || !c.backgroundReview || !Number.isFinite(options.deadlineAt) ||
      options.deadlineAt <= Date.now() || !await options.current()) return 0;
  const pin = await image26EnrollmentOf(c.db, gameId);
  if (!pin?.structuredReview || (production ? !productionAuthorityLive(pin, image26Runtime(c)) :
      pin.authority.kind !== 'qa-trial' || pin.trial !== trial)) return 0;
  const worldId = boardWizardWorldId(gameId);
  async function authority(db: Prisma.TransactionClient) {
    const g = await db.game.findUnique({where:{id:gameId}, select:{
      ownerId:true, paidAt:true, status:true, deletedAt:true, readyAt:true, deliveredAt:true, configJson:true,
      styleVersion:true, searchLevel:true, scenes:{select:{sceneSlug:true,sceneVersion:true}},
      orders:{include:{events:true}}, childProfile:{select:{id:true,ownerId:true,deletedAt:true}}
    }});
    if (!g?.ownerId || !g.paidAt || g.status !== 'TARGETS_GENERATING' || g.deletedAt || g.readyAt ||
        g.deliveredAt || g.configJson || g.styleVersion !== 'local-patch-world-v1' || !g.childProfile ||
        g.childProfile.deletedAt || g.childProfile.ownerId !== g.ownerId) return null;
    const selection = image26Selection(g.scenes, g.searchLevel);
    if (!pin || selection.world !== pin.world || selection.level !== pin.level) return null;
    let authorization = g.ownerId;
    if (production) {
      if (!productionPaidOrder(g.orders, g.ownerId)) return null;
      const currentPin = await image26EnrollmentOf(db, gameId);
      if (!currentPin || currentPin.world !== selection.world || currentPin.level !== selection.level ||
          !productionAuthorityLive(currentPin, image26Runtime(c))) return null;
      const job = await db.generationJob.findUnique({ where: { id: 'job_' + gameId }, select: {
        gameId: true, status: true, currentStep: true, attempts: true, updatedAt: true, lastError: true,
      } });
      if (job?.gameId !== gameId || !isStructuredReviewCollectionHold(job)) return null;
      authorization = JSON.stringify([g.ownerId, g.childProfile.id, job.attempts, job.updatedAt.getTime(), job.currentStep, job.lastError]);
    } else if (!verifiedRetryOrder(g.orders, g.ownerId, 'mock')) return null;
    // Recheck the target's own ledger before each GET and at the write fence.
    // An unresolved reservation alone is normal for a submitted question.
    const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
    if (!ledger || ledger.snapshot.worldId !== worldId) return null;
    const audit = auditWorldBudget(ledger.snapshot, WORLD_COST_RULE_CEILING_MICRO_USD);
    if (audit.overCapMicroUsd || audit.conflictRequestKeys.length || audit.overrunRequestKeys.length) return null;
    return authorization;
  }
  const initial = await authority(c.db);
  if (!initial) return 0;
  const fence = async (tx: Prisma.TransactionClient) => {
    if (initial !== await authority(tx)) throw Error('REVIEW_COLLECTION_AUTHORITY_CHANGED');
    await options.fence?.(tx);
  };
  return advanceContinuityInBackground(c, gameId, { deadlineAt: options.deadlineAt,
    turn: options.turn ?? Math.floor(Date.now()/60_000),
    collection: {
      current: async () => Date.now() < options.deadlineAt && initial === await authority(c.db) && await options.current() && Date.now() < options.deadlineAt,
      fence,
      ...(production ? { retainFence: fence } : {}),
    },
  });
}

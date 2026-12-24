import type { Prisma } from '@prisma/client';
import { auditWorldBudget } from '../../domain/generation/world-budget';
import { verifiedRetryOrder } from '../../domain/spend-policy';
import { PrismaWorldBudgetStore } from '../../infra/db/prisma-world-budget-store';
import { env } from '../../lib/env';
import type { Container } from '../container';
import { boardWizardWorldId } from './board-conditioned-wizard';
import { advanceContinuityInBackground } from './continuity-background';
import { image26EnrollmentOf, image26Selection } from './image26-enrollment';
import { WORLD_COST_RULE_CEILING_MICRO_USD } from './world-cost-rule';

type CollectionWindow = { deadlineAt: number; current: () => Promise<boolean>;
  fence?: (tx: Prisma.TransactionClient) => Promise<void> };

/** Independent of job eligibility: a failed or sleeping job may still own submitted responses.
 * The caller verifies seat membership, allowed tester and synthetic source before offering a game.
 * No new claims, releases, cancellations, retries or changes to job scheduling here. */
export async function collectSubmittedReviews(c: Container, gameId: string, options: CollectionWindow) {
  const cfg = env();
  if (cfg.APP_ENV !== 'qa' || !cfg.QA_IMAGE26_TRIAL || cfg.PAYMENT_PROVIDER !== 'mock' ||
      cfg.GENERATION_ENABLED !== 'on' || !c.backgroundReview || !Number.isFinite(options.deadlineAt) ||
      options.deadlineAt <= Date.now() || !await options.current()) return 0;
  const pin = await image26EnrollmentOf(c.db, gameId);
  if (!pin?.structuredReview || pin.trial !== cfg.QA_IMAGE26_TRIAL) return 0;
  const worldId = boardWizardWorldId(gameId);
  async function owner(db: Prisma.TransactionClient) {
    const g = await db.game.findUnique({where:{id:gameId}, select:{
      ownerId:true, paidAt:true, status:true, deletedAt:true, readyAt:true, deliveredAt:true, configJson:true,
      styleVersion:true, searchLevel:true, scenes:{select:{sceneSlug:true,sceneVersion:true}},
      orders:{include:{events:true}}, childProfile:{select:{ownerId:true,deletedAt:true}}
    }});
    if (!g?.ownerId || !g.paidAt || g.status !== 'TARGETS_GENERATING' || g.deletedAt || g.readyAt ||
        g.deliveredAt || g.configJson || g.styleVersion !== 'local-patch-world-v1' || !g.childProfile ||
        g.childProfile.deletedAt || g.childProfile.ownerId !== g.ownerId || !verifiedRetryOrder(g.orders,g.ownerId,'mock')) return null;
    const selection = image26Selection(g.scenes, g.searchLevel);
    if (!pin || selection.world !== pin.world || selection.level !== pin.level) return null;
    // The group was inspected before this seat was offered. Recheck the
    // target's own ledger before each GET and at the event write fence.
    // An unresolved reservation alone is normal for a submitted question.
    const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
    if (!ledger || ledger.snapshot.worldId !== worldId) return null;
    const audit = auditWorldBudget(ledger.snapshot, WORLD_COST_RULE_CEILING_MICRO_USD);
    if (audit.overCapMicroUsd || audit.conflictRequestKeys.length || audit.overrunRequestKeys.length) return null;
    return g.ownerId;
  }
  const initial = await owner(c.db);
  if (!initial) return 0;
  return advanceContinuityInBackground(c, gameId, { deadlineAt: options.deadlineAt,
    turn: Math.floor(Date.now()/60_000),
    collection: {
      current: async () => Date.now() < options.deadlineAt && initial === await owner(c.db) && await options.current() && Date.now() < options.deadlineAt,
      fence: async tx => {
        if (initial !== await owner(tx)) throw Error('REVIEW_COLLECTION_AUTHORITY_CHANGED');
        await options.fence?.(tx);
      },
    },
  });
}

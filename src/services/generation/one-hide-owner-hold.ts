import { selectFailedHides } from "../../domain/generation/one-hide-owner-recovery";
import { env } from "../../lib/env";
import type { Container } from "../container";
import { identityRevisionPending } from "./identity-source-revision-state";
import { readLocalPatchPartialRelease } from "./local-patch-partial-release";
import { isOneHideWaitStep, ONE_HIDE_AWAITING_OWNER, ONE_HIDE_HOLD } from "./one-hide-owner-record";
import { canResumePropJoinRepair } from "./prop-join-repair";
import { canResumeBoundEnvelopeReconciliation } from "./bound-envelope-reconciliation";
import { planQaCompletionRecovery } from "./qa-completion-capacity";

export { ONE_HIDE_AWAITING_OWNER } from "./one-hide-owner-record";

type OwnerHideRow = Parameters<typeof selectFailedHides>[0][number] & { provider: string | null; attempts: number };

export function ownerFailedHides<T extends OwnerHideRow>(rows: readonly T[]) {
  const failed = selectFailedHides(rows);
  return failed?.every(row => row.provider === "local-patch" && row.attempts >= 1 && row.attempts <= 4) ? failed : null;
}

export function qaOwnerRecoveryConfigured(c: Container): boolean {
  const settings = env();
  const owner = settings.GENERATION_RECOVERY_OWNER_EMAIL?.trim().toLowerCase();
  return settings.APP_ENV === "qa" && !!owner && c.storage?.id === "db"
    && !!c.adminEmails?.some(email => email.trim().toLowerCase() === owner);
}

export async function hasQaRecoveryPrecedence(c: Container, gameId: string) {
  return env().APP_ENV === "qa" && (await canResumePropJoinRepair(c, gameId)
    || await canResumeBoundEnvelopeReconciliation(c, gameId) || !!await planQaCompletionRecovery(c, gameId));
}

async function qaOwnerHoldEligible(c: Container, gameId: string): Promise<boolean> {
  if (!qaOwnerRecoveryConfigured(c)) return false;
  const game = await c.db.game.findFirst({ where: {
    id: gameId, searchLevel: "detectives", packageTier: "ONE_WORLD", styleVersion: "local-patch-world-v1",
    status: "TARGETS_GENERATING", deletedAt: null, configJson: null, readyAt: null, deliveredAt: null,
    paidAt: { not: null }, childProfile: { identityAssetId: { not: null }, deletedAt: null },
  }, select: { ownerId: true, childProfile: { select: { ownerId: true } },
    scenes: { select: { id: true, sceneSlug: true, sceneVersion: true } },
    orders: { select: { userId: true, paymentStatus: true, paidAt: true, refundedAt: true } },
  } });
  if (!game?.ownerId || game.childProfile?.ownerId !== game.ownerId || game.scenes.length !== 9
    || new Set(game.scenes.map(scene => scene.sceneSlug)).size !== 9 || game.scenes.some(scene => scene.sceneVersion !== 13)
    || !game.orders.some(order => order.userId === game.ownerId && order.paymentStatus === "PAID" && order.paidAt && !order.refundedAt)
    || game.orders.some(order => order.paymentStatus === "REFUNDED" || order.refundedAt)) return false;

  const rows = await c.db.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } },
    select: { status: true, assetId: true, judgeJson: true, provider: true, attempts: true,
      targetInstance: { select: { gameSceneId: true } } } });
  return !!ownerFailedHides(rows) && game.scenes.every(scene => rows.filter(row => row.targetInstance.gameSceneId === scene.id).length === 3)
    && !await identityRevisionPending(c.db, gameId) && !await readLocalPatchPartialRelease(c, gameId)
    && !await hasQaRecoveryPrecedence(c, gameId);
}

/** Classify older exhausted jobs from their persisted shape without changing their job or lease. */
export async function isOneHideAwaitingOwner(c: Container, gameId: string, job: { status: string; currentStep: string | null }) {
  if (job.status !== "FAILED" || !isOneHideWaitStep(job.currentStep)) return false;
  if (job.currentStep === ONE_HIDE_AWAITING_OWNER) return !await hasQaRecoveryPrecedence(c, gameId);
  return qaOwnerHoldEligible(c, gameId);
}

/** Write the explicit hold as part of the existing exhausted-job transition. */
export async function oneHideExhaustedStep(c: Container, gameId: string) {
  return await qaOwnerHoldEligible(c, gameId) ? ONE_HIDE_AWAITING_OWNER : ONE_HIDE_HOLD;
}

import type { Prisma } from "@prisma/client";
import { DETECTIVES_SCENE_VERSION } from "@/domain/scene/local-patch-versions";
import { paidOrderPermitsSpend } from "@/domain/spend-policy";
import { PrismaWorldBudgetStore } from "@/infra/db/prisma-world-budget-store";
import { boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import type { Container } from "../container";
import { worldsOwned } from "../world-catalog.service";

interface WaitingGame {
  id: string;
  ownerId: string | null;
  childProfileId: string | null;
}

/** The old receipts keep their request keys. A replacement binds a fresh sequence to its own source. */
export function firstIdentityAttempt(steps: Record<string, unknown>, photoAssetId: string): number {
  if (steps.paidPhotoRestart === undefined) return 1;
  const restart = steps.paidPhotoRestart as { photoAssetId?: unknown; firstAttempt?: unknown } | null;
  if (!restart || restart.photoAssetId !== photoAssetId || typeof restart.firstAttempt !== "number"
    || !Number.isSafeInteger(restart.firstAttempt) || restart.firstAttempt < 2)
    throw Error("PAID_PHOTO_RESTART: original photograph does not match the restart");
  return restart.firstAttempt;
}

/** Only a confirmed, unpublished Detective game that is explicitly waiting for a new source. */
export async function paidPhotoRestartPlan(c: Container, tx: Prisma.TransactionClient, game: WaitingGame) {
  if (c.storage.id !== "db" || !game.ownerId || !game.childProfileId) return null;
  const current = await tx.game.findFirst({ where: {
    id: game.id, ownerId: game.ownerId, childProfileId: game.childProfileId, status: "NEEDS_NEW_PHOTO",
    styleVersion: "local-patch-world-v1", searchLevel: "detectives", deletedAt: null, readyAt: null, deliveredAt: null,
    paidAt: { not: null }, configJson: null, scenes: {
      every: { sceneVersion: DETECTIVES_SCENE_VERSION, targets: { every: {
        status: "PENDING", attempts: 0, spriteAssetId: null, variants: { none: {} },
      } } },
    }, shareLinks: { none: { kind: "PLAYER" } },
  }, select: { scenes: { select: { sceneSlug: true } }, orders: { include: { events: {
    where: { kind: "PAID" }, select: { provider: true },
  } } } } });
  if (current?.scenes.length !== 9 || worldsOwned(current.scenes.map(scene => scene.sceneSlug)).length !== 1
    || current.orders.length !== 1 || !paidOrderPermitsSpend(game.ownerId, current.orders)) return null;
  const [order] = current.orders;
  if (!order?.events.some(event => event.provider === order.provider)) return null;
  if (await tx.game.count({ where: { childProfileId: game.childProfileId, id: { not: game.id }, deletedAt: null } })) return null;

  const job = await tx.generationJob.findUnique({ where: { id: `job_${game.id}` } });
  if (!job || job.gameId !== game.id || job.status === "RUNNING") return null;
  const worldId = boardWizardWorldId(game.id);
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(worldId);
  if (!ledger) return null;
  const budget = await boardWizardBudgetOf({ ...c, db: tx as Container["db"] }).audit(worldId);
  if (budget.held || budget.pendingRequestKeys.length || budget.reservedMicroUsd > 0 || budget.remainingMicroUsd < 500_000) return null;
  const last = ledger.snapshot.requests.reduce((max, row) => {
    const suffix = /^wizard:identity:([1-9]\d*)$/.exec(row.requestKey)?.[1];
    return suffix ? Math.max(max, Number(suffix)) : max;
  }, 0);
  if (!Number.isSafeInteger(last + 1) || last < 1) return null;
  return { job, firstAttempt: last + 1 };
}

/** Replace only the active checkpoint. Keep every provider receipt, asset audit and budget reservation. */
export function paidPhotoRestartSteps(stepsJson: string, photoAssetId: string, firstAttempt: number) {
  const steps = JSON.parse(stepsJson) as Record<string, unknown>;
  delete steps.identityBestOfTwo;
  delete steps.boardWizardIdentity;
  delete steps.avatar;
  return JSON.stringify({ ...steps, paidPhotoRestart: { photoAssetId, firstAttempt } });
}

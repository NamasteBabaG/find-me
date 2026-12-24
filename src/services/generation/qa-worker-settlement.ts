import type { Prisma } from "@prisma/client";
import { PENDING_IMAGE_LEASE_MS } from "../../domain/generation/pending-image-lease";
import { withTrialWriteCoordination } from "../../infra/db/retry-write-conflict";
import { env } from "../../lib/env";
import type { Container } from "../container";
import { deliverLocalPatchNotifications } from "../local-patch-notifications";
import { collectSubmittedReviews } from "./collect-submitted-reviews";
import { sha256Bytes } from "./fixed-sprite";
import { image26EnrollmentOf } from "./image26-enrollment";
import { reviewLocalPatchBoard } from "./local-patch-board-review";
import { LOCAL_PATCH_VARIANT } from "./local-patch-hide";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import { finishLocalPatchGame } from "./local-patch-player";
import { LOCAL_PATCH_PUBLICATION_ACTION, localPatchPublicationGeometryHash } from "./local-patch-publication-policy";
import { settledLocalPatchReviews } from "./local-patch-settled-reviews";
import { requestOwnerArtChoice } from "./owner-art-choice";
import { authorizedSeat, trialInspection } from "./qa-generation-worker";
import { acquireQaWorkerLease, type QaWorkerScope } from "./qa-worker-lease";
import { qaTrialStopped } from "./qa-trial-stop";
import { resolveLocalPatchBoardsForGame } from "./source-placement-release";
import { subjectUpgradeOf } from "./subject-enrollment";

type Lease = NonNullable<Awaited<ReturnType<typeof acquireQaWorkerLease>>>;
type Db = Prisma.TransactionClient;

async function allArtHasPublicationReceipts(db: Db, gameId: string) {
  const [variants, approvals] = await Promise.all([
    db.targetVariantAsset.findMany({ where: { variant: LOCAL_PATCH_VARIANT, targetInstance: { gameScene: { gameId } } },
      select: { id: true, status: true, assetId: true, attempts: true, rectJson: true, hitRectJson: true, headAnchorJson: true, judgeJson: true } }),
    db.auditLog.findMany({ where: { actorType: "SYSTEM", actorId: null, entityType: "Game", entityId: gameId,
      action: LOCAL_PATCH_PUBLICATION_ACTION }, select: { metaJson: true } }),
  ]);
  const approved = new Set(approvals.flatMap(({ metaJson }) => {
    try {
      const receipt = JSON.parse(metaJson ?? "null");
      return receipt?.decision === "allowed-by-policy" && receipt.gameId === gameId
        ? [JSON.stringify([receipt.variantId, receipt.assetId, receipt.attempts, receipt.geometrySha256, receipt.judgeSha256])] : [];
    } catch { return []; }
  }));
  return variants.length === 27 && variants.every(row => row.status === "GENERATED" &&
    approved.has(JSON.stringify([row.id, row.assetId, row.attempts, localPatchPublicationGeometryHash(row),
      sha256Bytes(Buffer.from(row.judgeJson ?? ""))])));
}

async function settleRetainedGame(c: Container, lease: Lease, gameId: string, trial: string, deadlineAt: number) {
  if (Date.now() + 10_000 >= deadlineAt || await qaTrialStopped(c.db, trial, gameId)) return;
  const [pin, job] = await Promise.all([
    image26EnrollmentOf(c.db, gameId),
    c.db.generationJob.findUnique({ where: { id: "job_" + gameId } }),
  ]);
  if (!pin || pin.trial !== trial || !job || job.currentStep !== "local-patch" ||
      job.status !== "QUEUED" && (job.status !== "RUNNING" || Date.now() - job.updatedAt.getTime() <= PENDING_IMAGE_LEASE_MS)) return;
  const fence = async (tx: Db) => {
    await fenceLocalPatchImages(tx, gameId);
    await lease.fence(tx);
    const unchanged = await tx.generationJob.updateMany({ where: {
      id: job.id, gameId, status: job.status, currentStep: job.currentStep, attempts: job.attempts, updatedAt: job.updatedAt,
    }, data: { updatedAt: job.updatedAt } });
    if (unchanged.count !== 1 || await qaTrialStopped(tx, trial, gameId)) throw Error("QA_SETTLEMENT_CLAIM_CHANGED");
  };
  const answered = await settledLocalPatchReviews(c, gameId, { trial: true, kingdomContinuation: true });
  for (const row of answered) {
    if (Date.now() + 25_000 >= deadlineAt) break;
    const review = await reviewLocalPatchBoard(c, { gameId, sceneId: row.sceneId, deadlineAt }, { fence },
      { replayOnly: true, onlyHideId: row.hideId });
    if (review.state === "retry" && row.attempts === 3 && Date.now() + 15_000 < deadlineAt) {
      const current = await c.db.targetVariantAsset.findUnique({ where: { id: row.variantId } });
      const identity = await subjectUpgradeOf(c.db, gameId);
      const placement = await resolveLocalPatchBoardsForGame(c.db, gameId, pin.version);
      const spare = placement.spares?.find(entry => entry.choice?.second.rowId === row.variantId)?.choice;
      if (current?.status === "FAILED" && identity && spare) {
        await requestOwnerArtChoice(c, { gameId, variantId: row.variantId, hideId: row.hideId, sceneVersion: pin.version,
          identitySha256: identity.identitySha256 }, current, fence, spare.choiceSha256);
      }
    }
  }
  if (Date.now() + 55_000 >= deadlineAt || !await allArtHasPublicationReceipts(c.db, gameId)) return;
  await finishLocalPatchGame(c, gameId, fence, { ordinary: { deadlineAt, renewLease: async () => {
    if (!await lease.renew({ ok: false, active: [] })) throw Error("QA_WORKER_LEASE_LOST");
  } } });
}

/** The hosted maintenance clock can own settlement if the independent QA
 * process no longer owns its lease. There is no rendering, question submission,
 * reservation, identity generation or checkout in this execution path. */
export async function settleQaWithoutWorker(c: Container, scope: QaWorkerScope, deadlineAt: number) {
  const { APP_ENV, GENERATION_ENABLED, QA_WORKER_SETTLEMENT: setting, QA_IMAGE26_TRIAL: trial } = env();
  if (APP_ENV !== "qa" || GENERATION_ENABLED !== "on" || setting !== "v1" || !trial ||
      scope.mode !== "authorized-qa" || deadlineAt <= Date.now()) return;
  const lease = await acquireQaWorkerLease(c, scope, "settlement");
  if (!lease) return;
  try {
    const current = async () => Date.now() < deadlineAt && env().QA_IMAGE26_TRIAL === trial && await lease.current();
    const scopeProof = await trialInspection(c, scope);
    const results = await Promise.allSettled(scopeProof.usable.map(async id => {
      if (!await current()) return;
      const active = await c.db.game.findFirst({ where: { id, status: "TARGETS_GENERATING", deletedAt: null }, select: { id: true } });
      if (active && typeof await authorizedSeat(c, scope, id, false) === "string") {
        await withTrialWriteCoordination(c.databaseUrl, async () => {
          await collectSubmittedReviews(c, id, { deadlineAt: Math.min(deadlineAt, Date.now() + 40_000), current, fence: lease.fence });
          if (!scopeProof.exceeded && await current()) await settleRetainedGame(c, lease, id, trial, deadlineAt);
        });
      }
      if (Date.now() + 3_000 >= deadlineAt || !await current()) return;
      const ready = await c.db.game.findFirst({ where: { id, status: "READY", deliveredAt: null, deletedAt: null }, select: { id: true } });
      if (!ready || !await authorizedSeat(c, scope, id, true)) return;
      const result = await deliverLocalPatchNotifications(c, id, { deadlineAt: Math.min(deadlineAt, Date.now() + 20_000) });
      if (result.failed) throw Error("QA_SETTLEMENT_NOTIFICATION_UNCONFIRMED");
    }));
    if (results.some(result => result.status === "rejected")) throw Error("QA_SETTLEMENT_INCOMPLETE");
  } finally { await lease.release(); }
}

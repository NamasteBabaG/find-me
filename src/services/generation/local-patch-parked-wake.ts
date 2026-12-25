import { retryDatabaseWrite } from "../../infra/db/retry-write-conflict";
import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { LOCAL_PATCH_CONTINUE_IN_SLICE, LOCAL_PATCH_INTERRUPTION_HOLD, LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_STYLE, STRUCTURED_REVIEW_HOLD_26 } from "./local-patch-world";
import { structuredHoldKeys26 } from "./structured-parked-wake";
import { subjectUpgradeOf } from "./subject-enrollment";
import { boundLeanRecoveryHold, parkedHoldSha256 } from "./lean-review-recovery-pin";
import { boundUnknownReviewRecoveryHold } from "./unknown-review-recovery";
import { verifiedExpiredReviewHold } from "./local-patch-review-interruption-recovery";
import { registeredInterruptionKey } from "../../domain/scene/local-patch-image-request";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { verifiedEmptyImage } from "./local-patch-empty-image";
import { env } from "../../lib/env";
import { QA_PLANNER_FAULT } from "../../domain/generation/qa-generation-watch";
import { isUnboundReviewLedgerHold, UNBOUND_REVIEW_LEDGER } from "./structured-server-marker";

export { parkedHoldSha256 };

/**
 * local-patch-parked-wake/v1. The scheduled tick never chooses a parked world, and the progress page does not tick a
 * world it shows as held, so a world the engine parked on one of its own review interruptions stayed parked until
 * someone opened `/api/jobs/tick?gameId=…` (the first lean QA world, 19 October). The scheduled tick now gives such a
 * world its own turn, bounded per hold, and its own slice decides (`resumeParkedInterruption`): the hold must name an
 * interruption the automatic continuation admits, or one already continued and recorded on its image, and the job is
 * re-queued only compared on the hold it observed. Nothing is released here and nothing is bought here.
 *
 *  - Only the hold the engine writes when an interrupted review answer's charge cannot be stated
 *    (`LOCAL_PATCH_INTERRUPTION_HOLD`), of an enrolled local-patch world in generation. An operator's hold, a refused
 *    enrollment, a question refused before its reservation and a spent continuation are never woken.
 *  - A slice that refuses for a reason waiting cannot change replaces that hold with exactly why
 *    (`resumeParkedInterruption`), so a refused hold is never woken again. Only time running out, a question still in
 *    flight, or a turn with no room leaves it for another turn. A missing painter or denied spend takes no turn.
 *  - At most `PARKED_WAKE_ATTEMPTS` turns per hold, at least `PARKED_WAKE_SPACING_MS` apart. A hold is the job, its
 *    reason and the moment it was written: a new park is a new hold.
 *  - Each turn is claimed by a receipt whose id is the hold and the attempt number, so two scheduled ticks never take
 *    the same turn, and a turn is counted before its slice runs.
 *  - Every parked interruption hold is looked at, newest first: an exhausted one never hides a later one.
 *  - local-patch-lean-review-recovery/v1: also the one hold a person released an existing world from, while the job still
 *    holds exactly what they read (`boundLeanRecoveryHold`), under the same turns. Older empty-image and expired
 *    MEDIUM holds must also prove the exact missing result before spending a turn.
 */
export const LOCAL_PATCH_PARKED_WAKE_POLICY = "local-patch-parked-wake/v1" as const;
export const LOCAL_PATCH_PARKED_WAKE_ACTION = "generation:parked-wake";
export const PARKED_WAKE_ATTEMPTS = 3;
export const PARKED_WAKE_SPACING_MS = 10 * 60_000;

/** Older slices sent missing image receipts to the review gate. Recognize only
 * its exact engine-written explanation for an authored attempt. The existing
 * bounded wake requests a fresh inspection, never a purchase or a release. */
export function parkedImageRequest(reason: string | null): string | null {
  const prefix = LOCAL_PATCH_CONTINUE_IN_SLICE + ": ";
  const end = " is an unknown charge the automatic continuation does not admit (no retained review answer); a person reconciles or authorizes it";
  if (!reason?.startsWith(prefix) || !reason.endsWith(end)) return null;
  const key = reason.slice(prefix.length, -end.length);
  return registeredInterruptionKey(key) ? key : null;
}

async function holdsEmptyImage(c: Pick<Container, "db">, gameId: string, reason: string | null) {
  const key = parkedImageRequest(reason);
  if (!key || !await (await import("./pinned-image-request")).pinnedImageRequest(c.db, gameId, key)) return false;
  const worldId = gameId + ":board-wizard";
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(c.db).read(worldId);
  const request = ledger?.snapshot.requests.find(r => r.requestKey === key);
  if (!request || request.state !== "unknown") return false;
  const retained = await new PrismaRetainedPurchaseStore(c.db).get(worldId, key);
  return !!retained && verifiedEmptyImage(request, retained);
}

export type ParkedWake = { readonly gameId: string; readonly jobId: string; readonly holdSha256: string; readonly attempt: number;
  readonly operatorPlanSha256?: string; readonly requiresPaidRetry?: true; readonly structured26?: readonly string[] };

const receiptPrefix = (holdSha256: string, operatorPlanSha256?: string) => operatorPlanSha256
  ? `aud_wake_operator_${holdSha256.slice(0, 40)}_${operatorPlanSha256}_` : `aud_wake_${holdSha256.slice(0, 40)}_`;

/** The parked world whose turn it is, or null. Reads only. */
export async function nextParkedWake(c: Pick<Container, "db">, now = Date.now(), gameId?: string): Promise<ParkedWake | null> {
  for await (const wake of eligibleParkedWakes(c, now, gameId)) return wake;
  return null;
}

export async function scheduledParkedGames(c: Pick<Container, "db">, now = Date.now()): Promise<string[]> {
  const games: string[] = [];
  for await (const wake of eligibleParkedWakes(c, now)) games.push(wake.gameId);
  return games;
}

async function* eligibleParkedWakes(c: Pick<Container, "db">, now: number, gameId?: string): AsyncGenerator<ParkedWake> {
  const production = env().APP_ENV === "production" && !env().QA_IMAGE26_TRIAL;
  const jobs = await c.db.generationJob.findMany({
    where: { ...(gameId ? { gameId } : {}), status: "FAILED",
      OR: [{ currentStep: LOCAL_PATCH_NEEDS_RELEASE, OR: [{ lastError: { startsWith: "self-repair:board:", contains: " its charge cannot be stated (" } },
        { lastError: { startsWith: `${LOCAL_PATCH_CONTINUE_IN_SLICE}: ` } }] },
        ...(production ? [{ currentStep: QA_PLANNER_FAULT, lastError: UNBOUND_REVIEW_LEDGER }] : [])],
      game: { status: "TARGETS_GENERATING", deletedAt: null, styleVersion: LOCAL_PATCH_STYLE } },
    orderBy: { updatedAt: "desc" }, select: { id: true, gameId: true, status: true, currentStep: true, attempts: true, lastError: true, updatedAt: true, nextEligibleAt: true } });
  for (const job of jobs) {
    // A pin that cannot be read is the world's own slice to refuse; it never stops the scheduled tick for every other world.
    const structured = job.lastError === STRUCTURED_REVIEW_HOLD_26 || production && isUnboundReviewLedgerHold(job);
    if (structured && (job.id !== "job_" + job.gameId || (job.nextEligibleAt?.getTime() ?? 0) > now)) continue;
    const emptyImage = !structured && await holdsEmptyImage(c, job.gameId, job.lastError).catch(() => false);
    const ordinary = LOCAL_PATCH_INTERRUPTION_HOLD.test(job.lastError ?? "") || emptyImage
      || !structured && !!await boundLeanRecoveryHold(c.db, job.gameId, job).catch(() => null);
    const operator = ordinary || structured ? null : await boundUnknownReviewRecoveryHold(c.db, job.gameId, job).catch(() => null);
    if (!ordinary && !operator && !structured
      && !await verifiedExpiredReviewHold(c, job.gameId, job.lastError, LOCAL_PATCH_CONTINUE_IN_SLICE).catch(() => null)) continue;
    const holdSha256 = parkedHoldSha256(job);
    const turns = await c.db.auditLog.findMany({ where: { id: { startsWith: receiptPrefix(holdSha256, operator?.planSha256) }, action: LOCAL_PATCH_PARKED_WAKE_ACTION },
      select: { createdAt: true } });
    if (turns.length >= PARKED_WAKE_ATTEMPTS || turns.some(turn => now - turn.createdAt.getTime() < PARKED_WAKE_SPACING_MS)) continue;
    if (!await subjectUpgradeOf(c.db, job.gameId).catch(() => null)) continue;
    const keys = structured ? await structuredHoldKeys26(c, job.gameId).catch(() => null) : null;
    if (structured && !keys?.length) continue;
    yield { gameId: job.gameId, jobId: job.id, holdSha256, attempt: turns.length + 1,
      ...(keys ? { structured26: keys } : {}),
      ...(emptyImage || !ordinary && !operator ? { requiresPaidRetry: true as const } : {}),
      ...(operator ? { operatorPlanSha256: operator.planSha256 } : {}) };
  }
}

/** Takes this turn, once: false when another tick already took it. */
export async function claimParkedWake(c: Pick<Container, "db">, wake: ParkedWake): Promise<boolean> {
  try {
    await retryDatabaseWrite(() => c.db.auditLog.create({ data: { id: `${receiptPrefix(wake.holdSha256, wake.operatorPlanSha256)}${wake.attempt}`, actorType: "SYSTEM", actorId: null,
      action: LOCAL_PATCH_PARKED_WAKE_ACTION, entityType: "Game", entityId: wake.gameId,
      metaJson: JSON.stringify({ policy: LOCAL_PATCH_PARKED_WAKE_POLICY, jobId: wake.jobId, holdSha256: wake.holdSha256, attempt: wake.attempt,
        ...(wake.operatorPlanSha256 ? { operatorPlanSha256: wake.operatorPlanSha256 } : {}) }) } }));
    return true;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
    throw error;
  }
}

import { unresolved26 } from "../../domain/generation/planner/local-patch26";
import type { Container } from "../container";
import { boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { backgroundReviewAnswered } from "./continuity-background";
import { LOCAL_PATCH_VARIANT } from "./local-patch-hide";
import { localPatchEvidenceRecovery } from "./local-patch-review-recovery";
import { structuredServerRetry26 } from "./structured-server-marker";

/** Identify settled answers still owed to the exact current picture. The
 * review itself rechecks the complete question, bytes and charge. */
export async function settledLocalPatchReviews(c: Container, gameId: string, options: {
  trial: boolean; kingdomContinuation: boolean; skip?: ReadonlySet<string>;
}) {
  const answered = await backgroundReviewAnswered(c.db, gameId);
  if (!answered.size) return [];
  const budget = boardWizardBudgetOf(c), worldId = boardWizardWorldId(gameId);
  const current = await c.db.targetVariantAsset.findMany({ where: { variant: LOCAL_PATCH_VARIANT,
    status: options.kingdomContinuation ? { in: ["GENERATED", "FAILED"] } : "GENERATED",
    targetInstance: { gameScene: { gameId } } }, include: { targetInstance: { select: { gameSceneId: true } } } });
  const waiting: { sceneId: string; hideId: string; key: string; variantId: string; attempts: number }[] = [];
  for (const row of current) {
    let receipt: { reviewState?: unknown; judgedSha256?: unknown; hide?: unknown; boardReview?: { requestKey?: unknown } } | null;
    try { receipt = JSON.parse(row.judgeJson ?? "null"); } catch { continue; }
    if (!receipt || typeof receipt.judgedSha256 !== "string" || typeof receipt.hide !== "string") continue;
    const waitingForFirstAnswer = row.status === "GENERATED" && receipt.reviewState === "pending-board-review";
    if (!waitingForFirstAnswer && !(options.kingdomContinuation && localPatchEvidenceRecovery(row)?.retry &&
      (!options.trial || structuredServerRetry26(row) || unresolved26(row, true) === "same-pixels"))) continue;
    const key = `${row.id}:${receipt.judgedSha256}`;
    if (options.skip?.has(key)) continue;
    for (const requestKey of answered.get(key) ?? []) {
      if (options.trial && requestKey === receipt.boardReview?.requestKey) continue;
      if ((await budget.readRequest(worldId, requestKey))?.state !== "settled") continue;
      waiting.push({ sceneId: row.targetInstance.gameSceneId, hideId: receipt.hide, key, variantId: row.id, attempts: row.attempts });
      break;
    }
  }
  return waiting;
}

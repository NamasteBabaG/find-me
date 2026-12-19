import { LOCAL_PATCH_STALL_MIN_CLAIMS, LOCAL_PATCH_STALL_MIN_MS, LOCAL_PATCH_WORKER_ERRORS } from "./local-patch-stall";
import { sourceBodyGapSchema } from "./source-body-gap";
import { BODY_SEAM_VERSION, PLAYER_SCALE } from "./source-body-seam";

export const HEAD_RETURN_WORKER_EXHAUSTED = LOCAL_PATCH_WORKER_ERRORS + " HEAD_RETURN: exact settled retained painting required";
export const SPARSE_PUBLICATION_WORKER_EXHAUSTED = LOCAL_PATCH_WORKER_ERRORS + " Unsupported or unresolved local-patch publication quality policy";
export const SPARSE_WORKER_EXHAUSTIONS = [HEAD_RETURN_WORKER_EXHAUSTED, SPARSE_PUBLICATION_WORKER_EXHAUSTED] as const;

/** A failed policy write rolls the row back to its pending composition.
 * The authenticated selection and settled acceptance still need to replay. */
export function pendingSparsePublication(gameId: string, row: {
  id: string; provider: string; status: string; attempts: number; assetId: string | null; judgeJson: string | null;
}) {
  if (row.provider !== "local-patch" || row.status !== "GENERATED" || row.attempts !== 3 || !row.assetId || !row.judgeJson) return false;
  try {
    const receipt = JSON.parse(row.judgeJson);
    const marker = sourceBodyGapSchema.safeParse(receipt?.sourceBodyGapFill);
    return marker.success && marker.data.version === BODY_SEAM_VERSION && marker.data.gameId === gameId
      && marker.data.rowId === row.id && marker.data.hideId === receipt.hide && marker.data.attempts === row.attempts
      && (marker.data.selectedAttempt === 2 || marker.data.selectedAttempt === 3)
      && marker.data.candidateSha256 === receipt.judgedSha256 && receipt.playerScale === PLAYER_SCALE
      && receipt.reviewState === "pending-board-review" && receipt.verdict === null && receipt.wireFault === null
      && receipt.boardReview === undefined && receipt.qualityDisposition === undefined;
  } catch { return false; }
}

/** The previous worker's exception checkpoint, as written when it stopped.
 * An old job does not qualify merely because time has passed since then. */
export function exhaustedHeadReturnWorker(job: {
  status: string; currentStep: string | null; lastError: string | null; updatedAt: Date;
  attempts: number; noProgressClaims: number; noProgressSince: Date | null; nextEligibleAt: Date | null;
}) {
  return job.status === "FAILED" && job.currentStep === "local-patch:recovery-exhausted"
    && SPARSE_WORKER_EXHAUSTIONS.some(reason => reason === job.lastError) && job.nextEligibleAt === null
    && job.attempts > 0 && job.noProgressClaims >= LOCAL_PATCH_STALL_MIN_CLAIMS && !!job.noProgressSince
    && job.updatedAt.getTime() - job.noProgressSince.getTime() >= LOCAL_PATCH_STALL_MIN_MS;
}

import { LOCAL_PATCH_STALL_MIN_CLAIMS, LOCAL_PATCH_STALL_MIN_MS, LOCAL_PATCH_WORKER_ERRORS } from "./local-patch-stall";

export const HEAD_RETURN_WORKER_EXHAUSTED = LOCAL_PATCH_WORKER_ERRORS + " HEAD_RETURN: exact settled retained painting required";

/** The previous worker's exception checkpoint, as written when it stopped.
 * An old job does not qualify merely because time has passed since then. */
export function exhaustedHeadReturnWorker(job: {
  status: string; currentStep: string | null; lastError: string | null; updatedAt: Date;
  attempts: number; noProgressClaims: number; noProgressSince: Date | null; nextEligibleAt: Date | null;
}) {
  return job.status === "FAILED" && job.currentStep === "local-patch:recovery-exhausted"
    && job.lastError === HEAD_RETURN_WORKER_EXHAUSTED && job.nextEligibleAt === null
    && job.attempts > 0 && job.noProgressClaims >= LOCAL_PATCH_STALL_MIN_CLAIMS && !!job.noProgressSince
    && job.updatedAt.getTime() - job.noProgressSince.getTime() >= LOCAL_PATCH_STALL_MIN_MS;
}

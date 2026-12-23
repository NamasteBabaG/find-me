import { isQaPlannerStop, QA_ACTIVE_GAME_STATES } from "./generation/qa-generation-watch";

/** Parent-facing preparation state; never expose provider errors or accounting details. */
export type PreparationState = "preparing" | "repairing" | "delayed" | "needsPhoto" | "attention" | "unavailable";
export const GENERATION_STALE_MS = 30 * 60_000;
export const GENERATION_RETRY_BACKOFF_MS = 5 * 60_000;

export function isPlannerDelayed(gameStatus: string, job?: { status: string; currentStep: string | null } | null): boolean {
  // A planner marker blocks a claim even if the job still says QUEUED. Outside the trial,
  // the engine parks exhausted routes with its standard recovery-exhausted step.
  return QA_ACTIVE_GAME_STATES.some(status => status === gameStatus) && (isQaPlannerStop(job?.currentStep) ||
    job?.status === "FAILED" && job.currentStep === "local-patch:recovery-exhausted");
}

export function preparationState(input: {
  status: string;
  updatedAt: Date;
  job?: { status: string; currentStep: string | null; updatedAt: Date; nextEligibleAt?: Date | null } | null;
  automaticRecovery?: boolean;
}, now = Date.now()): PreparationState {
  if (input.status === "NEEDS_NEW_PHOTO") return "needsPhoto";
  if (isPlannerDelayed(input.status, input.job)) return "delayed";
  if (input.status === "MANUAL_REVIEW" || input.job?.currentStep === "local-patch:needs-release"
    || input.job?.currentStep === "local-patch:recovery-exhausted") return "attention";
  if (input.job?.currentStep === "local-patch:recovery-budget-wait" || input.job?.currentStep === "local-patch:evidence-retry-wait"
    || input.job?.currentStep === "local-patch:image-replacement-wait"
    || input.job?.status === "QUEUED" && (input.job.nextEligibleAt?.getTime() ?? 0) > now) return "delayed";
  if (input.status === "GENERATION_FAILED") return input.automaticRecovery ? "repairing" : "attention";
  if (input.job?.status === "FAILED") return input.automaticRecovery ? "repairing" : "attention";
  if (now - (input.job?.updatedAt ?? input.updatedAt).getTime() >= GENERATION_STALE_MS) return "delayed";
  if (input.status === "NEEDS_REGENERATION") return "repairing";
  return "preparing";
}

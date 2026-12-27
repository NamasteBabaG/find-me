import { QA_ACTIVE_GAME_STATES, isQaPlannerStop } from "./generation/qa-generation-watch";

// Team only. The parent-facing delay policy has a separate clock.
const minute = 60_000;
export const TEAM_IDENTITY_STALE_MS = 24 * minute;
export const TEAM_GENERATION_STALE_MS = 12 * minute;
export const watchedStatuses = [...QA_ACTIVE_GAME_STATES, "READY", "NEEDS_NEW_PHOTO"] as string[];

export function reminderDelay(sequence: number) {
  return (sequence === 0 ? 30 : sequence < 3 ? 60 : 240) * minute;
}

type Candidate = {
  id: string; status: string; updatedAt: Date; paidAt: Date | null; readyAt?: Date | null;
  jobs: Array<{ status: string; attempts?: number; currentStep: string | null; updatedAt: Date; noProgressSince?: Date | null; noProgressClaims?: number }>;
  progressAt?: Date | null;
  awaitingIdentity?: boolean;
};
export type HealthCandidate = Candidate & {
  deletedAt: Date | null; deliveredAt?: Date | null;
  orders: Array<{ paymentStatus: string; paidAt: Date | null; refundedAt: Date | null }>;
};

export function activity(game: Candidate) {
  return game.readyAt ?? game.progressAt ?? game.jobs[0]?.noProgressSince ?? game.jobs[0]?.updatedAt ?? game.paidAt ?? game.updatedAt;
}

export function generationConcern(game: Candidate, now: number): string | null {
  const job = game.jobs[0], step = job?.currentStep;
  if (game.status !== "READY" && game.status !== "NEEDS_NEW_PHOTO") {
    if (step === "local-patch:needs-release") return "Operation or accounting record unresolved";
    if (step === "local-patch:recovery-budget-wait") return "Waiting for authorized service budget capacity";
    if (step === "local-patch:recovery-exhausted" || isQaPlannerStop(step)) {
      return job?.noProgressClaims ? "Automatic generation recorded repeated turns without progress" : "Automatic recovery exhausted";
    }
    if (game.status === "MANUAL_REVIEW") return "Service investigation required";
  }
  const threshold = game.awaitingIdentity ? TEAM_IDENTITY_STALE_MS : TEAM_GENERATION_STALE_MS;
  if (now - activity(game).getTime() < threshold) return null;
  if (game.status === "READY") return "Ready game awaiting delivery";
  if (game.status === "NEEDS_NEW_PHOTO") return "Waiting for replacement photo";
  if (job?.status === "QUEUED" && job.attempts === 0 && (game.status === "PAID" || game.awaitingIdentity))
    return "ממתין בתור לתחילת ההפקה";
  return `No approved progress for at least ${threshold / minute} minutes`;
}

export function generationHealthConcern(game: HealthCandidate, now: number): string | null {
  if (game.deletedAt || game.deliveredAt || !watchedStatuses.includes(game.status)
    || game.orders.some(order => order.paymentStatus === "REFUNDED" || order.refundedAt)
    || !game.orders.some(order => order.paymentStatus === "PAID" && order.paidAt && order.paidAt.getTime() <= now)) return null;
  return generationConcern(game, now);
}

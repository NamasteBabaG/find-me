import { QA_ACTIVE_GAME_STATES, isQaPlannerStop } from "./generation/qa-generation-watch";

// Team only. The parent-facing delay policy has a separate clock.
const minute = 60_000;
export const TEAM_IDENTITY_STALE_MS = 24 * minute;
export const TEAM_GENERATION_STALE_MS = 12 * minute;
export const TEAM_MIN_INTERVAL_MS = 30 * minute;
export const TEAM_PHOTO_WAIT_MS = 24 * 60 * minute;
export const watchedStatuses = [...QA_ACTIVE_GAME_STATES, "READY", "NEEDS_NEW_PHOTO"] as string[];

export function reminderDelay(sequence: number, photoWait = false) {
  if (photoWait) return TEAM_PHOTO_WAIT_MS;
  return sequence === 0 ? TEAM_MIN_INTERVAL_MS : (sequence < 3 ? 60 : 240) * minute;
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
  if (game.status === "NEEDS_NEW_PHOTO") return game.progressAt ?? game.updatedAt;
  return game.readyAt ?? game.progressAt ?? game.jobs[0]?.noProgressSince ?? game.jobs[0]?.updatedAt ?? game.paidAt ?? game.updatedAt;
}

export function generationConcern(game: Candidate, now: number): string | null {
  const job = game.jobs[0], step = job?.currentStep;
  if (game.status === "NEEDS_NEW_PHOTO")
    return now - activity(game).getTime() >= TEAM_PHOTO_WAIT_MS ? "ממתינים למשפחה שתעלה תמונה חדשה" : null;
  if (game.status !== "READY") {
    if (step === "local-patch:needs-release") return "נדרשת בדיקה של פעולה או חיוב שטרם הוכרעו";
    if (step === "local-patch:recovery-budget-wait") return "ממתינים לתקציב הפקה זמין";
    if (step === "local-patch:recovery-exhausted" || isQaPlannerStop(step)) {
      return job?.noProgressClaims ? "ניסיונות חוזרים ללא התקדמות" : "ניסיונות השחזור הסתיימו ללא הצלחה";
    }
    if (game.status === "MANUAL_REVIEW") return "נדרשת בדיקת צוות";
  }
  const threshold = game.awaitingIdentity ? TEAM_IDENTITY_STALE_MS : TEAM_GENERATION_STALE_MS;
  if (now - activity(game).getTime() < threshold) return null;
  if (game.status === "READY") return "המשחק מוכן וממתין למסירה";
  if (job?.status === "QUEUED" && job.attempts === 0 && (game.status === "PAID" || game.awaitingIdentity))
    return "ממתין בתור לתחילת ההפקה";
  return `אין התקדמות מאושרת לפחות ${threshold / minute} דקות`;
}

export function generationHealthConcern(game: HealthCandidate, now: number): string | null {
  if (game.deletedAt || game.deliveredAt || !watchedStatuses.includes(game.status)
    || game.orders.some(order => order.paymentStatus === "REFUNDED" || order.refundedAt)
    || !game.orders.some(order => order.paymentStatus === "PAID" && order.paidAt && order.paidAt.getTime() <= now)) return null;
  return generationConcern(game, now);
}

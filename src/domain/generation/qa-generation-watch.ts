import { z } from 'zod';

const mailbox = z.email();

/** New QA orders need an actual alerts inbox. Match the container's comma
 * separated list and the watcher's validation, with no fallback to admins. */
export function qaTrialOperatorsConfigured(value: string | undefined) {
  const addresses = (value ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return addresses.length > 0 && addresses.every(s => mailbox.safeParse(s).success);
}

// A normal claim cannot erase a terminal planner diagnosis. Independent
// collection and the watch may still visit these jobs without buying work.
export const QA_PLANNER_NO_PATH = 'local-patch:planner-no-path';
export const QA_PLANNER_FAULT = 'local-patch:planner-fault';
export const QA_PLANNER_STOPS = [QA_PLANNER_NO_PATH, QA_PLANNER_FAULT] as const;
export const isQaPlannerStop = (step: string | null | undefined) => QA_PLANNER_STOPS.some(value => value === step);

/** Leave five minutes for the independent minute clock, a failed delivery and
 * a short claim takeover. A heartbeat, job claim or pending bill is not work
 * completed for the family. Only the designated planner steps assert a stop. */
export const QA_STALL_AFTER_MS = 15 * 60_000;
export const QA_PROVIDER_WAIT_DISCOUNT_MS = 6 * 60 * 60_000;

export type QaProgressWait = { readonly from: number; readonly until: number };

/** Clip the union of proved provider delays once per paid game. A later
 * milestone cannot give the game a fresh allowance for earlier delays. */
export function capQaProviderWaits(paidAt: number, waits: readonly QaProgressWait[]): QaProgressWait[] {
  const capped: QaProgressWait[] = [];
  let coveredUntil = paidAt, remaining = QA_PROVIDER_WAIT_DISCOUNT_MS;
  for (const wait of [...waits].sort((a, b) => a.from - b.from)) {
    if (!remaining) break;
    const from = Math.max(coveredUntil, wait.from), until = Math.min(wait.until, from + remaining);
    if (until <= from) continue;
    capped.push({ from, until });
    remaining -= until - from;
    coveredUntil = until;
  }
  return capped;
}

/** Count a verified wait only while this milestone was still timely. Merge
 * overlaps so a game waiting on several resources earns the interval once. */
export function qaProgressDeadline(progress: number, waits: readonly QaProgressWait[] = []) {
  let deadline = progress + QA_STALL_AFTER_MS;
  let covered = progress;
  for (const wait of [...waits].sort((a, b) => a.from - b.from)) {
    const start = Math.max(covered, wait.from);
    if (start >= deadline || start >= wait.until) continue;
    deadline += wait.until - start;
    covered = wait.until;
  }
  return deadline;
}

/** Require both verified paid timestamps. Replaying the later write must
 * never buy more time for an identity that still has not been selected. */
export function qaPaidAt(gamePaid: Date, orderPaid: Date, now: number): number | null {
  const times = [gamePaid.getTime(), orderPaid.getTime()];
  return times.every(t => Number.isSafeInteger(t) && t > 0 && t <= now) ? Math.min(...times) : null;
}
export const QA_ACTIVE_GAME_STATES = [
  'PAID', 'AVATAR_GENERATING', 'TARGETS_GENERATING', 'SCENES_COMPOSING', 'NEEDS_REGENERATION',
  'GENERATION_FAILED', 'QA_PENDING', 'MANUAL_REVIEW', 'APPROVED',
] as const;

export const QA_AVATAR_CAPACITY_EXPIRED = 'AVATAR_CAPACITY_EXPIRED';

export function qaAvatarCapacityDeadline(firstRefusedAt: number) {
  return firstRefusedAt + QA_PROVIDER_WAIT_DISCOUNT_MS;
}

export function qaGenerationIncident(input: {
  gameStatus: string;
  job?: { status: string; currentStep: string | null };
  lastProgressAt: number;
  now: number;
  waits?: readonly QaProgressWait[];
  avatarCapacityUntil?: number | null;
  avatarResumeUntil?: number | null;
}) {
  const { gameStatus, job, lastProgressAt, now } = input;
  if (!QA_ACTIVE_GAME_STATES.some(s => s === gameStatus) || !Number.isSafeInteger(lastProgressAt) ||
      lastProgressAt <= 0 || lastProgressAt > now) return null;
  const avatar = gameStatus === 'AVATAR_GENERATING';
  const deadline = qaProgressDeadline(lastProgressAt, input.waits);
  const avatarCapacityExpired = avatar && input.avatarCapacityUntil != null &&
    now >= Math.max(input.avatarCapacityUntil, input.avatarResumeUntil ?? 0);
  const stalled = now >= (avatar ? Math.max(deadline, input.avatarCapacityUntil ?? 0, input.avatarResumeUntil ?? 0) : deadline);
  const failed = job?.status === 'FAILED';
  const kind = failed && job.currentStep === QA_PLANNER_NO_PATH ? 'NO_PATH'
    : failed && job.currentStep === QA_PLANNER_FAULT ? 'FAULT'
    : failed || gameStatus === 'MANUAL_REVIEW' || gameStatus === 'GENERATION_FAILED' ? 'HOLD'
    : avatarCapacityExpired ? QA_AVATAR_CAPACITY_EXPIRED
    : stalled ? 'STALLED' : null;
  // A terminal stop already prevents delivery. Notify the owner once at
  // that point even if the last milestone was only a minute ago.
  return kind ? { kind, notifyOwner: kind !== QA_AVATAR_CAPACITY_EXPIRED,
    owner: kind === 'NO_PATH' ? 'order-service' : 'generation-operations' } as const : null;
}

export type QaGenerationIncident = NonNullable<ReturnType<typeof qaGenerationIncident>>;

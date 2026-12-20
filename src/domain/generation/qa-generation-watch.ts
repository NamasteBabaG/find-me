import { z } from 'zod';

const mailbox = z.email();

/** New QA orders need an actual alerts inbox. Match the container's comma
 * separated list and the watcher's validation, with no fallback to admins. */
export function qaTrialOperatorsConfigured(value: string | undefined) {
  const addresses = (value ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return addresses.length > 0 && addresses.every(s => mailbox.safeParse(s).success);
}

/** Leave five minutes for the independent minute clock, a failed delivery and
 * a short claim takeover. A heartbeat, job claim or pending bill is not work
 * completed for the family. Only the designated planner steps assert a stop. */
export const QA_STALL_AFTER_MS = 15 * 60_000;
export const QA_ACTIVE_GAME_STATES = [
  'PAID', 'AVATAR_GENERATING', 'TARGETS_GENERATING', 'SCENES_COMPOSING', 'NEEDS_REGENERATION',
  'GENERATION_FAILED', 'QA_PENDING', 'MANUAL_REVIEW', 'APPROVED',
] as const;

export function qaGenerationIncident(input: {
  gameStatus: string;
  job?: { status: string; currentStep: string | null };
  lastProgressAt: number;
  now: number;
}) {
  const { gameStatus, job, lastProgressAt, now } = input;
  if (!QA_ACTIVE_GAME_STATES.some(s => s === gameStatus) || !Number.isSafeInteger(lastProgressAt) ||
      lastProgressAt <= 0 || lastProgressAt > now) return null;
  const stalled = now - lastProgressAt >= QA_STALL_AFTER_MS;
  const failed = job?.status === 'FAILED';
  const kind = failed && job.currentStep === 'local-patch:planner-no-path' ? 'NO_PATH'
    : failed && job.currentStep === 'local-patch:planner-fault' ? 'FAULT'
    : failed || gameStatus === 'MANUAL_REVIEW' || gameStatus === 'GENERATION_FAILED' ? 'HOLD'
    : stalled ? 'STALLED' : null;
  return kind ? { kind, notifyOwner: stalled || kind === 'NO_PATH',
    owner: kind === 'NO_PATH' ? 'order-service' : 'generation-operations' } as const : null;
}

export type QaGenerationIncident = NonNullable<ReturnType<typeof qaGenerationIncident>>;

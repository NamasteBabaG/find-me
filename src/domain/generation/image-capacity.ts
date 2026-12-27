/** A pre-acceptance image rate limit proved by the direct provider response.
 * This carries no pixels or price evidence and cannot represent a lost send. */
export class ImageCapacityRefusal extends Error {
  constructor(readonly retryAfterMs: number, readonly retryProhibited = false) {
    super("The image provider deferred this request before acceptance");
    this.name = "ImageCapacityRefusal";
  }
}

/** Only the pre-transport checks can issue this signal. A sibling, old attempt,
 * generic provider exception or a log message cannot authorize a replay. */
export const UNSENT_PAINT_REASONS = ["timeout", "db-contention", "db-unavailable",
  "subject", "authority", "spend", "guard"] as const;
export type UnsentPaintReason = typeof UNSENT_PAINT_REASONS[number];
export const UNSENT_PAINT_FAILURE_MIN_COUNT = 3;
export const UNSENT_PAINT_FAILURE_MIN_MS = 15 * 60_000;
export class UnsentPaint extends Error {
  constructor(readonly worldId: string, readonly requestKey: string,
    readonly fingerprint: string, readonly category: UnsentPaintReason) {
    super("Paint blocked before send: " + category);
    this.name = "UnsentPaint";
  }
}

export const IMAGE_CAPACITY_PROBE_MS = 30 * 60_000;

export function imageCapacityRetryAt(now: number, priorRefusals: number, retryAfterMs: number) {
  const backoff = priorRefusals >= 8
    ? IMAGE_CAPACITY_PROBE_MS : Math.min(300_000, 30_000 * 2 ** priorRefusals);
  return now + Math.max(backoff, retryAfterMs);
}

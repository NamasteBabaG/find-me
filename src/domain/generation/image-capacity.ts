/** A pre-acceptance image rate limit proved by the direct provider response.
 * This carries no pixels or price evidence and cannot represent a lost send. */
export class ImageCapacityRefusal extends Error {
  constructor(readonly retryAfterMs: number, readonly retryProhibited = false) {
    super("The image provider deferred this request before acceptance");
    this.name = "ImageCapacityRefusal";
  }
}

export const IMAGE_CAPACITY_PROBE_MS = 30 * 60_000;

export function imageCapacityRetryAt(now: number, priorRefusals: number, retryAfterMs: number) {
  const backoff = priorRefusals >= 8
    ? IMAGE_CAPACITY_PROBE_MS : Math.min(300_000, 30_000 * 2 ** priorRefusals);
  return now + Math.max(backoff, retryAfterMs);
}

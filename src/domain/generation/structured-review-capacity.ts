import { isKingdomRateLimit } from "./kingdom-rate-limit";

export const STRUCTURED_RATE_LIMIT_DIRECTION = '\nThe provider declined the previous request before creation. Inspect these unchanged pixels under the same criteria.';

const STANDARD_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 5 * STANDARD_BACKOFF_MS;
const CAPACITY_PROBE_MS = 30 * STANDARD_BACKOFF_MS;
const REFUSALS_PER_PROBE = 8;

export function isStructuredCapacityRefusal(status: number, code: string | null, tier?: "flex" | "default"): boolean {
  return isKingdomRateLimit(status, code) || status === 429 &&
    (code === "slow_down" || tier === "flex" && code === "flex_unavailable");
}

/** Keep the original request and its first retry byte-identical. Each later
 * pre-create refusal can only lead to the next unique ordinal on the same tier. */
export function structuredRateLimitDirection(refusals: number): string {
  if (!refusals) return "";
  return refusals === 1 ? STRUCTURED_RATE_LIMIT_DIRECTION
    : STRUCTURED_RATE_LIMIT_DIRECTION + "\nCapacity retry " + refusals + ".";
}

/** Only a complete, canonical transport suffix carries a retry ordinal. */
export function structuredRateLimitOrdinal(suffix: string): number | null {
  if (!suffix) return 0;
  if (suffix === STRUCTURED_RATE_LIMIT_DIRECTION) return 1;
  const prefix = STRUCTURED_RATE_LIMIT_DIRECTION + "\nCapacity retry ";
  if (!suffix.startsWith(prefix) || !suffix.endsWith(".")) return null;
  const count = Number(suffix.slice(prefix.length, -1));
  return Number.isSafeInteger(count) && count >= 2 && suffix === structuredRateLimitDirection(count) ? count : null;
}

export function structuredCapacityRetryAt(refusal: { at: number; retryAfterMs?: number }, refusals: number, roundId: string): number {
  const fallback = refusals % REFUSALS_PER_PROBE === 0 ? CAPACITY_PROBE_MS
    : Math.min(MAX_BACKOFF_MS, STANDARD_BACKOFF_MS * 2 ** Math.min(3, refusals - 1));
  // Spread later attempts from different appearances without changing their replay clock.
  const jitter = refusals > 1 ? (Number.parseInt(roundId.slice(-4), 16) || 0) % 3_000 : 0;
  return refusal.at + Math.max(fallback + jitter, refusal.retryAfterMs ?? 0);
}

export const nextStructuredVetoCheck = (now: number) => now + CAPACITY_PROBE_MS;

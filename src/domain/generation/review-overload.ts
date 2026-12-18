/** A verified outage consumes reserve without deciding the image.
 * A continuation only asks about the original pixels. */
export const OVERLOAD_CONTINUATION = "single-sol-medium-overload/v1" as const;
export const DEFAULT_OVERLOAD = "single-sol-medium-default-overload/v1" as const;
export const DEFAULT_OVERLOAD_AFTER_FLEX = "single-sol-medium-default-after-flex/v1" as const;
export const isDefaultOverload = (policy: unknown) => policy === DEFAULT_OVERLOAD || policy === DEFAULT_OVERLOAD_AFTER_FLEX;
export const DEFAULT_RETRY_DELAY_MS = 60_000;
export const OVERLOAD_WORLD_BOUND = 27;
export function failedFlexOverload(reasons: readonly string[], match?: { requestKey: string; responseId: unknown }) {
  if (reasons.length !== 1 || !/: background response [A-Za-z0-9_-]+ ended failed \(server_is_overloaded\) without a charge that can be stated$/.test(reasons[0]!)) return false;
  return !match || typeof match.responseId === "string" && reasons[0] ===
    `${match.requestKey}: background response ${match.responseId} ended failed (server_is_overloaded) without a charge that can be stated`;
}

export function eligibleOverload(input: {
  fresh: boolean; journey: boolean; kingdomCap?: number; medium: boolean; ordinary: boolean; cap: number;
  errorCode: string | null; tier: string | undefined; responseFailed: boolean; matchingBinding: boolean;
  expectedTier?: "flex" | "default";
}) {
  const tier = input.expectedTier ?? "flex";
  const eligibleWorld = input.journey ? input.cap === 6_000_000
    : tier === "default" && input.cap === input.kingdomCap && [4_000_000, 6_000_000].includes(input.cap);
  return input.fresh && eligibleWorld && input.medium && input.ordinary
    && input.errorCode === "server_is_overloaded" && input.tier === tier && input.responseFailed && input.matchingBinding;
}

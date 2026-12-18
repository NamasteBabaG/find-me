/** A verified Flex outage consumes reserve but is not an art decision.
 * One extra question on the original pixels, never a permit to repaint. */
export const OVERLOAD_CONTINUATION = "single-sol-medium-overload/v1" as const;
export const OVERLOAD_WORLD_BOUND = 27;
export function failedFlexOverload(reasons: readonly string[]) {
  return reasons.length === 1 && /: background response [A-Za-z0-9_-]+ ended failed \(server_is_overloaded\) without a charge that can be stated$/.test(reasons[0]!);
}

export function eligibleOverload(input: {
  fresh: boolean; journey: boolean; medium: boolean; ordinary: boolean; cap: number;
  errorCode: string | null; tier: string | undefined; responseFailed: boolean; matchingBinding: boolean;
}) {
  return input.fresh && input.journey && input.medium && input.ordinary && input.cap === 6_000_000
    && input.errorCode === "server_is_overloaded" && input.tier === "flex" && input.responseFailed && input.matchingBinding;
}

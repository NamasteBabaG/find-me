import { describe, expect, it } from "vitest";
import { eligibleOverload, failedFlexOverload } from "../review-overload";

describe("Journey Flex outages", () => {
  const good = { fresh: true, journey: true, medium: true, ordinary: true, cap: 6_000_000,
    errorCode: "server_is_overloaded", tier: "flex", responseFailed: true, matchingBinding: true };
  it("admits only a first, bound Flex failure under the current cost rule", () => {
    expect(eligibleOverload(good)).toBe(true);
  });
  it.each([
    { fresh: false }, { journey: false }, { medium: false }, { ordinary: false },
    { cap: 4_000_000 }, { cap: 7_000_000 }, { errorCode: "insufficient_quota" },
    { errorCode: "rate_limit_exceeded" }, { errorCode: "invalid_prompt" }, { errorCode: "content_filter" },
    { errorCode: null }, { tier: "default" }, { tier: undefined }, { responseFailed: false }, { matchingBinding: false },
  ])("refuses a different grant, request, provider result or image %j", changed => {
    expect(eligibleOverload({ ...good, ...changed })).toBe(false);
  });
  it("matches the pinned Kingdom cap, and accepts Default only for a verified Default request", () => {
    const regular = { ...good, tier: "default", expectedTier: "default" as const };
    expect(eligibleOverload(regular)).toBe(true);
    for (const cap of [4_000_000, 6_000_000]) {
      const kingdom = { ...regular, journey: false, kingdomCap: cap, cap };
      expect(eligibleOverload(kingdom)).toBe(true);
      expect(eligibleOverload({ ...kingdom, cap: cap + 1 })).toBe(false);
      expect(eligibleOverload({ ...kingdom, errorCode: "insufficient_quota" })).toBe(false);
      expect(eligibleOverload({ ...kingdom, matchingBinding: false })).toBe(false);
      expect(eligibleOverload({ ...kingdom, tier: "flex" })).toBe(false);
    }
    expect(eligibleOverload({ ...regular, journey: false, cap: 7_000_000, kingdomCap: 7_000_000 })).toBe(false);
  });
  it("leaves timeouts, mixed evidence and unverified responses held", () => {
    const proof = "synthetic: background response resp_sample ended failed (server_is_overloaded) without a charge that can be stated";
    expect(failedFlexOverload([proof])).toBe(true);
    expect(failedFlexOverload([proof], { requestKey: "synthetic", responseId: "resp_sample" })).toBe(true);
    expect(failedFlexOverload([proof], { requestKey: "synthetic", responseId: "different" })).toBe(false);
    expect(failedFlexOverload([proof], { requestKey: "other", responseId: "resp_sample" })).toBe(false);
    for (const reasons of [[], ["server_is_overloaded"], [proof, "another observation"], ["timeout"], [proof + " changed"]])
      expect(failedFlexOverload(reasons)).toBe(false);
  });
});

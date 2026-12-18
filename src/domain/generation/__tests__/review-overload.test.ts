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
  it("leaves timeouts, mixed evidence and unverified responses held", () => {
    const proof = "synthetic: background response resp_sample ended failed (server_is_overloaded) without a charge that can be stated";
    expect(failedFlexOverload([proof])).toBe(true);
    for (const reasons of [[], ["server_is_overloaded"], [proof, "another observation"], ["timeout"], [proof + " changed"]])
      expect(failedFlexOverload(reasons)).toBe(false);
  });
});

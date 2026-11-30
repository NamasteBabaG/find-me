import { describe, expect, it } from "vitest";
import { assertPaymentActivationQualified, paymentReadiness } from "../payment-readiness";

describe("payment source readiness", () => {
  it.each(["development", "qa"] as const)("permits a clearly identified %s simulation without certifying real money", appEnv => {
    const result = paymentReadiness({ appEnv, provider: "mock", purchasingEnabled: true, realGeneration: false });
    expect(result).toMatchObject({ mode: "simulation", readyForRequestedUse: true, realPaymentsQualified: false, merchantOrRuntimeVerified: false });
  });
  it("does not certify a closed foundation as a real-payment launch", () => {
    expect(paymentReadiness({ appEnv: "production", provider: "mock", purchasingEnabled: false, realGeneration: false }))
      .toMatchObject({ mode: "closed", readyForRequestedUse: true, realPaymentsQualified: false });
  });
  it("refuses simulated payments on an active production shop", () => {
    expect(() => assertPaymentActivationQualified({ appEnv: "production", provider: "mock", purchasingEnabled: true, realGeneration: false })).toThrow(/mock-payments-in-production/);
  });
});

describe("PayPlus readiness (2026-11-30)", () => {
  it.each(["development", "qa"] as const)("lets the PayPlus sandbox run on %s as a simulation, never certifying real money", appEnv => {
    expect(paymentReadiness({ appEnv, provider: "payplus", providerEnvironment: "sandbox", purchasingEnabled: true, realGeneration: false }))
      .toMatchObject({ mode: "simulation", readyForRequestedUse: true, realPaymentsQualified: false });
  });
  it("refuses the PayPlus sandbox on an active production shop", () => {
    expect(() => assertPaymentActivationQualified({ appEnv: "production", provider: "payplus", providerEnvironment: "sandbox", purchasingEnabled: true, realGeneration: false }))
      .toThrow(/sandbox-payments-in-production/);
  });
  it("blocks live PayPlus money until every qualification gap is closed by evidence", () => {
    const result = paymentReadiness({ appEnv: "production", provider: "payplus", providerEnvironment: "live", purchasingEnabled: true, realGeneration: true });
    expect(result).toMatchObject({ mode: "blocked", readyForRequestedUse: false, realPaymentsQualified: false });
    expect(result.blockers).toEqual(["sandbox-payment-and-callback-unverified", "callback-hash-unverified-against-a-real-callback",
      "sandbox-refund-unverified", "live-terminal-first-charge-and-refund-unverified"]);
    expect(() => assertPaymentActivationQualified({ appEnv: "production", provider: "payplus", providerEnvironment: "live", purchasingEnabled: true, realGeneration: false }))
      .toThrow(/not qualified/);
  });
});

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
  it("qualifies the live terminal in production after the recorded charge and refund run", () => {
    const result = paymentReadiness({ appEnv: "production", provider: "payplus", providerEnvironment: "live", purchasingEnabled: true, realGeneration: true });
    expect(result).toMatchObject({ mode: "live", readyForRequestedUse: true, realPaymentsQualified: true,
      qualificationGaps: [], blockers: [] });
  });

  it("requires the qualified terminal and environment even after the gaps close", () => {
    const live = { provider: "payplus", purchasingEnabled: true, realGeneration: false } as const;
    expect(() => assertPaymentActivationQualified({ ...live, appEnv: "production" })).toThrow(/live-payplus-production-required/);
    expect(() => assertPaymentActivationQualified({ ...live, appEnv: "qa", providerEnvironment: "live" })).toThrow(/live-payplus-production-required/);
  });
});

describe("PayPlus qualification run on the live terminal (Guy, 2026-12-02)", () => {
  it("continues to allow the explicit named-buyer mode", () => {
    const result = paymentReadiness({ appEnv: "production", provider: "payplus", providerEnvironment: "live", purchasingEnabled: false, qualificationRun: true, realGeneration: true });
    expect(result).toMatchObject({ mode: "qualification", readyForRequestedUse: true, realPaymentsQualified: true,
      blockers: [], qualificationGaps: [] });
  });
  it("never runs a qualification on the mock or a sandbox in production", () => {
    for (const input of [{ provider: "mock" as const }, { provider: "payplus" as const, providerEnvironment: "sandbox" as const }]) {
      expect(() => assertPaymentActivationQualified({ appEnv: "production", ...input, purchasingEnabled: false, qualificationRun: true, realGeneration: true }))
        .toThrow(/not qualified/);
    }
  });
  it("is production's alone: a live terminal elsewhere is never a qualification run", () => {
    expect(paymentReadiness({ appEnv: "qa", provider: "payplus", providerEnvironment: "live", purchasingEnabled: false, qualificationRun: true, realGeneration: false }))
      .toMatchObject({ mode: "blocked", readyForRequestedUse: false });
  });
  it("lets a real terminal with sales closed keep painting, calling back and refunding orders already paid", () => {
    expect(paymentReadiness({ appEnv: "production", provider: "payplus", providerEnvironment: "live", purchasingEnabled: false, qualificationRun: false, realGeneration: true }))
      .toMatchObject({ mode: "closed", readyForRequestedUse: true, realPaymentsQualified: true });
    // Real painting paid by a mock is still refused.
    expect(() => assertPaymentActivationQualified({ appEnv: "production", provider: "mock", purchasingEnabled: false, realGeneration: true })).toThrow(/mock-payments-in-production/);
  });
  it("rejects conflicting tester and public purchase modes", () => {
    expect(paymentReadiness({ appEnv: "production", provider: "payplus", providerEnvironment: "live", purchasingEnabled: true, qualificationRun: true, realGeneration: true }))
      .toMatchObject({ mode: "blocked", readyForRequestedUse: false });
  });
});

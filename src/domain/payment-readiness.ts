/** Source qualification only. Credentials and redirect success are not payment proof. */
export const PAYMENT_READINESS_VERSION = "payment-source-readiness/v1" as const;
/**
 * PayPlus (Guy, 2026-11-30). The acquirer is a property of the PayPlus terminal, not of this code. The adapter is built
 * from PayPlus's documentation and mocked tests only. Each gap below is closed by evidence, not by configuration:
 * removing one is a reviewed code change made after the matching run (docs/PAYPLUS_ADAPTER.md, "Before real payments").
 */
export const PAYPLUS_QUALIFICATION_GAPS = Object.freeze([
  "sandbox-payment-and-callback-unverified", "callback-hash-unverified-against-a-real-callback",
  "sandbox-refund-unverified", "live-terminal-first-charge-and-refund-unverified",
] as const);
export type PaymentReadinessInput = Readonly<{
  appEnv: "development" | "qa" | "production";
  provider: "mock" | "payplus";
  /** A provider's sandbox moves no real money: like the mock, it is a simulation, and never one in production. */
  providerEnvironment?: "sandbox" | "live";
  purchasingEnabled: boolean;
  realGeneration: boolean;
}>;

const gapsOf = (provider: PaymentReadinessInput["provider"]): readonly string[] =>
  provider === "payplus" ? PAYPLUS_QUALIFICATION_GAPS : ["real-payment-provider-required"];

export function paymentReadiness(input: PaymentReadinessInput) {
  const active = input.purchasingEnabled || input.realGeneration;
  const sandbox = input.provider !== "mock" && input.providerEnvironment === "sandbox";
  const simulated = (input.provider === "mock" || sandbox) && input.appEnv !== "production";
  const gaps = gapsOf(input.provider);
  // A real provider whose every gap is closed is qualified; until then it stays blocked for real money.
  const qualified = input.provider !== "mock" && !sandbox && gaps.length === 0;
  const mode = !active ? "closed" : simulated ? "simulation" : qualified ? "live" : "blocked";
  const blockers = mode !== "blocked" ? [] : input.provider === "mock" ? ["mock-payments-in-production"]
    : sandbox ? ["sandbox-payments-in-production"] : [...gaps];
  return {
    version: PAYMENT_READINESS_VERSION, environment: input.appEnv, provider: input.provider, mode,
    readyForRequestedUse: mode !== "blocked", realPaymentsQualified: qualified,
    sourceContractOnly: !qualified, merchantOrRuntimeVerified: qualified, blockers,
    qualificationGaps: [...gaps],
  } as const;
}

export function assertPaymentActivationQualified(input: PaymentReadinessInput): void {
  const result = paymentReadiness(input);
  if (!result.readyForRequestedUse) {
    throw new Error("Payment provider is not qualified for activation: " + result.blockers.join(", ") + ". Keep the shop closed until the real-payment contract is implemented and verified.");
  }
}

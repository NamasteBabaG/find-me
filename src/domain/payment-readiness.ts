/** Source qualification only. Credentials and redirect success are not payment proof. */
export const PAYMENT_READINESS_VERSION = "payment-source-readiness/v1" as const;
/** Live terminal evidence from 8–9 December 2026 is recorded in docs/PAYPLUS_ADAPTER.md. */
export const PAYPLUS_QUALIFICATION_GAPS: readonly string[] = Object.freeze([]);

export type PaymentReadinessInput = Readonly<{
  appEnv: "development" | "qa" | "production";
  provider: "mock" | "payplus";
  /** A provider's sandbox moves no real money: like the mock, it is a simulation, and never one in production. */
  providerEnvironment?: "sandbox" | "live";
  purchasingEnabled: boolean;
  /** PURCHASING_ENABLED=testers: real money from named buyers only, to close the gaps. Never for the public. */
  qualificationRun?: boolean;
  realGeneration: boolean;
}>;

const gapsOf = (provider: PaymentReadinessInput["provider"]): readonly string[] =>
  provider === "payplus" ? PAYPLUS_QUALIFICATION_GAPS : ["real-payment-provider-required"];

export function paymentReadiness(input: PaymentReadinessInput) {
  const sandbox = input.provider !== "mock" && input.providerEnvironment === "sandbox";
  const realTerminal = input.provider === "payplus" && input.providerEnvironment === "live";
  // Sales make a payment provider active. Real generation does too, except on a real terminal with sales closed: then it
  // only paints orders that were already paid, and their callbacks and refunds must keep working (Codex review,
  // 2026-12-02: turning a run off must not take settlement down with it).
  const active = input.purchasingEnabled || !!input.qualificationRun || (input.realGeneration && !realTerminal);
  const simulated = (input.provider === "mock" || sandbox) && input.appEnv !== "production";
  const gaps = gapsOf(input.provider);
  // A real provider whose every gap is closed is qualified; until then it stays blocked for real money.
  const qualified = realTerminal && input.appEnv === "production" && gaps.length === 0;
  // The run that closes the gaps: production's real terminal, open to named buyers only, never beside a public shop.
  const qualifying = !!input.qualificationRun && !input.purchasingEnabled && realTerminal && input.appEnv === "production";
  const mode = !active ? "closed" : simulated ? "simulation" : qualifying ? "qualification"
    : qualified && !input.qualificationRun ? "live" : "blocked";
  const blockers = mode !== "blocked" ? [] : input.provider === "mock" ? ["mock-payments-in-production"]
    : sandbox ? ["sandbox-payments-in-production"]
    : input.qualificationRun && input.purchasingEnabled ? ["tester-and-public-purchase-modes-conflict"]
    : !realTerminal || input.appEnv !== "production" ? ["live-payplus-production-required"] : [...gaps];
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

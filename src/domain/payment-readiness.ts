/** Source qualification only. Credentials and redirect success are not payment proof. */
export const PAYMENT_READINESS_VERSION = "payment-source-readiness/v1" as const;
export type PaymentReadinessInput = Readonly<{
  appEnv: "development" | "qa" | "production";
  provider: "mock";
  purchasingEnabled: boolean;
  realGeneration: boolean;
}>;

export function paymentReadiness(input: PaymentReadinessInput) {
  const active = input.purchasingEnabled || input.realGeneration;
  const mode = !active ? "closed" : input.appEnv === "production" ? "blocked" : "simulation";
  const blockers = mode === "blocked" ? ["mock-payments-in-production"] : [];
  return {
    version: PAYMENT_READINESS_VERSION, environment: input.appEnv, provider: input.provider, mode,
    readyForRequestedUse: mode !== "blocked", realPaymentsQualified: false,
    sourceContractOnly: true, merchantOrRuntimeVerified: false, blockers,
    qualificationGaps: ["real-payment-provider-required"],
  } as const;
}

export function assertPaymentActivationQualified(input: PaymentReadinessInput): void {
  const result = paymentReadiness(input);
  if (!result.readyForRequestedUse) {
    throw new Error("Payment provider is not qualified for activation: " + result.blockers.join(", ") + ". Keep the shop closed until the real-payment contract is implemented and verified.");
  }
}

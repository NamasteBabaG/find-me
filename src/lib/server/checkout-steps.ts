import { cookies, headers } from "next/headers";
import { after } from "next/server";
import type { CheckoutStep } from "@/domain/checkout-steps";
import { allowsPublicAnalytics, GA4_OPT_OUT_COOKIE } from "@/infra/analytics/ga4";
import { getContainer } from "@/services/container";
import { recordCheckoutStep } from "@/services/checkout-steps.service";
import { internalEmails } from "./internal-emails";
import { currentUser } from "./session";

/** The same limits and the same opt-out as visit measurement, and never our own signed-in people. */
export async function countsCheckoutSteps(): Promise<boolean> {
  const [request, jar] = await Promise.all([headers(), cookies()]);
  if (!allowsPublicAnalytics(request, jar.has(GA4_OPT_OUT_COOKIE))) return false;
  const email = (await currentUser())?.email.trim().toLowerCase();
  return !email || !internalEmails().some(internal => internal.trim().toLowerCase() === email);
}

/** Written after the answer has gone out, so counting can neither delay a payment nor break one. */
export function countCheckoutStep(step: CheckoutStep): void {
  after(async () => {
    try { await recordCheckoutStep(getContainer(), step); }
    catch (error) { console.warn("[checkout-steps] not recorded", { step: step.kind, error: error instanceof Error ? error.name : "Error" }); }
  });
}

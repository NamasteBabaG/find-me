import { env } from "./env";
import { flowError } from "@/i18n/errors";

/**
 * A production launch gate, independent of the generation spend switch. "testers" counts as open here:
 * every entry point that a person reaches must also ask `purchaseAllowedFor` with the signed-in email.
 */
export function purchasingEnabled(): boolean {
  const e = env();
  return e.APP_ENV !== "production" || e.PURCHASING_ENABLED !== "off";
}

/** Production is open, but only to PURCHASE_TESTER_EMAILS. */
export function purchaseLimitedToTesters(): boolean {
  const e = env();
  return e.APP_ENV === "production" && e.PURCHASING_ENABLED === "testers";
}

/** The named buyers of PURCHASING_ENABLED=testers, lower-cased. */
export function purchaseTesters(): string[] {
  return (env().PURCHASE_TESTER_EMAILS ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
}

/**
 * Production with PURCHASING_ENABLED=testers (Guy, 2026-12-02): the first real-card charges and refunds run on the real
 * site, open only to the named buyers. Everyone else sees the prelaunch page. Anywhere else this is always true.
 */
export function purchaseAllowedFor(email: string | null | undefined): boolean {
  if (!purchaseLimitedToTesters()) return true;
  const who = email?.trim().toLowerCase();
  return !!who && purchaseTesters().includes(who);
}

export const purchasingClosed = () => flowError("PURCHASING_CLOSED", "רכישת משחק אישי עדיין לא פתוחה. אפשר לשחק בהדגמה.");

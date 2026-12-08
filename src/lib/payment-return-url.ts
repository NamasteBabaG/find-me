import { safeLocalPath } from "@/lib/safe-redirect";

/**
 * payment-return-url/v1 (2026-12-08).
 *
 * PayPlus sends the buyer's browser back to refURL_success / refURL_failure with the transaction attached: a national
 * ID, contact details and partial card details. They come in the query (GET) or the body (POST), whichever the
 * payment page is set to in PayPlus's dashboard (docs: Website or App, "4. Callbacks and redirects"). Production QA
 * found them in the address bar of /creating/<game> (FM-PM-8, 2026-12-08).
 *
 * So every PayPlus browser return goes to /api/payments/return/<target>. That route never reads the query or the body.
 * It answers 303 with the clean page that <target> names. A redirect still never marks anything paid. Payment truth
 * stays with the signed callback and the provider's own View (payment-return/v1).
 */
export const PAYMENT_RETURN_PREFIX = "/api/payments/return/";

const TARGET = /^[A-Za-z0-9_-]{1,2048}$/;

/** The local page a return may land on: a page of the app, never an API route (this one included). */
function landing(value: string): string {
  const local = safeLocalPath(value, "");
  return local && !local.startsWith("/api/") ? local : "";
}

/** The return URL to hand the payment page for `destination`, an absolute URL on the app's own origin. */
export function paymentReturnUrl(destination: string): string {
  const url = new URL(destination);
  const local = landing(`${url.pathname}${url.search}`);
  if (!local) throw new Error("A payment return must land on a page of the app");
  return `${url.origin}${PAYMENT_RETURN_PREFIX}${Buffer.from(local, "utf8").toString("base64url")}`;
}

/** The clean page a return target names; the home page for anything else. */
export function paymentReturnDestination(target: string): string {
  if (!TARGET.test(target)) return "/";
  return landing(Buffer.from(target, "base64url").toString("utf8")) || "/";
}

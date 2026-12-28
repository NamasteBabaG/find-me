import { checkoutStepSeen } from "@/domain/checkout-steps";
import { countCheckoutStep, countsCheckoutSteps } from "@/lib/server/checkout-steps";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { callerKey, LIMITS, rateLimit, tooManyRequests } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

/**
 * The checkout screen says it was opened, or opened again after the payment page. It comes from the browser, so a
 * crawler or a prefetch is not counted. The body is one word; which draft it was is neither sent nor asked.
 */
export async function POST(request: Request) {
  const denied = await qaAccessDenied(request);
  if (denied) return denied;
  const limit = rateLimit(callerKey(request, "checkout-seen"), LIMITS.checkoutSeen.limit, LIMITS.checkoutSeen.windowMs);
  if (!limit.ok) return tooManyRequests(limit);
  // Older browsers do not send this header; leaving them out would hide exactly the visitors most likely to get stuck.
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new Response(null, { status: 403 });
  const step = checkoutStepSeen((await request.text()).slice(0, 20));
  if (!step) return new Response(null, { status: 400 });
  if (await countsCheckoutSteps()) countCheckoutStep(step);
  return new Response(null, { status: 204 });
}

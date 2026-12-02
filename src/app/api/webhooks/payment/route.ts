import { getContainer } from "@/services/container";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { handlePaymentWebhook } from "@/services/order.service";
import { LIMITS, callerKey, rateLimit, tooManyRequests } from "@/lib/server/rate-limit";

export const runtime = "nodejs";

/** The payment provider calls this. It is the only path to PAID. */
export async function POST(req: Request) {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  // The provider verifies payment. Rate limits protect the verification path.
  const limited = rateLimit(callerKey(req, "webhook"), LIMITS.webhook.limit, LIMITS.webhook.windowMs);
  if (!limited.ok) return tooManyRequests(limited);
  const rawBody = await req.text();
  const headers: Record<string, string | undefined> = {};
  req.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
  const outcome = await handlePaymentWebhook(getContainer(), rawBody, headers);
  const commit = process.env.APP_COMMIT ?? process.env.VERCEL_GIT_COMMIT_SHA ?? "";
  return new Response(outcome.body, { status: outcome.status, headers: { "Cache-Control": "no-store",
    ...(/^[a-f0-9]{40}$/.test(commit) ? { "X-FindMe-Commit": commit } : {}) } });
}

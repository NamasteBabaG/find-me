import { getContainer } from "@/services/container";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { handlePaymentWebhook } from "@/services/order.service";
import { LIMITS, callerKey, rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { qaSandboxWebhook } from "@/lib/payplus-frame";
import { webhookLogLine } from "@/lib/server/webhook-log";

export const runtime = "nodejs";

const ENDPOINT = "/api/webhooks/payment";

/** The payment provider calls this. It is the only path to PAID. */
export async function POST(req: Request) {
  const denied = qaSandboxWebhook(req) ? null : await qaAccessDenied(req);
  if (denied) {
    console.info("[payment-webhook]", webhookLogLine(ENDPOINT, denied.status, "denied by access gate"));
    return denied;
  }
  // The provider verifies payment. Rate limits protect the verification path.
  const limited = rateLimit(callerKey(req, "webhook"), LIMITS.webhook.limit, LIMITS.webhook.windowMs);
  if (!limited.ok) {
    console.info("[payment-webhook]", webhookLogLine(ENDPOINT, 429, "rate limited"));
    return tooManyRequests(limited);
  }
  const rawBody = await req.text();
  const headers: Record<string, string | undefined> = {};
  req.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
  const outcome = await handlePaymentWebhook(getContainer(), rawBody, headers);
  // Log the fixed outcome and status for each delivery.
  console.info("[payment-webhook]", webhookLogLine(ENDPOINT, outcome.status, outcome.body));
  const commit = process.env.APP_COMMIT ?? process.env.VERCEL_GIT_COMMIT_SHA ?? "";
  return new Response(outcome.body, { status: outcome.status, headers: { "Cache-Control": "no-store",
    ...(/^[a-f0-9]{40}$/.test(commit) ? { "X-FindMe-Commit": commit } : {}) } });
}

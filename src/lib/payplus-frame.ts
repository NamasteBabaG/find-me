import { normaliseEnvValue } from "./env-value";

export const PAYPLUS_HOSTED_ORIGIN = "https://payments.payplus.co.il";
/** PayPlus Staging. Framed only by QA with a sandbox terminal; production never allows it. */
export const PAYPLUS_SANDBOX_ORIGIN = "https://paymentsdev.payplus.co.il";
export const PAYMENT_WEBHOOK_PATH = "/api/webhooks/payment";
export const PAYPLUS_CHECKOUT_PATH = "/checkout/pay";
export const PAYPLUS_RETURN_ROUTE = "/api/payments/return";
export const PAYPLUS_FRAME_RETURN_TARGET = "frame";
export const PAYPLUS_FRAME_RETURN_PATH = `${PAYPLUS_RETURN_ROUTE}/${PAYPLUS_FRAME_RETURN_TARGET}`;
export const PAYPLUS_FRAME_RETURN_SCRIPT = 'history.replaceState(null, "", document.currentScript.getAttribute("data-return"));';

export function payPlusFrameEnabled(): boolean {
  return setting("PAYPLUS_EMBEDDED_CHECKOUT") === "on";
}

function setting(key: string): string {
  return normaliseEnvValue(process.env[key] ?? "");
}

const qaSandbox = () => setting("APP_ENV") === "qa" && setting("PAYPLUS_ENVIRONMENT") === "sandbox";

/** The one origin whose payment form may load inside our page. */
export function payPlusFrameOrigin(): string {
  return qaSandbox() ? PAYPLUS_SANDBOX_ORIGIN : PAYPLUS_HOSTED_ORIGIN;
}

/**
 * PayPlus Staging has no tester cookie, so its signed server notification must pass the QA gate during the embedded
 * checkout trial. Only this exact POST passes, and the handler still verifies the signature before reading an order.
 */
export function qaSandboxWebhook(req: Request): boolean {
  if (req.method !== "POST" || !payPlusFrameEnabled() || !qaSandbox() || setting("PAYMENT_PROVIDER") !== "payplus") return false;
  const url = new URL(req.url);
  return url.pathname === PAYMENT_WEBHOOK_PATH && !url.search;
}

export function isPayPlusFramedReturn(headers: Headers): boolean {
  return payPlusFrameEnabled() && headers.get("sec-fetch-dest") === "iframe";
}

export function isPayPlusHostedUrl(href: string | null): href is string {
  if (!href) return false;
  try {
    const url = new URL(href);
    return url.protocol === "https:" && url.origin === payPlusFrameOrigin() && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Wrap the same stored provider URL in the payment page. Other hosted URLs keep their existing route. */
export function payPlusCheckoutHref(orderId: string, checkoutUrl: string): string {
  return payPlusFrameEnabled() && isPayPlusHostedUrl(checkoutUrl)
    ? `${PAYPLUS_CHECKOUT_PATH}?${new URLSearchParams({ order: orderId })}`
    : checkoutUrl;
}

const outcomes = ["success", "draft-declined", "draft-cancelled", "world-declined", "world-cancelled"] as const;
export type PayPlusFrameOutcome = typeof outcomes[number];

export function isPayPlusFrameOutcome(value: string | null): value is PayPlusFrameOutcome {
  return outcomes.some(outcome => value === outcome);
}

/** The bridge receives only an outcome. The outer checkout already knows the authorized game. */
export function payPlusFrameReturnHref(destination: string): string | null {
  if (destination.startsWith("/creating/")) return `${PAYPLUS_FRAME_RETURN_PATH}?outcome=success`;
  if (!destination.startsWith("/checkout?")) return null;
  const query = new URLSearchParams(destination.slice("/checkout?".length));
  const kind = query.has("game") ? "world" : query.has("draft") ? "draft" : null;
  const state = query.get("declined") === "1" ? "declined" : query.get("cancelled") === "1" ? "cancelled" : null;
  return kind && state ? `${PAYPLUS_FRAME_RETURN_PATH}?outcome=${kind}-${state}` : null;
}

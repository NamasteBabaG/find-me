import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQaSession, qaAccessConfig } from "../qa-access";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { POST as login } from "@/app/qa-access/login/route";
import { GET as gateStatus } from "@/app/api/qa-access/status/route";
import { POST as paymentWebhook } from "@/app/api/webhooks/payment/route";
import { qaAccessDenied, requireQaAccess } from "../server/qa-access";
import { PayPlusProvider } from "@/infra/payment/payplus";
import { paymentReturnUrl } from "@/lib/payment-return-url";
import { PAYPLUS_FRAME_RETURN_PATH } from "@/lib/payplus-frame";
import type { Container } from "@/services/container";

const mocks = vi.hoisted(() => ({ cookie: undefined as string | undefined,
  container: vi.fn<() => Pick<Container, "payment">>(() => { throw new Error("A locked request reached the container"); }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => mocks.cookie ? { value: mocks.cookie } : undefined }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));
vi.mock("@/services/container", () => ({ getContainer: mocks.container }));

const origin = "https://qa.findmeworlds.com";
const password = "synthetic-qa-password-for-tests";
beforeEach(() => {
  vi.stubEnv("APP_ENV", "qa");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("QA_ACCESS_PASSWORD", password);
  vi.stubEnv("SESSION_SECRET", "synthetic-session-key-for-tests");
  vi.stubEnv("CRON_SECRET", "synthetic-cron-key-for-tests");
  vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "off");
  mocks.cookie = undefined;
  mocks.container.mockClear();
});
afterEach(() => vi.unstubAllEnvs());
let ip = 0;
function form(value: string, next = "/create", caller = String(++ip)) {
  return new Request(`${origin}/qa-access/login`, { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": caller }, body: new URLSearchParams({ password: value, next }) });
}

it("requires QA access at both layers for payment notifications", async () => {
  const notification = new NextRequest(origin + "/api/webhooks/payment", { method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" }, body: "event=synthetic" });
  expect((await middleware(notification)).status).toBe(401);
  expect((await paymentWebhook(notification)).status).toBe(401);
  expect((await middleware(new NextRequest(origin + "/api/webhooks/payment"))).status).toBe(401);
  expect(mocks.container).not.toHaveBeenCalled();
});

it("lets the cross-site payment return land while keeping the destination and payment APIs gated", async () => {
  const url = paymentReturnUrl(origin + "/creating/game_1");
  const request = new NextRequest(url, { method: "POST", headers: { origin: "https://provider.example.invalid" } });
  expect((await middleware(request)).status).toBe(200);
  expect((await middleware(new NextRequest(url))).status).toBe(401);
  expect((await middleware(new NextRequest(url + "/extra", { method: "POST" }))).status).toBe(401);
  const destination = await middleware(new NextRequest(origin + "/creating/game_1"));
  expect(new URL(destination.headers.get("location")!).pathname).toBe("/qa-access");
  expect(mocks.container).not.toHaveBeenCalled();
});

it("lets the enabled iframe return through QA without exposing the order or preparation page", async () => {
  const headers = { "sec-fetch-dest": "iframe" };
  const bridge = new NextRequest(`${origin}${PAYPLUS_FRAME_RETURN_PATH}?outcome=success`, { headers });
  expect((await middleware(bridge)).status).toBe(401);
  vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
  const browserReturn = new NextRequest(paymentReturnUrl(origin + "/creating/game_1"), { headers });
  expect((await middleware(browserReturn)).status).toBe(200);
  expect((await middleware(bridge)).status).toBe(200);
  expect((await middleware(new NextRequest(origin + "/api/games/game_1/status", { headers }))).status).toBe(401);
  expect((await middleware(new NextRequest(origin + "/checkout/pay?order=synthetic-order", { headers }))).status).toBe(307);
  expect(mocks.container).not.toHaveBeenCalled();
});

it("lets an anonymous production POST reach PayPlus signature verification without looking up an order", async () => {
  vi.stubEnv("APP_ENV", "production");
  const release = "a".repeat(40);
  vi.stubEnv("APP_COMMIT", release);
  const fetcher = vi.fn();
  const payment = new PayPlusProvider({ apiKey: "synthetic-api-key", secretKey: "synthetic-secret", paymentPageUid: "synthetic-page",
    environment: "live", callbackUrl: "https://findmeworlds.com/api/webhooks/payment", fetch: fetcher });
  mocks.container.mockReturnValueOnce({ payment });
  const request = new NextRequest("https://findmeworlds.com/api/webhooks/payment", { method: "POST",
    headers: { "content-type": "application/json", "user-agent": "PayPlus" }, body: "{}" });
  expect((await middleware(request)).status).toBe(200);
  const res = await paymentWebhook(request);
  expect(res.status).toBe(400);
  expect(res.headers.get("x-findme-commit")).toBe(release);
  expect(await res.text()).toBe("rejected: bad signature");
  expect(fetcher).not.toHaveBeenCalled();
});

describe("PayPlus Staging's server notification in QA", () => {
  const path = "/api/webhooks/payment";
  const notify = (url = origin + path, method = "POST", hash = "forged") => new NextRequest(url, { method,
    headers: { "content-type": "application/json", hash }, ...(method === "POST" ? { body: "{}" } : {}) });
  beforeEach(() => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
    vi.stubEnv("PAYMENT_PROVIDER", "payplus");
    vi.stubEnv("PAYPLUS_ENVIRONMENT", "sandbox");
  });

  it("passes the gate only as far as the signature check, before any order is read", async () => {
    const payment = new PayPlusProvider({ apiKey: "synthetic-api-key", secretKey: "synthetic-secret", paymentPageUid: "synthetic-page",
      environment: "sandbox", callbackUrl: origin + path, fetch: vi.fn() });
    mocks.container.mockReturnValue({ payment });
    expect((await middleware(notify())).status).toBe(200);
    const forged = await paymentWebhook(notify());
    expect([forged.status, await forged.text()]).toEqual([400, "rejected: bad signature"]);
    // A true signature is read as PayPlus's own; an empty body is not an order event.
    const signed = await paymentWebhook(notify(undefined, "POST", createHmac("sha256", "synthetic-secret").update("{}").digest("base64")));
    expect([signed.status, await signed.text()]).toEqual([200, "ignored: ignored transaction_type (none)"]);
    mocks.container.mockReset().mockImplementation(() => { throw new Error("A locked request reached the container"); });
  });

  it.each([["PAYPLUS_EMBEDDED_CHECKOUT", "off"], ["PAYMENT_PROVIDER", "mock"], ["PAYPLUS_ENVIRONMENT", "live"], ["PAYPLUS_ENVIRONMENT", undefined]])(
    "stays shut at both layers with %s=%s", async (key, value) => {
      vi.stubEnv(key, value);
      expect((await middleware(notify())).status).toBe(401);
      expect((await paymentWebhook(notify())).status).toBe(401);
      expect(mocks.container).not.toHaveBeenCalled();
    });

  it("opens nothing else in QA", async () => {
    for (const request of [notify(undefined, "GET"), notify(`${origin}${path}?x=1`), notify(`${origin}${path}/extra`), notify(`${origin}/api/drafts/photo`)])
      expect((await middleware(request)).status).toBe(401);
    for (const page of ["/", "/create", "/checkout/pay?order=synthetic-order", "/creating/game_1"])
      expect((await middleware(new NextRequest(origin + page))).status).toBe(307);
    expect(mocks.container).not.toHaveBeenCalled();
  });
});

describe("the QA login route", () => {
  it("reports stale access without redirecting, then recovers through normal login only", async () => {
    const request = (cookie?: string) => new Request(`${origin}/api/qa-access/status`, { headers: cookie ? { cookie } : {} });
    const denied = await gateStatus(request());
    expect(denied.status).toBe(401);
    expect(await denied.json()).toEqual({ ok: false, code: "QA_ACCESS_REQUIRED" });
    expect(denied.headers.has("location")).toBe(false);
    const signedIn = await login(form(password));
    const cookie = signedIn.headers.get("set-cookie")!.split(";")[0]!;
    const accepted = await gateStatus(request(cookie));
    expect(accepted.status).toBe(204);
    expect(await accepted.text()).toBe("");
    expect(accepted.headers.get("cache-control")).toContain("no-store");
    expect(accepted.headers.has("set-cookie")).toBe(false); // No silent extension.
    expect((await gateStatus(request("__Host-findme_qa=forged"))).status).toBe(401);
    const expired = await createQaSession(qaAccessConfig(), Date.now() - 86_400_000);
    expect((await gateStatus(request(`__Host-findme_qa=${expired}`))).status).toBe(401);
    vi.stubEnv("QA_ACCESS_PASSWORD", "");
    expect((await gateStatus(request(cookie))).status).toBe(503);
    vi.stubEnv("APP_ENV", "production");
    expect((await gateStatus(request(cookie))).status).toBe(404);
    expect(mocks.container).not.toHaveBeenCalled();
  });
  it("sets a signed HttpOnly Secure host cookie, returns locally, and never echoes the password", async () => {
    const res = await login(form(password));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${origin}/create`);
    const cookie = res.headers.get("set-cookie")!;
    for (const attr of ["__Host-findme_qa=", "HttpOnly", "Secure", "SameSite=lax", "Path=/", "Max-Age=86400"]) expect(cookie).toContain(attr);
    expect(cookie).not.toContain("Domain=");
    expect(cookie).not.toContain(password);
    expect(await qaAccessDenied(new Request(`${origin}/api/dev/mock-pay`, { headers: { cookie: cookie.split(";")[0]! } }))).toBeNull();
    expect(mocks.container).not.toHaveBeenCalled();
  });
  it("does not issue a cookie for a wrong password", async () => {
    const res = await login(form("wrong"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("error=invalid");
    expect(res.headers.has("set-cookie")).toBe(false);
    expect(await res.text()).not.toContain(password);
  });
  it("rejects cross-site login and absent Origin", async () => {
    for (const outside of ["https://outside.test", ""]) {
      const req = form(password);
      if (outside) req.headers.set("origin", outside); else req.headers.delete("origin");
      expect((await login(req)).status).toBe(403);
    }
  });
  it("has no external redirect, handles invalid content, and rate-limits attempts", async () => {
    expect((await login(form(password, "//outside.test"))).headers.get("location")).toBe(`${origin}/`);
    const json = form(password);
    json.headers.set("content-type", "application/json");
    expect((await login(json)).status).toBe(415);
    const huge = form(password);
    huge.headers.set("content-length", "9000");
    expect((await login(huge)).status).toBe(413);
    for (let i = 0; i < 10; i++) expect((await login(form("wrong", "/", "limited-fixture"))).status).toBe(303);
    expect((await login(form(password, "/", "limited-fixture"))).status).toBe(429);
  });
  it("fails closed without a valid secret and is absent outside QA", async () => {
    vi.stubEnv("QA_ACCESS_PASSWORD", "");
    expect((await login(form(password))).status).toBe(503);
    vi.stubEnv("APP_ENV", "production");
    expect((await login(form(password))).status).toBe(404);
  });
});

describe("defense in depth without running middleware", () => {
  it("Server Action guard rejects before application work, then accepts a signed cookie", async () => {
    await expect(requireQaAccess()).rejects.toThrow("REDIRECT:/qa-access");
    mocks.cookie = await createQaSession(qaAccessConfig());
    await expect(requireQaAccess()).resolves.toBeUndefined();
  });
  it("creation Server Actions independently refuse even when called directly", async () => {
    const actions = await import("@/app/create/actions");
    const fd = new FormData();
    for (const action of [actions.saveNameAction, actions.choosePackageAction, actions.chooseScenesAction, actions.checkoutAction]) {
      await expect(action(null, fd)).rejects.toThrow("REDIRECT:/qa-access");
    }
    expect(mocks.container).not.toHaveBeenCalled();
  });
  it("all existing API handlers reject before the container, even with forged bypass headers", async () => {
    const handlers = [
      (await import("@/app/api/dev/mock-pay/route")).POST,
      (await import("@/app/api/drafts/photo/route")).POST,
      (await import("@/app/api/drafts/photo/route")).GET,
      (await import("@/app/api/webhooks/payment/route")).POST,
      (await import("@/app/api/jobs/tick/route")).POST,
      (await import("@/app/api/jobs/tick/route")).GET,
      (await import("@/app/api/play/progress/route")).POST,
      (await import("@/app/api/health/route")).GET,
      (await import("@/app/auth/magic-link/route")).GET,
      (await import("@/app/auth/magic-link/route")).POST,
    ];
    for (const handler of handlers) {
      const res = await handler(new Request(`${origin}/api/jobs/tick`, { headers: { "x-middleware-subrequest": "middleware", "x-vercel-protection-bypass": "forged", authorization: "Bearer forged" } }));
      expect(res.status).toBe(401);
    }
    const ctx = { params: Promise.resolve({ gameId: "synthetic", assetId: "synthetic" }) };
    for (const handler of [
      (await import("@/app/api/games/[gameId]/photo/route")).POST,
      (await import("@/app/api/games/[gameId]/resend/route")).POST,
      (await import("@/app/api/games/[gameId]/status/route")).GET,
      (await import("@/app/api/assets/[assetId]/route")).GET,
    ]) expect((await handler(new Request(`${origin}/api/games/synthetic`), ctx)).status).toBe(401);
    expect(mocks.container).not.toHaveBeenCalled();
  });
  it("the cron exception must be explicitly requested and cannot authorize another endpoint", async () => {
    const headers = { authorization: `Bearer ${qaAccessConfig().cronSecret}` };
    const tick = new Request(`${origin}/api/jobs/tick`, { headers });
    expect((await qaAccessDenied(tick))?.status).toBe(401);
    expect(await qaAccessDenied(tick, true)).toBeNull();
    expect((await qaAccessDenied(new Request(`${origin}/api/dev/mock-pay`, { headers }), true))?.status).toBe(401);
  });
});

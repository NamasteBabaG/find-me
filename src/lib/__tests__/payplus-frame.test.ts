import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../../next.config";
import { PAYPLUS_CHECKOUT_PATH, PAYPLUS_FRAME_RETURN_SCRIPT, PAYPLUS_HOSTED_ORIGIN, PAYPLUS_RETURN_ROUTE, PAYPLUS_SANDBOX_ORIGIN, isPayPlusHostedUrl, payPlusCheckoutHref } from "../payplus-frame";

const returnSource = `${PAYPLUS_RETURN_ROUTE}/:target([A-Za-z0-9_-]+)`;

afterEach(() => vi.unstubAllEnvs());

describe("embedded PayPlus boundaries", () => {
  it("keeps the baseline frame restrictions when the setting is absent", async () => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", undefined);
    const headers = await nextConfig.headers!();
    expect(JSON.stringify(headers)).not.toContain(PAYPLUS_HOSTED_ORIGIN);
    expect(headers.find(rule => rule.source === returnSource)?.headers).toEqual([{ key: "Referrer-Policy", value: "no-referrer" }]);
    expect(headers.some(rule => rule.source === returnSource && rule.has)).toBe(false);
  });

  it("allows PayPlus on the payment page and allows only self to frame the empty bridge", async () => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
    const headers = await nextConfig.headers!();
    const byPath = (source: string) => Object.fromEntries(headers.find(rule => rule.source === source)?.headers.map(h => [h.key, h.value]) ?? []);
    expect(headers.filter(rule => JSON.stringify(rule.headers).includes(PAYPLUS_HOSTED_ORIGIN)).map(rule => rule.source))
      .toEqual([PAYPLUS_CHECKOUT_PATH]);
    expect(byPath("/(.*)")["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    const payment = byPath(PAYPLUS_CHECKOUT_PATH);
    expect(payment["Content-Security-Policy"]).toMatch(/frame-src [^;]* https:\/\/payments\.payplus\.co\.il;/);
    expect(payment["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(payment["Permissions-Policy"]).toContain(`payment=("${PAYPLUS_HOSTED_ORIGIN}")`);
    const returnRules = headers.find(rule => rule.source === returnSource && rule.has);
    const scriptHash = createHash("sha256").update(PAYPLUS_FRAME_RETURN_SCRIPT).digest("base64");
    expect(returnRules?.headers).toEqual([{ key: "Content-Security-Policy",
      value: `default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; script-src 'sha256-${scriptHash}'` }]);
    expect(returnRules?.has).toEqual([{ type: "header", key: "sec-fetch-dest", value: "iframe" }]);
  });

  const sandboxUrl = `${PAYPLUS_SANDBOX_ORIGIN}/fixture/session`;
  const liveUrl = `${PAYPLUS_HOSTED_ORIGIN}/fixture/session`;
  it("frames PayPlus Staging, and only it, in QA with a sandbox terminal", async () => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
    vi.stubEnv("APP_ENV", "qa");
    vi.stubEnv("PAYPLUS_ENVIRONMENT", "sandbox");
    const payment = (await nextConfig.headers!()).find(rule => rule.source === PAYPLUS_CHECKOUT_PATH);
    expect(JSON.stringify(payment)).toContain(PAYPLUS_SANDBOX_ORIGIN);
    expect(JSON.stringify(payment)).not.toContain(PAYPLUS_HOSTED_ORIGIN);
    expect(payPlusCheckoutHref("order", sandboxUrl)).toBe(`${PAYPLUS_CHECKOUT_PATH}?order=order`);
    expect(payPlusCheckoutHref("order", liveUrl)).toBe(liveUrl);
  });

  it.each([
    ["production", "live"], ["production", "sandbox"], ["production", undefined], ["qa", "live"], ["qa", undefined],
    ["development", "sandbox"], [undefined, "sandbox"],
  ])("never frames or allows PayPlus Staging with APP_ENV %s and PayPlus %s", async (appEnv, payPlus) => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
    vi.stubEnv("APP_ENV", appEnv);
    vi.stubEnv("PAYPLUS_ENVIRONMENT", payPlus);
    expect(JSON.stringify(await nextConfig.headers!())).not.toContain(PAYPLUS_SANDBOX_ORIGIN);
    expect(isPayPlusHostedUrl(sandboxUrl)).toBe(false);
    expect(payPlusCheckoutHref("order", sandboxUrl)).toBe(sandboxUrl);
    expect(isPayPlusHostedUrl(liveUrl)).toBe(true);
  });

  it.each([
    "http://payments.payplus.co.il/test",
    "blob:https://payments.payplus.co.il/synthetic",
    "https://payments.payplus.co.il.outside.invalid/test",
    "https://payments.payplus.co.il@outside.invalid/test",
    "https://user@payments.payplus.co.il/test",
    "https://payments.payplus.co.il:8443/test",
    "/checkout/mock",
  ])("rejects unsupported frame URL %s", href => {
    expect(isPayPlusHostedUrl(href)).toBe(false);
  });
});

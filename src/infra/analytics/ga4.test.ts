import { runInNewContext } from "node:vm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../../next.config";
import { GET } from "@/app/api/analytics/page-view/[page]/route";
import { middleware } from "@/middleware";
import { allowsPublicAnalytics, GA4_FRAME_HOST, GA4_FRAME_ORIGIN, GA4_FRAME_PATH, GA4_SITE_ORIGIN } from "./ga4";

const visitId = "9473120b-8bfe-41d2-bc4c-6087ca3ebcb7";

function request(page: string, extra: Record<string, string> = {}, search = "") {
  const headers = {
    host: GA4_FRAME_HOST, "x-vercel-ip-country": "IL", "sec-fetch-dest": "iframe", ...extra,
  };
  return GET(new NextRequest(`${GA4_FRAME_ORIGIN}${GA4_FRAME_PATH}/${page}${search}`, { headers }), {
    params: Promise.resolve({ page }),
  });
}

describe("public GA4 document", () => {
  beforeEach(() => {
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("only gives the sandboxed measurement document access to Google", async () => {
    const rules = await nextConfig.headers!();
    const standard = rules.find(rule => rule.source === "/(.*)")!;
    const frame = rules.find(rule => rule.source === `${GA4_FRAME_PATH}/:page`)!;
    expect(JSON.stringify(standard.headers)).not.toMatch(/google-analytics|googletagmanager|analytics\.google/);
    expect(frame.headers).toContainEqual({ key: "Referrer-Policy", value: "no-referrer" });
    const frameCsp = frame.headers.find(header => header.key === "Content-Security-Policy")?.value;
    expect(frameCsp).toContain(`frame-ancestors ${GA4_SITE_ORIGIN}`);
    expect(frameCsp).toContain("sandbox allow-scripts allow-same-origin");
    expect(standard.headers.find(header => header.key === "Content-Security-Policy")?.value)
      .toContain(`frame-src 'self' ${GA4_FRAME_ORIGIN}${GA4_FRAME_PATH}/`);
  });

  it("queues one clean page view after a message from the canonical site", async () => {
    const response = await request("he", { referer: `${GA4_SITE_ORIGIN}/auth/magic-link?token=fixture` });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.has("set-cookie")).toBe(false);
    const html = await response.text();
    expect(html).toContain("https://www.googletagmanager.com/gtag/js?id=G-T5947KGRWJ");
    expect(html).not.toMatch(/magic-link|token|fixture/);

    const parent = {};
    type Message = { origin: string; source: object; data: { visitId: string } };
    let listener: ((e: Message) => void) | undefined;
    const window = {
      parent, dataLayer: [] as IArguments[],
      addEventListener: (_name: string, fn: (e: Message) => void) => { listener = fn; },
      removeEventListener: () => { listener = undefined; },
    };
    const appendChild = vi.fn();
    const document = { createElement: () => ({}), head: { appendChild } };
    const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(bootstrap).toBeDefined();
    runInNewContext(bootstrap!, { window, document });
    listener!({ origin: GA4_FRAME_ORIGIN, source: parent, data: { visitId } });
    listener!({ origin: GA4_SITE_ORIGIN, source: {}, data: { visitId } });
    listener!({ origin: GA4_SITE_ORIGIN, source: parent, data: { visitId: "fixture-unsafe-id" } });
    expect(appendChild).not.toHaveBeenCalled();
    listener!({ origin: GA4_SITE_ORIGIN, source: parent, data: { visitId } });
    expect(appendChild).toHaveBeenCalledExactlyOnceWith({
      async: true, src: "https://www.googletagmanager.com/gtag/js?id=G-T5947KGRWJ",
    });
    expect(listener).toBeUndefined();
    const commands = window.dataLayer.map(args => Array.from(args));
    expect(commands.find(([command]) => command === "config")).toEqual(["config", "G-T5947KGRWJ", {
      client_id: visitId, cookie_domain: "none", cookie_expires: 0, send_page_view: false,
      page_location: `${GA4_SITE_ORIGIN}/he`, page_referrer: "",
      allow_google_signals: false, allow_ad_personalization_signals: false,
    }]);
    expect(commands.filter(([command]) => command === "event")).toEqual([["event", "page_view", {
      send_to: "G-T5947KGRWJ", page_location: `${GA4_SITE_ORIGIN}/he`, page_referrer: "",
    }]]);
  });

  it.each(["play", "checkout", "auth", "family", "passport", "admin", "library"])("rejects a measurement request for %s", async page => {
    expect((await request(page)).status).toBe(204);
  });

  it.each([
    { "x-vercel-ip-country": "DE" }, { "x-vercel-ip-country": "" }, { "sec-fetch-dest": "document" },
    { host: "qa.findmeworlds.com" }, { host: "findmeworlds.com" },
  ] as Record<string, string>[])("skips measurement under %j", async extra => {
    const response = await request("he", extra);
    expect(response.status).toBe(204);
    expect(response.headers.has("set-cookie")).toBe(false);
  });

  it("honors browser privacy signals and the opt-out on the public site", () => {
    const headers = new Headers({ host: "findmeworlds.com", "x-vercel-ip-country": "IL" });
    expect(allowsPublicAnalytics(headers, false)).toBe(true);
    expect(allowsPublicAnalytics(headers, true)).toBe(false);
    for (const name of ["dnt", "sec-gpc"]) {
      const optedOut = new Headers(headers);
      optedOut.set(name, "1");
      expect(allowsPublicAnalytics(optedOut, false)).toBe(false);
    }
  });

  it("skips query-bearing requests and Vercel previews", async () => {
    expect((await request("support", {}, "?order=fixture")).status).toBe(204);
    vi.stubEnv("VERCEL_ENV", "preview");
    expect((await request("he")).status).toBe(204);
  });

  it.each(["/", "/family", "/api/health", "/checkout", "/play/fixture"])("keeps %s off the analytics host", async path => {
    const response = await middleware(new NextRequest(`${GA4_FRAME_ORIGIN}${path}`, { headers: { host: GA4_FRAME_HOST } }));
    expect(response.status).toBe(404);
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
  });
});

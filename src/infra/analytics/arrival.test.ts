import { NextRequest, type NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { middleware } from "@/middleware";
import { ARRIVAL_COOKIE, arrivalForOrder } from "./arrival";
import { GA4_OPT_OUT_COOKIE } from "./ga4";

const outside = { host: "findmeworlds.com", "x-vercel-ip-country": "IL", "sec-fetch-dest": "document", "sec-fetch-site": "cross-site" };
async function visit(path: string, extra: Record<string, string> = {}, cookie = "") {
  const response = await middleware(new NextRequest(`https://findmeworlds.com${path}`, { headers: { ...outside, ...extra, ...(cookie ? { cookie } : {}) } })) as NextResponse;
  return response.cookies.get(ARRIVAL_COOKIE);
}

describe("remembering how a visit began", () => {
  beforeEach(() => { vi.stubEnv("APP_ENV", "production"); vi.stubEnv("VERCEL_ENV", "production"); });
  afterEach(() => vi.unstubAllEnvs());

  it.each(["/", "/he", "/en", "/create", "/privacy"])("records a tagged visit to %s", async path => {
    const cookie = await visit(`${path}?utm_source=facebook&utm_campaign=winter`);
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", maxAge: 30 * 24 * 60 * 60 });
    expect(JSON.parse(cookie!.value)).toMatchObject({ kind: "campaign", platform: "facebook", campaign: "winter" });
  });

  it("brings the same value from the browser's cookie to the order", async () => {
    const cookie = await visit("/he?utm_source=facebook&utm_campaign=חורף");
    const next = new NextRequest("https://findmeworlds.com/checkout", { headers: { ...outside, cookie: `${ARRIVAL_COOKIE}=${encodeURIComponent(cookie!.value)}` } });
    expect(arrivalForOrder(next.headers, next.cookies)).toMatchObject({ campaign: "חורף" });
    const optedOut = new NextRequest("https://findmeworlds.com/checkout", { headers: { ...outside, cookie: `${next.headers.get("cookie")}; ${GA4_OPT_OUT_COOKIE}=1` } });
    expect(arrivalForOrder(optedOut.headers, optedOut.cookies)).toBeNull();
  });

  it("keeps an earlier link through a later direct visit", async () => {
    const link = await visit("/", { referer: "https://blog.example/" });
    expect(await visit("/", { "sec-fetch-site": "none" }, `${ARRIVAL_COOKIE}=${encodeURIComponent(link!.value)}`)).toBeUndefined();
  });

  it.each([
    ["a step within the site", "/", { "sec-fetch-site": "same-origin" }],
    ["a step within the site in an older browser", "/", { "sec-fetch-site": "", referer: "https://findmeworlds.com/he" }],
    ["a prefetch", "/", { "sec-purpose": "prefetch" }],
    ["a data request", "/", { "sec-fetch-dest": "empty" }],
    ["a visit from abroad", "/", { "x-vercel-ip-country": "DE" }],
    ["a do-not-track browser", "/", { dnt: "1" }],
    ["a privacy-control browser", "/", { "sec-gpc": "1" }],
    ["another host", "/", { host: "qa.findmeworlds.com" }],
    ["a sign-in link", "/auth/magic-link", {}],
    ["a payment return", "/creating/game", { referer: "https://payments.example/" }],
    ["a game", "/play/token", {}],
  ] as [string, string, Record<string, string>][])("does not record %s", async (_name, path, extra) => {
    expect(await visit(`${path}?utm_campaign=a`, extra)).toBeUndefined();
  });

  it("does not record after opting out", async () => {
    expect(await visit("/?utm_campaign=a", {}, `${GA4_OPT_OUT_COOKIE}=1`)).toBeUndefined();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { LOCALE_HEADER, localeOfHomePath } from "@/i18n/config";
import { WORLD_PRICES } from "@/domain/package";
import { breadcrumbStructuredData, homeStructuredData, jsonLdText } from "../home/structured-data";

const mocks = vi.hoisted(() => ({ env: { APP_ENV: "production", APP_URL: "https://findmeworlds.com/" } as Record<string, string> }));
vi.mock("@/lib/env", async (original) => ({ ...(await original<typeof import("@/lib/env")>()), env: () => mocks.env }));

import robots from "../robots";
import sitemap from "../sitemap";
import { middleware } from "@/middleware";

beforeEach(() => { mocks.env = { APP_ENV: "production", APP_URL: "https://findmeworlds.com/" }; });

describe("fixed-language home addresses", () => {
  it("names a locale only for /he and /en", () => {
    expect(localeOfHomePath("/he")).toBe("he");
    expect(localeOfHomePath("/en/")).toBe("en");
    for (const path of ["/", "/hebrew", "/he/create", "/fr", "/create"]) expect(localeOfHomePath(path)).toBeNull();
  });

  it("rewrites /he to the home page in Hebrew and remembers the choice", async () => {
    const response = await middleware(new NextRequest("https://findmeworlds.com/he"));
    expect(new URL(response.headers.get("x-middleware-rewrite")!).pathname).toBe("/");
    expect(response.headers.get(`x-middleware-request-${LOCALE_HEADER}`)).toBe("he");
    expect(response.headers.get("set-cookie")).toMatch(/findme_locale=he/);
  });

  it("drops a locale header a visitor sends on any other page", async () => {
    const response = await middleware(new NextRequest("https://findmeworlds.com/", { headers: { [LOCALE_HEADER]: "he" } }));
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    expect(response.headers.get(`x-middleware-request-${LOCALE_HEADER}`)).toBeNull();
    expect(response.headers.get("x-middleware-override-headers") ?? "").not.toContain(LOCALE_HEADER);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});

describe("robots and sitemap", () => {
  it("list the two home addresses with their alternates and keep personal pages out", () => {
    const entries = sitemap();
    expect(entries.map(e => e.url)).toEqual(expect.arrayContaining(["https://findmeworlds.com/he", "https://findmeworlds.com/en", "https://findmeworlds.com/privacy"]));
    expect(entries[0]!.alternates?.languages).toEqual({ he: "https://findmeworlds.com/he", en: "https://findmeworlds.com/en", "x-default": "https://findmeworlds.com/" });
    const rules = robots();
    expect(rules.sitemap).toBe("https://findmeworlds.com/sitemap.xml");
    const disallow = ([] as string[]).concat((rules.rules as { disallow: string[] }).disallow);
    for (const path of ["/family", "/play/", "/checkout", "/api/", "/admin"]) expect(disallow).toContain(path);
  });

  it("index nothing on QA", () => {
    mocks.env = { APP_ENV: "qa", APP_URL: "https://qa.findmeworlds.com" };
    expect(sitemap()).toEqual([]);
    expect(robots().rules).toEqual({ userAgent: "*", disallow: "/" });
  });
});

describe("structured data", () => {
  const base = {
    siteUrl: "https://findmeworlds.com", pageUrl: "https://findmeworlds.com/he", inLanguage: "he" as const,
    brand: "איפה אני?", alternateBrand: "Find Me Worlds", description: "d", imageUrl: "https://findmeworlds.com/og/find-me.jpg",
    logoUrl: "https://findmeworlds.com/og/logo.png", faq: [["Q?", "A."]],
  };

  it("announces the page's own price, in the visitor's currency, only when purchasing is open", () => {
    const [, , il] = homeStructuredData({ ...base, prices: WORLD_PRICES, currency: "ILS" }) as Array<Record<string, unknown>>;
    expect(il!.offers).toEqual(expect.objectContaining({ price: "39.90", priceCurrency: "ILS" }));
    const [, , abroad] = homeStructuredData({ ...base, prices: WORLD_PRICES, currency: "USD" }) as Array<Record<string, unknown>>;
    expect(abroad!.offers).toEqual(expect.objectContaining({ price: "14.90", priceCurrency: "USD" }));
    const [, , closed] = homeStructuredData({ ...base, prices: null, currency: "ILS" }) as Array<Record<string, unknown>>;
    expect(closed).not.toHaveProperty("offers");
  });

  it("turns the FAQ into questions and answers, and breadcrumbs into an ordered list", () => {
    const [, , , faq] = homeStructuredData({ ...base, prices: null, currency: "USD" }) as Array<Record<string, unknown>>;
    expect(faq!.mainEntity).toEqual([{ "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A." } }]);
    const crumbs = breadcrumbStructuredData([{ name: "Home", url: "https://x/he" }, { name: "Privacy", url: "https://x/privacy" }]) as { itemListElement: Array<{ position: number }> };
    expect(crumbs.itemListElement.map(i => i.position)).toEqual([1, 2]);
  });

  it("cannot close its script element", () => {
    expect(jsonLdText({ text: "</script><script>alert(1)</script>" })).not.toContain("</script>");
  });
});

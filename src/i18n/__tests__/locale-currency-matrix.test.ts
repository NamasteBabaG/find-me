import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { LOCALE_COOKIE, LOCALE_HEADER, type Locale } from "../config";

/**
 * Guy's rule (2026-12-13): the currency follows the visitor's country only (Israel ₪, everywhere else $), whatever the
 * address, language or cookie. The language defaults by country (Israel Hebrew, abroad English); an explicit choice
 * (the cookie, or a fixed-language address /he, /en) wins and is kept. No visitor is ever redirected by country.
 *
 * Each case goes through the real middleware first, then reads the language and currency the page would read.
 */
const request = vi.hoisted(() => ({ headers: new Headers(), cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  headers: async () => request.headers,
  cookies: async () => ({ get: (name: string) => (request.cookies.has(name) ? { value: request.cookies.get(name) } : undefined) }),
}));

import { middleware } from "@/middleware";
import { getCurrency, getLocale } from "../server";

const COUNTRIES = ["IL", "US"] as const;
const COOKIES = [null, "he", "en"] as const;
const PATHS = ["/", "/he", "/en"] as const;

async function visit(path: string, country: string, cookie: Locale | null) {
  const init: Record<string, string> = { "x-vercel-ip-country": country };
  if (cookie) init.cookie = `${LOCALE_COOKIE}=${cookie}`;
  const response = await middleware(new NextRequest(`https://findmeworlds.com${path}`, { headers: init }));
  // What the page receives: the visitor's headers, with the middleware's override of the locale header if it made one.
  request.headers = new Headers({ "x-vercel-ip-country": country });
  const routed = response.headers.get(`x-middleware-request-${LOCALE_HEADER}`);
  if (routed) request.headers.set(LOCALE_HEADER, routed);
  request.cookies = new Map(cookie ? [[LOCALE_COOKIE, cookie]] : []);
  return { response, locale: await getLocale(), currency: await getCurrency() };
}

describe("language and currency for every country, cookie and address", () => {
  for (const country of COUNTRIES) for (const cookie of COOKIES) for (const path of PATHS) {
    const fixed = path === "/" ? null : (path.slice(1) as Locale);
    const language = fixed ?? cookie ?? (country === "IL" ? "he" : "en");
    const currency = country === "IL" ? "ILS" : "USD";
    it(`${country}, cookie ${cookie ?? "none"}, ${path} → ${language}, ${currency}`, async () => {
      const seen = await visit(path, country, cookie);
      expect(seen.locale).toBe(language);
      expect(seen.currency).toBe(currency);
      // Never a redirect: Google, crawling from the US, reaches /he and / as they are.
      expect(seen.response.status).toBeLessThan(300);
      expect(seen.response.headers.get("location")).toBeNull();
      // A fixed address is an explicit choice and is remembered; plain / never writes a choice for the visitor.
      const written = seen.response.headers.get("set-cookie");
      if (fixed && fixed !== cookie) expect(written).toMatch(new RegExp(`${LOCALE_COOKIE}=${fixed}`));
      else expect(written).toBeNull();
    });
  }
});

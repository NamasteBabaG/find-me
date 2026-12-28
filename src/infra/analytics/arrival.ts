import type { NextRequest, NextResponse } from "next/server";
import { ACQUISITION_MAX_AGE_SECONDS, describeArrival, parseAcquisition, replacesArrival, type Acquisition } from "../../domain/acquisition";
import { allowsPublicAnalytics, GA4_OPT_OUT_COOKIE, isPublicAnalyticsPage } from "./ga4";

export const ARRIVAL_COOKIE = "findme_arrival";

/** Entry pages an ad or a link leads to. Sign-in, payment returns, games and invitations never count as an arrival. */
function isEntryPage(path: string): boolean {
  return path === "/" || path === "/create" || isPublicAnalyticsPage(path.slice(1));
}

/** Only a page opened from outside the site: no prefetch, no data request and no step within the site. */
function comesFromOutside(req: NextRequest): boolean {
  const h = req.headers, dest = h.get("sec-fetch-dest"), site = h.get("sec-fetch-site");
  if (req.method !== "GET" || (dest ? dest !== "document" : !h.get("accept")?.includes("text/html"))) return false;
  if (/prefetch|prerender/.test(h.get("sec-purpose") ?? h.get("purpose") ?? "")) return false;
  if (site === "same-origin" || site === "same-site") return false;
  const referrer = h.get("referer");
  return !referrer || !URL.canParse(referrer) || new URL(referrer).host !== h.get("host");
}

/** Remembers how the visit began, under the same limits and the same opt-out as visit measurement. */
export function rememberArrival(req: NextRequest, response: NextResponse): NextResponse {
  if (!isEntryPage(req.nextUrl.pathname) || !comesFromOutside(req)
    || !allowsPublicAnalytics(req.headers, req.cookies.has(GA4_OPT_OUT_COOKIE))) return response;
  const arrival = describeArrival({
    params: req.nextUrl.searchParams, referrer: req.headers.get("referer"),
    linked: req.headers.get("sec-fetch-site") === "cross-site", now: new Date(),
  });
  if (replacesArrival(arrival, parseAcquisition(req.cookies.get(ARRIVAL_COOKIE)?.value))) {
    response.cookies.set(ARRIVAL_COOKIE, JSON.stringify(arrival), { path: "/", httpOnly: true, secure: true, sameSite: "lax", maxAge: ACQUISITION_MAX_AGE_SECONDS });
  }
  return response;
}

type CookieReader = { has(name: string): boolean; get(name: string): { value: string } | undefined };

/** What to keep with an order. Null means not recorded, which is different from a direct visit. */
export function arrivalForOrder(headers: Pick<Headers, "get">, jar: CookieReader): Acquisition | null {
  return allowsPublicAnalytics(headers, jar.has(GA4_OPT_OUT_COOKIE)) ? parseAcquisition(jar.get(ARRIVAL_COOKIE)?.value) : null;
}

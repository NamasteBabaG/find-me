import { NextResponse, type NextRequest } from "next/server";
import { isPaymentReturnPath } from "@/lib/payment-return-url";
import { isPayPlusFramedReturn, qaSandboxWebhook } from "@/lib/payplus-frame";
import { qaAccessConfig, qaAccessConfigured, qaCronAllowed, qaDeniedResponse, qaTokenFromRequest, safeQaNext, validQaSession } from "@/lib/qa-access";
import { LOCALE_COOKIE, LOCALE_HEADER, localeOfHomePath } from "@/i18n/config";
import { GA4_FRAME_HOST, GA4_FRAME_PATH, isPublicAnalyticsPage } from "@/infra/analytics/ga4";
import { rememberArrival } from "@/infra/analytics/arrival";

/**
 * Passes the request on. /he and /en are the home page in one fixed language: rewritten to / with the locale in a
 * request header (only the middleware may set it; a header sent by the visitor is dropped), and remembered in the
 * language cookie so the pages after it stay in that language.
 */
function forward(req: NextRequest): NextResponse {
  const locale = localeOfHomePath(req.nextUrl.pathname);
  // Every other request passes untouched, unless it arrives carrying the header itself.
  if (!locale && !req.headers.has(LOCALE_HEADER)) return NextResponse.next();
  const headers = new Headers(req.headers);
  headers.delete(LOCALE_HEADER);
  if (!locale) return NextResponse.next({ request: { headers } });
  headers.set(LOCALE_HEADER, locale);
  const url = req.nextUrl.clone();
  url.pathname = "/";
  const response = NextResponse.rewrite(url, { request: { headers } });
  if (req.cookies.get(LOCALE_COOKIE)?.value !== locale) {
    response.cookies.set(LOCALE_COOKIE, locale, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 365 });
  }
  return response;
}

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (req.headers.get("host") === GA4_FRAME_HOST
    && (req.method !== "GET" || !path.startsWith(`${GA4_FRAME_PATH}/`)
      || !isPublicAnalyticsPage(path.slice(GA4_FRAME_PATH.length + 1)))) {
    return new NextResponse(null, { status: 404, headers: { "X-Robots-Tag": "noindex", "Cache-Control": "no-store" } });
  }
  const c = qaAccessConfig();
  if (!c.enabled) return rememberArrival(req, forward(req));
  const read = req.method === "GET" || req.method === "HEAD";
  // This endpoint authenticates its own exact per-choice bearer token.
  const ownerChoice = path === "/api/ops/art-choice" && (req.method === "GET" || req.method === "POST") && qaAccessConfigured(c);
  const publicGate = (read && (path === "/qa-access" || path.startsWith("/_next/static/") || mailPicture(path))) ||
    (req.method === "POST" && path === "/qa-access/login") || ownerChoice;
  // SameSite=Lax can omit the QA cookie on a cross-site POST or its framed return.
  // Only the data-stripping redirect and its empty bridge qualify here. The
  // checkout and preparation pages still check QA access.
  if ((req.method === "POST" || read && isPayPlusFramedReturn(req.headers)) && isPaymentReturnPath(path)) {
    return NextResponse.next();
  }
  if (qaSandboxWebhook(req)) return NextResponse.next();
  if (publicGate || await qaCronAllowed(req, c) || await validQaSession(qaTokenFromRequest(req, c), c)) {
    const response = forward(req);
    response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    if (read && mailPicture(path)) response.headers.set("Cache-Control", "public, max-age=86400");
    // Public board pixels can reuse their body through Next's static ETag,
    // but every visit still revalidates through this access gate. Never give
    // them a fresh browser lifetime or permit a shared CDN cache.
    else if (read && staticBoardImage(path)) response.headers.set("Cache-Control", "private, max-age=0, must-revalidate");
    // Prevent a CDN-cached authenticated document from outliving entry access.
    else if (!path.startsWith("/_next/static/") && !ownsCacheHeader(path)) response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  if (!read || path.startsWith("/api/") || !qaAccessConfigured(c)) return qaDeniedResponse(c);
  const url = req.nextUrl.clone();
  url.pathname = "/qa-access";
  url.search = "";
  url.searchParams.set("next", safeQaNext(`${path}${req.nextUrl.search}`));
  const response = NextResponse.redirect(url);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  return response;
}

/**
 * Picture routes that set their own Cache-Control on every response: `private` (never a shared cache), kept by this
 * browser only while it is safe (a signed game picture, or the owner's passport picture for ten minutes), `no-store`
 * otherwise. A header set here wins over the route's, so forcing no-store made every passport page download all its
 * pictures again on each visit (Guy, 2026-10-01: passport pictures took very long to appear).
 */
function ownsCacheHeader(path: string) {
  return path === "/api/passport/media" || /^\/api\/assets\/[^/]+$/.test(path);
}

/**
 * The ready mail's child-free board pictures (`src/services/email/ready-hero.ts`). A mail client
 * fetches them with no QA session, so this exact shape passes the gate: one flat file name, JPEG,
 * read only. Nothing else under /email, no other extension, no API, upload or generated picture.
 */
function mailPicture(path: string): boolean {
  return /^\/email\/[a-z0-9-]+\.jpg$/.test(path);
}

/** Child-free authored board artwork only; no uploads, API pixels or HTML. */
function staticBoardImage(path: string): boolean {
  return /^\/(?:scenes|worlds)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:png|webp|jpe?g|avif)$/.test(path);
}

export const config = { matcher: ["/:path*"] };

import { LEGAL_PATHS } from "../../domain/legal";

const MEASUREMENT_ID = "G-T5947KGRWJ";
const SITE_HOST = "findmeworlds.com";
export const GA4_FRAME_HOST = "analytics.findmeworlds.com";
export const GA4_SITE_ORIGIN = `https://${SITE_HOST}`;
export const GA4_FRAME_ORIGIN = `https://${GA4_FRAME_HOST}`;
const PUBLIC_PAGES = ["home", "he", "en", "support", ...LEGAL_PATHS] as const;
export type PublicAnalyticsPage = typeof PUBLIC_PAGES[number];

export const GA4_FRAME_PATH = "/api/analytics/page-view";
export const GA4_VISIT_KEY = "findme_ga_visit";
export const GA4_OPT_OUT_COOKIE = "findme_analytics_off";

// The site's other documents retain their existing CSP. Only this frame can
// run the Google tag. A same-site, cross-origin host keeps the tag working
// with browser storage restrictions while isolating the parent document.
export const GA4_FRAME_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  `frame-ancestors ${GA4_SITE_ORIGIN}`,
  "sandbox allow-scripts allow-same-origin",
  "script-src 'unsafe-inline' https://www.googletagmanager.com",
  "connect-src https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com",
  "img-src https://*.google-analytics.com https://*.googletagmanager.com",
].join("; ");

export function isPublicAnalyticsPage(page: string): page is PublicAnalyticsPage {
  return PUBLIC_PAGES.some(publicPage => publicPage === page);
}

function servesAnalyticsFrom(headers: Pick<Headers, "get">, host: string): boolean {
  return process.env.APP_ENV === "production"
    && process.env.VERCEL_ENV === "production"
    && headers.get("host") === host
    && headers.get("x-vercel-ip-country") === "IL";
}

export function supportsPublicAnalytics(headers: Pick<Headers, "get">): boolean {
  return servesAnalyticsFrom(headers, SITE_HOST);
}

export function supportsAnalyticsFrame(headers: Pick<Headers, "get">): boolean {
  return servesAnalyticsFrom(headers, GA4_FRAME_HOST) && headers.get("sec-fetch-dest") === "iframe";
}

export function allowsPublicAnalytics(headers: Pick<Headers, "get">, optedOut: boolean): boolean {
  return supportsPublicAnalytics(headers) && !optedOut
    && headers.get("sec-gpc") !== "1" && headers.get("dnt") !== "1";
}

export function ga4Document(page: PublicAnalyticsPage): string {
  const config = JSON.stringify({
    id: MEASUREMENT_ID,
    location: `${GA4_SITE_ORIGIN}/${page === "home" ? "" : page}`,
    parentOrigin: GA4_SITE_ORIGIN,
  });

  return `<!doctype html><html><head><meta charset="utf-8">
<script>
const view = ${config};
window.addEventListener("message", function start(event) {
  const visitId = event.data?.visitId;
  if (event.origin !== view.parentOrigin || event.source !== window.parent
    || typeof visitId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(visitId)) return;
  window.removeEventListener("message", start);
  window.dataLayer = [];
  function gtag() { window.dataLayer.push(arguments); }
  gtag("consent", "default", {
    analytics_storage: "granted",
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied"
  });
  gtag("js", new Date());
  gtag("config", view.id, {
    client_id: visitId,
    cookie_domain: "none",
    cookie_expires: 0,
    send_page_view: false,
    page_location: view.location,
    page_referrer: "",
    allow_google_signals: false,
    allow_ad_personalization_signals: false
  });
  gtag("event", "page_view", { send_to: view.id, page_location: view.location, page_referrer: "" });
  const tag = document.createElement("script");
  tag.async = true;
  tag.src = "https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}";
  document.head.appendChild(tag);
});
</script>
</head><body></body></html>`;
}

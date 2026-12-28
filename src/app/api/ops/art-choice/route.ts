import { after } from "next/server";
import { getDict, tf, type Locale } from "@/i18n";
import { env } from "@/lib/env";
import { hmacSign, safeEqual } from "@/lib/ids";
import { getContainer } from "@/services/container";
import { escapeHtml } from "@/services/email/html";
import { decideOwnerArtChoice, readOwnerArtChoice } from "@/services/generation/owner-art-choice";
import { decideOwnerSheetChoice, parseOwnerSheetToken, readOwnerSheetChoice } from "@/services/generation/owner-sheet-choice";
import { parseOwnerArtToken } from "@/services/generation/owner-art-choice-record";
import { dispatchGenerationWorkers } from "@/services/generation/worker-dispatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ChoiceView = NonNullable<Awaited<ReturnType<typeof readOwnerArtChoice | typeof readOwnerSheetChoice>>>;
const ROUTE = "/api/ops/art-choice";
const MAX_FORM_BYTES = 8_192;
const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

function trustedOrigin(request: Request, appUrl: string) {
  const url = new URL(appUrl);
  const local = process.env.NODE_ENV !== "production" && url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.protocol !== "https:" && !local) return null;
  return new URL(request.url).origin === url.origin ? url.origin : null;
}

function tokenFrom(params: URLSearchParams) {
  const tokens = params.getAll("token"), token = tokens[0];
  if (tokens.length !== 1 || !token || token.length > 2_048) return null;
  return parseOwnerArtToken(token) || parseOwnerSheetToken(token) ? token : null;
}

function confirmValue(secret: string, origin: string, token: string) {
  return hmacSign(JSON.stringify(["owner-art-choice-form/v1", origin, token]), secret);
}

async function readForm(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded" || !request.body) return null;
  const reader = request.body.getReader(), decoder = new TextDecoder();
  let size = 0, text = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return new URLSearchParams(text + decoder.decode());
      size += part.value.length;
      if (size > MAX_FORM_BYTES) { await reader.cancel(); return null; }
      text += decoder.decode(part.value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

function page(locale: Locale, title: string, body = "", status = 200) {
  return new Response(`<!doctype html>
<html lang="${locale}" dir="${locale === "he" ? "rtl" : "ltr"}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>
:root { --paper: #fdf9f2; --white: #fff; --ink: #17162b; --line: #e7e3da; --sun: #ffc53d;
  --band-sea: #0b4a74; --berry: #a5264e; --space-2: 16px; --space-3: 24px; --radius-2: 16px; --control-h: 56px; }
body { margin: 0; padding: var(--space-2); background: var(--paper); color: var(--ink); font: 1rem/1.5 system-ui, sans-serif; }
main { max-width: 32rem; margin: var(--space-3) auto; padding: var(--space-3); background: var(--white);
  border: 1px solid var(--line); border-radius: var(--radius-2); }
h1 { font-size: 1.5rem; line-height: 1.25; margin: 0; }
p, form { margin: var(--space-2) 0 0; }
button { width: 100%; min-height: var(--control-h); padding-inline: var(--space-2); border: 0;
  border-radius: var(--radius-2); background: var(--sun); color: var(--ink); font: inherit; font-weight: 700; cursor: pointer; }
button:focus-visible { outline: 3px solid var(--band-sea); outline-offset: 4px; }
button.stop { background: var(--white); color: var(--berry); border: 2px solid var(--berry); }
</style></head>
<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`, { status, headers: HEADERS });
}

function unavailable(locale: Locale, status = 404) {
  const copy = getDict(locale).ownerArtChoicePage;
  return page(locale, copy.unavailableTitle, status === 404 ? `<p>${escapeHtml(copy.expiredBody)}</p>` : "", status);
}

const requestLocale = (request: Request): Locale =>
  /^en(?:[-,;]|$)/i.test(request.headers.get("accept-language")?.trim() ?? "") ? "en" : "he";

function renderChoice(view: ChoiceView, token: string, confirmation: string) {
  const copy = getDict(view.locale).ownerArtChoicePage;
  if (view.state === "approved") return page(view.locale, view.resumed ? copy.approvedTitle : copy.alreadyApprovedTitle,
    `<p>${escapeHtml(copy.approvedBody)}</p>`);
  if (view.state === "stopped") return page(view.locale, copy.stoppedTitle);
  if (view.state === "expired") return page(view.locale, copy.expiredTitle, `<p>${escapeHtml(copy.expiredBody)}</p>`, 410);
  if (view.state === "retrying") return page(view.locale, copy.retryingTitle, `<p>${escapeHtml(copy.retryingBody)}</p>`);
  if (view.state === "no-room") return page(view.locale, copy.noRoomTitle, `<p>${escapeHtml(copy.noRoomBody)}</p>`);
  if (view.state === "superseded") return page(view.locale, copy.supersededTitle, `<p>${escapeHtml(copy.supersededBody)}</p>`);
  if (view.state !== "pending") return unavailable(view.locale);
  const stop = view.action === "stop";
  const retry = view.action === "retry";
  const title = view.action === "stop" ? copy.stopTitle : view.action === "retry" ? "sheet" in view ? copy.retrySheetTitle : copy.retryTitle : tf(copy.approveTitle, { number: view.action });
  // Rounded up: the screen never promises less than the try may cost.
  const cost = (Math.ceil((view.costMicroUsd ?? 0) / 10_000) / 100).toFixed(2);
  return page(view.locale, title, `${retry ? `<p>${escapeHtml(tf(copy.retryBody, { cost }))}</p>` : ""}<form method="post" action="${ROUTE}">
<input type="hidden" name="token" value="${escapeHtml(token)}">
<input type="hidden" name="confirmation" value="${escapeHtml(confirmation)}">
<button type="submit"${stop ? ' class="stop"' : ""}>${escapeHtml(stop ? copy.stopButton : retry ? copy.retryButton : copy.approveButton)}</button></form>`);
}

export async function GET(request: Request) {
  const locale = requestLocale(request);
  const token = tokenFrom(new URL(request.url).searchParams);
  if (!token) return unavailable(locale);
  try {
    const c = getContainer(), origin = trustedOrigin(request, c.appUrl);
    if (!origin) return unavailable(locale);
    const view = await (parseOwnerSheetToken(token) ? readOwnerSheetChoice : readOwnerArtChoice)(c, token);
    return view ? renderChoice(view, token, confirmValue(c.secret, origin, token)) : unavailable(locale);
  } catch { return unavailable(locale, 503); }
}

export async function POST(request: Request) {
  const locale = requestLocale(request);
  try {
    const c = getContainer(), origin = trustedOrigin(request, c.appUrl);
    const source = request.headers.get("origin"), fetchSite = request.headers.get("sec-fetch-site");
    // With no-referrer a native same-origin form may send Origin: null.
    // The signed confirmation challenges that form without allowing a cross-site submit.
    if (!origin || (source && source !== "null" && source !== origin) || (fetchSite && fetchSite !== "same-origin")) return unavailable(locale);
    const form = await readForm(request).catch(() => null), token = form && tokenFrom(form);
    const values = form?.getAll("confirmation"), confirmation = values?.[0];
    if (!token || values?.length !== 1 || !confirmation || !safeEqual(confirmValue(c.secret, origin, token), confirmation)) return unavailable(locale);
    const view = await (parseOwnerSheetToken(token) ? decideOwnerSheetChoice : decideOwnerArtChoice)(c, token);
    if (!view) return unavailable(locale);
    if (view.resumed && env().APP_ENV === "production") {
      try {
        after(async () => {
          try { await dispatchGenerationWorkers(c, request, [view.gameId]); }
          catch { console.warn("[owner-art-choice] immediate worker nudge unavailable"); }
        });
      } catch { console.warn("[owner-art-choice] immediate worker nudge could not be scheduled"); }
    }
    return renderChoice(view, token, confirmation);
  } catch { return unavailable(locale, 503); }
}

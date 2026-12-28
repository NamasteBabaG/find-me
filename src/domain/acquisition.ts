import { z } from "zod";

/**
 * How a buyer reached the site: a tagged campaign, a link, a search result or a direct visit.
 * It holds the campaign's own labels and the referring host only. Never a click identifier (fbclid, gclid…),
 * a full address, a query string or anything about the visitor.
 */
export const ACQUISITION_KINDS = ["campaign", "link", "search", "direct"] as const;
export const ACQUISITION_ACTION = "order:acquisition";
export const ACQUISITION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

const LABEL_MAX = 60;
const label = z.string().max(LABEL_MAX).regex(/^[\p{L}\p{M}\p{N} ._|+-]+$/u).nullable();

const acquisitionSchema = z.strictObject({
  v: z.literal(1),
  kind: z.enum(ACQUISITION_KINDS),
  platform: label,
  source: label,
  medium: label,
  campaign: label,
  referrer: z.string().max(100).regex(/^[a-z0-9.-]+$/).nullable(),
  arrivedOn: z.iso.date(),
});
export type Acquisition = z.infer<typeof acquisitionSchema>;

const PLATFORMS: readonly (readonly [platform: string, match: RegExp])[] = [
  ["instagram", /^(ig|instagram)$|(^|\.)instagram\.(com|android)$/],
  ["facebook", /^(fb|facebook|meta)$|(^|\.)(facebook|messenger|fb)\.com$|^com\.facebook\./],
  ["tiktok", /^tiktok$|(^|\.)tiktok\.com$/],
  ["youtube", /^youtube$|(^|\.)youtube\.com$|^youtu\.be$/],
  ["whatsapp", /^whatsapp$|(^|\.)whatsapp\.com$|^com\.whatsapp$/],
  ["google", /^(google|adwords)$|^(www\.)?google\.[a-z.]+$|^com\.google\.android\.googlequicksearchbox$/],
  ["bing", /^bing$|(^|\.)bing\.com$/],
  ["duckduckgo", /^duckduckgo$|(^|\.)duckduckgo\.com$/],
];
const SEARCH = new Set(["google", "bing", "duckduckgo"]);
/** Click identifiers these networks add to paid clicks only. Facebook adds fbclid to every link, so it proves no ad. */
const PAID_CLICK = [["gclid", "google"], ["gbraid", "google"], ["wbraid", "google"], ["ttclid", "tiktok"], ["msclkid", "bing"]] as const;
const PAID_MEDIUM = /^(cpc|ppc|cpm|cpv|ads?|display|paid.*)$/;

function platformOf(value: string | null): string | null {
  const wanted = value?.toLowerCase();
  return wanted ? PLATFORMS.find(([, match]) => match.test(wanted))?.[0] ?? null : null;
}

/** A campaign label, without characters no label needs. One holding an address is dropped whole. */
function cleanLabel(value: string | null): string | null {
  if (!value || value.includes("@")) return null;
  return value.replace(/[^\p{L}\p{M}\p{N} ._|+-]/gu, "").replace(/\s+/g, " ").slice(0, LABEL_MAX).trim() || null;
}

function hostOf(referrer: string | null): string | null {
  if (!referrer) return null;
  try {
    const host = new URL(referrer).hostname.toLowerCase();
    return host.length <= 100 && /^[a-z0-9.-]+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** `linked`: the browser says another site led here, even when that site hides its address. */
export function describeArrival(input: { params: URLSearchParams; referrer: string | null; linked: boolean; now: Date }): Acquisition {
  const { params } = input;
  const source = cleanLabel(params.get("utm_source")), medium = cleanLabel(params.get("utm_medium")), campaign = cleanLabel(params.get("utm_campaign"));
  const referrer = hostOf(input.referrer), paidClick = PAID_CLICK.find(([name]) => params.has(name))?.[1] ?? null;
  const platform = platformOf(source) ?? paidClick ?? platformOf(referrer) ?? (params.has("fbclid") ? "facebook" : null);
  const kind = campaign || paidClick || (medium && PAID_MEDIUM.test(medium.toLowerCase())) ? "campaign"
    : !source && !medium && platform && SEARCH.has(platform) ? "search"
    : source || medium || platform || referrer || input.linked ? "link" : "direct";
  return { v: 1, kind, platform, source, medium, campaign, referrer, arrivedOn: input.now.toISOString().slice(0, 10) };
}

/** The latest campaign wins. Otherwise the first link or search stays, and a direct visit never replaces anything. */
export function replacesArrival(next: Acquisition, stored: Acquisition | null): boolean {
  return !stored || next.kind === "campaign" || (stored.kind === "direct" && next.kind !== "direct");
}

/** The visitor's browser holds this value, so it is checked in full before it is stored with an order. */
export function parseAcquisition(value: string | null | undefined): Acquisition | null {
  if (!value || value.length > 2000) return null;
  try {
    return acquisitionSchema.safeParse(JSON.parse(value)).data ?? null;
  } catch {
    return null;
  }
}

/**
 * Locales. English is the default (LTR); Hebrew is a first-class citizen
 * (RTL). Geo sets the initial language; the parent can override it with the
 * language button and the choice lives in a cookie. Each game is frozen in the
 * locale it was purchased in (Game.locale) so links behave the same for
 * everyone who opens them.
 */
export const LOCALES = ["en", "he"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "findme_locale";
/**
 * The home page also lives at one fixed address per language (/he, /en) so a search engine can index each language
 * apart: the middleware rewrites them to / and names the locale in this request header, which wins over the cookie.
 * Plain / keeps adapting to the cookie and the country, and is the x-default between them.
 */
export const LOCALE_HEADER = "x-findme-locale";

/** The locale a fixed-language home address names ("/he", "/en/"), or null for any other path. */
export function localeOfHomePath(pathname: string): Locale | null {
  const m = /^\/(he|en)\/?$/.exec(pathname);
  return m ? (m[1] as Locale) : null;
}

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "he";
}

export function dirOf(locale: Locale): "ltr" | "rtl" {
  return locale === "he" ? "rtl" : "ltr";
}

export function otherLocale(locale: Locale): Locale {
  return locale === "he" ? "en" : "he";
}

/** Localized copy inside content files (scenes, body templates). */
export type LocalizedText = Record<Locale, string>;

export function pick(text: LocalizedText, locale: Locale): string {
  return text[locale] ?? text[DEFAULT_LOCALE];
}

/** Single implementation lives in the domain; re-exported so UI code can import money helpers next to `tf`/`pick`. */
export { formatMoney, type Currency } from "@/domain/package";

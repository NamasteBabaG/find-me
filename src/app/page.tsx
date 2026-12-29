import { SCENE_CATALOG } from "../../content/scenes";
import { buildDemoConfig } from "@/services/demo";
import { getContainer } from "@/services/container";
import { boardsOfWorlds, ownedWorldSlugs } from "@/services/world-catalog.service";
import { availablePackages, newDraftStyleVersion, searchLevelChoice, worldsForDraft } from "@/services/create-flow.service";
import { currentUser, isAdminEmail } from "@/lib/server/session";
import type { Metadata } from "next";
import { getCurrency, getI18n, getRouteLocale } from "@/i18n/server";
import { getDict } from "@/i18n";
import { otherLocale } from "@/i18n/config";
import { env } from "@/lib/env";
import { homeStructuredData, jsonLdText } from "./home/structured-data";
import { SiteFooter, SiteHeader } from "@/ui/Shell";
import { Hero } from "./home/Hero";
import { DemoSection } from "./home/DemoSection";
import { ExtraGamesSection } from "./home/ExtraGamesSection";
import { PassportDemo } from "./home/PassportDemo";
import { Transformation } from "./home/Transformation";
import { MoreChildren } from "./home/MoreChildren";
import { Seam } from "@/ui/Seam";
import { FinalCta } from "./home/FinalCta";
import { Faq, GiftSection, HowItWorks, Inside, Levels, Marquee, Pricing, Trust, Voices, Worlds } from "./home/sections";
import { carouselWorlds } from "./home/worlds-data";
import { qaAccessConfig } from "@/lib/qa-access";
import { currentPrices, gamePriceLabel } from "@/lib/pricing";
import { HomeQaRecovery } from "@/ui/qa/HomeQaRecovery";
import { PublicPageView } from "@/ui/analytics/PublicPageView";

/** "he|en,he|en" → the names for this language, in the order of the messages. */
function voiceNames(value: string, locale: string): string[] {
  return value.split(",").map(pair => { const [he = "", en = ""] = pair.split("|"); return (locale === "he" ? he : en).trim(); });
}

/** The share picture and the logo, both child-free (public/og). */
const SHARE_IMAGE = { url: "/og/balloon-fair.jpg", width: 1200, height: 630 };
const LOGO = "/og/logo.png";

/**
 * One home page, three addresses: /he and /en always speak one language and are what search engines index; plain /
 * adapts to the visitor (cookie, then country) and is the x-default between them. Each names itself as canonical.
 */
export async function generateMetadata(): Promise<Metadata> {
  const [{ locale, t }, routed] = await Promise.all([getI18n(), getRouteLocale()]);
  const canonical = routed ? `/${routed}` : "/";
  return {
    title: { absolute: t.meta.title },
    description: t.meta.description,
    alternates: { canonical, languages: { he: "/he", en: "/en", "x-default": "/" } },
    openGraph: {
      type: "website",
      siteName: t.common.brand,
      title: t.meta.title,
      description: t.meta.description,
      url: canonical,
      locale: locale === "he" ? "he_IL" : "en_US",
      alternateLocale: locale === "he" ? ["en_US"] : ["he_IL"],
      images: [{ ...SHARE_IMAGE, alt: t.meta.imageAlt }],
    },
    twitter: { card: "summary_large_image", title: t.meta.title, description: t.meta.description, images: [{ url: SHARE_IMAGE.url, alt: t.meta.imageAlt }] },
  };
}

export default async function HomePage() {
  const c = getContainer();
  const styleVersion = newDraftStyleVersion();
  const [user, offeredWorlds, { locale, t }, currency] = await Promise.all([currentUser(), worldsForDraft(c, styleVersion), getI18n(), getCurrency()]);
  const worlds = offeredWorlds.map(w => w.slug);
  // What this visitor already paid for, so a world they own is never shown locked.
  const [owned, packages, levels] = await Promise.all([
    ownedWorldSlugs(c, user?.id), availablePackages(c, styleVersion, worlds.length), searchLevelChoice(c, styleVersion),
  ]);
  // Only what a parent can actually buy today — the boards of the worlds that
  // are for sale. "Active" is not the same thing: the catalog also holds boards
  // retired from world 1, and a finished world that is not yet on sale. Both
  // were being counted in the headline and scrolled past in the hero marquee.
  const sellable = new Set(boardsOfWorlds(worlds));
  const scenes = SCENE_CATALOG.map((e) => e.scene).filter((s) => sellable.has(s.slug));
  const demo = buildDemoConfig(locale);
  const site = env().APP_URL.replace(/\/$/, "");
  const routed = await getRouteLocale();
  const structured = homeStructuredData({
    siteUrl: site,
    pageUrl: `${site}/${routed ?? locale}`,
    inLanguage: locale,
    brand: t.common.brand,
    alternateBrand: getDict(otherLocale(locale)).common.brand,
    description: t.meta.description,
    imageUrl: `${site}${SHARE_IMAGE.url}`,
    logoUrl: `${site}${LOGO}`,
    // Only an offer anyone can take: while purchasing is closed or testers-only, no price is announced to search.
    prices: env().PURCHASING_ENABLED === "on" ? currentPrices().table : null,
    currency,
    faq: t.home.faq.items,
  });

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(structured) }} />
      <SiteHeader user={user} isAdmin={isAdminEmail(user?.email)} clear />
      <HomeQaRecovery enabled={qaAccessConfig().enabled}><main className="home-page">
        <Hero child={demo.child} price={env().PURCHASING_ENABLED === "on" ? gamePriceLabel(currency, locale) : null}>
          <Marquee scenes={scenes} locale={locale} />
        </Hero>
        {/* The three visual steps (photo → character → world) directly precede the live demo. */}
        <Transformation />
        <Seam kind="sunrise" from="white" to="sun" tone="white" />
        <DemoSection config={demo} />
        <Voices t={t} names={voiceNames(env().VOICE_NAMES, locale)} />
        <MoreChildren t={t} />
        <Seam kind="clouds" from="white" to="sky" tone="white" />
        <HowItWorks t={t} locale={locale} />
        {/* The two paths, only while the wizard offers them (searchLevelChoice owns that rule). */}
        {levels.shown ? <><Seam kind="shore" from="sky" to="white" tone="sky" /><Levels t={t} /></> : null}
        <Seam kind="waves" from={levels.shown ? "white" : "sky"} to="sea" tone={levels.shown ? "white" : "sky"} />
        <Inside t={t} locale={locale} />
        <Seam kind="clouds" from="sea" to="night" tone="sea" />
        <PassportDemo locale={locale} />
        <ExtraGamesSection locale={locale} />
        <Worlds t={t} carousel={carouselWorlds(locale, owned, { available: worlds })} />
        <Seam kind="clouds" from="night" to="sky" tone="night" />
        <GiftSection t={t} locale={locale} />
        <Seam kind="waves" from="sky" to="sea" tone="sky" />
        <Pricing t={t} locale={locale} allowedTiers={packages.map(pkg => pkg.tier)} currency={currency} prices={currentPrices()} />
        <Seam kind="beach" from="sea" to="white" tone="sea" />
        <Trust t={t} locale={locale} />
        <Faq t={t} locale={locale} />
        <FinalCta />
      </main></HomeQaRecovery>
      <SiteFooter from="white" />
      <PublicPageView page={routed ?? "home"} />
    </>
  );
}

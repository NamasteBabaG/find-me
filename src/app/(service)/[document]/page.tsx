import { notFound } from "next/navigation";
import { cookies, headers } from "next/headers";
import { getI18n } from "@/i18n/server";
import { legalDocuments, LEGAL_PATHS, type LegalPage, serviceCopy } from "@/domain/legal";
import { ServiceFrame } from "@/ui/ServicePages";
import { SupportForm } from "../support/SupportForm";
import type { Dictionary } from "@/i18n";
import { GA4_OPT_OUT_COOKIE, supportsPublicAnalytics } from "@/infra/analytics/ga4";
import { PublicPageView } from "@/ui/analytics/PublicPageView";
import { setAnalyticsPreference } from "../analytics-preference";
import { env } from "@/lib/env";
import { breadcrumbStructuredData, jsonLdText } from "../../home/structured-data";

function pageOf(value: string): LegalPage {
  if (!LEGAL_PATHS.includes(value as LegalPage)) notFound();
  return value as LegalPage;
}

export async function generateMetadata({ params }: { params: Promise<{ document: string }> }) {
  const [{ document }, { locale }] = await Promise.all([params, getI18n()]);
  const page = pageOf(document);
  return { title: serviceCopy[locale][page], alternates: { canonical: `/${page}` } };
}

async function AnalyticsPreference({ copy }: { copy: Dictionary["analyticsPrivacy"] }) {
  const [request, jar] = await Promise.all([headers(), cookies()]);
  if (!supportsPublicAnalytics(request)) return null;
  const off = jar.has(GA4_OPT_OUT_COOKIE);
  return <form action={setAnalyticsPreference}>
    <button type="submit" className="fm-btn fm-btn--secondary" name="analytics" value={off ? "on" : "off"}>
      {off ? copy.enable : copy.disable}
    </button>
  </form>;
}

export default async function LegalDocument({ params }: { params: Promise<{ document: string }> }) {
  const [{ document }, { locale, t }] = await Promise.all([params, getI18n()]);
  const page = pageOf(document), content = legalDocuments[locale][page];
  const site = env().APP_URL.replace(/\/$/, "");
  const crumbs = breadcrumbStructuredData([
    { name: t.common.brand, url: `${site}/${locale}` },
    { name: serviceCopy[locale][page], url: `${site}/${page}` },
  ]);
  return <ServiceFrame locale={locale} title={serviceCopy[locale][page]} lead={content.lead}>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(crumbs) }} />
    <nav className="service-toc" aria-label={locale === "he" ? "תוכן העמוד" : "On this page"}>
      {content.sections.map((section, i) => <a href={`#section-${i + 1}`} key={section.title}>{section.title}</a>)}
      {page === "privacy" ? <a href="#visit-measurement">{t.analyticsPrivacy.title}</a> : null}
    </nav>
    <article className="service-document">
      {content.sections.map((section, i) => <section id={`section-${i + 1}`} key={section.title}>
        <h2>{section.title}</h2>{section.paragraphs.map(text => <p key={text}>{text}</p>)}
      </section>)}
      {page === "privacy" ? <section id="visit-measurement">
        <h2>{t.analyticsPrivacy.title}</h2>
        <p>{t.analyticsPrivacy.notice}</p>
        <AnalyticsPreference copy={t.analyticsPrivacy} />
      </section> : null}
    </article>
    {page === "cancellation" ? <SupportForm locale={locale} initialTopic="cancellation" /> : null}
    <PublicPageView page={page} />
  </ServiceFrame>;
}

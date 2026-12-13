import { notFound } from "next/navigation";
import { getI18n } from "@/i18n/server";
import { legalDocuments, LEGAL_PATHS, type LegalPage, serviceCopy } from "@/domain/legal";
import { ServiceFrame } from "@/ui/ServicePages";
import { SupportForm } from "../support/SupportForm";
import { getDict } from "@/i18n";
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

export default async function LegalDocument({ params }: { params: Promise<{ document: string }> }) {
  const [{ document }, { locale }] = await Promise.all([params, getI18n()]);
  const page = pageOf(document), content = legalDocuments[locale][page];
  const site = env().APP_URL.replace(/\/$/, "");
  const crumbs = breadcrumbStructuredData([
    { name: getDict(locale).common.brand, url: `${site}/${locale}` },
    { name: serviceCopy[locale][page], url: `${site}/${page}` },
  ]);
  return <ServiceFrame locale={locale} title={serviceCopy[locale][page]} lead={content.lead}>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(crumbs) }} />
    <nav className="service-toc" aria-label={locale === "he" ? "תוכן העמוד" : "On this page"}>
      {content.sections.map((section, i) => <a href={`#section-${i + 1}`} key={section.title}>{section.title}</a>)}
    </nav>
    <article className="service-document">
      {content.sections.map((section, i) => <section id={`section-${i + 1}`} key={section.title}>
        <h2>{section.title}</h2>{section.paragraphs.map(text => <p key={text}>{text}</p>)}
      </section>)}
    </article>
    {page === "cancellation" ? <SupportForm locale={locale} initialTopic="cancellation" /> : null}
  </ServiceFrame>;
}

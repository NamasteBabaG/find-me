import type { Currency } from "@/i18n/config";
import type { PriceTable } from "@/domain/package";

/**
 * schema.org data for search engines, built from what the page already shows: the brand and description from the
 * dictionary, the price from the same table the pricing section and checkout read, the questions from the FAQ.
 * Nothing here is new copy and nothing about a child is ever included.
 */

export interface HomeStructuredInput {
  siteUrl: string;
  pageUrl: string;
  inLanguage: "he" | "en";
  brand: string;
  /** The brand in the other language ("Find Me Worlds" / "איפה אני?"), so both names point at one organization. */
  alternateBrand: string;
  description: string;
  imageUrl: string;
  logoUrl: string;
  /** null while purchasing is not open to everyone: no offer is announced that a visitor cannot take. */
  prices: PriceTable | null;
  /**
   * The currency this response shows its price in. It follows the visitor's country, never the address or the
   * language (Guy, 2026-12-13), so the offer states exactly the price printed on the page it is embedded in.
   */
  currency: Currency;
  /** [question, answer] pairs, as the FAQ section renders them. */
  faq: ReadonlyArray<readonly string[]>;
}

/** Minor units (agorot, cents) to the schema.org decimal string. */
function decimal(minor: number): string {
  return (minor / 100).toFixed(2);
}

export function homeStructuredData(input: HomeStructuredInput): object[] {
  const orgId = `${input.siteUrl}/#organization`;
  const organization = {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": orgId,
    name: input.brand,
    alternateName: input.alternateBrand,
    url: input.siteUrl,
    logo: input.logoUrl,
  };
  const website = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: input.brand,
    url: input.siteUrl,
    inLanguage: input.inLanguage,
    publisher: { "@id": orgId },
  };
  const product = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: input.brand,
    description: input.description,
    image: input.imageUrl,
    brand: { "@type": "Brand", name: input.brand },
    ...(input.prices ? {
      offers: {
        "@type": "Offer",
        price: decimal(input.prices[input.currency].first),
        priceCurrency: input.currency,
        availability: "https://schema.org/InStock",
        url: input.pageUrl,
      },
    } : {}),
  };
  const faq = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    inLanguage: input.inLanguage,
    mainEntity: input.faq.filter(pair => pair[0] && pair[1]).map(([question, answer]) => ({
      "@type": "Question",
      name: question,
      acceptedAnswer: { "@type": "Answer", text: answer },
    })),
  };
  return [organization, website, product, faq];
}

/** Home → this page, for the service documents (privacy, terms…). */
export function breadcrumbStructuredData(items: ReadonlyArray<{ name: string; url: string }>): object {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({ "@type": "ListItem", position: i + 1, name: item.name, item: item.url })),
  };
}

/** JSON for a <script type="application/ld+json">: "<" is escaped so no text can close the script element. */
export function jsonLdText(data: object | object[]): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

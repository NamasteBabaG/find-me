import type { MetadataRoute } from "next";
import { env } from "@/lib/env";
import { LEGAL_PATHS } from "@/domain/legal";

/**
 * The indexable pages: the home page at its two fixed-language addresses (each listing the other and the adaptive
 * x-default), then the service documents. Empty on QA.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  if (env().APP_ENV === "qa") return [];
  const site = env().APP_URL.replace(/\/$/, "");
  const languages = { he: `${site}/he`, en: `${site}/en`, "x-default": `${site}/` };
  return [
    { url: `${site}/he`, changeFrequency: "weekly", priority: 1, alternates: { languages } },
    { url: `${site}/en`, changeFrequency: "weekly", priority: 0.9, alternates: { languages } },
    { url: `${site}/support`, changeFrequency: "monthly", priority: 0.4 },
    ...LEGAL_PATHS.map(path => ({ url: `${site}/${path}`, changeFrequency: "yearly" as const, priority: 0.2 })),
  ];
}

import type { MetadataRoute } from "next";
import { env } from "@/lib/env";

/**
 * Search engines read the public pages only: the home page in each language and the service documents. Family,
 * play, checkout and account pages are personal and stay out; QA is never indexed at all.
 */
export default function robots(): MetadataRoute.Robots {
  const site = env().APP_URL.replace(/\/$/, "");
  if (env().APP_ENV === "qa") return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/api/", "/admin", "/auth/", "/checkout", "/create", "/creating/", "/family", "/friends", "/library",
        "/passport", "/play/", "/feedback/", "/qa", "/qa-access", "/qa-review/", "/dev/", "/design-system",
      ],
    },
    sitemap: `${site}/sitemap.xml`,
  };
}

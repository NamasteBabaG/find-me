import { cookies, headers } from "next/headers";
import { allowsPublicAnalytics, GA4_OPT_OUT_COOKIE, type PublicAnalyticsPage } from "@/infra/analytics/ga4";
import { AnalyticsFrame } from "./AnalyticsFrame";

export async function PublicPageView({ page }: { page: PublicAnalyticsPage }) {
  const [request, jar] = await Promise.all([headers(), cookies()]);
  if (!allowsPublicAnalytics(request, jar.has(GA4_OPT_OUT_COOKIE))) return null;
  return <AnalyticsFrame page={page} />;
}

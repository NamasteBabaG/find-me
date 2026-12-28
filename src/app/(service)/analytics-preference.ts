"use server";

import { cookies, headers } from "next/headers";
import { GA4_OPT_OUT_COOKIE, supportsPublicAnalytics } from "@/infra/analytics/ga4";
import { ARRIVAL_COOKIE } from "@/infra/analytics/arrival";

export async function setAnalyticsPreference(form: FormData) {
  if (!supportsPublicAnalytics(await headers())) return;
  const jar = await cookies();
  const preference = form.get("analytics");
  if (preference === "off") {
    jar.set(GA4_OPT_OUT_COOKIE, "1", { path: "/", httpOnly: true, secure: true, sameSite: "lax", maxAge: 365 * 24 * 60 * 60 });
    jar.delete(ARRIVAL_COOKIE);
  } else if (preference === "on") {
    jar.delete(GA4_OPT_OUT_COOKIE);
  }
}

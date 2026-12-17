"use server";

import { headers } from "next/headers";
import { env } from "@/lib/env";
import { requireQaAccess } from "@/lib/server/qa-access";
import { rateLimit } from "@/lib/server/rate-limit";
import { getI18n } from "@/i18n/server";
import { getContainer } from "@/services/container";
import { pilotShelf } from "@/services/qa-afterplay-pilot";

export async function openPilot(code: string) {
  if (env().APP_ENV !== "qa") return null;
  await requireQaAccess();
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (typeof code !== "string" || code.length > 64 || !rateLimit("pilot:" + ip, 10, 60000).ok) return null;
  const { locale } = await getI18n();
  try {
    return await pilotShelf(getContainer(), code, locale);
  } catch {
    return null;
  }
}

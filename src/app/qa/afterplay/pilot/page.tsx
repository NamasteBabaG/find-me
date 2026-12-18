import { notFound } from "next/navigation";
import { getI18n } from "@/i18n/server";
import { env } from "@/lib/env";
import { requireQaAccess } from "@/lib/server/qa-access";
import { PilotRoom } from "./PilotRoom";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

export default async function PilotPage() {
  if (env().APP_ENV !== "qa") notFound();
  await requireQaAccess();
  const { locale } = await getI18n();
  return <PilotRoom locale={locale} />;
}

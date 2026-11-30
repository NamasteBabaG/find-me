import type { Metadata } from "next";
import { SharedPassport } from "@/ui/passport/SharedPassport";
import { requireQaAccess } from "@/lib/server/qa-access";
import { getI18n } from "@/i18n/server";

/** In the reader's language and with the brand once: the tab read "Find Me Worlds — Passport · איפה אני?". Still no
 * child's name and no picture in the preview a messenger draws from these tags. */
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.travelPassport.title, description: t.travelPassport.subtitle, robots: { index: false, follow: false, noarchive: true }, referrer: "no-referrer",
    openGraph: { title: t.common.brand, description: t.travelPassport.subtitle, images: [] } };
}
export default async function PassportPage() { await requireQaAccess(); return <SharedPassport />; }

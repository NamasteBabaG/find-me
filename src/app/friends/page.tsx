import type { Metadata } from "next";
import { requireQaAccess } from "@/lib/server/qa-access";
import { getI18n } from "@/i18n/server";
import { FriendPlay } from "@/ui/friends/FriendPlay";

/** In the reader's language, the brand once (the tab read "Find Me Worlds · Find Me Worlds"). No child's name. */
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.friends.title, robots: { index: false, follow: false, noarchive: true }, referrer: "no-referrer",
    openGraph: { title: t.common.brand, description: t.friends.title, images: [] } };
}
export default async function FriendsPage() { await requireQaAccess(); return <FriendPlay />; }

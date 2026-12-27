import { afterCopy } from "@/i18n/dictionaries/afterplay";
import type { Locale } from "@/i18n/config";
import { ActivityTiles } from "@/game/afterplay/ActivityTiles";
import "@/game/afterplay/afterplay.css";

const pictures = [
  "/scenes/journey-tokyo-refresh-v6/thumb.webp",
  "/scenes/magic-dragoncave-refresh-v3/thumb.webp",
  "/scenes/journey-giza-refresh-v4/thumb.webp",
  "/scenes/magic-sweetworkshop-refresh-v3/thumb.webp",
  "/scenes/journey-antarctica-refresh-v7/thumb.webp",
];

export function ExtraGamesSection({ locale }: { locale: Locale }) {
  const t = afterCopy[locale];
  return (
    <section id="extra-games" data-header-tone="sky" className="ap-site" aria-labelledby="extra-title">
      <h2 id="extra-title">{t.site}</h2>
      <p>{t.siteText}</p>
      <ActivityTiles copy={t} pictures={pictures} />
    </section>
  );
}

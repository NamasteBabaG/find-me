import { afterCopy } from "@/i18n/dictionaries/afterplay";
import type { Locale } from "@/i18n/config";
import { ActivityTiles } from "@/game/afterplay/ActivityTiles";
import "@/game/afterplay/afterplay.css";

const pictures = [
  "/scenes/journey-tokyo-refresh-v6/thumb.webp",
  "/scenes/magic-dragoncave-refresh-v3/thumb.webp",
  "/scenes/journey-antarctica-refresh-v7/thumb.webp",
];

export function ExtraGamesSection({ locale }: { locale: Locale }) {
  const t = afterCopy[locale];
  return (
    <section id="extra-games" data-header-tone="sky" className="ap-site band band--sky" aria-labelledby="extra-title">
      <div className="fm-container">
        <div className="sec-head">
          <h2 id="extra-title">{t.site}</h2>
          <p className="fm-lead">{t.siteText}</p>
        </div>
        <ActivityTiles copy={t} pictures={pictures} />
      </div>
    </section>
  );
}

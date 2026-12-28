import { ACTIVITIES } from "@/domain/game/afterplay-rounds";
import type { Activity } from "@/domain/game/afterplay";
import type { AfterCopy } from "@/i18n/dictionaries/afterplay";

import { Icon } from "@/ui/Icon";
import { activityTag } from "./activity-tag";

export function ActivityTiles({
  copy: t,
  pictures,
  choose,
  screenOnly,
}: {
  copy: AfterCopy;
  pictures: string[];
  screenOnly?: boolean;
  choose?: (a: Activity) => void;
}) {
  // On the home page the tiles sit far below the fold, and an eager image is preloaded alongside the hero's.
  const lazy = !choose;
  const pile = lazy ? "lazy" : undefined;
  return (
    <div className="ap-tiles">
      {ACTIVITIES.map((a, i) => {
        const tag = activityTag(a, screenOnly);
        const contents = (
          <>
            <span className="ap-hero">
              <img loading={lazy || i > 2 ? "lazy" : "eager"} alt="" src={pictures[i]} />
              {a === "memory" && (
                <span className="ap-pile" aria-hidden>
                  <img loading={pile} alt="" src={pictures[i]} />
                  <img loading={pile} className="ap-brand" alt="" src="/og/logo.png" />
                  <img loading={pile} alt="" src={pictures[i]} />
                </span>
              )}
              <span className="ap-tag">
                <Icon name={tag === "solo" ? "person" : tag === "duo" ? "family" : "print"} />
                {t[tag]}
              </span>
            </span>
            <span className="ap-caption">
              <span>
                <b>{t[a]}</b>
                <small>{screenOnly && a === "hunt" ? t.sharedHunt : t[(a + "Text") as "quizText"]}</small>
              </span>
              {choose && (
                <span aria-hidden className="ap-go">
                  <span className="fm-btn__arrow" />
                </span>
              )}
            </span>
          </>
        );
        return choose ? (
          <button type="button" key={a} onClick={() => choose(a)} data-activity={a} className={"ap-tile ap-" + a}>
            {contents}
          </button>
        ) : (
          <article key={a} className={"ap-tile ap-" + a}>
            {contents}
          </article>
        );
      })}
    </div>
  );
}

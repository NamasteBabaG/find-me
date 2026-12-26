import { useId, useLayoutEffect, useState } from "react";
import type { Activity } from "@/domain/game/afterplay";
import { ACTIVITIES } from "@/domain/game/afterplay-rounds";
import type { AfterCopy } from "@/i18n/dictionaries/afterplay";
import { Icon } from "@/ui/Icon";
import { GameEmblem } from "./GameEmblem";
import { activityTag } from "./activity-tag";
import "./shelf.css";

export default function GamesShelf({
  copy: t,
  choose,
  screenOnly,
  onPassport,
  onReplay,
  worldKey,
}: {
  copy: AfterCopy;
  choose: (activity: Activity) => void;
  screenOnly: boolean;
  onPassport: () => void;
  onReplay?: () => void;
  worldKey: string;
}) {
  const id = useId();
  const [entranceWorld, setEntranceWorld] = useState<string | null>(null);
  // Set the animation before the first paint, including when the shelf loads lazily.
  useLayoutEffect(() => {
    const key = "fm:games-opened:" + worldKey;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
      setEntranceWorld(worldKey);
    } catch {
      /* A storage restriction must never block play. */
    }
  }, [worldKey]);

  return (
    <section className="gshelf" aria-labelledby={id} data-celebrate={entranceWorld === worldKey}>
      <div className="gshelf__head">
        <h2 id={id}>{t.unlocked}</h2>
        <p>{t.pickNext}</p>
      </div>
      <div className="gshelf__row">
        {ACTIVITIES.map((activity) => {
          const tag = activityTag(activity, screenOnly);
          const description = screenOnly && activity === "hunt" ? t.sharedHunt : t[`${activity}Text`];
          return (
            <button
              type="button"
              key={activity}
              data-activity={activity}
              className={"gtile gtile--" + activity}
              aria-label={t[activity]}
              aria-describedby={id + activity}
              onClick={() => choose(activity)}
            >
              <span className="gtile__art">
                <GameEmblem activity={activity} />
              </span>
              <span className="gtile__text">
                <b>{t[activity]}</b>
                <small>
                  <Icon name={tag === "solo" ? "person" : tag === "duo" ? "family" : "print"} />
                  {t[tag]}
                </small>
                <span className="gtile__description" id={id + activity}>
                  {description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="gshelf__more">
        <button type="button" className="fm-btn fm-btn--kid fm-btn--secondary" onClick={onPassport}>
          <Icon name="book" />
          {t.passport}
        </button>
        {onReplay && (
          <button type="button" className="fm-btn fm-btn--kid fm-btn--secondary" onClick={onReplay}>
            <Icon name="replay" />
            {t.playAgain}
          </button>
        )}
      </div>
    </section>
  );
}

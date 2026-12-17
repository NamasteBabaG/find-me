import { ACTIVITIES } from "@/domain/game/afterplay-rounds";
import type { Activity } from "@/domain/game/afterplay";
import type { AfterCopy } from "@/i18n/dictionaries/afterplay";

function Badge({ kind }: { kind: "solo" | "duo" | "paper" | "both" }) {
  return (
    <svg aria-hidden viewBox="0 0 28 24" width="24" height="22" fill="currentColor">
      {kind === "paper" || kind === "both" ? (
        <g stroke="currentColor" strokeWidth="2" fill="none" strokeLinejoin="round">
          <path d="M7 9V3h14v6m-14 8H3V9h22v8h-4M7 14h14v8H7z" />
          <path d="M10 18h8" />
        </g>
      ) : (
        <>
          {kind === "duo" && (
            <g opacity=".55">
              <circle cx="20" cy="8" r="4" />
              <path d="M13 21q0-9 7-9t7 9z" />
            </g>
          )}
          <g transform={kind === "duo" ? "translate(-4 0)" : undefined}>
            <circle cx="14" cy="6" r="5" />
            <path d="M5 22q0-10 9-10t9 10z" />
          </g>
        </>
      )}
    </svg>
  );
}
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
  const tags = ["solo", "duo", "paper", "paper", "both"] as const;
  return (
    <div className="ap-tiles">
      {ACTIVITIES.map((a, i) => {
        const tag = screenOnly && i >= 2 ? (i === 3 ? "duo" : "solo") : tags[i]!;
        const contents = (
          <>
            <span className="ap-hero">
              <img loading={i > 2 ? "lazy" : "eager"} alt="" src={pictures[i]} />
              {a === "memory" && (
                <span className="ap-pile" aria-hidden>
                  <img alt="" src={pictures[i]} />
                  <img className="ap-brand" alt="" src="/og/logo.png" />
                  <img alt="" src={pictures[i]} />
                </span>
              )}
              <span className="ap-tag">
                <Badge kind={tag} />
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
                  <svg
                    width="26"
                    height="26"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M20 12H4m7-7-7 7 7 7" />
                  </svg>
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

import React, { type ReactNode } from "react";
import type { Activity } from "@/domain/game/afterplay";
import { ACTIVITIES } from "@/domain/game/afterplay-rounds";

const sun = "var(--sun)",
  sea = "#86bec5",
  leaf = "#9dc9b0",
  coral = "#e8a18b",
  violet = "#b9abd3",
  paper = "#fffaf0";

const emblems: Record<Activity, ReactNode> = {
  quiz: (
    <>
      <path d="M40 48l56-9 10 62-56 9z" fill={paper} />
      <path d="M48 54l43-7 6 37-43 7z" fill={sea} />
      <path d="M53 85l13-19 10 10 7-8 14 16-43 7z" fill={leaf} />
      <path d="M114 106q-18-20-18-32a18 18 0 0 1 36 0q0 12-18 32z" fill={sun} />
      <circle cx="114" cy="74" r="6.5" fill={paper} />
    </>
  ),
  pair: (
    <>
      <path d="M30 117q2-22 25-22t25 22z" fill={violet} />
      <circle cx="55" cy="80" r="16" fill={coral} />
      <path d="M82 117q2-22 25-22t25 22z" fill={sea} />
      <circle cx="107" cy="80" r="16" fill={sun} />
      <path d="M49 80v1m11-1v1m-9 6q4 3 8 0m42-7v1m11-1v1m-9 6q4 3 8 0" />
      <path d="M64 25h34q8 0 8 8v14q0 8-8 8H87l-6 8-6-8H64q-8 0-8-8V33q0-8 8-8z" fill={paper} />
      <path d="M75 36q0-5 6-5t6 5q0 4-6 6v2m0 5v.2" />
    </>
  ),
  boards: (
    <>
      <path d="M31 40h78v60H31z" fill={violet} />
      <path d="M39 48h62v44H39z" fill={paper} />
      <circle cx="54" cy="61" r="6" fill={sun} />
      <path d="M39 92l18-21 13 11 12-15 19 25z" fill={leaf} />
      <path d="M117 104l5-5 15 15-5 5z" fill={coral} />
      <circle cx="106" cy="87" r="18" fill="#dff0f2" />
      <path d="M99 86v1m13-1v1m-11 6q5 4 10 0" />
    </>
  ),
  hunt: (
    <>
      <path d="M42 70h68v44H42z" fill={paper} />
      <path d="M33 75l43-37 43 37-6 7-37-31-37 31z" fill={coral} />
      <path d="M56 114V88h18v26" fill={sea} />
      <path d="M70 101v1" />
      <path d="M90 84l31-7 8 33-31 7z" fill={sun} />
      <path d="M109 86l3 6 7 .4-5 4.8 1.8 6.6-6-3.2-5.6 4 .7-6.8-5.5-4 6.6-1.2z" fill={paper} />
    </>
  ),
  memory: (
    <>
      <path d="M36 52l40-9 13 57-40 9z" fill={violet} />
      <path d="M52 66l4 8 8 1-6 6 2 8" />
      <path d="M77 42l41 7-10 59-41-7z" fill={sun} />
      <ellipse cx="87" cy="74" rx="7" ry="9" transform="rotate(10 87 74)" fill="#fff" />
      <ellipse cx="103" cy="77" rx="7" ry="9" transform="rotate(10 103 77)" fill="#fff" />
      <circle cx="89" cy="76" r="3" fill="var(--ink)" />
      <circle cx="105" cy="79" r="3" fill="var(--ink)" />
    </>
  ),
};

export function GameEmblem({ activity }: { activity: Activity }) {
  return (
    <svg className="gemb" viewBox="0 0 160 140" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M27 74c-4-32 17-53 53-53 34-2 60 23 55 57-1 28-23 49-54 47-34 2-55-20-54-51z"
        fill="var(--white)"
        opacity=".6"
      />
      <g stroke="var(--ink)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {emblems[activity]}
      </g>
    </svg>
  );
}

export function GameMarks() {
  return (
    <span className="gstrip__set" aria-hidden="true">
      {ACTIVITIES.map((activity) => (
        <i className={"gtile--" + activity} key={activity}>
          <GameEmblem activity={activity} />
        </i>
      ))}
    </span>
  );
}

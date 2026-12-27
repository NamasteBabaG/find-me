import React, { type ReactNode } from "react";
import type { Activity } from "@/domain/game/afterplay";
import { Eyes, Spark, StickerFrame } from "@/ui/StickerFrame";
import { ACTIVITIES } from "@/domain/game/afterplay-rounds";

const gold = "var(--sun)";
const cream = "#fff4cc";
const rose = "#ff537c";
const mint = "#45dfad";
const blue = "#40c6ff";
const purple = "#9361ec";

type Sticker = "boards" | "memory";

const stickers: Record<Sticker, ReactNode> = {
  // Search pictures: someone hides in the frame, and the glass has found them.
  boards: (
    <>
      <path d="M14 27H132V113H14Z" fill="#ff8e4e" />
      <path d="M20 33H126" stroke="#ffc79c" strokeWidth="4" />
      <path d="M26 39H120V101H26Z" fill="#8fe3ff" />
      <circle cx="44" cy="55" r="9" fill={gold} />
      <path d="M26 101V84L46 62L62 79L82 55L120 92V101Z" fill={mint} />
      <path d="M26 101V93Q44 82 62 92Q80 84 96 101Z" fill="#1fae83" />
      <path d="M126 111L146 129" strokeWidth="15" />
      <path d="M127 112L145 128" stroke={rose} strokeWidth="7.4" />
      <circle cx="107" cy="89" r="30" fill={gold} />
      <circle cx="107" cy="89" r="22" fill="#e9fbff" />
      <Eyes x={106} y={90} s={1.04} />
      <Spark x={140} y={38} s={0.9} />
      <Spark x={27} y={124} s={0.6} />
    </>
  ),
  // Memory: a pair that matches, and one card still to turn.
  memory: (
    <>
      <g transform="rotate(-15 45 74)">
        <rect x="19" y="34" width="50" height="76" rx="10" fill={purple} />
        <rect x="26" y="41" width="36" height="62" rx="5" stroke="#cdb3ff" strokeWidth="3" />
        <path d="M36 66Q36 58 44 58T52 66Q52 71 44 74V78M44 87V87.2" stroke="white" strokeWidth="5" />
      </g>
      <g transform="rotate(13 122 74)">
        <rect x="98" y="34" width="50" height="76" rx="10" fill={blue} />
        <rect x="104" y="40" width="38" height="64" rx="6" fill={cream} />
        <Eyes x={122} y={66} s={0.98} />
        <path d="M115 84Q122 90 130 84" />
      </g>
      <rect x="55" y="27" width="54" height="82" rx="11" fill={blue} />
      <rect x="62" y="34" width="40" height="68" rx="6" fill={cream} />
      <Eyes x={81} y={62} s={1.06} />
      <path d="M73 81Q81 88 90 81" />
      <path d="M36 122Q84 134 132 122" stroke={gold} strokeWidth="5" />
      <Spark x={123} y={25} s={0.9} />
      <Spark x={29} y={24} s={0.7} />
    </>
  ),
};

const skies: Record<Sticker, readonly [string, string]> = {
  boards: ["#a98bff", "#d9c8ff"],
  memory: ["#6fdc8f", "#d3f59a"],
};

// The quieter first drawings, kept only for the games that are on their way out.
const sun = "var(--sun)",
  sea = "#86bec5",
  leaf = "#9dc9b0",
  coral = "#e8a18b",
  violet = "#b9abd3",
  paper = "#fffaf0";

const quiet: Record<Exclude<Activity, Sticker>, ReactNode> = {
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
};

export function GameEmblem({ activity }: { activity: Activity }) {
  if (activity === "boards" || activity === "memory")
    return (
      <StickerFrame className="gemb" sky={skies[activity]}>
        {stickers[activity]}
      </StickerFrame>
    );
  return (
    <svg className="gemb" viewBox="0 0 160 140" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M27 74c-4-32 17-53 53-53 34-2 60 23 55 57-1 28-23 49-54 47-34 2-55-20-54-51z"
        fill="var(--white)"
        opacity=".6"
      />
      <g stroke="var(--ink)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {quiet[activity]}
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

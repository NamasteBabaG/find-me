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

const emblems: Record<Activity, ReactNode> = {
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
  // Puzzle: the picture is nearly whole, and the last piece is looking for its place.
  puzzle: (
    <>
      <path d="M20 38H64V53C81 43 81 75 64 65V82H50C60 99 24 99 34 82H20Z" fill="#8fe3ff" />
      <circle cx="38" cy="57" r="8.5" fill={gold} />
      <path d="M20 82H34C24 99 60 99 50 82H64V97C81 87 81 119 64 109V126H20Z" fill={mint} />
      <path d="M27 116Q36 106 48 114" stroke="#c4ffe6" strokeWidth="5" />
      <path d="M64 82H79C69 65 105 65 95 82H108V126H64V109C81 119 81 87 64 97Z" fill="#ff8e4e" />
      <path d="M85 116Q94 110 101 115" stroke="#ffc79c" strokeWidth="5" />
      <path d="M27 45H50" stroke="white" strokeWidth="4" />
      <g transform="translate(94 12) rotate(11) scale(1.3)">
        <path d="M0 0H15C5-15 41-15 31 0H46V46H32C42 30 6 30 16 46H0V31C15 40 15 7 0 16Z" fill={rose} strokeWidth="2.8" />
        <path d="M6 6H11" stroke="#ffb2c4" strokeWidth="3.6" />
        <Eyes x={26} y={18} s={0.84} />
      </g>
      <Spark x={76} y={22} s={0.86} />
      <Spark x={134} y={106} s={0.8} />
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

const skies: Record<Activity, readonly [string, string]> = {
  boards: ["#a98bff", "#d9c8ff"],
  puzzle: ["#ffb73e", "#ffe08a"],
  memory: ["#6fdc8f", "#d3f59a"],
};

export function GameEmblem({ activity }: { activity: Activity }) {
  return (
    <StickerFrame className="gemb" sky={skies[activity]}>
      {emblems[activity]}
    </StickerFrame>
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

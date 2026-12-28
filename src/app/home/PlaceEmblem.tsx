import React, { type ReactNode } from "react";

// Quiet illustrations for places not launched yet. Launched places have a sticker in DestinationSticker.tsx.
// The same paper, rounded ink and sun accent are used throughout the site.
const sun = "var(--sun, #f6c848)";
const sea = "#86bec5";
const leaf = "#9dc9b0";
const coral = "#e8a18b";
const violet = "#b9abd3";
const paper = "#fffaf0";

const emblems: Record<string, ReactNode> = {
  dinovalley: <>
    <path d="M24 100l24-41 32 41" fill={coral} />
    <path d="M39 76l9-17 12 16-9-4-5 8z" fill={paper} />
    <path d="M34 98q23 5 26-18 10-10 22-3l8-32q-3-13 12-14 18 4 14 13l-14 3-1 40q1 13-13 16l-2 14H75l-1-16-10 2-3 14H50l4-20" fill={leaf} />
    <circle cx="109" cy="37" r="2" fill="var(--ink, #29253b)" />
    <path d="M32 119h96" />
  </>,
  pyramids: <>
    <circle cx="84" cy="41" r="18" fill={sun} />
    <path d="M41 111V59l9-15 9 15v52m44 0V59l9-15 9 15v52" fill={coral} />
    <path d="M38 112h24m38 0h24M50 60v9m-4 13h8m58-20v10m-4 14h8" />
    <path d="M65 111V91q1-20 17-20 9 1 15 8l-9 13-1 19z" fill={sun} />
    <path d="M76 79l3 13h11M66 104h20m-9-5v12m-9-49h28" />
  </>,
  tournament: <>
    <path d="M46 50l68 53M113 49l-65 54" strokeWidth="4" />
    <path d="M47 48l-10-9 12-13 11 9m52 11 11-11-12-12-11 11" fill={coral} />
    <path d="M51 51h58v33q-4 26-29 36-26-10-29-36z" fill={sun} />
    <path d="M61 62h38v20q-2 17-19 26-17-9-19-26z" fill={paper} />
    <path d="M80 66l4 13 13 1-10 8 3 13-10-7-10 7 3-13-10-8 13-1z" fill={sea} />
  </>,
  piratecove: <>
    <path d="M34 93h95l-14 23H52z" fill={coral} />
    <path d="M77 91V26m0 14 30 4-2 40H77M72 40L42 81h30z" fill={paper} />
    <path d="M77 26l25 5-25 9" fill={sun} />
    <circle cx="91" cy="61" r="7" fill={violet} />
    <path d="M85 72l13-12m-13 0 13 12M30 124q9-6 18 0t18 0 18 0 18 0 18 0" stroke={sea} />
  </>,
  wildwest: <>
    <path d="M42 109V72h77v37M48 72V51h65v21" fill={coral} />
    <path d="M42 51l38-20 39 20" fill={sun} />
    <path d="M48 61h64M71 108V80h19v28M80 80v28" />
    <path d="M22 111V73q0-8 7-8t7 8v38m-7-23-10-5V74m10 21 13-7V78" fill={leaf} />
    <path d="M63 48h33M54 85h8m38 0h9" />
    <path d="M34 117h94" />
  </>,
  steamrail: <>
    <path d="M40 91V62h38v29m-43-29h47v-9H35z" fill={sea} />
    <path d="M78 74h35v25H37V87h41z" fill={coral} />
    <path d="M88 74V53h11v21m-14-21h17v-8H85z" fill={sun} />
    <path d="M46 68h23v16H46z" fill={paper} />
    <circle cx="52" cy="103" r="10" fill={sun} />
    <circle cx="89" cy="103" r="10" fill={sun} />
    <path d="M52 103h37M113 93l17 16h-22M33 119h100M93 35q-14-11-1-14 16-6 16 7" />
  </>,
  futurecity: <>
    <path d="M48 112V70h18v42m35 0V79h20v33" fill={sea} />
    <path d="M71 112V44l11-20 12 20v68" fill={violet} />
    <ellipse cx="83" cy="66" rx="35" ry="9" fill={paper} />
    <path d="M83 76v36m-29-32h7m43 9h12M39 114h91M82 39v11" />
    <path d="M109 35l13-7 12 10-11 4z" fill={sun} />
    <path d="M123 42l-10 8m-1-13-10 5" stroke={coral} />
  </>,
  robotlab: <>
    <path d="M56 78h50v33H56z" fill={sea} />
    <rect x="48" y="40" width="66" height="40" rx="12" fill={paper} />
    <path d="M81 40V28m-23 59-17 13m63-13 17 13M68 111v8m26-8v8" />
    <circle cx="81" cy="24" r="5" fill={sun} />
    <circle cx="67" cy="58" r="7" fill={violet} />
    <circle cx="96" cy="58" r="7" fill={violet} />
    <path d="M72 70h18M76 92h10v10H76z" fill={sun} />
    <path d="M29 50v12m-6-6h12" stroke={coral} />
  </>,
  beyondstars: <>
    <path d="M58 88q-3-39 21-58 27 17 29 51L86 97z" fill={paper} />
    <path d="M71 39l8-9 14 10M58 79l-18 22 22 1m39-25 21 18-23 9M66 100l-2 22 16-18" fill={coral} />
    <circle cx="83" cy="66" r="11" fill={sea} />
    <ellipse cx="120" cy="39" rx="18" ry="5" transform="rotate(-25 120 39)" fill="none" />
    <circle cx="120" cy="39" r="8" fill={violet} />
    <path d="M37 38v12m-6-6h12M109 119l4-8 4 8" stroke={sun} />
  </>,
};

export function hasPlaceEmblem(place: string): boolean {
  return Object.hasOwn(emblems, place);
}

export function PlaceEmblem({ place }: { place: string }) {
  return <svg className="place-emblem" viewBox="0 0 160 140" fill="none" aria-hidden="true" focusable="false">
    <path d="M27 74c-4-32 17-53 53-53 34-2 60 23 55 57-1 28-23 49-54 47-34 2-55-20-54-51z" fill="var(--wc-sky, #f4eddf)" opacity=".65" />
    <circle cx="80" cy="75" r="57" stroke="var(--ink, #29253b)" opacity=".09" strokeDasharray="2 5" />
    <path d="M17 59h16M14 66h17m100 35h15m-12 7h16" stroke="var(--ink, #29253b)" strokeWidth="1.5" strokeLinecap="round" opacity=".16" />
    <g stroke="var(--ink, #29253b)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {hasPlaceEmblem(place) ? emblems[place] : <><circle cx="80" cy="75" r="31" fill={paper} /><path d="M80 47l11 28-11 28-11-28z" fill={sun} /><path d="M80 47v56" /></>}
    </g>
    <circle cx="24" cy="101" r="3" fill={sun} />
    <path d="M137 57v8m-4-4h8" stroke={sun} strokeWidth="2" strokeLinecap="round" />
  </svg>;
}

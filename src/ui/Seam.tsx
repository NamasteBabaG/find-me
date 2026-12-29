import type { CSSProperties } from "react";
import { LogoEyes } from "./Icon";

/**
 * Where one ground of the site ends and the next begins, a small drawing carries the change: never a fade.
 * Three families only, all from the game's own places: clouds, the sun's hill, and the sea with its beach.
 * Every layer is flat, and the last one is the ground of the section below. Decoration only.
 */
export type Ground = "white" | "paper" | "sun" | "sky" | "sea" | "night" | "ink";
type Kind = "clouds" | "sunrise" | "waves" | "shore" | "beach";

const W = 1440;
const FLOOR = 120;

/** A bank of cloud: round bumps of uneven widths, side by side along one gently moving line. */
function bank(start: number, bumps: readonly (readonly [width: number, rise: number])[]): string {
  return `M0 ${start}${bumps.map(([w, dy]) => `a${Math.round(w * .56)} ${Math.round(w * .5)} 0 0 1 ${w} ${dy}`).join("")}V${FLOOR}H0z`;
}

/** Calm water: one long swell repeated, each layer with its own length and phase. */
function swell(y: number, length: number, height: number, shift = 0): string {
  const half = length / 2;
  return `M${-shift} ${y}q${half / 2} ${-height} ${half} 0${`t${half} 0`.repeat(Math.ceil((W + shift) / half))}V${FLOOR}H${-shift}z`;
}

const REAR = bank(80, [[90, -6], [150, -4], [170, 6], [130, 8], [160, -10], [180, 4], [120, 8], [150, -8], [170, 2], [140, 4]]);
const FRONT = bank(98, [[170, -6], [120, 8], [200, -14], [150, 10], [100, 6], [190, -12], [140, 2], [110, 10], [180, -8], [120, 4]]);

/** The layers between the two grounds, back to front. The last colour is always the ground below. */
const LAYERS: Record<Exclude<Kind, "clouds">, readonly (readonly [path: string, fill: string])[]> = {
  sunrise: [
    [`M0 ${FLOOR}Q720 -96 1440 ${FLOOR}z`, "var(--sun-soft)"],
    [`M0 ${FLOOR}Q720 -32 1440 ${FLOOR}z`, "var(--seam-to)"],
  ],
  waves: [
    [swell(44, 720, 34, 120), "var(--seam-surf)"],
    [swell(68, 600, 30, 330), "var(--sea)"],
    [swell(94, 820, 30, 60), "var(--seam-to)"],
  ],
  shore: [
    [swell(30, 760, 30, 200), "var(--seam-surf)"],
    [swell(48, 640, 26, 40), "var(--sea)"],
    [swell(70, 1500, 36, 865), "var(--white)"],
    [swell(78, 1500, 36, 865), "var(--sand)"],
    [swell(106, 1300, 20, 700), "var(--seam-to)"],
  ],
  beach: [
    [swell(40, 1100, 36, 260), "var(--sea)"],
    [swell(60, 1240, 34, 700), "var(--white)"],
    [swell(68, 1240, 34, 700), "var(--sand)"],
    [swell(106, 1000, 24, 420), "var(--seam-to)"],
  ],
};

/** The rear bank of cloud: what light looks like on the way into each ground. */
const HAZE: Partial<Record<Ground, string>> = { white: "var(--sea-soft)", sky: "var(--seam-mist)", night: "var(--night-2)", ink: "var(--seam-dusk)" };

export function Seam({ kind, from, to, tone }: { kind: Kind; from: Ground; to: Ground; tone?: string }) {
  const layers = kind === "clouds" ? [[REAR, HAZE[to] ?? "var(--white)"], [FRONT, "var(--seam-to)"]] as const : LAYERS[kind];
  return (
    <div className={`joy seam seam--${kind}`} data-header-tone={tone} aria-hidden="true"
      style={{ "--seam-from": `var(--ground-${from})`, "--seam-to": `var(--ground-${to})` } as CSSProperties}>
      <svg viewBox={`0 0 ${W} ${FLOOR}`} preserveAspectRatio="xMidYMax slice" focusable="false">
        {layers.slice(0, 2).map(([d, fill]) => <path key={d} d={d} fill={fill} />)}
      </svg>
      {/* Somebody is hiding behind the dune, as everywhere in the game. */}
      {kind === "shore" ? <span className="tile"><LogoEyes /></span> : null}
      {layers.length > 2 ? <svg viewBox={`0 0 ${W} ${FLOOR}`} preserveAspectRatio="xMidYMax slice" focusable="false">
        {layers.slice(2).map(([d, fill]) => <path key={d} d={d} fill={fill} />)}
      </svg> : null}
    </div>
  );
}

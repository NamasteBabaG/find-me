import React, { type ReactNode } from "react";
import { cloudlet } from "@/ui/cloudlet";

/**
 * A place on the home page's world carousel, drawn as a small storybook window into it: the same grammar as the
 * wizard's world emblems (WorldEmblem.tsx) — an arched window of sky, hills of the place's ground, the product's
 * cloudlet, and the landmark in rounded ink with its right side in shade
 * (light from the upper left).
 *
 * In every window someone is hiding: the brand's two eyes (LogoEyes) peek out of a doorway, a porthole, a
 * window or from behind a bush. That is the game in one glance, and a reason to look at all nine places
 * (Guy, 2026-12-01: the place icons did not make a parent or a child curious to go in).
 *
 * The paintings stay a surprise: nothing here is taken from a board. Decorative only.
 * CSS may move parts with stable classes (transform/opacity only): `place-scene__eyes`, `place-scene__look`,
 * `place-scene__float`, `place-scene__cloud`.
 */
const CLOUD = cloudlet(100);
const ARCH = "M14 102V56a46 46 0 0 1 92 0v46a8 8 0 0 1-8 8H22a8 8 0 0 1-8-8z";
const BASE = "V102a8 8 0 0 1-8 8H22a8 8 0 0 1-8-8z";
const LINE = { stroke: "var(--ink)", strokeWidth: 3, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const THIN = { ...LINE, strokeWidth: 2 } as const;
const MOVE = { transformBox: "fill-box", transformOrigin: "50% 50%" } as const;
const v = (token: string) => `var(--${token})`;

function Sky({ fill }: { fill: string }) {
  return <path d={ARCH} fill={v(fill)} />;
}

/** Ground along the bottom of the window: `top` runs from x=14 to x=106. */
function Hill({ fill, top }: { fill: string; top: string }) {
  return <path d={top + BASE} fill={v(fill)} />;
}

function Cloud({ x, y, w = 24, shade }: { x: number; y: number; w?: number; shade: string }) {
  return (
    <g className="place-scene__cloud" style={MOVE}>
      <g transform={`translate(${x} ${y}) scale(${w / 100})`}>
        <path d={CLOUD} transform="translate(-3 4)" fill={v(shade)} />
        <path d={CLOUD} fill={v("white")} />
      </g>
    </g>
  );
}

/** A four-point twinkle. */
function Twinkle({ x, y, r = 3, fill = "sun" }: { x: number; y: number; r?: number; fill?: string }) {
  const k = r * 0.28;
  return <path d={`M${x} ${y - r}L${x + k} ${y - k} ${x + r} ${y}l${-r + k} ${k}L${x} ${y + r}l${-k} ${-r + k}L${x - r} ${y}l${r - k} ${-k}z`} fill={v(fill)} />;
}

function Stars({ at }: { at: Array<[number, number, number?]> }) {
  return <>{at.map(([x, y, r = 0.9]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill={v("white")} />)}</>;
}

function Float({ x, y, turn = 0, children }: { x: number; y: number; turn?: number; children: ReactNode }) {
  return (
    <g className="place-scene__float" style={MOVE}>
      <g transform={`translate(${x} ${y})${turn ? ` rotate(${turn})` : ""}`}>{children}</g>
    </g>
  );
}

/** The brand's eyes (LogoEyes, 32-unit box) centred on x, y at scale s: someone is hiding here. */
function Peek({ x, y, s = 0.5 }: { x: number; y: number; s?: number }) {
  return (
    <g className="place-scene__eyes" style={MOVE}>
      <g transform={`translate(${x - 16 * s} ${y - 16 * s}) scale(${s})`}>
        <ellipse cx="10.5" cy="16" rx="6" ry="7.5" fill={v("white")} stroke={v("ink")} strokeWidth="2" />
        <ellipse cx="21.5" cy="16" rx="6" ry="7.5" fill={v("white")} stroke={v("ink")} strokeWidth="2" />
        <g className="place-scene__look">
          <circle cx="12.4" cy="17.4" r="2.9" fill={v("ink")} />
          <circle cx="23.4" cy="17.4" r="2.9" fill={v("ink")} />
          <circle cx="13.4" cy="16.3" r="0.9" fill={v("white")} />
          <circle cx="24.4" cy="16.3" r="0.9" fill={v("white")} />
        </g>
      </g>
    </g>
  );
}

/** A lit shape and its shaded right side, under one ink outline. */
function Lit({ d, shade, fill, dark, line = LINE }: { d: string; shade?: string; fill: string; dark?: string; line?: typeof LINE | typeof THIN }) {
  return (
    <>
      <path d={d} fill={v(fill)} />
      {shade && dark ? <path d={shade} fill={v(dark)} /> : null}
      <path d={d} fill="none" {...line} />
    </>
  );
}

function Palm({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M-2 0c1.5-11 1.5-22 0-32h4c1 10 1 21 2 32z" fill={v("sand")} {...THIN} />
      <path d="M0-32c-5-6-13-6-17-1 6 0 12 2 17 1zM0-32c5-7 13-7 17-2-6 0-12 1-17 2zM0-32c-1-8 3-13 9-14-2 6-5 10-9 14zM0-32c-8-1-12 3-13 9 4-4 9-6 13-9zM0-32c7-1 11 3 12 9-4-4-8-6-12-9z" fill={v("leaf")} {...THIN} />
    </g>
  );
}

const SCENES: Record<string, () => ReactNode> = {
  /* ── Journey ── */
  newyork: () => <>
    <Sky fill="lavender-soft" />
    <Cloud x={22} y={20} w={24} shade="lavender" />
    <Twinkle x={96} y={30} r={2.6} />
    <path d="M16 98V58h12v40M28 98V70h10v28" fill={v("lavender")} {...THIN} />
    <path d="M78 98V50h6v-8h10v8h6v48" fill={v("lavender")} {...THIN} />
    <path d="M89 42V30" fill="none" {...THIN} />
    <path d="M19 63h3v3h-3zM24 63h3v3h-3zM19 71h3v3h-3zM24 79h3v3h-3zM31 75h3v3h-3zM31 83h3v3h-3zM82 74h3v3h-3zM93 74h3v3h-3zM82 82h3v3h-3zM88 88h3v3h-3z" fill={v("sun")} />
    <rect x="82" y="56" width="14" height="11" rx="2" fill={v("night")} />
    <Peek x={89} y={61.5} s={0.44} />
    <path d="M45 98V84h22v14" fill={v("sand")} {...LINE} />
    <path d="M42 84h28v-5H42z" fill={v("white")} {...THIN} />
    <Lit d="M49 79c1-11 3-21 5-28h10c2 7 4 17 5 28z" shade="M59 51h5c2 7 4 17 5 28H59z" fill="aqua" dark="aqua-deep" />
    <path d="M55 60l-2 16M61 58l1 18" fill="none" stroke={v("aqua-deep")} strokeWidth="1.6" strokeLinecap="round" />
    <path d="M51 54l-4-24h6l3 22z" fill={v("aqua")} {...LINE} />
    <path d="M46 30h8l-1 4h-6z" fill={v("sun-deep")} {...THIN} />
    <path d="M50 29c-4-3-3-9 0-12 3 3 4 9 0 12z" fill={v("sun")} {...THIN} />
    <path d="M50 27c-1.5-1.5-1.2-4 0-6 1.2 2 1.5 4.5 0 6z" fill={v("coral")} />
    <path d="M63 58l7-3 3 10-7 3z" fill={v("aqua-soft")} {...THIN} />
    <circle cx="59" cy="45" r="5.5" fill={v("aqua")} {...LINE} />
    <path d="M53 41l-4-4M56 39l-2-5M59 38.5V33M62 39l2-5M65 41l4-4" fill="none" {...THIN} />
    <Hill fill="sea" top="M14 99c10-3 20-3 30 0s20 3 30 0 22-3 32 0" />
    <path d="M24 104c4-2 8-2 12 0M64 104c4-2 8-2 12 0" fill="none" stroke={v("white")} strokeWidth="2" strokeLinecap="round" />
  </>,
  amazon: () => <>
    <Sky fill="leaf-soft" />
    <Cloud x={62} y={20} w={26} shade="leaf-soft" />
    <Hill fill="leaf" top="M14 78c6-6 12-6 16-2 4-6 12-8 18-2 6-6 14-6 20 0 6-6 14-6 18 0 4-4 10-4 14 0" />
    <path d="M86 10c-2 10 2 20-2 30" fill="none" stroke={v("leaf-deep")} strokeWidth="2" strokeLinecap="round" />
    <path d="M84 22c-4-1-6 1-7 4 3 1 6 0 7-4zM86 32c4-1 6 1 7 4-3 1-6 0-7-4z" fill={v("leaf")} {...THIN} />
    <path d="M14 52c12 2 26 2 40-4" fill="none" {...LINE} />
    <path d="M33 51l-5 10 6-3z" fill={v("night-3")} {...THIN} />
    <ellipse cx="38" cy="43" rx="7" ry="10" transform="rotate(-15 38 43)" fill={v("night-3")} {...LINE} />
    <path d="M40 35c4 0 6 4 5 9-3-1-5-4-5-9z" fill={v("white")} />
    <path d="M44 34c8-3 16-2 20 2-6 3-14 4-20 2z" fill={v("sun")} {...LINE} />
    <path d="M58 34c3 0 5 1 6 2-2 1-4 1.5-6 1.5z" fill={v("coral")} />
    <circle cx="41.5" cy="34.5" r="2" fill={v("sun")} />
    <circle cx="42" cy="34.6" r="1" fill={v("ink")} />
    <Hill fill="sea" top="M14 96c16-4 30 4 46 0s30-6 46-2" />
    <path d="M30 101c6-2 12-2 18 0M70 99c6-2 10-2 16 0" fill="none" stroke={v("white")} strokeWidth="2" strokeLinecap="round" />
    <path d="M24 95c8 3 20 3 28 0l-3 4c-7 2-15 2-22 0z" fill={v("coral")} {...THIN} />
    <path d="M42 89l6 10" fill="none" {...THIN} />
    <Peek x={89} y={74} s={0.55} />
    <path d="M70 100c-1-10 6-20 16-22 8-2 16 2 20 8v14z" fill={v("leaf-deep")} {...LINE} />
    <path d="M80 92c4-4 8-6 12-6M92 98c2-4 6-6 10-6" fill="none" stroke={v("leaf")} strokeWidth="2" strokeLinecap="round" />
  </>,
  paris: () => <>
    <Sky fill="berry-soft" />
    <circle cx="84" cy="44" r="11" fill={v("sun")} />
    <Cloud x={18} y={24} w={24} shade="berry" />
    <Hill fill="lavender" top="M14 88l8-6 8 6 8-6 8 6 8-6 8 6 8-6 8 6 8-6 8 6 8-6 4 3" />
    <Hill fill="leaf" top="M14 99c24-3 60-3 92 0" />
    <Lit d="M36 100 46 76h16l10 24h-8c-2-7-5-11-10-11s-8 4-10 11z" shade="M54 76h8l10 24h-8c-2-7-5-11-10-11z" fill="sun" dark="sun-deep" />
    <path d="M42 76h24v-5H42z" fill={v("coral")} {...THIN} />
    <Lit d="M47 71l3-14h8l3 14z" shade="M54 57h4l3 14h-7z" fill="sun" dark="sun-deep" />
    <path d="M47 57h14v-4H47z" fill={v("coral")} {...THIN} />
    <Lit d="M50 53l3.2-22h1.6L58 53z" shade="M54 31h.8L58 53h-4z" fill="sun" dark="sun-deep" />
    <path d="M54 31V20" fill="none" {...THIN} />
    <path d="M44 92l6-10M64 92l-6-10M50 68l4-8M58 68l-4-8" fill="none" stroke={v("gold-edge")} strokeWidth="1.5" strokeLinecap="round" />
    <Peek x={27} y={86} s={0.55} />
    <path d="M14 100c0-9 7-16 15-14 4-2 10 0 12 6 2 2 2 6 0 8z" fill={v("leaf-deep")} {...LINE} />
  </>,
  marrakech: () => <>
    <Sky fill="coral-soft" />
    <circle cx="88" cy="30" r="9" fill={v("sun")} />
    <Cloud x={20} y={22} w={22} shade="coral-soft" />
    <Hill fill="sand" top="M14 90c14-6 28-6 42-2s30 2 50-4" />
    <path d="M30 44v-6h7v6zM42 44v-6h7v6zM54 44v-6h7v6zM66 44v-6h7v6zM78 44v-6h7v6z" fill={v("coral")} {...THIN} />
    <path d="M30 100V44h60v56z" fill={v("coral")} />
    <path d="M83 44h7v56h-7z" fill={v("coral-deep")} />
    <path d="M30 100V44h60v56" fill="none" {...LINE} />
    <path d="M34 50h48v5H34z" fill={v("sun")} {...THIN} />
    <path d="M41 100V76a19 19 0 1 1 38 0v24z" fill={v("sun")} {...THIN} />
    <path d="M47 100V77a13 13 0 1 1 26 0v23z" fill={v("night")} {...THIN} />
    <Peek x={60} y={80} s={0.62} />
    <Palm x={22} y={100} s={1} />
  </>,
  giza: () => <>
    <Sky fill="sun-soft" />
    <circle cx="84" cy="30" r="17" fill={v("sun")} opacity=".3" />
    <circle cx="84" cy="30" r="11" fill={v("sun")} />
    <path d="M26 30q3-3 6 0q3-3 6 0" fill="none" {...THIN} />
    <Hill fill="sand" top="M14 96c30-3 62-3 92 0" />
    <Lit d="M66 98l16-26 18 26z" shade="M82 72l18 26H86z" fill="sun" dark="sun-deep" line={THIN} />
    <Lit d="M18 98 50 44l34 54z" shade="M50 44l34 54H58z" fill="sun" dark="sun-deep" />
    <path d="M50 44l8 54" fill="none" {...THIN} />
    <path d="M32 82h14M28 90h18M38 72h10M44 62h6M62 82h10M66 90h12" fill="none" stroke={v("gold-edge")} strokeWidth="1.5" strokeLinecap="round" />
    <path d="M43 98V87a6 6 0 0 1 12 0v11z" fill={v("night")} {...THIN} />
    <Peek x={49} y={91} s={0.4} />
    <Palm x={98} y={100} s={0.6} />
  </>,
  tokyo: () => <>
    <Sky fill="aqua-soft" />
    <circle cx="84" cy="28" r="8" fill={v("coral")} />
    <path d="M26 98l28-30h12l28 30z" fill={v("lavender")} {...THIN} />
    <path d="M54 68h12l6.5 7-4.5-1.5-3 3-3-2.5-3 2.5-3-3-4.5 1.5z" fill={v("white")} {...THIN} />
    <path d="M14 28c8 0 16 2 24 8M26 30c2-4 6-6 10-6" fill="none" {...THIN} />
    {[[20, 26], [28, 33], [36, 25], [38, 38], [16, 34]].map(([x, y]) => <g key={`${x}-${y}`}><circle cx={x} cy={y} r="2.8" fill={v("berry")} /><circle cx={x} cy={y} r=".9" fill={v("white")} /></g>)}
    <Hill fill="sand" top="M14 99c26-3 62-3 92 0" />
    <Peek x={86} y={76} s={0.5} />
    <path d="M38 54h7v46h-7zM75 54h7v46h-7z" fill={v("coral")} />
    <path d="M42 54h3v46h-3zM79 54h3v46h-3z" fill={v("coral-deep")} />
    <path d="M38 54h7v46h-7zM75 54h7v46h-7z" fill="none" {...LINE} />
    <path d="M32 58h56v6H32z" fill={v("coral")} {...LINE} />
    <path d="M57 49h6v9h-6z" fill={v("coral-deep")} {...THIN} />
    <path d="M30 49h60v5H30z" fill={v("coral")} {...THIN} />
    <path d="M24 40c22 5 50 5 72 0l-3 8c-22 4-44 4-66 0z" fill={v("night-3")} {...LINE} />
  </>,
  greatwall: () => <>
    <Sky fill="gold-soft" />
    <circle cx="84" cy="58" r="10" fill={v("sun")} />
    <Hill fill="leaf-soft" top="M14 70l20-20 16 14 20-22 18 18 18-10" />
    <Hill fill="leaf" top="M14 78l16-22 14 16 18-26 20 26 14-12 10 10" />
    <Hill fill="leaf-deep" top="M14 96c20-8 44-10 60-6s22 2 32-2" />
    <path d="M14 90c14-2 22-8 30-16s18-16 30-14c10 2 20 4 32-2v9c-12 6-22 4-32 2-10-2-17 4-25 12s-19 16-35 18z" fill={v("white")} {...LINE} />
    <path d="M14 90c14-2 22-8 30-16s18-16 30-14c10 2 20 4 32-2" transform="translate(0 -3)" fill="none" stroke={v("ink")} strokeWidth="4" strokeDasharray="3 4" />
    <path d="M64 60V42h20v18" fill={v("sand")} {...LINE} />
    <Lit d="M60 42l14-10 14 10z" shade="M74 32l14 10H74z" fill="coral" dark="coral-deep" line={THIN} />
    <rect x="67" y="45" width="14" height="10" rx="2" fill={v("night")} />
    <Peek x={74} y={50} s={0.42} />
  </>,
  sydney: () => <>
    <Sky fill="sea-soft" />
    <Cloud x={20} y={18} w={26} shade="sea-soft" />
    <path d="M62 72c8-22 36-22 44 0" fill="none" {...THIN} />
    <path d="M60 74h46" fill="none" {...THIN} />
    <path d="M70 74v-10M78 74v-15M86 74v-16M94 74v-14M102 74v-6" fill="none" stroke={v("ink")} strokeWidth="1.2" />
    <Hill fill="sea" top="M14 84c10-2 20-2 30 0s20 2 30 0 22-2 32 0" />
    <path d="M16 86h62v-6H16z" fill={v("sand")} {...THIN} />
    {["M20 80c0-12 6-22 16-26l3 26z", "M34 80c0-16 7-30 20-34l4 34z", "M52 80c1-14 9-26 20-28l1 28z", "M68 80c1-8 5-14 12-16v16z"].map(d => <path key={d} d={d} fill={v("white")} {...LINE} />)}
    <path d="M36 57c-4 6-6 14-6 23M54 48c-6 9-9 20-9 32M72 54c-5 8-7 16-7 26" fill="none" stroke={v("sea")} strokeWidth="1.6" strokeLinecap="round" />
    <path d="M24 96c4-2 8-2 12 0M48 100c4-2 8-2 12 0" fill="none" stroke={v("white")} strokeWidth="2" strokeLinecap="round" />
    <Peek x={84} y={88} s={0.45} />
    <path d="M93 92V70" fill="none" {...THIN} />
    <path d="M94 71l9 17h-9z" fill={v("white")} {...THIN} />
    <path d="M74 91h26l-5 7H79z" fill={v("coral")} {...LINE} />
  </>,
  antarctica: () => <>
    <Sky fill="night-2" />
    <path d="M14 42c18-12 34 6 52-4s28-8 40-2" fill="none" stroke={v("aqua")} strokeWidth="7" strokeLinecap="round" opacity=".5" />
    <path d="M14 54c20-10 36 4 54-4s26-6 38-2" fill="none" stroke={v("leaf")} strokeWidth="5" strokeLinecap="round" opacity=".45" />
    <Stars at={[[26, 24], [42, 18, 1.1], [72, 20], [92, 30], [58, 30, 0.7], [34, 34, 0.7]]} />
    <Twinkle x={84} y={18} r={3} />
    <Hill fill="sea-soft" top="M14 78l12-10 10 6 14-16 16 14 12-8 14 8 14-6" />
    <Hill fill="white" top="M14 92c20-6 42-6 60-2s22 2 32-2" />
    <path d="M64 98a19 17 0 0 1 38 0z" fill={v("white")} />
    <path d="M86 81.6c9 2.2 15.4 8 16 16.4H86z" fill={v("sea-soft")} />
    <path d="M67 90h32M72 84h22M78 90v8M92 90v8M85 84v6" fill="none" stroke={v("sea")} strokeWidth="1.5" strokeLinecap="round" />
    <path d="M64 98a19 17 0 0 1 38 0z" fill="none" {...LINE} />
    <path d="M68 98v-9a7 7 0 0 1 14 0v9z" fill={v("night")} {...THIN} />
    <Peek x={75} y={92} s={0.4} />
    <path d="M30 98c-4-6-4-18 0-26 2-6 12-6 14 0 4 8 4 20 0 26z" fill={v("night-3")} {...LINE} />
    <path d="M33 96c-2-6-2-14 1-20 2-3 6-3 8 0 3 6 3 14 1 20z" fill={v("white")} />
    <circle cx="39" cy="74.5" r="1.7" fill={v("white")} />
    <circle cx="39.5" cy="74.8" r=".9" fill={v("ink")} />
    <path d="M42 77l5 1.5-5 1.5z" fill={v("sun")} {...THIN} />
    <path d="M31 99h5M39 99h5" fill="none" stroke={v("sun")} strokeWidth="2.5" strokeLinecap="round" />
  </>,

  /* ── Kingdom ── */
  castlegate: () => <>
    <Sky fill="lavender-soft" />
    <Cloud x={72} y={20} w={22} shade="lavender" />
    <Hill fill="lavender" top="M14 84c14-4 26-4 38-1s34 2 54-6" />
    <path d="M24 100V60h16v40M80 100V60h16v40" fill={v("white")} {...LINE} />
    <path d="M30 70a2 2 0 0 1 4 0v5h-4zM86 70a2 2 0 0 1 4 0v5h-4z" fill={v("night")} />
    <Lit d="M21.5 62 32 42l10.5 20z" shade="M32 42l10.5 20H32z" fill="sun" dark="sun-deep" />
    <Lit d="M77.5 62 88 42l10.5 20z" shade="M88 42l10.5 20H88z" fill="sun" dark="sun-deep" />
    <path d="M32 42V33M88 42V33" fill="none" {...THIN} />
    <path d="M32 33l8 3-8 3zM88 33l8 3-8 3z" fill={v("coral")} {...THIN} />
    <path d="M40 54v-6h7v6zM51 54v-6h7v6zM62 54v-6h7v6zM73 54v-6h7v6z" fill={v("white")} {...THIN} />
    <path d="M40 100V54h40v46" fill={v("white")} {...LINE} />
    <path d="M54 59h12v12l-6-4-6 4z" fill={v("coral")} {...THIN} />
    <path d="M48 100V84a12 12 0 0 1 24 0v16z" fill={v("night")} />
    <Peek x={60} y={89} s={0.55} />
    <path d="M53 77v23M58 73v27M63 73v27M67 76v24M48 88h24M48 95h24" fill="none" stroke={v("sun-deep")} strokeWidth="1.8" strokeLinecap="round" />
    <path d="M48 100V84a12 12 0 0 1 24 0v16" fill="none" {...THIN} />
    <Hill fill="grape" top="M14 99c18-3 36-4 54-3s28 2 38 3" />
  </>,
  fairyforest: () => <>
    <Sky fill="grape-soft" />
    <Twinkle x={24} y={30} r={3} />
    <Twinkle x={90} y={26} r={2.4} />
    <circle cx="80" cy="46" r="1.4" fill={v("sun")} />
    <circle cx="36" cy="44" r="1.2" fill={v("sun")} />
    <circle cx="22" cy="70" r="10" fill={v("lavender")} />
    <circle cx="98" cy="66" r="10" fill={v("lavender")} />
    <path d="M22 80v14M98 76v18" fill="none" {...THIN} />
    <Hill fill="leaf" top="M14 94c18-4 40-4 56-2s24 2 36 0" />
    <Lit d="M44 100c2-10 2-20 0-28h32c-2 8-2 18 0 28z" shade="M66 72h10c-2 8-2 18 0 28H66z" fill="white" dark="lavender-soft" />
    <Lit d="M28 74c0-20 14-34 32-34s32 14 32 34c-10 4-54 4-64 0z" shade="M60 40c18 0 32 14 32 34-6 2-18 3-32 3z" fill="coral" dark="coral-deep" />
    {[[42, 58, 3], [55, 49, 2.6], [71, 55, 3], [82, 66, 2.4], [47, 69, 2.2], [64, 66, 2]].map(([x, y, r]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill={v("white")} />)}
    <path d="M54 100V90a6 6 0 0 1 12 0v10z" fill={v("night")} {...THIN} />
    <Peek x={60} y={93.5} s={0.38} />
    <circle cx="71" cy="84" r="3" fill={v("sun")} {...THIN} />
    <path d="M30 100v-7h5v7z" fill={v("white")} {...THIN} />
    <path d="M26 93c0-6 3-9 6.5-9s6.5 3 6.5 9z" fill={v("sun")} {...THIN} />
    <path d="M86 100v-6h4v6z" fill={v("white")} {...THIN} />
    <path d="M83 94c0-4 2.5-7 5-7s5 3 5 7z" fill={v("berry")} {...THIN} />
  </>,
  dragoncave: () => <>
    <Sky fill="coral-soft" />
    <Cloud x={20} y={22} w={20} shade="coral-soft" />
    <Lit d="M14 100V74c8-20 24-36 44-38 22-2 40 14 48 32v32z" shade="M60 36c20 0 38 14 46 32v32H76c0-26-6-46-16-64z" fill="lavender" dark="grape" />
    <path d="M38 100c0-20 10-32 22-32s22 12 22 32z" fill={v("night")} {...THIN} />
    <Peek x={60} y={85} s={0.66} />
    <path d="M46 74l3 6 3-6M68 74l3 6 3-6" fill={v("white")} {...THIN} />
    {[[34, 98], [40, 96], [85, 97], [79, 99]].map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="3" fill={v("sun")} {...THIN} />)}
    <Float x={76} y={34} turn={-8}>
      <path d="M-6 4c-3 4-6 5.5-10 4" fill="none" {...LINE} strokeWidth={5.5} />
      <path d="M-6 4c-3 4-6 5.5-10 4" fill="none" stroke={v("leaf")} strokeWidth={2.5} strokeLinecap="round" />
      <path d="M-14.5 6-21 9.5l6 2.5z" fill={v("leaf")} {...THIN} />
      <path d="M-5-1C-6-6-5-10-2-13c4 1 8 4 9 9-2-.5-3.5.5-4 2-1-1.5-3-2-4.5-.5-1-1.5-2.5-1.5-3.5 1.5z" fill={v("leaf-deep")} {...THIN} />
      <ellipse cx="0" cy="3" rx="8.5" ry="6" fill={v("leaf")} {...LINE} />
      <path d="M5.5-9 2.5-16.5 12-10z" fill={v("sun")} {...THIN} />
      <path d="M4-2c-1-5 2-8.5 6-8.5 3 0 5 1.5 6 4l4 1c2 .5 2 4 0 4.5l-8 1.5c-4 .8-7-.5-8-2.5z" fill={v("leaf")} {...LINE} />
      <circle cx="10.5" cy="-5" r="1.5" fill={v("ink")} />
    </Float>
  </>,
  icepalace: () => <>
    <Sky fill="sea-soft" />
    {([[20, 30], [94, 34], [30, 50], [100, 54], [76, 22]] as const).map(([x, y]) => <path key={`${x}-${y}`} d={`M${x} ${y - 3}v6M${x - 2.6} ${y - 1.5}l5.2 3M${x - 2.6} ${y + 1.5}l5.2-3`} fill="none" stroke={v("sea")} strokeWidth="1.4" strokeLinecap="round" />)}
    <Hill fill="white" top="M14 86c16-4 30-4 46-1s30 2 46-3" />
    <Lit d="M26 100V66h14v34" shade="M35 66h5v34h-5z" fill="white" dark="sea-soft" />
    <Lit d="M80 100V66h14v34" shade="M89 66h5v34h-5z" fill="white" dark="sea-soft" />
    <Lit d="M24 66l9-18 9 18z" shade="M33 48l9 18h-9z" fill="aqua" dark="aqua-deep" />
    <Lit d="M78 66l9-18 9 18z" shade="M87 48l9 18h-9z" fill="aqua" dark="aqua-deep" />
    <Lit d="M44 100V52h32v48" shade="M66 52h10v48H66z" fill="white" dark="sea-soft" />
    <Lit d="M40 52l20-32 20 32z" shade="M60 20l20 32H60z" fill="aqua" dark="aqua-deep" />
    <path d="M60 20v-6" fill="none" {...THIN} />
    <Twinkle x={60} y={11} r={3} />
    <path d="M31 74a2 2 0 0 1 4 0v5h-4zM85 74a2 2 0 0 1 4 0v5h-4zM57 61a3 3 0 0 1 6 0v6h-6z" fill={v("sea")} />
    <path d="M51 100V86a9 9 0 0 1 18 0v14z" fill={v("night")} {...THIN} />
    <Peek x={60} y={90} s={0.48} />
    <Hill fill="white" top="M14 100c20-2 70-2 92 0" />
  </>,
  underwater: () => <>
    <Sky fill="sea-soft" />
    <path d="M34 10h9L28 74h-6zM64 10h7l-9 56h-6z" fill={v("white")} opacity=".45" />
    {[[30, 30, 2.4], [26, 22, 1.6], [92, 40, 2.8], [96, 30, 1.8], [78, 18, 1.4]].map(([x, y, r]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill={v("white")} stroke={v("sea")} strokeWidth="1.2" />)}
    <g transform="translate(34 50)">
      <path d="M-8 0c4-5 12-5 16 0-4 5-12 5-16 0z" fill={v("sun")} {...THIN} />
      <path d="M-8 0l-6-4v8z" fill={v("sun")} {...THIN} />
      <circle cx="3.5" cy="-.8" r="1" fill={v("ink")} />
    </g>
    <g transform="translate(84 60) scale(-1 1)">
      <path d="M-7 0c4-4 10-4 14 0-4 4-10 4-14 0z" fill={v("coral")} {...THIN} />
      <path d="M-7 0l-5-3.5v7z" fill={v("coral")} {...THIN} />
      <circle cx="3" cy="-.6" r="1" fill={v("ink")} />
    </g>
    <Hill fill="sand" top="M14 92c16-4 34-4 50-1s28 2 42-2" />
    <path d="M22 100c-4-8 4-14 0-22s4-14 0-20M29 100c-3-6 3-10 0-16s3-10 0-14" fill="none" stroke={v("leaf")} strokeWidth="3.5" strokeLinecap="round" />
    <path d="M94 100V84M94 90l-6-6M94 86l6-6M88 84v-4M100 80v-4" fill="none" stroke={v("coral")} strokeWidth="3.5" strokeLinecap="round" />
    <path d="M45 82l1-9h28l1 9z" fill={v("night")} />
    <Peek x={60} y={78} s={0.44} />
    <Lit d="M44 73c0-8 6-12 16-12s16 4 16 12z" shade="M60 61c10 0 16 4 16 12H60z" fill="coral" dark="coral-deep" />
    <Lit d="M44 100V82h32v18z" shade="M66 82h10v18H66z" fill="coral" dark="coral-deep" />
    <path d="M44 88h32M52 82v18M68 82v18M60 61v12" fill="none" stroke={v("sun-deep")} strokeWidth="2" />
    <path d="M57 85h6v6h-6z" fill={v("sun")} {...THIN} />
    <circle cx="80" cy="99" r="2.2" fill={v("sun")} />
    <circle cx="40" cy="99" r="2.2" fill={v("sun")} />
  </>,
  cloudcity: () => <>
    <Sky fill="sun-soft" />
    <Float x={28} y={34}>
      <path d="M-4 13l1.4 4.2M4 13l-1.4 4.2" fill="none" {...THIN} />
      <rect x="-4" y="17" width="8" height="6" rx="1.5" fill={v("sun-deep")} {...THIN} />
      <path d="M0-14c6.6 0 12 5 12 11.6 0 6-4.6 10-7 15.1H-5C-7.4 7.6-12 3.6-12-2.4-12-9-6.6-14 0-14z" fill={v("coral")} />
      <path d="M0-14c3.2 2.8 4.5 7.7 4.5 12.3 0 5.3-1.4 10.2-2.4 14.4h-4.2c-1-4.2-2.4-9.1-2.4-14.4 0-4.6 1.3-9.5 4.5-12.3z" fill={v("sun")} />
      <path d="M0-14c6.6 0 12 5 12 11.6 0 6-4.6 10-7 15.1H-5C-7.4 7.6-12 3.6-12-2.4-12-9-6.6-14 0-14z" fill="none" {...THIN} />
    </Float>
    <path d="M34 86V58h12v28M70 86V62h12v24" fill={v("lavender")} {...LINE} />
    <Lit d="M31.5 60 40 44l8.5 16z" shade="M40 44l8.5 16H40z" fill="sun" dark="sun-deep" line={THIN} />
    <Lit d="M67.5 64 76 48l8.5 16z" shade="M76 48l8.5 16H76z" fill="sun" dark="sun-deep" line={THIN} />
    <path d="M50 86V46h16v40" fill={v("lavender")} {...LINE} />
    <Lit d="M47 48 58 28l11 20z" shade="M58 28l11 20H58z" fill="sun" dark="sun-deep" />
    <path d="M38 66h4v6h-4zM74 70h4v6h-4z" fill={v("night")} />
    <rect x="53" y="55" width="10" height="9" rx="2" fill={v("night")} />
    <Peek x={58} y={59.5} s={0.38} />
    <Cloud x={18} y={74} w={42} shade="lavender" />
    <Cloud x={56} y={76} w={40} shade="lavender" />
    <Hill fill="white" top="M14 98c8-5 16-5 22 0 8-5 18-5 24 0 8-5 18-5 24 0 8-5 16-5 22-1" />
  </>,
  sweetworkshop: () => <>
    <Sky fill="berry-soft" />
    <Twinkle x={86} y={24} r={3} />
    <Hill fill="white" top="M14 97c26-3 66-3 92 0" />
    <path d="M24 100V72M96 100V78" fill="none" {...THIN} />
    <circle cx="24" cy="66" r="9" fill={v("sun")} {...THIN} />
    <path d="M19 66a5 5 0 0 1 10 0 3 3 0 0 1-6 0" fill="none" stroke={v("coral")} strokeWidth="2" strokeLinecap="round" />
    <circle cx="96" cy="72" r="7" fill={v("aqua")} {...THIN} />
    <path d="M92 72a4 4 0 0 1 8 0 2.4 2.4 0 0 1-4.8 0" fill="none" stroke={v("white")} strokeWidth="1.8" strokeLinecap="round" />
    <Lit d="M38 100l-4-28h52l-4 28z" shade="M66 72h20l-4 28H66z" fill="lavender" dark="grape" />
    <path d="M45 72l2 28M54 72l1 28M66 72l-1 28M75 72l-2 28" fill="none" stroke={v("lavender-deep")} strokeWidth="1.4" />
    <Lit d="M30 74c-4-8 2-14 10-13 0-9 10-14 18-10 6-8 18-6 21 3 9-1 15 7 11 16-14 4-46 4-60 4z" shade="M66 51c5 1 10 4 13 6 9-1 15 7 11 16-6 2-14 3-24 3z" fill="berry" dark="berry-deep" />
    <path d="M40 66l3-2M52 58l3 1M64 64l-2 3M74 60l3 2M46 72l2-3M80 68l3 1" fill="none" stroke={v("white")} strokeWidth="2" strokeLinecap="round" />
    <path d="M60 35c1-4 4-6 7-7" fill="none" {...THIN} />
    <circle cx="60" cy="40" r="5" fill={v("coral")} {...LINE} />
    <circle cx="60" cy="87" r="7" fill={v("night")} {...THIN} />
    <Peek x={60} y={87} s={0.4} />
  </>,
  giantlibrary: () => <>
    <Sky fill="gold-soft" />
    <Float x={34} y={26}>
      <path d="M-14 0c6-4 10-4 14 0 4-4 8-4 14 0v10c-6-4-10-4-14 0-4-4-8-4-14 0z" fill={v("white")} {...THIN} />
      <path d="M0 0v10M-10 3h6M4 3h6" fill="none" stroke={v("ink-3")} strokeWidth="1.2" strokeLinecap="round" />
    </Float>
    <Twinkle x={52} y={18} r={2.6} />
    <Hill fill="sand" top="M14 98c30 0 62 0 92 0" />
    <Lit d="M18 98V44h14v54z" shade="M28 44h4v54h-4z" fill="coral" dark="coral-deep" />
    <path d="M18 52h14M18 90h14" fill="none" stroke={v("sun")} strokeWidth="2" />
    <Lit d="M32 98V56h12v42z" shade="M40 56h4v42h-4z" fill="sea" dark="sea-deep" />
    <path d="M32 64h12M32 88h12" fill="none" stroke={v("white")} strokeWidth="2" />
    <rect x="44" y="64" width="14" height="34" fill={v("night")} />
    <Peek x={51} y={74} s={0.4} />
    <Lit d="M58 98l9-46 12 2.4-9 45.6z" shade="M75 53.6l4 .8-9 45.6-4-.8z" fill="grape" dark="lavender-deep" />
    <Lit d="M78 98V40h14v58z" shade="M88 40h4v58h-4z" fill="leaf" dark="leaf-deep" />
    <path d="M78 48h14M78 92h14" fill="none" stroke={v("sun")} strokeWidth="2" />
    <Lit d="M92 98V58h12v40z" shade="M100 58h4v40h-4z" fill="sun" dark="sun-deep" />
  </>,
  nightcarnival: () => <>
    <Sky fill="night-2" />
    <Stars at={[[24, 26], [40, 18, 1.1], [62, 22], [30, 40, 0.7], [56, 36, 0.7]]} />
    <path d="M86 18a9 9 0 1 0 8 14 7 7 0 1 1-8-14z" fill={v("sun-soft")} />
    <path d="M82 60l-11 40M82 60l11 40" fill="none" stroke={v("white")} strokeWidth="2.5" strokeLinecap="round" />
    <circle cx="82" cy="60" r="21" fill="none" stroke={v("white")} strokeWidth="2.5" />
    <path d="M82 39v42M61 60h42M67 45l30 30M97 45 67 75" fill="none" stroke={v("white")} strokeWidth="1.2" opacity=".8" />
    {[[82, 39, "coral"], [97, 45, "sun"], [103, 60, "aqua"], [97, 75, "lavender"], [82, 81, "coral"], [67, 75, "sun"], [61, 60, "aqua"], [67, 45, "lavender"]].map(([x, y, c]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="3.6" fill={v(String(c))} />)}
    <circle cx="82" cy="60" r="3" fill={v("sun")} />
    <path d="M14 44c20 10 40 10 56 2" fill="none" stroke={v("white")} strokeWidth="1" opacity=".6" />
    {[[20, 47], [30, 50.5], [40, 52.4], [50, 52.6], [60, 51], [68, 47.5]].map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.7" fill={v("sun")} />)}
    <Hill fill="grape" top="M14 98c30-3 62-3 92 0" />
    <path d="M22 100V80h44v20z" fill={v("white")} {...LINE} />
    <path d="M30 80h6v20h-6zM48 80h6v20h-6z" fill={v("coral")} />
    <path d="M18 80l26-26 26 26z" fill={v("white")} />
    <path d="M44 54 30 80h8zM44 54l6 26h8z" fill={v("coral")} />
    <path d="M18 80l26-26 26 26z" fill="none" {...LINE} />
    <path d="M22 100V80h44v20" fill="none" {...LINE} />
    <path d="M44 54v-8" fill="none" {...THIN} />
    <path d="M44 46l7 3-7 3z" fill={v("sun")} {...THIN} />
    <path d="M36 100l8-17 8 17z" fill={v("night")} {...THIN} />
    <Peek x={44} y={93} s={0.36} />
  </>,

  /* ── Time travel ── */
  dinovalley: () => <>
    <Sky fill="lime-soft" />
    <Cloud x={70} y={18} w={22} shade="ink-4" />
    <Lit d="M58 86l14-34h12l16 34z" shade="M78 52h6l16 34H80z" fill="coral" dark="coral-deep" line={THIN} />
    <path d="M72 52h12l-2 4-3-2-3 3-2-3z" fill={v("sun")} />
    <Hill fill="leaf" top="M14 84c16-6 32-6 46-2s30 2 46-4" />
    <path d="M70 98C69 86 66 76 64 68c-3-1-7-3-7-7 0-5 4-9 9-9s8 4 8 9c1 7 3 13 8 15 8-2 18 2 22 18z" fill={v("leaf")} {...LINE} />
    <path d="M78 98c4-10 12-14 22-12l4 12z" fill={v("leaf-deep")} />
    <path d="M70 98C69 86 66 76 64 68c-3-1-7-3-7-7 0-5 4-9 9-9s8 4 8 9c1 7 3 13 8 15 8-2 18 2 22 18" fill="none" {...LINE} />
    <circle cx="66.5" cy="58" r="1.5" fill={v("ink")} />
    <path d="M59.5 63c1.3.9 2.7.9 4 0" fill="none" {...THIN} strokeWidth={1.6} />
    <circle cx="86" cy="82" r="2.4" fill={v("lime")} />
    <circle cx="93" cy="86" r="1.8" fill={v("lime")} />
    <Hill fill="leaf-deep" top="M14 99c20-4 44-4 60-2s22 2 32-1" />
    <path d="M18 100c2-8 6-14 12-16M18 100c-1-6-3-10-6-12" fill="none" stroke={v("leaf")} strokeWidth="3" strokeLinecap="round" />
    <Peek x={40} y={83} s={0.42} />
    <path d="M31 86c-1 8 3 13 9 13s10-5 9-13l-3-3-3 3-3-3-3 3-3-3z" fill={v("white")} {...THIN} />
    <g transform="rotate(-18 40 74)">
      <path d="M31 76c0-7 4-12 9-12s9 5 9 12l-3-2-3 3-3-3-3 3-3-3z" fill={v("white")} {...THIN} />
    </g>
    <circle cx="36" cy="93" r="1.6" fill={v("lime")} />
    <circle cx="44" cy="92" r="1.2" fill={v("lime")} />
  </>,
  pyramids: () => <>
    <Sky fill="coral-soft" />
    <circle cx="84" cy="30" r="10" fill={v("sun")} />
    <path d="M30 32q3-3 6 0q3-3 6 0" fill="none" {...THIN} />
    <Hill fill="sand" top="M14 98c30-2 62-2 92 0" />
    <Lit d="M22 98V88h8v-8h8v-8h8v-8h16v8h8v8h8v8h8v10z" shade="M54 64h8v8h8v8h8v8h8v10H54z" fill="sun" dark="sun-deep" />
    <path d="M30 88h48M38 80h32M46 72h16" fill="none" stroke={v("gold-edge")} strokeWidth="1.5" />
    <Palm x={18} y={100} s={0.7} />
    <Peek x={83} y={83} s={0.42} />
    <Lit d="M75 96V86h16v10z" shade="M86 86h5v10h-5z" fill="sand" dark="sun-deep" />
    <path d="M71 98h26" fill="none" {...LINE} />
    <path d="M75 91c-6 0-10 2-14 4" fill="none" {...THIN} />
  </>,
  tournament: () => <>
    <Sky fill="sea-soft" />
    <path d="M14 26c20 8 40 10 60 6s22-4 32-2" fill="none" {...THIN} />
    {[[20, 28.5, "coral"], [30, 31, "sun"], [40, 32.5, "aqua"], [50, 33.5, "coral"], [60, 33.4, "sun"], [70, 32.8, "aqua"], [80, 31.5, "coral"], [90, 30, "sun"], [100, 29.5, "aqua"]].map(([x, y, c]) => <path key={`${x}`} d={`M${Number(x) - 3.5} ${y}l3.5 8 3.5-8z`} fill={v(String(c))} {...THIN} strokeWidth={1.4} />)}
    <Hill fill="leaf" top="M14 96c26-3 66-3 92 0" />
    <path d="M26 98 94 42M94 98 26 42" fill="none" stroke={v("ink")} strokeWidth="6" strokeLinecap="round" />
    <path d="M26 98 94 42" fill="none" stroke={v("sun")} strokeWidth="3" strokeLinecap="round" />
    <path d="M94 98 26 42" fill="none" stroke={v("coral")} strokeWidth="3" strokeLinecap="round" />
    <path d="M60 48c-4-10 2-18 12-20-2 6 0 10 4 12-4 2-10 4-16 8z" fill={v("coral")} {...THIN} />
    <Lit d="M42 96V68c0-12 8-20 18-20s18 8 18 20v28z" shade="M62 48.2c9 1 16 9 16 19.8v28H62z" fill="white" dark="ink-4" />
    <path d="M60 48v20" fill="none" {...THIN} />
    <rect x="46" y="69" width="28" height="9" rx="3" fill={v("night")} />
    <Peek x={60} y={73.5} s={0.42} />
    {[52, 56, 64, 68].map(x => <circle key={x} cx={x} cy="87" r="1.2" fill={v("ink")} />)}
  </>,
  piratecove: () => <>
    <Sky fill="aqua-soft" />
    <Cloud x={16} y={18} w={22} shade="aqua" />
    <path d="M78 90c4-8 22-8 28 0z" fill={v("sand")} {...THIN} />
    <Palm x={94} y={88} s={0.75} />
    <Hill fill="sea" top="M14 88c10-2 20-2 30 0s20 2 30 0 22-2 32 0" />
    <path d="M50 82V30M66 82V44" fill="none" {...LINE} />
    <path d="M51 34c10 2 14 10 12 22H51zM51 60c12 2 16 10 14 20H51z" fill={v("white")} {...LINE} />
    <path d="M67 46c7 2 9 8 8 16h-8z" fill={v("white")} {...THIN} />
    <path d="M50 30h12l-3 3 3 3H50z" fill={v("night")} {...THIN} />
    <Twinkle x={55} y={33} r={2} fill="white" />
    <Lit d="M24 82h52l-6 14H32z" shade="M56 82h20l-6 14H56z" fill="coral" dark="coral-deep" />
    <path d="M27 87h46" fill="none" stroke={v("sun")} strokeWidth="2" />
    <circle cx="42" cy="90" r="5.6" fill={v("night")} {...THIN} />
    <Peek x={42} y={90} s={0.36} />
    <path d="M18 100c4-2 8-2 12 0M60 102c4-2 8-2 12 0" fill="none" stroke={v("white")} strokeWidth="2" strokeLinecap="round" />
  </>,
  wildwest: () => <>
    <Sky fill="sun-soft" />
    <circle cx="26" cy="28" r="9" fill={v("sun")} />
    <path d="M78 26q3-3 6 0q3-3 6 0" fill="none" {...THIN} />
    <Hill fill="coral" top="M14 80h8l4-14h16l4 14h20l4-10h14l4 10h18" />
    <Hill fill="sand" top="M14 96c26-3 66-3 92 0" />
    <path d="M23 98V70a4 4 0 0 1 8 0v28z" fill={v("leaf")} {...LINE} />
    <path d="M23 86h-4a4 4 0 0 1-4-4v-6a2 2 0 0 1 4 0v5h4M31 82h4a3 3 0 0 0 3-3v-6a2 2 0 0 0-4 0v4h-3" fill={v("leaf")} {...THIN} />
    <Lit d="M46 98V52h40v46z" shade="M78 52h8v46h-8z" fill="coral" dark="coral-deep" />
    <path d="M52 56h28v8H52z" fill={v("white")} {...THIN} />
    <Twinkle x={66} y={60} r={2.4} fill="coral" />
    <path d="M42 72h48l-4 6H46z" fill={v("sun-deep")} {...THIN} />
    <path d="M49 78v20M83 78v20" fill="none" {...THIN} />
    <path d="M58 98V80h16v18z" fill={v("night")} />
    <Peek x={66} y={84} s={0.42} />
    <path d="M58 86h7.5v8H58zM66.5 86H74v8h-7.5z" fill={v("sun")} {...THIN} />
  </>,
  steamrail: () => <>
    <Sky fill="leaf-soft" />
    <Cloud x={20} y={34} w={18} shade="ink-4" />
    <Cloud x={32} y={20} w={24} shade="ink-4" />
    <Hill fill="leaf" top="M14 82c16-8 30-8 44-2s30 4 48-4" />
    <Hill fill="sand" top="M14 96c30-1 62-1 92 0" />
    <path d="M14 99h92" fill="none" {...THIN} />
    <Lit d="M24 76h40v14H24z" shade="M24 84h40v6H24z" fill="sea" dark="sea-deep" />
    <path d="M30 76V62h8v14z" fill={v("night-3")} {...LINE} />
    <path d="M28 62h12v-4H28z" fill={v("night-3")} {...THIN} />
    <path d="M45 76a5 5 0 0 1 10 0z" fill={v("sun")} {...THIN} />
    <Lit d="M64 90V60h22v30z" shade="M80 60h6v30h-6z" fill="coral" dark="coral-deep" />
    <path d="M62 60h26v-5H62z" fill={v("coral-deep")} {...THIN} />
    <rect x="68" y="64" width="13" height="11" rx="2" fill={v("night")} />
    <Peek x={74.5} y={69.5} s={0.44} />
    <path d="M24 90l-6 6h8z" fill={v("sun")} {...THIN} />
    {[[32, 93, 6], [48, 93, 6], [75, 92, 7]].map(([x, y, r]) => <g key={x}><circle cx={x} cy={y} r={r} fill={v("sun")} {...LINE} /><circle cx={x} cy={y} r="1.6" fill={v("ink")} /></g>)}
    <path d="M32 93h43" fill="none" {...THIN} />
  </>,
  futurecity: () => <>
    <Sky fill="night-2" />
    <Stars at={[[24, 24], [38, 16, 1.1], [70, 20], [92, 28], [84, 44, 0.7], [28, 44, 0.7]]} />
    <Float x={84} y={34}>
      <path d="M-12 2c2-6 8-8 12-8s10 2 12 8z" fill={v("coral")} {...THIN} />
      <path d="M-6-1c1-3 3-4 6-4" fill="none" stroke={v("white")} strokeWidth="1.4" strokeLinecap="round" />
      <path d="M-14 2h28v4h-28z" fill={v("white")} {...THIN} />
      <path d="M-9 9.5h18" fill="none" stroke={v("aqua")} strokeWidth="2.4" strokeLinecap="round" opacity=".85" />
    </Float>
    <Lit d="M22 100V56h14v44" shade="M32 56h4v44h-4z" fill="sea" dark="sea-deep" />
    <Lit d="M70 100V62h16v38" shade="M82 62h4v38h-4z" fill="aqua" dark="aqua-deep" />
    <Lit d="M86 100V74h14v26" shade="M96 74h4v26h-4z" fill="sea" dark="sea-deep" />
    <Lit d="M44 100V34l8-10 8 10v66" shade="M52 24l8 10v66h-8z" fill="lavender" dark="lavender-deep" />
    <path d="M52 24V14" fill="none" {...THIN} />
    <circle cx="52" cy="13" r="2" fill={v("sun")} />
    <circle cx="52" cy="50" r="6.4" fill={v("night")} {...THIN} />
    <Peek x={52} y={50} s={0.38} />
    <path d="M26 64h6M26 72h6M26 80h6M74 70h8M74 78h8M90 82h6M90 90h6M48 70h8M48 80h8" fill="none" stroke={v("sun")} strokeWidth="2.4" strokeLinecap="round" />
    <Hill fill="night-3" top="M14 99c30-1 62-1 92 0" />
  </>,
  robotlab: () => <>
    <Sky fill="lavender-soft" />
    <circle cx="26" cy="30" r="9" fill="none" stroke={v("sun")} strokeWidth="4" strokeDasharray="3.2 3.6" />
    <circle cx="26" cy="30" r="6.5" fill={v("sun")} {...THIN} />
    <circle cx="26" cy="30" r="2.2" fill={v("lavender-soft")} />
    <circle cx="94" cy="40" r="7" fill="none" stroke={v("aqua")} strokeWidth="3.4" strokeDasharray="2.6 3" />
    <circle cx="94" cy="40" r="5" fill={v("aqua")} {...THIN} />
    <circle cx="94" cy="40" r="1.6" fill={v("lavender-soft")} />
    <Hill fill="lavender" top="M14 96c30 0 62 0 92 0" />
    <path d="M52 98V88M68 98V88" fill="none" stroke={v("ink")} strokeWidth="4" strokeLinecap="round" />
    <path d="M47 99h10M63 99h10" fill="none" {...LINE} />
    <path d="M44 70c-8 2-12 8-12 14M76 70c8-2 12-8 12-16" fill="none" {...LINE} />
    <circle cx="32" cy="86" r="3.4" fill={v("sun")} {...THIN} />
    <circle cx="88" cy="52" r="3.4" fill={v("sun")} {...THIN} />
    <rect x="44" y="64" width="32" height="24" rx="4" fill={v("sea")} {...LINE} />
    <rect x="50" y="70" width="20" height="12" rx="2" fill={v("white")} {...THIN} />
    <circle cx="55" cy="76" r="2" fill={v("coral")} />
    <circle cx="60.5" cy="76" r="2" fill={v("sun")} />
    <circle cx="66" cy="76" r="2" fill={v("leaf")} />
    <path d="M60 64v-4" fill="none" {...LINE} />
    <rect x="36" y="44" width="4" height="9" rx="1.5" fill={v("coral")} {...THIN} />
    <rect x="80" y="44" width="4" height="9" rx="1.5" fill={v("coral")} {...THIN} />
    <rect x="40" y="36" width="40" height="24" rx="8" fill={v("white")} {...LINE} />
    <rect x="46" y="41" width="28" height="14" rx="4" fill={v("night")} />
    <Peek x={60} y={48} s={0.5} />
    <path d="M60 36v-7" fill="none" {...THIN} />
    <circle cx="60" cy="26" r="3" fill={v("sun")} {...THIN} />
  </>,
  beyondstars: () => <>
    <Sky fill="night-2" />
    <Stars at={[[50, 18, 1.1], [64, 30], [92, 22], [98, 48, 0.7], [44, 58, 0.7], [20, 64]]} />
    <Twinkle x={86} y={36} r={3} />
    <circle cx="30" cy="38" r="11" fill={v("lavender")} {...THIN} />
    <path d="M22 33c3-3 8-4 12-3" fill="none" stroke={v("white")} strokeWidth="1.6" strokeLinecap="round" opacity=".7" />
    <ellipse cx="30" cy="38" rx="18" ry="5" transform="rotate(-20 30 38)" fill="none" stroke={v("sun")} strokeWidth="2.6" />
    <Hill fill="lavender" top="M14 94c20-6 44-6 60-2s22 2 32-2" />
    <ellipse cx="32" cy="100" rx="6" ry="2" fill={v("grape")} />
    <ellipse cx="86" cy="98" rx="4" ry="1.4" fill={v("grape")} />
    <Float x={68} y={54} turn={18}>
      <path d="M-5 8c0 6 3 10 5 14 2-4 5-8 5-14z" fill={v("sun")} {...THIN} />
      <path d="M-2.5 8c0 4 1.5 7 2.5 9 1-2 2.5-5 2.5-9z" fill={v("coral")} />
      <path d="M-9 0l-7 12h7zM9 0l7 12h-7z" fill={v("coral")} {...THIN} />
      <path d="M0-26c8 6 11 18 9 34H-9c-2-16 1-28 9-34z" fill={v("white")} {...LINE} />
      <path d="M0-26c4 3 6.5 7 7.5 11h-15c1-4 3.5-8 7.5-11z" fill={v("coral")} {...THIN} />
      <circle cx="0" cy="-4" r="6.4" fill={v("night")} {...THIN} />
      <Peek x={0} y={-4} s={0.38} />
    </Float>
  </>,
};

function Fallback() {
  return <>
    <Sky fill="sun-soft" />
    <Cloud x={22} y={26} shade="sun" />
    <Hill fill="lime-soft" top="M14 86c20 0 34-6 52-6s28 3 40 1" />
    <Hill fill="leaf" top="M14 96c14-5 30-7 44-4s30 6 48 1" />
    <path d="M48 98V72a12 12 0 0 1 24 0v26z" fill={v("night")} {...THIN} />
    <Peek x={60} y={80} s={0.55} />
  </>;
}

export function hasPlaceScene(place: string): boolean {
  return Object.hasOwn(SCENES, place);
}

/** The window, clipped to its arch. (No spark on its shoulder: the card puts the place number there.) */
export function PlaceScene({ place }: { place: string }) {
  const Scene = hasPlaceScene(place) ? SCENES[place]! : Fallback;
  // Stable per place: the same place twice on one page draws the same clip.
  const clip = `place-scene-${place.replace(/[^a-z0-9-]/gi, "")}`;
  return (
    <svg className={`place-scene place-scene--${place}`} viewBox="12 8 96 104" aria-hidden="true" focusable="false">
      <defs><clipPath id={clip}><path d={ARCH} /></clipPath></defs>
      <g clipPath={`url(#${clip})`}><Scene /></g>
      <path d={ARCH} fill="none" stroke={v("ink")} strokeOpacity=".12" strokeWidth="1.5" />
    </svg>
  );
}

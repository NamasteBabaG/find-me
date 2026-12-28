import React, { useId, type ReactNode } from "react";

// What every die-cut sticker shares: the soft sky, the white paper rim, the ink, the eyes and the spark.
const ink = "var(--ink)";
const gold = "var(--sun)";

export function Spark({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return <path transform={`translate(${x} ${y}) scale(${s})`} fill={gold} strokeWidth="2.6" d="M0-12Q2-2 10 0 2 2 0 12-2 2-10 0-2-2 0-12Z" />;
}

export function Eyes({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return <g transform={`translate(${x} ${y}) scale(${s})`}>
    {[-8, 8].map(cx => <g key={cx}>
      <ellipse cx={cx} cy="0" rx="8.6" ry="11" fill="white" strokeWidth="3.3" />
      <circle cx={cx+2} cy="-1" r="4.8" fill={ink} stroke="none" />
      <circle cx={cx+3.4} cy="-3.1" r="1.6" fill="white" stroke="none" />
    </g>)}
  </g>;
}

export function StickerFrame({ className, sky, children }: { className: string; sky: readonly [string, string]; children: ReactNode }) {
  const id = useId();
  return (
    <svg className={className} viewBox="0 0 168 144" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor={sky[0]}/><stop offset="1" stopColor={sky[1]}/>
        </linearGradient>
        <filter id={id+"-cut"} x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
          <feMorphology in="SourceAlpha" operator="dilate" radius="4" />
          <feGaussianBlur stdDeviation="1.5" />
          <feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 15 -6" />
          <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      <g filter={`url(#${id}-cut)`} stroke={ink} strokeWidth="3.6" fill="none" strokeLinejoin="round" strokeLinecap="round">
        <path d="M24 91C15 54 42 20 82 23C121 16 150 53 143 92Q138 123 90 123Q31 127 24 91Z" fill={`url(#${id})`} stroke="none"/>
        {children}
      </g>
    </svg>
  );
}

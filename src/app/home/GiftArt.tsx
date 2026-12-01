import React from "react";

/**
 * The gift on the home page: a wrapped present drawn in three quarters, in coral paper with white candy stripes and
 * the game's gold ribbon (sun stripes under a gold ribbon lost the ribbon), lit from the upper left, with the child's name on a tag tied to the bow. Just a gift,
 * no interface around it (Guy, 2026-12-01). Decorative: the section's words say what it is.
 *
 * Geometry: an isometric box, slope 0.447 (34 over 76). Body corners L(44,112) F(120,146) R(196,112), 70 tall;
 * the lid overhangs by 8 and is 22 thick. The ribbon runs through x 74–90 and x 150–166 on the two front faces and
 * crosses on the lid at (120,94), where the bow sits.
 */
const K = 0.447;
const STRIPE = (id: string, matrix: string) => (
  <pattern id={id} width="18" height="18" patternUnits="userSpaceOnUse" patternTransform={`${matrix} rotate(45)`}>
    <rect width="18" height="18" fill="var(--coral)" />
    <rect width="6" height="18" fill="#fff" opacity=".55" />
  </pattern>
);

function Spark({ x, y, r, className = "gift-art__spark" }: { x: number; y: number; r: number; className?: string }) {
  const k = r * 0.28;
  return <path className={className} d={`M${x} ${y - r}L${x + k} ${y - k} ${x + r} ${y}l${-r + k} ${k}L${x} ${y + r}l${-k} ${-r + k}L${x - r} ${y}l${r - k} ${-k}z`} fill="var(--gold)" />;
}

export function GiftArt({ name }: { name: string }) {
  return (
    <svg className="gift-art" viewBox="0 0 240 250" aria-hidden="true" focusable="false">
      <defs>
        {STRIPE("gift-art-left", `matrix(1 ${K} 0 1 0 0)`)}
        {STRIPE("gift-art-right", `matrix(1 ${-K} 0 1 0 0)`)}
        {STRIPE("gift-art-top", `matrix(1 ${K} 1 ${-K} 0 0)`)}
        <linearGradient id="gift-art-gold" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--gold-light)" />
          <stop offset=".45" stopColor="var(--gold)" />
          <stop offset="1" stopColor="var(--gold-deep)" />
        </linearGradient>
        <linearGradient id="gift-art-gold-side" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="var(--gold)" />
          <stop offset="1" stopColor="var(--gold-deep)" />
        </linearGradient>
        <linearGradient id="gift-art-sheen" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".22" />
          <stop offset=".5" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#17162b" stopOpacity=".08" />
        </linearGradient>
        <radialGradient id="gift-art-floor">
          <stop offset="0" stopColor="#17162b" stopOpacity=".28" />
          <stop offset="1" stopColor="#17162b" stopOpacity="0" />
        </radialGradient>
      </defs>

      <ellipse cx="120" cy="222" rx="96" ry="16" fill="url(#gift-art-floor)" />

      {/* Body: the lit left face, the shaded right face, the ribbon down each, the lid's shadow along the top. */}
      <path d="M44 112L120 146V216L44 182Z" fill="url(#gift-art-left)" />
      <path d="M44 112L120 146V216L44 182Z" fill="url(#gift-art-sheen)" />
      <path d="M120 146L196 112V182L120 216Z" fill="url(#gift-art-right)" />
      <path d="M120 146L196 112V182L120 216Z" fill="#17162b" opacity=".26" />
      <path d="M74 125.4L90 132.6V202.6L74 195.4Z" fill="url(#gift-art-gold)" />
      <path d="M150 132.6L166 125.4V195.4L150 202.6Z" fill="url(#gift-art-gold-side)" />
      <path d="M150 132.6L166 125.4V195.4L150 202.6Z" fill="#17162b" opacity=".14" />
      <path d="M44 112L120 146V158L44 124ZM120 146L196 112V124L120 158Z" fill="#17162b" opacity=".14" />
      <path d="M120 146V216" stroke="#fff" strokeOpacity=".35" strokeWidth="1.5" />
      <path d="M74 125.4V195.4M90 132.6V202.6M150 132.6V202.6M166 125.4V195.4" stroke="var(--gold-edge)" strokeOpacity=".55" strokeWidth="1" />

      {/* Lid. */}
      <path d="M36 90.4L120 128V150L36 112.4Z" fill="url(#gift-art-left)" />
      <path d="M36 90.4L120 128V150L36 112.4Z" fill="#fff" opacity=".08" />
      <path d="M120 128L204 90.4V112.4L120 150Z" fill="url(#gift-art-right)" />
      <path d="M120 128L204 90.4V112.4L120 150Z" fill="#17162b" opacity=".24" />
      <path d="M36 90.4L120 128L204 90.4L120 52.8Z" fill="url(#gift-art-top)" />
      <path d="M36 90.4L120 128L204 90.4L120 52.8Z" fill="#fff" opacity=".16" />
      <path d="M74 107.4L90 114.6V136.6L74 129.4Z" fill="url(#gift-art-gold)" />
      <path d="M150 114.6L166 107.4V129.4L150 136.6Z" fill="url(#gift-art-gold-side)" />
      <path d="M150 114.6L166 107.4V129.4L150 136.6Z" fill="#17162b" opacity=".14" />
      <path d="M150 114.6L166 107.4L82 69.8L66 77Z" fill="var(--gold-deep)" />
      <path d="M74 107.4L90 114.6L174 77L158 69.8Z" fill="var(--gold)" />
      <path d="M74 107.4V129.4M90 114.6V136.6M150 114.6V136.6M166 107.4V129.4" stroke="var(--gold-edge)" strokeOpacity=".55" strokeWidth="1" />
      <path d="M36 90.4L120 128L204 90.4" fill="none" stroke="#fff" strokeOpacity=".45" strokeWidth="1.5" strokeLinejoin="round" />

      {/* The bow: two loops with their hollows in shade, two tails, the knot. */}
      <path d="M114 98L98 132L108 127L112 138L121 101Z" fill="var(--gold-deep)" />
      <path d="M126 98L144 130L134 126L131 137L119 101Z" fill="var(--gold)" />
      <path d="M120 93C100 62 64 54 68 79C71 98 101 101 120 93Z" fill="url(#gift-art-gold)" stroke="var(--gold-edge)" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M117 91C102 71 81 66 83 81C85 92 102 95 117 91Z" fill="var(--gold-edge)" opacity=".45" />
      <path d="M120 93C140 62 176 54 172 79C169 98 139 101 120 93Z" fill="url(#gift-art-gold)" stroke="var(--gold-edge)" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M123 91C138 71 159 66 157 81C155 92 138 95 123 91Z" fill="var(--gold-edge)" opacity=".5" />
      <path d="M76 70C82 63 92 62 100 68" fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="3" strokeLinecap="round" />
      <ellipse cx="120" cy="94" rx="11" ry="9" fill="var(--gold-deep)" stroke="var(--gold-edge)" strokeWidth="1.2" />
      <ellipse cx="117" cy="91" rx="4.5" ry="3" fill="#fff" opacity=".55" />

      {/* A tag tied to the knot, with the child's name. */}
      <path d="M121 99C136 112 142 126 146 142" fill="none" stroke="var(--gold-edge)" strokeWidth="1.6" strokeLinecap="round" />
      <g transform="translate(140 138) rotate(12)">
        <path d="M3 14L14 3H92A9 9 0 0 1 101 12V40A9 9 0 0 1 92 49H14L3 38Z" fill="#17162b" opacity=".14" transform="translate(3 5)" />
        <path d="M3 14L14 3H92A9 9 0 0 1 101 12V40A9 9 0 0 1 92 49H14L3 38Z" fill="var(--white)" />
        <circle cx="13" cy="26" r="3.5" fill="var(--paper-2)" stroke="var(--ink-4)" strokeWidth="1" />
        <text x="59" y="32" textAnchor="middle" fontSize="18" className="gift-art__name">{name}</text>
      </g>

      <Spark x={30} y={48} r={11} />
      <Spark x={212} y={40} r={8} className="gift-art__spark gift-art__spark--late" />
      <Spark x={226} y={108} r={6} className="gift-art__spark gift-art__spark--later" />
      <circle cx="22" cy="148" r="3" fill="var(--gold)" opacity=".7" />
      <circle cx="196" cy="62" r="2.5" fill="var(--gold)" opacity=".7" />
    </svg>
  );
}

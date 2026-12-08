import type { CSSProperties } from "react";

/**
 * payment-return/v1 (Guy, 2026-12-08): the seconds between paying and the creation screen. A small world draws itself
 * (hills, a house, a tree), a path is walked across it, and the brand's eyes peek from behind the tree: the child is
 * hiding, the family is about to seek. Pure SVG and CSS (site.css `.pw-*`), transforms and stroke offsets only, so a
 * weak tablet keeps its frame rate; with reduced motion the drawing is simply there, eyes already peeking.
 */
const at = (seconds: number) => ({ "--d": `${seconds}s` }) as CSSProperties;

export function PaymentWaitArt({ label }: { label: string }) {
  return (
    <svg className="pw-art" viewBox="0 0 320 200" role="img" aria-label={label}>
      <rect className="pw-sky" x="0" y="0" width="320" height="200" />
      <g className="pw-sun"><circle cx="262" cy="48" r="18" /></g>
      <path className="pw-cloud" d="M40 52a12 12 0 0 1 22-6 10 10 0 0 1 16 8H40z" />
      <path className="pw-hill pw-hill--far pw-fill" style={at(0.5)} d="M0 132Q80 98 160 124T320 116V200H0z" />
      <path className="pw-draw" style={at(0)} pathLength={1} d="M0 132Q80 98 160 124T320 116" />
      <path className="pw-hill pw-hill--near pw-fill" style={at(0.9)} d="M0 154Q110 132 210 150T320 146V200H0z" />
      <path className="pw-draw" style={at(0.4)} pathLength={1} d="M0 154Q110 132 210 150T320 146" />
      {/* The path from the house to the tree, walked again and again while the payment is confirmed. */}
      <path className="pw-trail" d="M214 162C190 176 150 160 130 170S96 174 101 156" />
      <g className="pw-house pw-fill" style={at(1.5)}>
        <rect x="190" y="112" width="48" height="38" rx="3" />
        <rect className="pw-window" x="200" y="122" width="12" height="11" rx="2" />
        <rect className="pw-door" x="219" y="130" width="11" height="20" rx="2" />
      </g>
      <path className="pw-draw" style={at(1)} pathLength={1} d="M190 150V115M238 150V115M184 116L214 92L244 116M190 150H238" />
      {/* The eyes sit behind the tree's crown; peeking moves them out to its side and back. */}
      <g className="pw-peek">
        <g transform="translate(83 76) scale(1.2)">
          <ellipse className="pw-eye-white" cx="10.5" cy="16" rx="6" ry="7.5" />
          <ellipse className="pw-eye-white" cx="21.5" cy="16" rx="6" ry="7.5" />
          <circle className="pw-pupil" cx="12.4" cy="17.4" r="2.9" />
          <circle className="pw-pupil" cx="23.4" cy="17.4" r="2.9" />
        </g>
      </g>
      <g className="pw-tree pw-fill" style={at(2)}>
        <rect className="pw-trunk" x="96" y="112" width="10" height="42" rx="3" />
        <circle className="pw-crown" cx="101" cy="96" r="28" />
      </g>
      <path className="pw-draw" style={at(1.6)} pathLength={1} d="M101 68a28 28 0 1 1 0 56a28 28 0 1 1 0-56M96 124V154M106 124V154" />
      <g className="pw-pencil">
        <g transform="translate(248 128) rotate(-35)">
          <rect className="pw-pencil-body" x="0" y="-4" width="34" height="8" rx="2" />
          <path className="pw-pencil-tip" d="M0-4L-9 0L0 4z" />
          <rect className="pw-pencil-end" x="30" y="-4" width="5" height="8" rx="1.5" />
        </g>
      </g>
    </svg>
  );
}

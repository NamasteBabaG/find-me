import { useEffect, useRef } from "react";

const movements = [
  { target: ".pw-sun", transform: ["scale(1)", "scale(1.08)", "scale(1)"] },
  { target: ".pw-peek", transform: ["translateX(var(--space-5))", "translateX(var(--space-6))", "translateX(var(--space-5))"] },
  { target: ".pw-pencil", transform: ["none", "translateY(calc(-1 * var(--space-0-5))) rotate(4deg)", "none"] },
];

export function PaymentWaitArt({ label }: { label: string }) {
  const art = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const svg = art.current;
    if (!svg || typeof svg.animate !== "function") return;
    const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const playing = new Set<Animation>();
    const cancel = () => {
      for (const animation of playing) animation.cancel();
      playing.clear();
    };
    const play = () => {
      cancel();
      if (preference?.matches) return;
      const tokens = getComputedStyle(document.documentElement);
      const duration = 3 * Number.parseFloat(tokens.getPropertyValue("--dur-4"));
      if (!(duration > 0)) return;
      const easing = tokens.getPropertyValue("--ease-in-out").trim() || "ease-in-out";
      const start = document.timeline?.currentTime;
      for (const { target, transform } of movements) {
        const element = svg.querySelector(target);
        if (!element) continue;
        const animation = element.animate({ transform }, { duration, easing });
        if (start != null) animation.startTime = start;
        playing.add(animation);
        animation.onfinish = () => {
          playing.delete(animation);
          animation.cancel();
        };
      }
    };
    play();
    preference?.addEventListener?.("change", play);
    return () => {
      preference?.removeEventListener?.("change", play);
      cancel();
    };
  }, []);

  return (
    <svg ref={art} className="pw-art" viewBox="0 0 320 200" role="img" aria-label={label}>
      <rect className="pw-sky" x="0" y="0" width="320" height="200" />
      <g className="pw-sun"><circle cx="262" cy="48" r="18" /></g>
      <path className="pw-cloud" d="M40 52a12 12 0 0 1 22-6 10 10 0 0 1 16 8H40z" />
      <path className="pw-hill pw-hill--far" d="M0 132Q80 98 160 124T320 116V200H0z" />
      <path className="pw-draw" strokeWidth="2.5" d="M0 132Q80 98 160 124T320 116" />
      <path className="pw-hill pw-hill--near" d="M0 154Q110 132 210 150T320 146V200H0z" />
      <path className="pw-draw" strokeWidth="2.5" d="M0 154Q110 132 210 150T320 146" />
      <path className="pw-trail" strokeWidth="2" strokeDasharray="2 7" d="M214 162C190 176 150 160 130 170S96 174 101 156" />
      <g className="pw-house">
        <rect x="190" y="112" width="48" height="38" rx="3" />
        <rect className="pw-window" x="200" y="122" width="12" height="11" rx="2" />
        <rect className="pw-door" x="219" y="130" width="11" height="20" rx="2" />
      </g>
      <path className="pw-draw" strokeWidth="2.5" d="M190 150V115M238 150V115M184 116L214 92L244 116M190 150H238" />
      <g className="pw-peek">
        <g transform="translate(83 76) scale(1.2)">
          <ellipse className="pw-eye-white" strokeWidth="2" cx="10.5" cy="16" rx="6" ry="7.5" />
          <ellipse className="pw-eye-white" strokeWidth="2" cx="21.5" cy="16" rx="6" ry="7.5" />
          <circle className="pw-pupil" cx="12.4" cy="17.4" r="2.9" />
          <circle className="pw-pupil" cx="23.4" cy="17.4" r="2.9" />
        </g>
      </g>
      <g className="pw-tree">
        <rect className="pw-trunk" x="96" y="112" width="10" height="42" rx="3" />
        <circle className="pw-crown" cx="101" cy="96" r="28" />
      </g>
      <path className="pw-draw" strokeWidth="2.5" d="M101 68a28 28 0 1 1 0 56a28 28 0 1 1 0-56M96 124V154M106 124V154" />
      <g className="pw-pencil">
        <g transform="translate(248 128) rotate(-35)">
          <rect className="pw-pencil-body" strokeWidth="1.5" x="0" y="-4" width="34" height="8" rx="2" />
          <path className="pw-pencil-tip" d="M0-4L-9 0L0 4z" />
          <rect className="pw-pencil-end" strokeWidth="1.5" x="30" y="-4" width="5" height="8" rx="1.5" />
        </g>
      </g>
    </svg>
  );
}

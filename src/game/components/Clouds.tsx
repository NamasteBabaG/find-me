"use client";

import { cloudlet } from "@/ui/cloudlet";

/**
 * A bank of picture-book clouds — drawn the way an illustrator draws one.
 *
 * The previous bank was dozens of individually shaded circles, and Guy read
 * it exactly as that: a group of circles, not clouds. The difference between
 * bubbles and a cumulus is that a cumulus has ONE silhouette: a single bumpy
 * outline whose lobes vary in size and rhythm, shaded as a whole, with a
 * pocket of shadow where lobe meets lobe — plus a couple of small detached
 * clouds with the classic flat-bottom profile drifting off its edge.
 *
 * So each bank is two copies of one continuous lobed path (a shade layer
 * peeking out along the lobes' undersides, and the body), and between the banks
 * float three little flat-bottomed cloudlets.
 * The lobe radii are hand-tuned and irregular on purpose; nothing here is a
 * free-standing circle.
 *
 * The right bank mirrors this SVG in CSS, so one drawing serves both sides.
 *
 * Depth (Guy, 2026-11-16: more life in the clouds; 2026-12-28: more wow). Three
 * banks of the same drawing stand one behind the other, each a deeper sky-blue
 * and each turned so its lobes fall between the lobes in front, with the little
 * travellers off the edge. Opening is flying through them: the near bank rushes
 * past and grows, the next ones follow in turn, slower the further they are.
 * Closing, they arrive in the opposite order and meet over the middle.
 *
 * No filter anywhere: the shade is a painted path. Each layer is rastered once
 * and only its transform moves, so the whole curtain costs a phone a few
 * textures and nothing else.
 */

const W = 1280;
const H = 2400;
const EDGE_X = 1060;

/** The silhouette's lobes, top to bottom: radius + a sideways push. Irregular on purpose. */
const LOBES: ReadonlyArray<readonly [number, number]> = [
  [96, 24], [48, -18], [196, 34], [58, -26], [112, 16], [232, -36], [54, 22], [128, -14],
  [70, 28], [176, -28], [56, 18], [104, -30], [86, 26], [208, -16], [50, 20], [118, -28], [76, 16], [148, -22],
];

/** One continuous bumpy edge from above the top to below the bottom. */
function silhouette(): string {
  let x = EDGE_X;
  let y = -80;
  const parts = [`M 0 ${y}`, `L ${x} ${y}`];
  for (const [r, dx] of LOBES) {
    const dy = Math.round(r * 1.32);
    parts.push(`a ${r} ${r} 0 0 1 ${dx} ${dy}`);
    x += dx;
    y += dy;
  }
  parts.push(`L ${x} ${H + 80}`, `L 0 ${H + 80}`, "Z");
  return parts.join(" ");
}

const PATH = silhouette();
const PUFFS: ReadonlyArray<{ x: number; y: number; w: number; o: number }> = [
  { x: 1160, y: 340, w: 110, o: 0.96 },
  { x: 1146, y: 1110, w: 92, o: 0.88 },
  { x: 1130, y: 1870, w: 140, o: 0.93 },
];

const VIEW = `0 0 ${W} ${H}`;
const CROP = "xMaxYMid slice";

/** Back to front: how each bank is painted. `flip` turns the drawing upside down, so no two edges echo each other. */
const BANKS = [
  { name: "far", fill: "#c4dbf6", shade: "#aecbee", flip: true },
  { name: "mid", fill: "#e3eefc", shade: "#c9dcf5", flip: false },
  { name: "near", fill: "#ffffff", shade: "#d5e3f7", flip: true },
] as const;

export function CloudBank({ side }: { side: "l" | "r" }) {
  return (
    <div className={`scene__cloud scene__cloud--${side}`}>
      {BANKS.map((bank, depth) => (
        <div key={bank.name} className={`scene__bank scene__bank--${bank.name}`}>
          <svg viewBox={VIEW} preserveAspectRatio={CROP} aria-hidden focusable="false">
            {/* the mid bank sits half a lobe lower: the three walls never line up */}
            <g transform={bank.flip ? `translate(0 ${H}) scale(1 -1)` : "translate(0 -70)"}>
              {/* the shade: the same silhouette peeking out under each lobe */}
              <path d={PATH} transform={`translate(16 ${bank.flip ? -20 : 20})`} fill={bank.shade} />
              <path d={PATH} fill={bank.fill} />
            </g>
            {/* little travellers off the near edge, flat-bottomed like every drawn cloud */}
            {depth === 1 ? PUFFS.map((p, i) => (
              <g key={i} transform={`translate(${p.x} ${p.y})`} opacity={p.o}>
                <path d={cloudlet(p.w)} transform="translate(-4 5)" fill="#c9dcf5" />
                <path d={cloudlet(p.w)} fill="#ffffff" />
              </g>
            )) : null}
          </svg>
        </div>
      ))}
    </div>
  );
}

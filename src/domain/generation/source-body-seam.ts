import { isDeepStrictEqual } from 'node:util';
import { SOURCE_BODY_REPAIR_MANIFEST } from '../../../content/detectives/source-body-repair';
import { JOURNEY_WINDOW_BODY_MANIFEST, JOURNEY_WINDOW_SLEEVE_BODY_MANIFEST } from '../../../content/detectives/journey-window-release-v1';
import { sourceBodyAlpha, sourceBodyEditable, sourceBodyEntrySchema, type SourceBodyGeometry } from '../scene/source-body-repair';

export const BODY_SEAM_VERSION = 'source-body-seam/v2' as const;
export const PLAYER_SCALE = 'player-scale/v1' as const;
export const PLAYER_SCALE_ACTION = 'generation:' + PLAYER_SCALE;
export type MissingFirstPainting = { attempt: 1; authorizationSha256: string };

/** Preserve the original attempt numbers. A three-picture comparison can
 * never be reused for two pictures. Ranking selects the next assessment,
 * not a verdict on the picture or permission to publish it. */
export function bodySeamSelectionIndex(
  ranks: readonly { attempt: number; cost: number }[],
  choice: number | null, missing?: MissingFirstPainting,
): number {
  const expected = missing ? [2, 3] : [1, 2, 3];
  if (missing && (missing.attempt !== 1 || !/^[a-f0-9]{64}$/.test(missing.authorizationSha256) || choice !== null)
    || expected.length !== ranks.length || ranks.some((r, i) =>
      r.attempt !== expected[i] || !Number.isSafeInteger(r.cost) || r.cost < 0))
    throw Error('BODY_SEAM: incomplete or inconsistent painting set');
  if (choice !== null) {
    const index = ranks.findIndex(r => r.attempt === choice);
    if (index < 0) throw Error('BODY_SEAM: chosen painting is unavailable');
    return index;
  }
  // Ties favor the earlier paid attempt, as in the original three-shot policy.
  return ranks.reduce((best, rank, i) => rank.cost < ranks[best]!.cost ? i : best, 0);
}
export const PLAYER_SCALE_DIRECTION = [
  'PLAYER SCALE v1. Judge the overall effect FIRST from the labelled PLAY VIEW of the actual shipping illustration. Use ordinary screen size, without zooming or tracing edges.',
  'For pictureWhole, severeSeam and visible edge continuity, this is the decision image. This scale rule takes precedence over close-up edge directions.',
  'A small local drawing or contour irregularity anywhere in an otherwise coherent figure or scene is a PASS. Do not infer a visible defect from a detail panel or a difference from the previous drawing.',
  'Use the native evidence for identity, age, readability, actual anatomical integrity, neighboring people and texture. Still reject a missing or detached body part, a wrong or duplicate child, or a conspicuous broken scene. Apply all checks independently.',
].join(' ');

// Only the first generation of ranked receipts lacks the play view. An
// answered play view is final, even when it still fails.
export function legacyScaleRefusal(v: Record<string,unknown> | null | undefined) {
  return seamRefusal(v) && !!v && ['childComplete','childPresent','neighborsIntact','groundContact','lightingMatch']
    .every(key=>v[key]==='pass') && Array.isArray(v.faults)
    && v.faults.every(f=>f.check==='severeSeam'||f.check==='pictureWhole');
}
export function needsPlayerScale(row: {id:string; status:string; attempts:number; assetId:string|null; judgeJson:string|null}) {
  try {
    const j=JSON.parse(row.judgeJson??'null'), m=j?.sourceBodyGapFill;
    return row.status==='FAILED' && !!row.assetId && row.attempts===3 && m?.version===BODY_SEAM_VERSION
      && m.rowId===row.id && m.hideId===j.hide && m.candidateSha256===j.judgedSha256 && j.playerScale===undefined
      && j.reviewState==='board-review-complete' && j.wireFault===null && j.qualityDisposition?.state==='retry'
      && j.boardReview?.dual?.single==='single-sol-medium/v1' && legacyScaleRefusal(j.verdict);
  } catch { return false; }
}
type Strip = { side: 'left' | 'top' | 'right' | 'bottom'; edge: number; from: number; to: number; width: number };

// Public 512x768 boards only. Trace short joins where a straight cut crosses
// the pétanque player's hand or the hoop player's silhouette. Never include
// the nearby shoe, orange runner, flower carrier or the edge of the return.
export function seamAuthority(g: SourceBodyGeometry) {
  const paris = g.hideId === 'paris-detectives-hide-1';
  if (!paris && g.hideId !== 'giza-detectives-hide-2') return null;
  // Before the window release the upper mask starts lower. The three
  // settled shipping images compete as-is. Never apply the new top strip
  // to an older return or reinterpret it under a newer placement pin.
  const prior = !paris && SOURCE_BODY_REPAIR_MANIFEST.entries.find(e=>e.hideId===g.hideId);
  if (prior && isDeepStrictEqual(sourceBodyEntrySchema.parse(g),sourceBodyEntrySchema.parse(prior)))
    return {version:BODY_SEAM_VERSION,hide:g.hideId,strips:[] as Strip[]};
  const authored = paris ? SOURCE_BODY_REPAIR_MANIFEST.entries
    : [...JOURNEY_WINDOW_BODY_MANIFEST.entries, ...JOURNEY_WINDOW_SLEEVE_BODY_MANIFEST.entries];
  if (!authored.some(e => e.hideId === g.hideId &&
    isDeepStrictEqual(sourceBodyEntrySchema.parse(g), sourceBodyEntrySchema.parse(e)))) return null;
  const strips: Strip[] = paris ? [
    { side: 'left', edge: 135, from: 336, to: 510, width: 9 },
    { side: 'bottom', edge: 549, from: 153, to: 305, width: 9 },
    { side: 'right', edge: 309, from: 470, to: 539, width: 19 },
  ] : [
    { side: 'top', edge: 162, from: 150, to: 307, width: 9 },
    { side: 'left', edge: 130, from: 213, to: 402, width: 9 },
    { side: 'right', edge: 325, from: 183, to: 319, width: 10 },
    { side: 'bottom', edge: 582, from: 188, to: 264, width: 9 },
  ];
  return { version: BODY_SEAM_VERSION, hide: g.hideId, strips };
}

const point = (s: Strip, along: number, d: number) => {
  const axis = s.edge + (s.side === 'left' || s.side === 'top' ? -d : d);
  return s.side === 'left' || s.side === 'right' ? { x: axis, y: along } : { x: along, y: axis };
};
const index = (p: {x: number; y: number}) => (p.y * 512 + p.x) * 4;

// Rank the actual native joins. A cut through a shoe or a hand creates a
// sustained jump at the mask edge above the surrounding artwork's texture.
// This is only a shortlist. A fresh assessment must still check the subject.
export function boundaryCost(g: SourceBodyGeometry, pixels: Uint8Array) {
  if (!seamAuthority(g) || pixels.length !== 512 * 768 * 4) throw Error('BODY_SEAM: unbound ranking');
  const alpha = sourceBodyAlpha(g);
  let cost = 0;
  for (let i=0; i<alpha.length; i++) {
    if (!alpha[i]) continue;
    for (const step of [-512, -1, 1, 512]) {
      if (alpha[i+step]) continue;
      const delta = (a: number, b: number) => Math.abs(pixels[4*a]!-pixels[4*b]!)
        + Math.abs(pixels[4*a+1]!-pixels[4*b+1]!) + Math.abs(pixels[4*a+2]!-pixels[4*b+2]!);
      const excess = Math.max(0, 2*delta(i,i+step) - delta(i-step,i) - delta(i+step,i+2*step));
      cost += excess*excess;
    }
  }
  return cost;
}

// A continuous minimum-cost cut. Staying at depth zero keeps the old join.
// The endpoints are fixed. Every new pixel is copied exactly from the paid
// render, without warping the child or mixing different purchases.
export function composeBodySeam(g: SourceBodyGeometry, raw: Uint8Array, before: Uint8Array) {
  const a = seamAuthority(g);
  if (!a || raw.length !== 512 * 768 * 4 || raw.length !== before.length) throw Error('BODY_SEAM: wrong source or dimensions');
  const pixels = new Uint8Array(before);
  let changedPixels = 0, improvement = 0;
  for (const s of a.strips) {
    const costs = Array<number[]>(0), prev = Array<number[]>(0);
    for (let i = 0; i <= s.to - s.from; i++) {
      const cost: number[] = [], parent: number[] = [];
      for (let d = 0; d <= s.width; d++) {
        const p = point(s, i + s.from, d), {x,y} = p, r = g.returnRect;
        if (d && (x < r.left + 2 || y < r.top + 2 || x >= r.left + r.width - 2 || y >= r.top + r.height - 2
          || sourceBodyEditable(g, x, y) || g.protectedRects.some(b =>
            x >= b.left && y >= b.top && x < b.left + b.width && y < b.top + b.height)))
          throw Error('BODY_SEAM: protected or non-margin pixel');
        const here = index(p), next = index(point(s, i + s.from, d + 1));
        let error = d * 2;
        for (let c = 0; c < 3; c++) error += Math.abs(raw[next+c]! - before[next+c]!)
          + Math.abs((d ? raw : before)[here+c]! - before[next+c]!);
        let best = d, prior = i ? costs[i-1]![d]! : d ? Infinity : 0;
        if (i) for (const k of [d-1,d+1]) {
          const alternate = (costs[i-1]![k] ?? Infinity) + 16;
          if (alternate < prior) { best = k; prior = alternate; }
        }
        cost[d] = prior + error;
        parent[d] = best;
        if (!d) improvement += error;
      }
      costs.push(cost); prev.push(parent);
    }
    improvement -= costs.at(-1)![0]!;
    let depth = 0;
    for (let i = s.to - s.from; i >= 0; i--) {
      for (let d = 1; d <= depth; d++) {
        const k = index(point(s,i + s.from,d));
        if (raw[k+3] !== 255 || before[k+3] !== 255) throw Error('BODY_SEAM: non-opaque pixel');
        if ([0,1,2].some(c => raw[k+c] !== before[k+c])) changedPixels++;
        pixels.set(raw.subarray(k,k+4),k);
      }
      depth = prev[i]![depth]!;
    }
  }
  // Avoid paying for a nearly identical review after a negligible change.
  if (changedPixels < 48 || improvement < 1024) {
    return { pixels: new Uint8Array(before), proof: { version: BODY_SEAM_VERSION, changedPixels: 0, improvement: 0 } };
  }
  return { pixels, proof: { version: BODY_SEAM_VERSION, changedPixels, improvement } };
}

export function seamRefusal(v: Record<string,unknown> | null | undefined) {
  return v?.verdict === 'fail'
    && v.childOnlyOnce === 'pass' && v.faceLikeness === 'pass' && v.faceReadable === 'pass'
    && v.ageAppropriate === 'pass' && v.scaleRight === 'pass' && v.styleMatch === 'pass'
    && Array.isArray(v.faults) && v.faults.some(f => typeof f?.check==='string' && v[f.check]==='fail')
    && v.faults.every(f => ['childComplete','pictureWhole','neighborsIntact','severeSeam'].includes(f?.check));
}

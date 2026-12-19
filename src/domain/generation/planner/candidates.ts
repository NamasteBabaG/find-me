import type { Checks, Proof, Route, Step, Wake } from './model';

/** These facts are attestations from the bound readers. A parseable answer alone never establishes acceptance. */
type RecordState =
  | { kind: 'UNOBSERVED' | 'RECEIPT_MISSING' | 'REFUSAL' }
  | { kind: 'IN_FLIGHT'; timer: Wake }
  | { kind: 'RETAINED_UNLINKED' | 'RAW_UNREAD' | 'UNREVIEWED' }
  | { kind: 'REVIEWED'; verdict: 'PASS' | 'MINOR' | 'MATERIAL' | 'IDENTITY_MISMATCH' | 'NO_VERDICT' | 'INCONCLUSIVE';
      playAndZoom?: boolean; localizedSeam?: boolean; bound: boolean };
export type Candidate = {
  key: string; asset: string; position: string; recipe: string; checks: Checks; state: RecordState;
  finishBy: number; derived: boolean;
};
export type Policy = {
  adjudication: boolean; minorAtPlayScale: boolean; maxReview: number;
  geometry?: { from: string; recipe: string; covers: boolean; changedPixels: number; checks: Checks };
};
export type Options = { routes: Route[]; missing?: string; exhausted?: string };

/** The review budget follows the pixels. The selector still checks the slot-wide cap,
 * contracted routes, physical positions and the rest of the game. */
export function optionsFor(c: Candidate, p: Policy): Options {
  const { state, checks, finishBy, asset, recipe, position } = c;
  const path = (step: Step, proof: Proof, max = 0): Route => ({
    step, proof, max, checks, finishBy, asset, recipe, position, id: c.key + '/' + step, changedPixels: c.derived, tail: [],
  });
  switch (state.kind) {
    case 'UNOBSERVED':
    case 'RECEIPT_MISSING':
    case 'REFUSAL':
      return { routes: [], missing: state.kind };
    case 'IN_FLIGHT': return { routes: [{ ...path('POLL', 'PENDING'), wake: state.timer }] };
    case 'RETAINED_UNLINKED': return { routes: [path('RECOVER', 'SAVED')] };
    case 'RAW_UNREAD': return { routes: [path('DECODE', 'SAVED')] };
    case 'UNREVIEWED': return { routes: [path('REVIEW', 'FRESH', p.maxReview)] };
    case 'REVIEWED': {
      if (!state.bound) return { routes: [], missing: 'MISSING_BINDING' };
      if (state.verdict === 'PASS') return { routes: [path('COMMIT', 'PASS')] };
      if (state.verdict === 'MINOR' && p.minorAtPlayScale && state.playAndZoom && !c.derived)
        return { routes: [path('COMMIT', 'MINOR_AT_PLAY_AND_ZOOM')] };
      if (state.verdict === 'NO_VERDICT' || state.verdict === 'INCONCLUSIVE' || state.verdict === 'MINOR') {
        const fact = state.verdict === 'NO_VERDICT' ? 'NO_VERDICT' : 'INCONCLUSIVE';
        if (p.adjudication) return { routes: [path('ADJUDICATE', fact, p.maxReview)] };
        return { routes: [], exhausted: 'NO_AUTHORIZED_ADJUDICATION' };
      }
      const rejected = path('COMMIT', state.verdict);
      const g = p.geometry;
      if (state.verdict === 'IDENTITY_MISMATCH' || !state.localizedSeam || !g || g.from !== asset || g.recipe === recipe)
        return { routes: [rejected], exhausted: state.verdict };
      if (!Number.isSafeInteger(g.changedPixels) || g.changedPixels < 0)
        return { routes: [rejected], missing: 'UNKNOWN_PIXEL_DELTA' };
      const candidate = { ...path('RECOMPOSE', 'SAVED'), recipe: g.recipe, checks: g.checks, pixelsCover: g.covers,
        changedPixels: g.changedPixels > 0, tail: [{ key: c.key + '/' + g.recipe + '/review', max: p.maxReview }] };
      return { routes: [rejected, candidate], exhausted: 'TRANSFORM_NOT_USABLE' };
    }
  }
}

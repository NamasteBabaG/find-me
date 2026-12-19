import { DETECTIVES_SCENE_VERSION, INTEGRATED_COLLECTION_VERSION } from '../../scene/local-patch-versions';
import { currentReview, disposition, finding, type ReviewBinding } from './review26';

/** The projection is produced by a trusted synthetic fixture. Each writer of
 * a contributing dependency would have to invalidate it before product use. */
export type BoardFacts = Readonly<{
  source: 'synthetic'; contract: 'offline-approval/v1'; board: string; order: string; world: string;
  revision: number; paid: boolean; allowed: boolean; ownerEpoch: number; authorizationEpoch: number;
  identity: string; policy: string; catalog: string; version: number; level:'explorers'|'detectives';
  // Positions are in slot order. A sorted set of three positions is insufficient.
  triples: readonly (readonly string[])[];
  candidates: readonly Readonly<{
    key: string; slot: number; position: string; current: ReviewBinding;
    reviewed: ReviewBinding & { board:string; catalog:string; version:number; slot:number; position:string; receipt:string };
    receipt: string; settled: boolean; stored: boolean; raw: string;
  }>[];
}>;
export type Claim = Readonly<{ seal: string; slot: number; key: string; position: string }>;
const id = (s: unknown) => typeof s === 'string' && /^[a-z0-9_-]{1,80}$/i.test(s);
const sha = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const slot = (n: number) => Number.isSafeInteger(n) && n>=0 && n<3;

/** One-judge, strict PASS only in this projection. No policy change to any
 * sold board, no inference of a verdict from a payment or from an old pass. */
export function eligibleApproval(f: BoardFacts, key: string) {
  if (f.source !== 'synthetic' || f.contract !== 'offline-approval/v1' ||
      ![f.board,f.world,f.order,f.policy,key].every(id) || !sha(f.catalog) || !sha(f.identity) ||
      f.paid!==true || f.allowed!==true || !Number.isSafeInteger(f.revision) || f.revision<1 ||
      (f.level==='explorers' ? f.version!==INTEGRATED_COLLECTION_VERSION :
        f.level!=='detectives' || f.version!==DETECTIVES_SCENE_VERSION) ||
      !Array.isArray(f.candidates) || !Array.isArray(f.triples)) return null;
  const picks=f.candidates.filter(x=>x.key===key);
  if (picks.length!==1) return null;
  const x=picks[0]!, b=x.current;
  if (!slot(x.slot) || !id(x.position) || !id(x.receipt) || x.settled!==true || x.stored!==true ||
      !b || !x.reviewed || !currentReview(b,x.reviewed) || b.world!==f.world || b.order!==f.order ||
      x.reviewed.board!==f.board || x.reviewed.catalog!==f.catalog || x.reviewed.version!==f.version ||
      x.reviewed.slot!==x.slot || x.reviewed.position!==x.position || x.reviewed.receipt!==x.receipt ||
      b.identity!==f.identity || b.policy!==f.policy || b.ownerEpoch!==f.ownerEpoch ||
      b.authorizationEpoch!==f.authorizationEpoch || ![b.geometry,b.click,b.pixels].every(sha) ||
      !id(b.asset) || disposition([finding({state:'COMPLETE',raw:x.raw})],false,false)!=='ELIGIBLE') return null;
  if (!f.triples.some(t=>Array.isArray(t) && t.length===3 && new Set(t).size===3 &&
      t.every(id) && t[x.slot]===x.position)) return null;
  return { key, slot:x.slot, position:x.position };
}

/** Conflicts are resolved while holding the board. A free fourth position
 * can be used once and only when a complete catalog assignment remains. */
export function admission(f: BoardFacts, occupied: readonly Claim[], candidate: Claim, currentSeal: string) {
  if (!sha(currentSeal) || candidate.seal!==currentSeal || occupied.some(x=>x.seal!==currentSeal)) return 'STALE';
  if (!Array.isArray(f.triples) || occupied.length>3 ||
      new Set(occupied.map(x=>x.slot)).size!==occupied.length ||
      new Set(occupied.map(x=>x.position)).size!==occupied.length) return 'FAULT';
  const prior = occupied.find(x=>x.slot===candidate.slot);
  const all = prior ? [...occupied] : [...occupied,candidate];
  if (all.some(x=>!slot(x.slot) || !id(x.key) || !id(x.position))) return 'FAULT';
  if (prior && (prior.key!==candidate.key || prior.position!==candidate.position)) return 'CONFLICT';
  if (!f.triples.some(triple=>Array.isArray(triple) && triple.length===3 && triple.every(id) &&
      new Set(triple).size===3 && all.every(x=>triple[x.slot]===x.position))) return 'CONFLICT';
  return prior ? 'REUSE' : 'ADMIT';
}

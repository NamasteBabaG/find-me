import { duplicates } from './evidence';

const critical = ['identity','age','face','anatomy','style','difficulty','hitArea','composition'] as const;
const required = [...critical,'seam','play','zoom','reason'] as const;
const statuses = ['ok','fail','unknown'] as const;
const choice = (values: readonly string[]) => ({ type:'string', enum:values });
const seam = ['none','cosmetic','material','unknown'] as const;
const visibility = ['clear','visible','unknown'] as const;
/** Responses text.format candidate. This schema describes observations, never permission to publish. */
export const reviewFormat = {
  type:'json_schema', name:'findme_play_evidence_v1', strict:true,
  schema:{ type:'object', additionalProperties:false, required,
    properties:{ ...Object.fromEntries(critical.map(key=>[key,choice(statuses)])),
      seam:choice(seam), play:choice(visibility), zoom:choice(visibility), reason:{type:'string'} } },
} as const;

type Wire = {state:'REFUSAL'|'INCOMPLETE'|'TRANSPORT'|'UNOBSERVED'} | {state:'COMPLETE'; raw:string};
export type Finding = 'PASS' | 'MINOR' | 'HARD_FAIL' | 'IDENTITY_MISMATCH' | 'INCONCLUSIVE' |
  'NO_VERDICT' | 'INFRA_ERROR' | 'SAFETY_REFUSAL' | 'UNOBSERVED';
export function finding(w: Wire): Finding {
  if (w.state==='REFUSAL') return 'SAFETY_REFUSAL';
  if (w.state==='UNOBSERVED') return 'UNOBSERVED';
  if (w.state==='TRANSPORT') return 'INFRA_ERROR';
  if (w.state!=='COMPLETE' || typeof w.raw!=='string' || w.raw.length>4096) return 'NO_VERDICT';
  try {
    const v=JSON.parse(w.raw);
    if (!v || Array.isArray(v) || Object.keys(v).length!==required.length || duplicates(w.raw) ||
        !required.every(k=>Object.hasOwn(v,k)) || !critical.every(k=>statuses.includes(v[k])) ||
        !seam.includes(v.seam) || !visibility.includes(v.play) || !visibility.includes(v.zoom) ||
        typeof v.reason!=='string' || v.reason.length>500) return 'NO_VERDICT';
    if (v.identity==='fail') return 'IDENTITY_MISMATCH';
    if (critical.some(k=>v[k]==='fail') || v.seam==='material' || v.play==='visible' || v.zoom==='visible') return 'HARD_FAIL';
    if (critical.some(k=>v[k]==='unknown') || [v.play,v.zoom,v.seam].includes('unknown'))
      return v.reason.trim() ? 'INCONCLUSIVE' : 'NO_VERDICT';
    if (v.seam==='cosmetic') return v.reason.trim() ? 'MINOR' : 'NO_VERDICT';
    // No additional free-text finding may contradict an all-clear response.
    return v.reason.trim() ? 'INCONCLUSIVE' : 'PASS';
  } catch { return 'NO_VERDICT'; }
}

export type ReviewBinding = Readonly<{
  world:string; order:string; asset:string; pixels:string; identity:string; geometry:string; click:string;
  policy:string; ownerEpoch:number; authorizationEpoch:number; assetEpoch:number;
}>;
const names: readonly (keyof ReviewBinding)[] =
  ['world','order','asset','pixels','identity','geometry','click','policy','ownerEpoch','authorizationEpoch','assetEpoch'];
export function currentReview(a: ReviewBinding, b: ReviewBinding) {
  return names.every(k=>a[k]===b[k] && (k.endsWith('Epoch') ?
    Number.isSafeInteger(a[k]) && Number(a[k])>0 : typeof a[k]==='string' && String(a[k]).trim().length>0));
}

export function disposition(history: readonly Finding[], permitMinor: boolean, usedAdjudication: boolean) {
  if (history.includes('SAFETY_REFUSAL')) return 'BLOCK';
  if (history.some(f=>f==='IDENTITY_MISMATCH' || f==='HARD_FAIL')) return 'REJECT';
  if (!history.length || history.includes('UNOBSERVED')) return 'FAULT';
  if (history.length>2 || (history.length===2 && (!usedAdjudication ||
      !['NO_VERDICT','INCONCLUSIVE'].includes(history[0]!)))) return 'FAULT';
  const last=history.at(-1);
  if (last==='PASS' || (last==='MINOR' && permitMinor)) return 'ELIGIBLE';
  if (last==='INFRA_ERROR') return 'RECONCILE';
  if (last==='NO_VERDICT' || last==='INCONCLUSIVE') return usedAdjudication ? 'ALTERNATIVE' : 'DECODE_BEFORE_REVIEW';
  return 'ALTERNATIVE';
}

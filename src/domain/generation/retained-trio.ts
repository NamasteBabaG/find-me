import { createHash } from 'node:crypto';
import { z } from 'zod';
import { seamRefusal } from './source-body-seam';

export const TRIO_SNAPSHOT = 'generation:retained-trio-shot/v1';
export const TRIO_SELECTION = 'generation:retained-trio-choice/v1';
export const trioHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const trioId = (gameId:string,rowId:string,attempt:number) =>
  'aud_trio_'+trioHash([gameId,rowId,attempt]).slice(0,40);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const id=z.string().min(1).max(256);
export const trioSchema=z.object({
  version:z.literal('retained-trio/v1'),gameId:id,rowId:id,hideId:id,identitySha256:digest,
  candidateSha256:digest,geometrySha256:digest,selectionSha256:digest,
  selectedAttempt:z.number().int().min(1).max(3)
}).strict();
export type Trio=z.infer<typeof trioSchema>;
export type TrioRow={id:string;attempts:number;assetId:string|null;judgeJson:string|null;status:string};

// Only normal, visible, paid attempts in a serial hide. Never reinterpret a
// special return contract or rank a missing or unreadable subject.
export function trioShot(row:TrioRow) {
  try {
    if(row.status!=='FAILED'||!row.assetId?.startsWith('ast_lp_')||![1,2,3].includes(row.attempts))return false;
    const j=JSON.parse(row.judgeJson??'null'), p=j?.boardReview?.dual;
    return j?.reviewState==='board-review-complete' && j.wireFault===null && !j.renderFault
      && j.qualityDisposition?.state==='retry' && p?.single==='single-sol-medium/v1' && p.sceneVersion===13
      && p.hideId===j.hide && p.imageSha256===j.judgedSha256 && p.geometrySha256===j.geometrySha256
      && p.quality?.headEvidence?.sourceRequestKey===j.hide+':'+j.pose+':render:'+row.attempts
      && p.quality.headEvidence.sourceBindingVersion===undefined && !!p.subject && !!p.continuity
      && ['rankedPainting','playerScale','sourceBodyBirth','sourceBodyRepair','sourceBodyGapFill','sourceBodyComposition',
        'authoredRecovery','sourceFigureReturn','headPixelCorrection','crownTab','crownReturn','retainedNormalHead',
        'sourceHeadRecovery','journeyHeadRecovery','retainedWindow','propJoinCorrection','wholeSourceContext',
        'guidedFrameRecovery','selfRepair','nativeMaskTail'].every(key=>j[key]===undefined)
      && seamRefusal(j.verdict);
  } catch {return false;}
}
// A third painting its owner bought goes back to that owner. It never buys a comparison that picks one for them.
const ownerPainted=(row:TrioRow)=>JSON.parse(row.judgeJson!).ownerArtRetry!==undefined;
export const trioCandidate=(row:TrioRow)=>row.attempts===3&&trioShot(row)&&!ownerPainted(row);

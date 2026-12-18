import { SOURCE_BODY_REPAIR_MANIFEST } from '../../../content/detectives/source-body-repair';
import type { SourceNeighborContract,SourceNeighborReading } from '../scene/local-patch-source-neighbors';
import { targetHeadAnswerSchema,type TargetHeadEvidence,TARGET_HEAD_VISIBLE_VERSION } from './target-head-return';
import { BODY_SEAM_VERSION, PLAYER_SCALE } from './source-body-seam';

export const SCALE_READER='ranked-play-scale/v1';
export const SCALE_ACTION='generation:'+SCALE_READER;
export type ScaleReading={version:typeof SCALE_READER;selectionSha256:string};
export function pendingScaleReading(row:{id:string;status:string;assetId:string|null;attempts:number;judgeJson:string|null}){
  if(row.status!=='FAILED'||row.attempts!==3||!row.assetId)return false;
  try{
    const j=JSON.parse(row.judgeJson??'null'),p=j?.boardReview?.dual;
    return !!scaleReading(j)&&j.sourceBodyGapFill?.rowId===row.id&&p?.single==='single-sol-medium/v1'
      &&j.reviewState==='board-review-complete'&&j.wireFault===null&&j.qualityDisposition?.state==='retry'
      &&p.quality?.scaleReading===undefined&&j.verdict?.verdict==='fail'&&p.subject&&p.continuity
      &&!p.subject.failedChecks&&!p.subject.collectionRefusal&&Array.isArray(j.verdict.faults)&&j.verdict.faults.length>0
      &&j.verdict.faults.every((f:{where?:string})=>f.where?.startsWith('HEAD_RETURN: measured target crown pixels fade')
        ||f.where?.startsWith('SOURCE_NEIGHBOR '));
  }catch{return false;}
}
export function scaleReading(j:Record<string,any>|null):ScaleReading|undefined {
  const marker=j?.sourceBodyGapFill??j?.rankedPainting;
  if(j?.playerScale!==PLAYER_SCALE || !marker || ![BODY_SEAM_VERSION,'retained-trio/v1'].includes(marker.version)
    ||marker.candidateSha256!==j.judgedSha256 || marker.hideId!==j.hide || ![1,2,3].includes(marker.selectedAttempt)
    ||!/^[a-f0-9]{64}$/.test(marker.selectionSha256))return;
  return {version:SCALE_READER,selectionSha256:marker.selectionSha256};
}

// Distinguish a speck of the original target's paint from a second person.
// Require a complete replacement containing the actual located head. No
// allowance applies to a bystander, uncertain mapping or a missing figure.
export function targetPaintSpeck(contract:SourceNeighborContract, answer:Extract<SourceNeighborReading,{ok:true}>,
  head:TargetHeadEvidence|undefined,raw:string|null){
  if(answer.disposition!=='repair'||!head||head.version!==TARGET_HEAD_VISIBLE_VERSION||head.hideId!==contract.hideId
    ||!raw||!head.retention)return false;
  const source=SOURCE_BODY_REPAIR_MANIFEST.entries.find(s=>s.hideId===contract.hideId&&s.sourceSha256===contract.source.sha256);
  const id=source?.targetSourceId;
  if(!id||!answer.faults.length||answer.faults.some(f=>f.sourceIds.length!==1||f.sourceIds[0]!==id
    ||!['duplicated','fragmented','remnants','explicit-failure'].includes(f.code)))return false;
  const part=answer.answer.neighbors.find(n=>n.sourceId===id);
  if(!part||part.outcome!=='fragmented'||part.status!=='fail'||part.remnants!=='present'||part.after.length!==2)return false;
  const [large,small]=part.after.map(p=>p.rect).sort((a,b)=>b.width*b.height-a.width*a.height);
  if(!large||!small||Math.max(small.width,small.height)>12||small.width*small.height>64
    ||small.width*small.height*500>large.width*large.height)return false;
  let h;
  try{h=targetHeadAnswerSchema.parse(JSON.parse(raw).head);}catch{return false;}
  if(h.rawCrown!=='pass'||h.shippingCrown!=='pass')return false;
  const c=contract.crop,r=contract.returnRect,a=h.shippingHead;
  const x=c.left+a.left+a.width/2,y=c.top+a.top+a.height/2;
  return x>=large.left&&x<large.left+large.width&&y>=large.top&&y<large.top+large.height
    &&small.left>=c.left+r.left&&small.top>=c.top+r.top
    &&small.left+small.width<=c.left+r.left+r.width&&small.top+small.height<=c.top+r.top+r.height;
}

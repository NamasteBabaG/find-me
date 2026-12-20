import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { Prisma } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import type { Container } from '../container';
import { pendingScaleReading, SCALE_ACTION, scaleReading } from '../../domain/generation/play-scale-reading';
import { trioHash, type TrioRow } from '../../domain/generation/retained-trio';
import { fenceLocalPatchImages } from './local-patch-lifecycle';
import { qualityStageReader,readQualityStage,type DualReviewProof } from './local-patch-dual-evidence';
import { localPatchQualityDisposition } from './local-patch-judge';
import { recordLocalPatchPublicationPolicy } from './local-patch-publication-policy';
import { retainedVerificationTimeout } from '../../domain/generation/publication-window';

// Re-read only an already settled, fully positive visual answer rejected
// by a geometric secondary check. Every normal release predicate must pass
// inside this same transaction, or no change to the row survives.
export async function readRankedAppearance(c:Container,gameId:string,rows:readonly TrioRow[],
  fence:(tx:Prisma.TransactionClient)=>Promise<void>,deadlineAt?:number){
  for(const candidate of rows.filter(pendingScaleReading)){
    const timeout=retainedVerificationTimeout(deadlineAt,Date.now());
    if(timeout===null)return false;
    const changed=await withTransactionRetry(c.db, async tx=>{
      await fenceLocalPatchImages(tx,gameId);await fence(tx);
      const row=await tx.targetVariantAsset.findUnique({where:{id:candidate.id},include:{targetInstance:{include:{gameScene:true}}}});
      const game=await tx.game.findUnique({where:{id:gameId},include:{childProfile:true,orders:true}});
      if(!game?.childProfile?.identityAssetId||game.deletedAt||game.childProfile.deletedAt||game.childProfile.ownerId!==game.ownerId
        ||game.status!=='TARGETS_GENERATING'||game.configJson||game.readyAt||!game.orders.some(o=>o.userId===game.ownerId&&o.paymentStatus==='PAID'&&o.paidAt)
        ||game.orders.some(o=>o.refundedAt||o.paymentStatus==='REFUNDED')||!row?.assetId||row.variant!=='A'||row.targetInstance.gameScene.gameId!==gameId
        ||row.targetInstance.gameScene.sceneVersion!==13||row.assetId!==candidate.assetId||row.judgeJson!==candidate.judgeJson||!pendingScaleReading(row))return false;
      const receipt=JSON.parse(row.judgeJson!),proof=receipt.boardReview.dual as DualReviewProof;
      const reader=qualityStageReader(proof.quality),scale=scaleReading(receipt);
      if(!reader||!scale||!isDeepStrictEqual(receipt.verdict,readQualityStage(proof.quality,receipt.hide,13)))return false;
      const quality={...proof.quality,scaleReading:scale};
      const verdict=readQualityStage(quality,receipt.hide,13);
      const disposition=localPatchQualityDisposition(verdict,13,{hideId:receipt.hide,reader});
      if(verdict?.verdict!=='pass'||disposition.state!=='acceptable')return false;
      const id='aud_rank_read_'+trioHash([gameId,row.id,scale]).slice(0,40);
      if(await tx.auditLog.findUnique({where:{id}}))return false;
      const judgeJson=JSON.stringify({...receipt,boardReview:{...receipt.boardReview,dual:{...proof,quality}},verdict,qualityDisposition:disposition});
      await tx.auditLog.create({data:{id,actorType:'SYSTEM',entityType:'Game',entityId:gameId,action:SCALE_ACTION,
        metaJson:JSON.stringify({scale,previousJudgeJson:row.judgeJson,providerCalls:0,attemptsPreserved:true})}});
      await tx.targetVariantAsset.update({where:{id:row.id},data:{status:'GENERATED',lastError:null,judgeJson}});
      await tx.targetInstance.update({where:{id:row.targetInstanceId},data:{status:'GENERATED'}});
      await recordLocalPatchPublicationPolicy(tx,{gameId,sceneVersion:13,hideId:receipt.hide,variantId:row.id,attempts:row.attempts,
        identityAssetId:game.childProfile.identityAssetId,identitySha256:proof.identitySha256,assetId:row.assetId,
        imageSha256:proof.imageSha256,geometrySha256:proof.geometrySha256,judgeJson});
      return true;
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout});
    if(changed)return true;
  }
  return false;
}

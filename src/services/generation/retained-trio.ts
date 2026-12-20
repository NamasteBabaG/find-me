import { propagateWriteConflict, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { Prisma, type TargetVariantAsset } from '@prisma/client';
import { isDeepStrictEqual as same } from 'node:util';
import { TRIO_SELECTION, TRIO_SNAPSHOT, trioCandidate, trioHash, trioId, trioSchema, trioShot, type TrioRow } from '../../domain/generation/retained-trio';
import { PLAYER_SCALE,seamRefusal } from '../../domain/generation/source-body-seam';
import { scaleReading } from '../../domain/generation/play-scale-reading';
import { auditWorldBudget } from '../../domain/generation/world-budget';
import { SUNBURST_REVIEW_COVERAGE_MICRO_USD } from '../../domain/generation/sunburst-painter';
import { PrismaWorldBudgetStore } from '../../infra/db/prisma-world-budget-store';
import { engineEnvironment } from '../../lib/engine-env';
import type { Container } from '../container';
import { sha256Bytes } from './fixed-sprite';
import { localPatchPublicationGeometryHash } from './local-patch-publication-policy';
import { authoredLocalPatchReviewBinding,authoredLocalPatchReturnMatches } from './local-patch-authored-return';
import { verifiedDualStage,readQualityStage,type DualReviewProof } from './local-patch-dual-evidence';
import { singleReviewHeadEvidenceMatches } from './single-review-head-evidence';
import { singleMediumReviewPolicyOf } from './single-medium-policy';
import { resolveLocalPatchBoardsForGame,sourceBodyForHide } from './source-placement-release';
import { fenceLocalPatchImages } from './local-patch-lifecycle';
import { worldCeilingMicroUsdOf } from './world-cost-rule';
import { playerQuestion, requestPlayerChoice, readPlayerChoice } from './player-choice';
import { authorizedMissingPaint } from './authorized-missing-paint';
import { retainedVerificationTimeout } from '../../domain/generation/publication-window';

type DB=Prisma.TransactionClient;
type Fence=(tx:DB)=>Promise<void>;
const geometry=(r:TargetVariantAsset)=>({rectJson:r.rectJson,hitRectJson:r.hitRectJson,headAnchorJson:r.headAnchorJson});
const snapshot=(r:TargetVariantAsset,judgeJson:string)=>({id:r.id,attempts:r.attempts,assetId:r.assetId,
  judgeJson,geometry:geometry(r),promptVersion:r.promptVersion,status:'FAILED'});
type Snapshot=ReturnType<typeof snapshot>;

// Keep references and proof in the same transaction as a refusal. Never copy
// art, the source photo or a playable capability into the audit trail.
export async function rememberTrioShot(tx:DB,gameId:string,row:TargetVariantAsset,judgeJson:string) {
  const shot=snapshot(row,judgeJson);
  if(!trioShot(shot))return;
  const id=trioId(gameId,row.id,row.attempts);
  await tx.auditLog.upsert({where:{id},update:{},create:{id,entityType:'Game',entityId:gameId,
    actorType:'SYSTEM',action:TRIO_SNAPSHOT,metaJson:JSON.stringify(shot)}});
}
async function audit(db:DB,gameId:string,rowId:string,index:number) {
  const record=await db.auditLog.findUnique({where:{id:trioId(gameId,rowId,index)}});
  // Only a truly absent first record can correspond to a missing painting.
  // A corrupt, empty or foreign snapshot is still a conflicting record.
  if(!record)return undefined;
  if(record.actorType!=='SYSTEM'||record.actorId!==null||record.entityType!=='Game'||record.entityId!==gameId
    ||record.action!==(index===0?TRIO_SELECTION:TRIO_SNAPSHOT))return null;
  try { return JSON.parse(record.metaJson??'null'); } catch { return null; }
}

// Reconstruct the complete, ordered set. Asset order, rewrites of judgeJson,
// and shots belonging to another slot cannot nominate an alternative winner.
async function readSet(db:DB,gameId:string,rowId:string,publication=false) {
  const game=await db.game.findUnique({where:{id:gameId},include:{orders:true,childProfile:true}});
  const row=await db.targetVariantAsset.findUnique({where:{id:rowId},include:{targetInstance:{include:{gameScene:true}}}});
  if(!game?.ownerId||game.deletedAt||!game.childProfile?.identityAssetId||game.childProfile.deletedAt
    ||game.childProfile.ownerId!==game.ownerId||!row||row.attempts!==3||row.variant!=='A'
    ||row.targetInstance.gameScene.gameId!==gameId||row.targetInstance.gameScene.sceneVersion!==13
    ||!(game.status==='TARGETS_GENERATING'||publication&&['READY','DELIVERED'].includes(game.status))
    ||!publication&&(game.readyAt||game.configJson||!trioCandidate(row))
    ||!game.orders.some(o=>o.userId===game.ownerId&&o.paymentStatus==='PAID'&&o.paidAt)
    ||game.orders.some(o=>o.refundedAt||o.paymentStatus==='REFUNDED'))return null;
  const context=await resolveLocalPatchBoardsForGame(db,gameId,13);
  const board=context.boards.find(b=>b.board===row.targetInstance.gameScene.sceneSlug);
  const hide=board?.hides.find(h=>h.targetId===row.targetInstance.targetId);
  const identity=await db.asset.findUnique({where:{id:game.childProfile.identityAssetId}});
  const policy=await singleMediumReviewPolicyOf(db,gameId);
  if(!board||!hide||sourceBodyForHide(context,hide.id)||!policy||!identity||identity.deletedAt||identity.ownerId!==game.ownerId
    ||identity.status!=='READY'||identity.type!=='IDENTITY_SHEET'||identity.visibility!=='PRIVATE')return null;
  const sheet=await db.fileBlob.findUnique({where:{key:identity.storagePath}});
  if(!sheet||sha256Bytes(Buffer.from(sheet.data))!==policy.identitySha256)return null;
  const retained:unknown=JSON.parse(row.rejectedAssetIdsJson??'[]');
  if(!Array.isArray(retained)||!retained.every(x=>typeof x==='string'))return null;
  const shots=[];
  let missing: {attempt:1;authorizationSha256:string}|undefined;
  for (const index of [1,2,3]) {
    const shot=await audit(db,gameId,rowId,index) as Snapshot|null|undefined;
    if(index===1) {
      const authorizationSha256=await authorizedMissingPaint(db,gameId,rowId,hide.id+':'+hide.pose+':render:1');
      if(authorizationSha256) {
        if(shot!==undefined)return null;
        missing={attempt:1,authorizationSha256};
        continue;
      }
    }
    if(!shot||!trioShot(shot)||shot.id!==rowId||shot.attempts!==index||!shot.assetId||!retained.includes(shot.assetId)
      ||!publication&&index===3&&!same(shot,snapshot(row,row.judgeJson!)))return null;
    const j=JSON.parse(shot.judgeJson),p=j.boardReview.dual as DualReviewProof;
    if(j.hide!==hide.id||j.pose!==hide.pose||p.identitySha256!==policy.identitySha256
      ||!p.subject||!p.continuity||!same(p.authoredReturn,j.authoredReturn)
      ||!authoredLocalPatchReturnMatches(j,board,hide,13,true,context)
      ||localPatchPublicationGeometryHash(shot.geometry)!==p.geometrySha256
      ||shot.assetId!=='ast_lp_'+trioHash([gameId,hide.id,p.imageSha256]).slice(0,24))return null;
    const asset=await db.asset.findUnique({where:{id:shot.assetId}});
    if(!asset||asset.deletedAt||asset.ownerId!==game.ownerId||asset.visibility!=='GAME'||asset.provider!=='local-patch'
      ||asset.width!==512||asset.height!==768||asset.mimeType!=='image/png'
      ||asset.status!=='READY'||asset.type!=='TARGET_SPRITE'||asset.providerRequestId!==gameId)return null;
    const bytes=await db.fileBlob.findUnique({where:{key:asset.storagePath}});
    const verdict=readQualityStage(p.quality,hide.id,13);
    if(!bytes||sha256Bytes(Buffer.from(bytes.data))!==p.imageSha256||!verdict||!seamRefusal(verdict))return null;
    const options={allowSingle:true,authoredReviewBinding:authoredLocalPatchReviewBinding(p)};
    const worldId=gameId+':board-wizard';
    const [q,h,s]=await Promise.all([verifiedDualStage(db,worldId,p.quality,'scene-quality',options),
      verifiedDualStage(db,worldId,p.continuity,'head-continuity',options),verifiedDualStage(db,worldId,p.subject,'scene-quality',options)]);
    if(!q||!s||!h||!q.bytes.equals(s.bytes)||!q.bytes.equals(h.bytes)||!await singleReviewHeadEvidenceMatches(db,
      {gameId,hideId:hide.id,attempts:index,sceneVersion:13,imageSha256:p.imageSha256,geometrySha256:p.geometrySha256,
        identitySha256:p.identitySha256,assetId:asset.id,judgeJson:shot.judgeJson},p.quality.headEvidence))return null;
    shots.push({shot,png:Buffer.from(bytes.data),proof:p,rank:{index,faults:verdict.faults.length,snapshot:trioHash(shot)}});
  }
  // The comparison contract is for three actual images. Rank a verified
  // pair by the existing fallback, keeping the original attempt indices.
  return {ownerId:game.ownerId,row,shots,missing,published:game.status!=='TARGETS_GENERATING',
    view:missing?null:await playerQuestion(shots.map(s=>s.png),hide.id)};
}
type SetProof=NonNullable<Awaited<ReturnType<typeof readSet>>>;
async function select(db:DB,gameId:string,set:SetProof){
  const judge=set.view?await readPlayerChoice(db,gameId,set.view):null;
  const best=judge?set.shots[judge.attempt-1]!:set.shots.slice().sort((a,b)=>a.rank.faults-b.rank.faults||a.rank.index-b.rank.index)[0]!;
  const selection={shots:set.shots.map(s=>s.rank),judge,attempt:best.rank.index,...(set.missing?{missing:set.missing}:{})};
  const marker=trioSchema.parse({version:'retained-trio/v1',gameId,rowId:set.row.id,hideId:best.proof.hideId,
    candidateSha256:best.proof.imageSha256,geometrySha256:best.proof.geometrySha256,identitySha256:best.proof.identitySha256,
    selectedAttempt:best.rank.index,selectionSha256:trioHash(selection)});
  return {best,marker,selection};
}

export async function recoverTrio(c:Container,gameId:string,rows:readonly TrioRow[],fence:Fence,deadlineAt?:number) {
  if(!engineEnvironment()||c.storage.id!=='db')return false;
  const owed=rows.filter(r=>r.status==='FAILED'||r.status==='GENERATED'&&JSON.parse(r.judgeJson??'null')?.reviewState==='pending-board-review').length;
  for(const row of rows.filter(trioCandidate)) {
    const id=trioId(gameId,row.id,0);
    if(await c.db.auditLog.findUnique({where:{id}}))continue;
    const set=await readSet(c.db,gameId,row.id);
    if(!set||set.row.judgeJson!==row.judgeJson||set.row.assetId!==row.assetId)continue;
    if(set.view)await requestPlayerChoice({c,gameId,ownerId:set.ownerId,owed,deadlineAt,fence,unchanged:async tx=>{
      const r=await tx.targetVariantAsset.findUnique({where:{id:row.id}});
      return !!r&&trioCandidate(r)&&r.assetId===row.assetId&&r.judgeJson===row.judgeJson&&r.rejectedAssetIdsJson===set.row.rejectedAssetIdsJson;
    }},set.view);
    const timeout=retainedVerificationTimeout(deadlineAt,Date.now());
    if(timeout===null)return false;
    const changed=await withTransactionRetry(c.db, async tx=>{
      await fenceLocalPatchImages(tx,gameId);await fence(tx);
      if(await tx.auditLog.findUnique({where:{id}}))return false;
      const current=await readSet(tx,gameId,row.id);
      if(!current||current.view?.question.fingerprint!==set.view?.question.fingerprint||current.row.judgeJson!==row.judgeJson
        ||!same(current.missing,set.missing)||!same(current.shots.map(s=>s.rank),set.shots.map(s=>s.rank))
        ||current.ownerId!==set.ownerId||current.row.rejectedAssetIdsJson!==set.row.rejectedAssetIdsJson)return false;
      const worldId=gameId+':board-wizard',ledger=await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(worldId);
      if(!ledger||await worldCeilingMicroUsdOf(tx,gameId)!==6_000_000)return false;
      const budget=auditWorldBudget(ledger.snapshot,6_000_000);
      if(budget.held||budget.remainingMicroUsd<owed*SUNBURST_REVIEW_COVERAGE_MICRO_USD)return false;
      const {best,marker,selection}=await select(tx,gameId,current);
      const cas=await tx.worldBudgetLedger.updateMany({where:{worldId,revision:ledger.revision},data:{revision:{increment:1}}});
      if(cas.count!==1)return false;
      await tx.auditLog.create({data:{id,entityType:'Game',entityId:gameId,action:TRIO_SELECTION,actorType:'SYSTEM',
        metaJson:JSON.stringify({marker,selection})}});
      const receipt={...JSON.parse(best.shot.judgeJson),rankedPainting:marker,playerScale:PLAYER_SCALE,
        boardReview:undefined,verdict:null,qualityDisposition:undefined,dualContinuityCheckpoint:undefined,reviewState:'pending-board-review'};
      await tx.targetVariantAsset.update({where:{id:row.id},data:{...best.shot.geometry,status:'GENERATED',assetId:best.shot.assetId,
        promptVersion:best.shot.promptVersion,judgeJson:JSON.stringify(receipt),lastError:null}});
      await tx.targetInstance.update({where:{id:current.row.targetInstanceId},data:{status:'GENERATED',spriteKind:'image',spriteAssetId:best.shot.assetId}});
      await tx.gameScene.update({where:{id:current.row.targetInstance.gameSceneId},data:{generationStatus:'NEEDS_REGENERATION',configJson:null}});
      return true;
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout});
    if(changed)return true;
  }
  return false;
}

export async function trioMatches(db:DB,gameId:string,rowId:string,receipt:Record<string,unknown>){
  try{
    const m=trioSchema.parse(receipt.rankedPainting);
    if(m.gameId!==gameId||m.rowId!==rowId||receipt.playerScale!==PLAYER_SCALE||receipt.judgedSha256!==m.candidateSha256
      ||receipt.geometrySha256!==m.geometrySha256||receipt.hide!==m.hideId)return false;
    const set=await readSet(db,gameId,rowId,true);
    if(!set||!same(JSON.parse(set.row.judgeJson??'null'),receipt))return false;
    // The pending marker is needed to prepare PLAY VIEW. Completion must
    // bind that selection in a fresh review, never either rejected answer.
    if(set.missing&&(set.published||receipt.reviewState==='board-review-complete')) {
      const review=(receipt.boardReview as {dual?:DualReviewProof}|undefined)?.dual;
      const expected=scaleReading(receipt);
      if(receipt.reviewState!=='board-review-complete'||review?.single!=='single-sol-medium/v1'||!review.quality?.requestKey
        ||!expected||expected.selectionSha256!==m.selectionSha256||!same(review.quality.scaleReading,expected)
        ||set.shots.some(s=>s.proof.quality.requestKey===review.quality.requestKey))return false;
    }
    const {best,marker,selection}=await select(db,gameId,set);
    const original=JSON.parse(best.shot.judgeJson);
    return same(m,marker)&&same(await audit(db,gameId,rowId,0),{marker,selection})
      &&same(geometry(set.row),best.shot.geometry)&&set.row.assetId===best.shot.assetId
      &&['compositionPermission','compositionVersion','authoredReturn','pose','headPolicyVersion','seam'].every(k=>same(original[k],receipt[k]));
  }catch (error) { propagateWriteConflict(error); return false;}
}

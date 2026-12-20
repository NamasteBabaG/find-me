import { propagateWriteConflict, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { Prisma } from '@prisma/client';
import sharp from 'sharp';
import { isDeepStrictEqual as equal } from 'node:util';
import type { Container } from '../container';
import { DbStorage } from '../../infra/storage/db';
import { PrismaWorldBudgetStore } from '../../infra/db/prisma-world-budget-store';
import { SOURCE_BODY_GAP_ACTION, bodyGapHash as hash, bodyGapAuditId,
  sourceBodyGapSchema, sourceBodyGapAuthority, sourceBodyGapCandidate, composeSourceBodyGap, type SourceBodyGap } from '../../domain/generation/source-body-gap';
import { sourceBodyBirthMarkerSchema } from '../../domain/generation/detectives-operational-policy';
import { sourceBodyBirthRequestKey } from './detectives-operational-policy';
import { sourceBodyForHide, resolveLocalPatchBoardsForGame } from './source-placement-release';
import { applySourceBodyPixels, sourceBodyCompositionEvidenceMatches } from './source-body-repair-compose';
import { composeBoundedLocalPatch } from './local-patch-seam';
import { localPatchGeometry } from './local-patch-geometry';
import { playerQuestion, requestPlayerChoice, readPlayerChoice } from './player-choice';
import { readSettledTargetRaw } from './single-review-head-evidence';
import { authorizedMissingPaint } from './authorized-missing-paint';
import { bodySeamSelectionIndex, type MissingFirstPainting } from '../../domain/generation/source-body-seam';
import { retainedVerificationTimeout } from '../../domain/generation/publication-window';
import { singleMediumReviewPolicyOf } from './single-medium-policy';
import { authoredLocalPatchReviewBinding } from './local-patch-authored-return';
import { verifiedDualStage, readQualityStage, type DualReviewProof } from './local-patch-dual-evidence';
import { localPatchPublicationGeometryHash } from './local-patch-publication-policy';
import { readShippedBoardArt, type LocalPatchHideDeps } from './local-patch-hide';
import { fenceLocalPatchImages } from './local-patch-lifecycle';
import { sha256Bytes as sha } from './fixed-sprite';
import { engineEnvironment } from '../../lib/engine-env';
import { BODY_SEAM_VERSION, boundaryCost, composeBodySeam, seamAuthority, seamRefusal } from '../../domain/generation/source-body-seam';
import { PLAYER_SCALE, PLAYER_SCALE_ACTION, legacyScaleRefusal, needsPlayerScale } from '../../domain/generation/source-body-seam';
import { SUNBURST_REVIEW_COVERAGE_MICRO_USD } from '../../domain/generation/sunburst-painter';
import { auditWorldBudget } from '../../domain/generation/world-budget';
import { worldCeilingMicroUsdOf } from './world-cost-rule';

type ReadArt = NonNullable<LocalPatchHideDeps['readBoardArt']>;
type Receipt = Record<string, any>;
type Candidate = { id: string; status: string; attempts: number; assetId: string | null; judgeJson: string | null };
const incompatible = ['sourceFigureReturn', 'crownTab', 'headPixelCorrection', 'retainedNormalHead', 'crownReturn', 'authoredRecovery', 'propJoinCorrection'];
async function joined(raw: Buffer, baseline: Buffer, g: Parameters<typeof composeSourceBodyGap>[0], version: SourceBodyGap['version']) {
  const rgba = async (b: Buffer) => {
    const { data, info } = await sharp(b, { limitInputPixels: 8294400 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (info.width !== 512 || info.height !== 768 || info.channels !== 4) throw Error('BODY_GAP: native raster required');
    return data;
  };
  const compose = version === BODY_SEAM_VERSION ? composeBodySeam : composeSourceBodyGap;
  const result = compose(g, await rgba(raw), await rgba(baseline));
  if (version===BODY_SEAM_VERSION && seamAuthority(g)?.strips.length===0)
    return {png:baseline,proof:result.proof};
  return { png: await sharp(result.pixels, { raw: { width: 512, height: 768, channels: 4 } }).png().toBuffer(), proof: result.proof };
}
/** Reauthenticate the old composition and its paid refusal. This never reads a
 * mutable success claim as permission to alter a person or return boundary. */
async function baseline(db: Prisma.TransactionClient, gameId: string, rowId: string, old: Receipt, baselineAssetId: string,
  readArt: ReadArt, publishedVersion?: SourceBodyGap['version']) {
  const publication=!!publishedVersion;
  const game = await db.game.findUnique({ where: { id: gameId }, include: { childProfile: true, orders: true } });
  const child = game?.childProfile;
  const row = await db.targetVariantAsset.findUnique({ where: { id: rowId }, include: { targetInstance: { include: { gameScene: true } } } });
  if (!game || !child || !row || game.deletedAt || child.deletedAt || child.ownerId !== game.ownerId || !child.identityAssetId
    || !(game.status === 'TARGETS_GENERATING' || publication && ['READY', 'DELIVERED'].includes(game.status))
    || !publication && (game.configJson || game.readyAt) || row.targetInstance.gameScene.gameId !== gameId
    || row.targetInstance.gameScene.sceneVersion !== 13 || row.attempts < 1 || row.attempts > 3
    || game.orders.some(o => o.refundedAt || o.paymentStatus === 'REFUNDED')
    || !game.orders.some(o => o.userId === game.ownerId && o.paymentStatus === 'PAID' && o.paidAt)
    || incompatible.some(k => old[k] !== undefined) || old.sourceBodyGapFill !== undefined
    || !sourceBodyGapCandidate({ ...row, status: 'FAILED', assetId: baselineAssetId, judgeJson: JSON.stringify(old) })) return null;
  const context = await resolveLocalPatchBoardsForGame(db, gameId, 13), g = sourceBodyForHide(context, old.hide);
  const board = context.boards.find(b => b.hides.some(h => h.id === old.hide));
  const hide = board?.hides.find(h => h.id === old.hide);
  const seam = (!publication || publishedVersion===BODY_SEAM_VERSION) && row.attempts===3 && seamRefusal(old.verdict);
  const authority = g && (seam ? seamAuthority(g) : sourceBodyGapAuthority(g));
  if (!g || !authority || !board || !hide || hide.targetId !== row.targetInstance.targetId || hide.pose !== old.pose) return null;
  const before = await readArt(board.art, g.sourceSha256);
  if (!await sourceBodyCompositionEvidenceMatches(db, { gameId, hideId: hide.id, receipt: old, geometry: g, beforePng: before })) return null;
  const asset = await db.asset.findUnique({ where: { id: baselineAssetId } });
  const identity = await db.asset.findUnique({ where: { id: child.identityAssetId } });
  if (!asset || asset.deletedAt || asset.status !== 'READY' || asset.type !== 'TARGET_SPRITE' || asset.visibility !== 'GAME'
    || asset.ownerId !== game.ownerId || asset.providerRequestId !== gameId || asset.provider !== 'local-patch'
    || !identity || identity.deletedAt || identity.status !== 'READY' || identity.type !== 'IDENTITY_SHEET'
    || identity.visibility !== 'PRIVATE' || identity.ownerId !== game.ownerId) return null;
  const storage = new DbStorage(db), image = await storage.get(asset.storagePath), identitySha256 = sha(await storage.get(identity.storagePath));
  const policy = await singleMediumReviewPolicyOf(db, gameId), proof = old.boardReview?.dual as DualReviewProof;
  if (!policy || policy.identitySha256 !== identitySha256 || sha(image) !== old.judgedSha256
    || ((!publication || !seam) && old.geometrySha256 !== localPatchPublicationGeometryHash(row)) || proof.hideId !== hide.id
    || proof.imageSha256 !== old.judgedSha256 || proof.geometrySha256 !== old.geometrySha256 || proof.identitySha256 !== identitySha256
    || !proof.continuity || !proof.subject) return null;
  const original = readQualityStage(proof.quality, hide.id, 13);
  // Continuity may have appended faults to the aggregate verdict. The paid
  // scene check must itself diagnose the seam before we can try a new join.
  if (seam ? !seamRefusal(original) : !equal(original, old.verdict)) return null;
  const options = { allowSingle: true, authoredReviewBinding: authoredLocalPatchReviewBinding({ hideId: hide.id,
    imageSha256: old.judgedSha256, geometrySha256: old.geometrySha256, identitySha256, authoredReturn: old.authoredReturn }) };
  const stages = await Promise.all([verifiedDualStage(db, gameId + ':board-wizard', proof.quality, 'scene-quality', options),
    verifiedDualStage(db, gameId + ':board-wizard', proof.continuity, 'head-continuity', options),
    verifiedDualStage(db, gameId + ':board-wizard', proof.subject, 'scene-quality', options)]);
  if (stages.some(s => !s) || !stages[0]!.bytes.equals(stages[1]!.bytes) || !stages[0]!.bytes.equals(stages[2]!.bytes)) return null;
  const birth = sourceBodyBirthMarkerSchema.parse(old.sourceBodyBirth), requestKey = sourceBodyBirthRequestKey(birth);
  const paid = await readSettledTargetRaw(db, gameId, requestKey);
  return { game, row, g, hide, authority, before, image, identitySha256, paid, requestKey };
}

type Baseline = NonNullable<Awaited<ReturnType<typeof baseline>>>;
async function measure(p: Baseline, png: Buffer) {
  const {width,height} = await sharp(p.before).metadata();
  const measured = await localPatchGeometry({ hide:p.hide, boardPng:p.before, patchPng:png,
    board:{width:width!,height:height!},contentVersion:13 });
  const geometry = {rectJson:JSON.stringify(measured.geometry.rect), hitRectJson:JSON.stringify(measured.geometry.hitRect),
    headAnchorJson:JSON.stringify(measured.geometry.anchor)};
  return {geometry,fields:{ geometrySha256:localPatchPublicationGeometryHash(geometry), geometryBasis:measured.basis,
    measuredFraction:Number(measured.measuredFraction.toFixed(4)) }};
}

/** Rebuild each paid painting from the same slot, pose, mask and identity.
 * A failed first dispatch is not a painting. Its absence must be proven
 * again when selecting, adopting, assessing and publishing the result. */
async function selectPainting(db: Prisma.TransactionClient, p: Baseline, old: Receipt,
  compare?: (view: Awaited<ReturnType<typeof playerQuestion>>)=>Promise<void>) {
  if (p.authority.version !== BODY_SEAM_VERSION)
    return {...await joined(p.paid.normalized,p.image,p.g,p.authority.version), selection:undefined, measured:undefined};
  const inventory: unknown = JSON.parse(p.row.rejectedAssetIdsJson ?? '[]');
  if (!Array.isArray(inventory) || !inventory.every(id=>typeof id==='string')
    || p.row.attempts!==3 || old.geometrySha256!==(await measure(p,p.image)).fields.geometrySha256)
    throw Error('BODY_SEAM: invalid original geometry or inventory');
  const shots = [];
  let missing: MissingFirstPainting | undefined;
  for (const attempt of [1,2,3]) {
    const birth=sourceBodyBirthMarkerSchema.parse({...old.sourceBodyBirth,attempt});
    const key=sourceBodyBirthRequestKey(birth);
    if (attempt === 1) {
      const authorizationSha256 = await authorizedMissingPaint(db, p.game.id, p.row.id, key);
      if (authorizationSha256) {
        missing = { attempt: 1, authorizationSha256 };
        continue;
      }
    }
    const paid=attempt===3?p.paid:await readSettledTargetRaw(db,p.game.id,key);
    if (!equal(paid.wire.sourceBodyBirth,birth) || !equal(paid.wire.authoredReturn,old.authoredReturn)
      || paid.wire.sourceBodyRepair!==undefined) throw Error('BODY_SEAM: different payment binding');
    let png=p.image;
    if (attempt!==3) {
      const original=await applySourceBodyPixels(p.before,paid.normalized,p.g);
      const restored=await composeBoundedLocalPatch(p.before,p.g.crop,original.png,p.g.child,
        {requireAligned:true,returnRect:p.g.returnRect});
      if (!restored.usable) throw Error('BODY_SEAM: unsafe historic placement');
      png=await sharp(restored.candidate).extract(p.g.crop).png().toBuffer();
    }
    const imageSha256=sha(png), id='ast_lp_'+hash([p.game.id,p.hide.id,imageSha256]).slice(0,24);
    const asset=await db.asset.findUnique({where:{id}});
    if (!inventory.includes(id) || !asset || asset.deletedAt || asset.status!=='READY' || asset.ownerId!==p.game.ownerId
      || asset.providerRequestId!==p.game.id || asset.type!=='TARGET_SPRITE' || asset.visibility!=='GAME'
      || asset.provider!=='local-patch' || sha(await new DbStorage(db).get(asset.storagePath))!==imageSha256)
      throw Error('BODY_SEAM: missing retained game painting');
    const cost=boundaryCost(p.g,await sharp(png).ensureAlpha().raw().toBuffer());
    shots.push({png,raw:paid.normalized,rank:{attempt,cost,imageSha256,payloadSha256:paid.kept.payloadSha256}});
  }
  const finals=await Promise.all(shots.map(s=>joined(s.raw,s.png,p.g,BODY_SEAM_VERSION)));
  const view = missing ? null : await playerQuestion(finals.map(r=>r.png),p.hide.id);
  if (compare && view) await compare(view);
  const judge = view ? await readPlayerChoice(db,p.game.id,view) : null;
  const ranks = shots.map(s => s.rank);
  const index = bodySeamSelectionIndex(ranks, judge?.attempt ?? null, missing);
  const best = shots[index]!, result = finals[index]!;
  const measured=await measure(p,result.png);
  const selection={version:'player-choice/v1',judge,shots:ranks,attempt:best.rank.attempt, ...(missing ? { missing } : {}),
    geometrySha256:measured.fields.geometrySha256};
  return {...result,selection,measured};
}

/** A maintenance wake may only retry the precise calculation that now
 * succeeds with two independently authenticated pictures. No write, new
 * comparison, image dispatch or acceptance takes place in this probe. */
export async function canResumeSparseBodySeam(db: Prisma.TransactionClient, gameId: string): Promise<boolean> {
  // Discovery is read-only. An unreadable source or corrupt proof is never
  // permission to reopen a game. The worker itself must propagate errors.
  try { return await diagnoseSparseBodySeam(db, gameId); }
  catch (error) { propagateWriteConflict(error); return false; }
}

async function diagnoseSparseBodySeam(db: Prisma.TransactionClient, gameId: string): Promise<boolean> {
  const rows = await db.targetVariantAsset.findMany({ where: {
    variant: 'A', provider: 'local-patch', status: 'FAILED', attempts: 3, assetId: { not: null },
    targetInstance: { gameScene: { gameId, sceneVersion: 13 } },
  } });
  for (const row of rows.filter(sourceBodyGapCandidate)) {
    const old = JSON.parse(row.judgeJson!);
    if (!seamRefusal(old.verdict)) continue;
    const p = await baseline(db, gameId, row.id, old, row.assetId!, readShippedBoardArt);
    if (!p || p.authority.version !== BODY_SEAM_VERSION || p.row.judgeJson !== row.judgeJson
        || p.row.assetId !== row.assetId || !sourceBodyGapCandidate(p.row)) continue;
    const { selection } = await selectPainting(db, p, old);
    if (selection?.missing?.attempt === 1 && selection.shots.length === 2) return true;
  }
  return false;
}
/** Upgrade a pre-play-view selection once. The old paid evidence and held
 * requests stay accounted for. Never re-open an answered play-scale question. */
async function prepareLegacyPlayView(tx:Prisma.TransactionClient, gameId:string, candidate:Candidate, readArt:ReadArt) {
  const row=await tx.targetVariantAsset.findUnique({where:{id:candidate.id}});
  if (!row || row.assetId!==candidate.assetId || row.judgeJson!==candidate.judgeJson || !needsPlayerScale(row)) return false;
  const j=JSON.parse(row.judgeJson!), m=sourceBodyGapSchema.parse(j.sourceBodyGapFill);
  const id='aud_scale_'+hash([gameId,m.auditId,PLAYER_SCALE]).slice(0,40);
  if (await tx.auditLog.findUnique({where:{id}})) return false;
  const game=await tx.game.findUnique({where:{id:gameId}});
  if (!game || game.status!=='TARGETS_GENERATING' || game.configJson || game.readyAt
    || !(await sourceBodyGapBaseline(tx,gameId,m,readArt))) return false;
  const proof=j.boardReview.dual as DualReviewProof;
  if (proof.imageSha256!==m.candidateSha256 || proof.hideId!==m.hideId || proof.identitySha256!==m.identitySha256
    || proof.geometrySha256!==j.geometrySha256 || !proof.subject || !proof.continuity
    || !legacyScaleRefusal(readQualityStage(proof.quality,m.hideId,13))) return false;
  const worldId=gameId+':board-wizard', options={allowSingle:true,authoredReviewBinding:authoredLocalPatchReviewBinding({
    hideId:m.hideId,imageSha256:m.candidateSha256,geometrySha256:j.geometrySha256,identitySha256:m.identitySha256,authoredReturn:j.authoredReturn})};
  const [q,h,s]=await Promise.all([verifiedDualStage(tx,worldId,proof.quality,'scene-quality',options),
    verifiedDualStage(tx,worldId,proof.continuity,'head-continuity',options),verifiedDualStage(tx,worldId,proof.subject,'scene-quality',options)]);
  if (!q || !h || !s || !q.bytes.equals(h.bytes) || !q.bytes.equals(s.bytes)) return false;
  const ledger=await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(worldId);
  if (!ledger || await worldCeilingMicroUsdOf(tx,gameId)!==6_000_000) return false;
  const budget=auditWorldBudget(ledger.snapshot,6_000_000);
  if (budget.held || budget.remainingMicroUsd<SUNBURST_REVIEW_COVERAGE_MICRO_USD) return false;
  const cas=await tx.worldBudgetLedger.updateMany({where:{worldId,revision:ledger.revision},data:{revision:{increment:1}}});
  if (cas.count!==1) return false;
  await tx.auditLog.create({data:{id,actorType:'SYSTEM',action:PLAYER_SCALE_ACTION,entityType:'Game',entityId:gameId,
    metaJson:JSON.stringify({previousJudgeJson:row.judgeJson,selection:m.auditId,providerCalls:0,approvalTransferred:false})}});
  const receipt={...j,playerScale:PLAYER_SCALE,verdict:null,wireFault:null,boardReview:undefined,
    dualContinuityCheckpoint:undefined,qualityDisposition:undefined,reviewState:'pending-board-review'};
  await tx.targetVariantAsset.update({where:{id:row.id},data:{status:'GENERATED',lastError:null,judgeJson:JSON.stringify(receipt)}});
  await tx.targetInstance.update({where:{id:row.targetInstanceId},data:{status:'GENERATED',spriteKind:'image',spriteAssetId:row.assetId}});
  return true;
}
/** Restore a fixed background gap or rank three retained shots, then send
 * the selected shipping through a fresh review. No additional paint. */
export async function correctSourceBodyGap(c: Container, gameId: string, rows: readonly Candidate[], fence: (tx: Prisma.TransactionClient) => Promise<void>,
  readArt: ReadArt = readShippedBoardArt,deadlineAt?:number) {
  // The ordinary worker may buy only a price-bounded comparison, never a re-paint.
  if (!engineEnvironment() || c.storage.id !== 'db') return false;
  for (const candidate of rows.filter(needsPlayerScale)) {
    if (await withTransactionRetry(c.db, async tx=>{
      await fenceLocalPatchImages(tx,gameId); await fence(tx);
      return prepareLegacyPlayView(tx,gameId,candidate,readArt);
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:30000})) return true;
  }
  for (const candidate of rows.filter(sourceBodyGapCandidate)) {
    const prior=JSON.parse(candidate.judgeJson!);
    const compare=candidate.attempts===3 && seamRefusal(prior.verdict);
    if (compare) {
      const current=await c.db.targetVariantAsset.findUnique({where:{id:candidate.id}});
      if(!current||current.status!=='FAILED'||current.assetId!==candidate.assetId||current.judgeJson!==candidate.judgeJson)continue;
      const p=await baseline(c.db,gameId,current.id,prior,current.assetId!,readArt);
      if(!p?.game.ownerId)continue;
      const ownerId=p.game.ownerId;
      // Price the final assessment and all the other unfinished slots first.
      const owed=rows.filter(r=>r.status==='FAILED'||(r.status==='GENERATED' &&
        JSON.parse(r.judgeJson??'null')?.reviewState==='pending-board-review')).length;
      await selectPainting(c.db,p,prior,view=>requestPlayerChoice({
        c,gameId,ownerId,owed,deadlineAt,fence,unchanged:async tx=>{
          const r=await tx.targetVariantAsset.findUnique({where:{id:current.id}});
          return !!r&&r.status==='FAILED'&&r.assetId===current.assetId&&r.judgeJson===current.judgeJson
            &&r.rejectedAssetIdsJson===current.rejectedAssetIdsJson&&r.attempts===3;
        }
      },view));
    }
    const timeout = compare ? retainedVerificationTimeout(deadlineAt, Date.now()) : 30_000;
    if (timeout === null) return false;
    const changed = await withTransactionRetry(c.db, async tx => {
      await fenceLocalPatchImages(tx, gameId); await fence(tx);
      const worldId = gameId + ':board-wizard', ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(worldId);
      if (!ledger) return false;
      if (compare) {
        const cap = await worldCeilingMicroUsdOf(tx, gameId);
        if (cap !== 6_000_000) return false;
        const budget = auditWorldBudget(ledger.snapshot, cap);
        const owed = rows.filter(r => r.status === 'GENERATED'
          && JSON.parse(r.judgeJson ?? 'null')?.reviewState === 'pending-board-review').length;
        if (budget.held || budget.remainingMicroUsd < (1 + owed) * SUNBURST_REVIEW_COVERAGE_MICRO_USD) return false;
      }
      const row = await tx.targetVariantAsset.findUnique({ where: { id: candidate.id } });
      if (!row || !sourceBodyGapCandidate(row) || row.judgeJson !== candidate.judgeJson || row.assetId !== candidate.assetId) return false;
      const old = JSON.parse(row.judgeJson!), p = await baseline(tx, gameId, row.id, old, row.assetId!, readArt);
      if (!p) return false;
      const result = await selectPainting(tx,p,old);
      if (!result.selection && !result.proof.changedPixels) return false;
      const body = { version: p.authority.version, gameId, rowId: row.id, hideId: old.hide, attempts: row.attempts,
        authoritySha256: hash(p.authority), baselineReceiptSha256: sha(Buffer.from(row.judgeJson!)), baselineAssetId: row.assetId!,
        baselineImageSha256: old.judgedSha256, sourceRequestKey: p.requestKey, sourceFingerprint: p.paid.kept.operationFingerprint,
        sourcePayloadSha256: p.paid.kept.payloadSha256, normalizedRawSha256: sha(p.paid.normalized), sourcePngSha256: sha(p.before),
        geometrySha256: old.geometrySha256, identitySha256: p.identitySha256, candidateSha256: sha(result.png),
        ...(result.selection ? {selectionSha256:hash(result.selection),selectedAttempt:result.selection.attempt} : {}) };
      const marker = sourceBodyGapSchema.parse({ ...body, auditId: bodyGapAuditId(body) });
      if (await tx.auditLog.findUnique({ where: { id: marker.auditId } })) return false;
      const cas = await tx.worldBudgetLedger.updateMany({ where: { worldId, revision: ledger.revision }, data: { revision: { increment: 1 } } });
      if (cas.count !== 1) return false;
      const assetId = 'ast_bgp_' + hash([gameId, row.id, marker.candidateSha256]).slice(0, 24), key = `game/${assetId}.png`;
      await tx.asset.create({ data: { id: assetId, ownerId: p.game.ownerId, type: 'TARGET_SPRITE', visibility: 'GAME', status: 'READY', storagePath: key,
        mimeType: 'image/png', width: 512, height: 768, bytes: result.png.length, costCents: 0, provider: 'local-patch', providerRequestId: gameId } });
      await new DbStorage(tx).put(key, result.png, 'image/png');
      const rejected: unknown = JSON.parse(row.rejectedAssetIdsJson ?? '[]');
      if (!Array.isArray(rejected) || !rejected.every(v => typeof v === 'string')) throw Error('BODY_GAP: invalid retained inventory');
      await tx.auditLog.create({ data: { id: marker.auditId, actorType: 'SYSTEM', action: SOURCE_BODY_GAP_ACTION, entityType: 'Game', entityId: gameId,
        metaJson: JSON.stringify({ marker, assetId, previousJudgeJson: row.judgeJson, previousCostCents: row.costCents, proof: result.proof,
          selection:result.selection, providerCalls: 0, attemptsPreserved: true, cyclesPreserved: true, requestsPreserved: true, approvalTransferred: false }) } });
      const receipt = { ...old, ...result.measured?.fields, sourceBodyGapFill: marker, judgedSha256: marker.candidateSha256, verdict: null, wireFault: null,
        ...(result.selection?{playerScale:PLAYER_SCALE}:{}),
        boardReview: undefined, dualContinuityCheckpoint: undefined, qualityDisposition: undefined, reviewState: 'pending-board-review' };
      await tx.targetVariantAsset.update({ where: { id: row.id }, data: { assetId, ...result.measured?.geometry, status: 'GENERATED', judgeJson: JSON.stringify(receipt), lastError: null,
        rejectedAssetIdsJson: JSON.stringify([...new Set([...rejected, row.assetId!])]) } });
      await tx.targetInstance.update({ where: { id: row.targetInstanceId }, data: { status: 'GENERATED', spriteKind: 'image', spriteAssetId: assetId } });
      await tx.gameScene.update({ where: { id: p.row.targetInstance.gameSceneId }, data: { generationStatus: 'NEEDS_REGENERATION', configJson: null } });
      return true;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout });
    if (changed) return true;
  }
  return false;
}
/** Every review/publication reproduces candidate bytes and the original paid
 * mask, refusal, RAW, identity, geometry and owned assets. Claimed zeros do not authorize. */
export async function sourceBodyGapBaseline(db: Prisma.TransactionClient, gameId: string, marker: SourceBodyGap,
  readArt: ReadArt = readShippedBoardArt) {
  try {
    const m = sourceBodyGapSchema.parse(marker), { auditId, ...body } = m;
    if (m.gameId !== gameId || auditId !== bodyGapAuditId(body)) return null;
    const audit = await db.auditLog.findUnique({ where: { id: auditId } }), meta = audit && JSON.parse(audit.metaJson ?? 'null');
    if (!audit || audit.actorType !== 'SYSTEM' || audit.actorId !== null || audit.action !== SOURCE_BODY_GAP_ACTION
      || audit.entityType !== 'Game' || audit.entityId !== gameId || !equal(meta?.marker, m)
      || sha(Buffer.from(meta.previousJudgeJson)) !== m.baselineReceiptSha256) return null;
    const previous = JSON.parse(meta.previousJudgeJson), p = await baseline(db, gameId, m.rowId, previous, m.baselineAssetId, readArt, m.version);
    if (!p || p.row.attempts !== m.attempts || p.row.costCents !== meta.previousCostCents || p.row.assetId !== meta.assetId
      || hash(p.authority) !== m.authoritySha256 || sha(p.before) !== m.sourcePngSha256 || p.identitySha256 !== m.identitySha256
      || p.paid.kept.operationFingerprint !== m.sourceFingerprint || p.paid.kept.payloadSha256 !== m.sourcePayloadSha256
      || p.requestKey !== m.sourceRequestKey || sha(p.paid.normalized) !== m.normalizedRawSha256
      || previous.judgedSha256 !== m.baselineImageSha256 || previous.geometrySha256 !== m.geometrySha256) return null;
    const current = JSON.parse(p.row.judgeJson ?? 'null');
    if (!equal(current?.sourceBodyGapFill, m) || current.judgedSha256 !== m.candidateSha256 || current.geometrySha256 !== localPatchPublicationGeometryHash(p.row)
      || !equal(current.sourceBodyBirth, previous.sourceBodyBirth) || !equal(current.sourceBodyComposition, previous.sourceBodyComposition)
      || !equal(current.authoredReturn, previous.authoredReturn) || incompatible.some(k => current[k] !== undefined)) return null;
    if (m.version !== p.authority.version) return null;
    const result = await selectPainting(db,p,previous), asset = await db.asset.findUnique({ where: { id: meta.assetId } });
    if (m.selectedAttempt!==result.selection?.attempt || !equal(result.selection,meta.selection)
      || (result.selection ? hash(result.selection) : undefined)!==m.selectionSha256
      || current.geometrySha256!==(result.measured?.fields.geometrySha256 ?? m.geometrySha256)) return null;
    const expectedId = 'ast_bgp_' + hash([gameId, m.rowId, m.candidateSha256]).slice(0, 24);
    if (sha(result.png) !== m.candidateSha256 || !equal(result.proof, meta.proof) || !asset || asset.id !== expectedId
      || asset.storagePath !== `game/${expectedId}.png` || asset.ownerId !== p.game.ownerId || asset.deletedAt || asset.status !== 'READY'
      || asset.provider !== 'local-patch' || asset.providerRequestId !== gameId || asset.type !== 'TARGET_SPRITE' || asset.visibility !== 'GAME'
      || sha(await new DbStorage(db).get(asset.storagePath)) !== m.candidateSha256) return null;
    return { previous, previousJudgeJson: meta.previousJudgeJson as string, assetId: asset.id, variantId: m.rowId };
  } catch (error) { propagateWriteConflict(error); return null; }
}

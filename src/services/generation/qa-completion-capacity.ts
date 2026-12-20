import { propagateWriteConflict, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { jobRecoveryEvidence } from "./job-recovery-evidence";
import { Prisma } from "@prisma/client";
import { DbStorage } from "../../infra/storage/db";
import type { Container } from "../container";
import { env } from "../../lib/env";
import { QA_COMPLETION_CAPACITY, QA_COMPLETION_CAP, qaCompletionCapacityId, qaCompletionStateSchema,
  qaCompletionPlanSchema, qaCompletionReceiptSchema, qaCompletionConfirmation, QA_KINGDOM_COMPLETION_CAPACITY,
  QA_KINGDOM_COMPLETION_CAP, QA_KINGDOM_TAIL_CAPACITY, QA_KINGDOM_TAIL_CAP, qaKingdomTailCapacityId,
  qaKingdomTailReviewSchema, type QaCompletionReceipt } from "../../domain/generation/qa-completion-capacity";
import { SUNBURST_MIN_CAPACITY_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { boardConditioningHash as hash } from "./board-conditioned-source";
import { sha256Bytes } from "./fixed-sprite";
import { singleMediumReviewPolicyOf } from "./single-medium-policy";
import { subjectUpgradeOf } from "./subject-enrollment";
import { identityRevisionPending } from "./identity-source-revision-state";
import { identityGateReceiptOf, identityReceiptReadyForPublication } from "./board-wizard-identity-gate";
import { resolveLocalPatchBoardsForGame } from "./source-placement-release";
import { PrismaWorldBudgetStore, WORLD_BUDGET_LEDGER_MAX_REVISION } from "../../infra/db/prisma-world-budget-store";
import { backgroundReviewWaiting, backgroundRoundOfKey } from "./continuity-background";
import { auditWorldBudget, getMatchingUnknownContinuationApproval } from "./world-budget";
import { WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT } from "../../domain/generation/world-budget";
import { leanReviewPolicyOf } from "../../domain/generation/visual-review-policy";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import { applyBoardWizardBudgetCap, type BoardWizardBudgetGrant } from "./board-wizard-budget";
import { isGameStatus, isPlayable } from "../../domain/order-state";
import { QA_COMPLETION_RECOVERY, qaCompletionEngineRest, qaCompletionGuidedRepair, qaCompletionUnknownsPreserved } from "../../domain/generation/qa-completion-recovery";
import { localPatchReadyReviewOwed } from "../../domain/scene/local-patch-progress";
import { nativeSizeSelfRepairWork } from "../../domain/scene/local-patch-self-repair";
import { legacyHeadCorrectionCandidate } from "../../domain/generation/legacy-paid-join-head";
import { visibleHeadPolicyRecoveryCandidate } from "../../domain/generation/visible-head-policy-recovery";
import { retainedNormalHeadRecoveryCandidate } from "../../domain/generation/retained-normal-head";
import { localPatchVarietyExhaustedUndecided } from "./local-patch-dual-evidence";
import { isOneHideWaitStep, ONE_HIDE_AWAITING_OWNER, ONE_HIDE_HOLD } from "./one-hide-owner-record";

const ACTION = "generation:qa-medium-completion-capacity";
const TAIL_ACTION = "generation:qa-kingdom-tail-capacity";
const EXHAUSTED = "local-patch:recovery-exhausted";
function demand(value: unknown, message: string): asserts value { if (!value) throw Error("QA_COMPLETION: " + message); }
const qualified = (c: Container) => env().APP_ENV === "qa" && c.storage?.id === "db";

/** Cheap live binding, also valid after the ordinary successful source purge.
 * The grant is withdrawn by refund, deletion, ownership or canonical changes. */
async function stateOf(c: Container, gameId: string) {
  demand(qualified(c) && /^[A-Za-z0-9_-]{1,160}$/.test(gameId), "Qualified QA world required");
  const [game,pin,enrollment]=await Promise.all([
    c.db.game.findUnique({where:{id:gameId},include:{childProfile:true,orders:true,scenes:{orderBy:{orderIndex:"asc"}}}}),
    singleMediumReviewPolicyOf(c.db,gameId),subjectUpgradeOf(c.db,gameId),
  ]);
  const child = game?.childProfile;
  demand(game && pin && enrollment && child && !game.deletedAt && game.status!=="DELETED" && !child.deletedAt
    && game.styleVersion==="local-patch-world-v1" && game.ownerId===enrollment.ownerId && child.ownerId===game.ownerId
    && child.id===game.childProfileId && child.identityAssetId===enrollment.identityAssetId && child.avatarAssetId
    && child.ageYears===enrollment.ageYears && pin.identitySha256===enrollment.identitySha256
    && game.scenes.length===9 && game.scenes.every((s,i)=>s.sceneVersion===pin.sceneVersion&&s.orderIndex===i)
    && new Set(game.scenes.map(s=>s.sceneSlug)).size===9 && !await identityRevisionPending(c.db,gameId), "Original complete MEDIUM source world required");
  const orders=game.orders.filter(o=>o.userId===game.ownerId&&o.paymentStatus==="PAID"&&o.paidAt&&!o.refundedAt);
  demand(orders.length>0&&!game.orders.some(o=>o.paymentStatus==="REFUNDED"||o.refundedAt), "Verified original payment required");
  const [identity,avatar,review,context]=await Promise.all([
    c.db.asset.findUniqueOrThrow({where:{id:child.identityAssetId}}),c.db.asset.findUniqueOrThrow({where:{id:child.avatarAssetId}}),
    identityGateReceiptOf(c.db,child.identityAssetId),resolveLocalPatchBoardsForGame(c.db,gameId,pin.sceneVersion),
  ]);
  demand([identity,avatar].every(a=>a.ownerId===game.ownerId&&a.status==="READY"&&!a.deletedAt)
    && identity.type==="IDENTITY_SHEET"&&identity.visibility==="PRIVATE"&&avatar.type==="AVATAR"&&avatar.visibility==="GAME"
    && review&&identityReceiptReadyForPublication(review,pin.sceneVersion)&&review.sheetSha256===enrollment.identitySha256
    && review.provenance.photoAssetId===enrollment.photoAssetId&&review.provenance.photoSha256===enrollment.photoSha256
    && review.provenance.ageYears===child.ageYears&&hash(review.provenance.crop)===hash(child.photoCropJson?JSON.parse(child.photoCropJson):null), "Original owned identity approval required");
  if(child.originalPhotoAssetId===enrollment.photoAssetId){
    const photo=await c.db.asset.findUnique({where:{id:enrollment.photoAssetId}});
    demand(photo&&photo.ownerId===game.ownerId&&photo.visibility==="PRIVATE"&&photo.status==="READY"&&!photo.deletedAt,"Live original private source required");
  }else{
    demand(child.originalPhotoAssetId===null&&isGameStatus(game.status)&&isPlayable(game.status)&&game.configJson, "Original private source required");
    const purges=await c.db.auditLog.findMany({where:{actorType:"SYSTEM",action:"local-patch:photo-purged-after-approval",entityType:"Asset",entityId:identity.id},select:{metaJson:true}});
    demand(purges.some(p=>JSON.parse(p.metaJson??"null")?.photoAssetId===enrollment.photoAssetId), "Verified successful source purge required");
  }
  demand(context.release&&context.manifestSha256,"Original pinned source family required");
  const state=qaCompletionStateSchema.parse({gameId,worldId:gameId+":board-wizard",ownerId:game.ownerId,childId:child.id,sceneVersion:pin.sceneVersion,
    scenesSha256:hash(game.scenes.map(s=>({id:s.id,slug:s.sceneSlug,version:s.sceneVersion,order:s.orderIndex}))),familySha256:hash({pin:context.release,manifest:context.manifestSha256}),
    paymentSha256:hash(orders.map(o=>({id:o.id,userId:o.userId,provider:o.provider,paymentStatus:o.paymentStatus,paidAt:o.paidAt,refundedAt:o.refundedAt})).sort((a,b)=>a.id.localeCompare(b.id))),
    reviewAuthoritySha256:pin.authorizationSha256,enrollmentSha256:hash(enrollment),identityReviewSha256:hash(review),
    identityAssetId:identity.id,identitySha256:enrollment.identitySha256,avatarAssetId:avatar.id,photoAssetId:enrollment.photoAssetId,
    photoSha256:enrollment.photoSha256,ageYears:child.ageYears,cropSha256:hash(child.photoCropJson?JSON.parse(child.photoCropJson):null)});
  const kingdomAgeEight = context.release.baseSceneVersion === 13
    && context.release.worldSlug === "kingdom" && child.ageYears === 8;
  return {game,child,identity,avatar,state,kingdomAgeEight};
}

/** Shared read-only identity/payment/source binding; grants keep separate versions. */
export const qaCompletionSourceState = stateOf;

type ReceiptDb = Pick<Prisma.TransactionClient, "auditLog">;
async function receiptOf(db: ReceiptDb, gameId: string, tail = false): Promise<QaCompletionReceipt|null> {
  const row=await db.auditLog.findUnique({where:{id:tail ? qaKingdomTailCapacityId(gameId) : qaCompletionCapacityId(gameId)}});if(!row)return null;
  const receipt=qaCompletionReceiptSchema.parse(JSON.parse(row.metaJson??"null")),{authorizationSha256,...body}=receipt;
  demand(row.actorType==="ADMIN"&&row.actorId===receipt.operatorId&&receipt.operatorId===receipt.state.ownerId
    &&row.action===(tail ? TAIL_ACTION : ACTION)&&(receipt.version===QA_KINGDOM_TAIL_CAPACITY)===tail
    &&row.entityType==="Game"&&row.entityId===gameId&&receipt.state.gameId===gameId
    &&receipt.state.worldId===gameId+":board-wizard"&&row.metaJson===JSON.stringify(receipt)&&authorizationSha256===hash(body), "Invalid immutable completion authority");
  const {planSha256:_plan,operatorId:_operator,ownerAuthorizationSha256:_owner,authorizedAt:_at,automaticExtension:_extension,
    requestsPreserved:_requests,attemptsPreserved:_attempts,qualityPolicyPreserved:_quality,...binding}=body;
  demand(receipt.planSha256===hash(qaCompletionPlanSchema.parse(binding)), "Completion plan binding changed");
  return receipt;
}

async function verifyTailReceipt(db: ReceiptDb, gameId: string, previous: QaCompletionReceipt | null) {
  const tail = await receiptOf(db, gameId, true);
  if (!tail) return null;
  demand(previous?.version === QA_KINGDOM_COMPLETION_CAPACITY && tail.previousAuthorizationSha256 === previous.authorizationSha256
    && JSON.stringify(tail.state) === JSON.stringify(previous.state) && tail.ledgerRevision > previous.ledgerRevision,
    "Tail receipt does not preserve its original authorization");
  return tail;
}

export async function readQaKingdomTailReceipt(db: ReceiptDb, gameId: string) {
  if (env().APP_ENV !== "qa") return null;
  const previous = await receiptOf(db, gameId);
  return previous?.version === QA_KINGDOM_COMPLETION_CAPACITY ? verifyTailReceipt(db, gameId, previous) : null;
}

async function effectiveReceipt(db: ReceiptDb, gameId: string) {
  const previous = await receiptOf(db, gameId);
  return previous?.version === QA_KINGDOM_COMPLETION_CAPACITY ? await verifyTailReceipt(db, gameId, previous) ?? previous : previous;
}

export async function readQaCompletionCapacity(c: Container, worldId: string): Promise<BoardWizardBudgetGrant|null> {
  if(!qualified(c)||!/^[A-Za-z0-9_-]{1,160}:board-wizard$/.test(worldId))return null;
  const gameId=worldId.slice(0,-":board-wizard".length),receipt=await effectiveReceipt(c.db,gameId);if(!receipt)return null;
  let live;try{live=await stateOf(c,gameId);}catch (error) { propagateWriteConflict(error); return null;}
  return JSON.stringify(live.state)===JSON.stringify(receipt.state)
    && (receipt.version === QA_COMPLETION_CAPACITY || live.kingdomAgeEight)
    ?{worldId,capMicroUsd:receipt.capMicroUsd,
      // Existing composition proofs name the original grant even after a budget amendment.
      authorizationSha256:receipt.previousAuthorizationSha256 ?? receipt.authorizationSha256}:null;
}

/** Owner-admin visibility only: a recorded grant must not silently disappear
 * from the order page when its immutable source binding no longer matches. */
export async function qaCompletionCapacityStatus(c: Container, gameId: string) {
  if(!qualified(c)||!/^[A-Za-z0-9_-]{1,160}$/.test(gameId))return null;
  const receipt=await effectiveReceipt(c.db,gameId);if(!receipt)return null;
  return {ownerId:receipt.state.ownerId,capMicroUsd:receipt.capMicroUsd,
    status:await readQaCompletionCapacity(c,receipt.state.worldId)?"active" as const:"withdrawn" as const};
}

/** No purchases or writes: freeze the exact paid unfinished world, hold and
 * financial history the owner administrator will authorize. */
export async function planQaCompletionCapacity(c: Container, gameId: string) {
  const previous = await effectiveReceipt(c.db, gameId);
  demand(!previous || previous.version === QA_KINGDOM_COMPLETION_CAPACITY, "Completion authority already exists");
  const live=await stateOf(c,gameId),{game,child,state,kingdomAgeEight}=live;
  demand(!previous || kingdomAgeEight && JSON.stringify(previous.state) === JSON.stringify(state), "Original Kingdom authority changed");
  demand(game.status==="TARGETS_GENERATING"&&!game.configJson&&!game.readyAt&&child.originalPhotoAssetId===state.photoAssetId, "Unfinished original source required");
  const photo=await c.db.asset.findUniqueOrThrow({where:{id:state.photoAssetId}});
  demand(photo.ownerId===state.ownerId&&photo.visibility==="PRIVATE"&&photo.status==="READY"&&!photo.deletedAt
    &&sha256Bytes(await c.storage.get(photo.storagePath))===state.photoSha256
    &&sha256Bytes(await c.storage.get(live.identity.storagePath))===state.identitySha256, "Exact live source pixels required");
  const job=await c.db.generationJob.findUniqueOrThrow({where:{id:"job_"+gameId}});
  const onHold = job.status==="FAILED"&&[EXHAUSTED,"local-patch:needs-release"].includes(job.currentStep??"");
  const queued = kingdomAgeEight && job.status === "QUEUED" && job.currentStep === "local-patch";
  demand(onHold || queued, "Explicit original recovery hold or idle Kingdom queue required");
  demand(!(await backgroundReviewWaiting(c.db,gameId,{inFlightOnly:true})).size,"Existing provider work must settle first");
  const stored=await PrismaWorldBudgetStore.forReadOnlyTransaction(c.db).read(state.worldId);
  demand(stored&&stored.revision<WORLD_BUDGET_LEDGER_MAX_REVISION,"Safe existing ledger required");
  const audit=previous ? auditWorldBudget(stored.snapshot, QA_KINGDOM_COMPLETION_CAP)
    : applyBoardWizardBudgetCap(auditWorldBudget(stored.snapshot));
  demand(audit.committedMicroUsd>0&&!audit.overCapMicroUsd&&!audit.pendingRequestKeys.length&&!audit.conflictRequestKeys.length&&!audit.overrunRequestKeys.length, "Reconcile pending or conflicting purchases first");
  demand(!kingdomAgeEight || audit.remainingMicroUsd < SUNBURST_MIN_CAPACITY_MICRO_USD, "The next painting still fits the original Kingdom budget");
  const rows=await c.db.targetVariantAsset.findMany({where:{variant:"A",targetInstance:{gameScene:{gameId}}},orderBy:{id:"asc"}});
  demand(kingdomAgeEight ? rows.length === 27 : rows.length > 0,"Retained work required");
  let tail = {};
  if (previous) {
    const remaining = rows.filter(row => {
      const receipt=JSON.parse(row.judgeJson??"null");
      return row.status!=="GENERATED" || receipt?.reviewState!=="board-review-complete" || receipt?.qualityDisposition?.state!=="acceptable";
    });
    demand(remaining.length>=1 && remaining.length<=3, "Only a diagnosed Kingdom tail may receive the additional dollar");
    const held = stored.snapshot.requests.filter(row => row.state === "unknown"
      && !getMatchingUnknownContinuationApproval(stored.snapshot, row.requestKey));
    const failure = held[0];
    demand(held.length === 1 && failure?.scope === "judge" && failure.origin === "reserved"
      && (stored.snapshot.unknownContinuationApprovals??[]).filter(a=>a.version==="world-automatic-review-recovery/v5").length===WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT
      && qaCompletionUnknownsPreserved(stored.snapshot.requests.filter(row=>row.requestKey!==failure.requestKey), previous.unknowns),
      "The exact new interrupted review and prior full reserves are required");
    const [round, retained] = await Promise.all([
      backgroundRoundOfKey(c.db, gameId, state.worldId, failure.requestKey),
      new PrismaRetainedPurchaseStore(c.db).get(state.worldId, failure.requestKey),
    ]);
    const { admittedInterruption, providerFailureRefusal } = await import("./local-patch-review-interruption-recovery");
    const interruption = retained && !retained.evidence && retained.operationFingerprint===failure.operationFingerprint
      ? await admittedInterruption(c,gameId,state.worldId,failure.requestKey,retained) : null;
    demand(round?.terminal?.kind==="outcome" && round.terminal.errorCode==="server_is_overloaded"
      && leanReviewPolicyOf(round.intent.policyVersion??"")?.serviceTier==="flex"
      && round.intent.fingerprint===failure.operationFingerprint && round.intent.reserveMicroUsd===failure.reserveMicroUsd
      && interruption?.shape==="provider-failed" && !await providerFailureRefusal(c,gameId,state.worldId,failure.requestKey),
      "A bound terminal Flex overload with no usable answer is required");
    const bound = remaining.find(row=>row.id===round.intent.binding.variantId);
    const candidate = JSON.parse(bound?.judgeJson??"null");
    demand(bound?.status==="GENERATED" && !!bound.assetId && candidate?.reviewState==="pending-board-review"
      && candidate.hide===round.intent.binding.hideId && candidate.judgedSha256===round.intent.binding.imageSha256
      && candidate.geometrySha256===round.intent.binding.geometrySha256 && round.intent.binding.identitySha256===state.identitySha256,
      "The exact already-painted shipping must still await review");
    tail={previousAuthorizationSha256:previous.authorizationSha256,interruptedReview:qaKingdomTailReviewSchema.parse({
      requestKey:failure.requestKey,operationFingerprint:failure.operationFingerprint,variantId:bound.id,
      imageSha256:candidate.judgedSha256,geometrySha256:candidate.geometrySha256,roundSha256:hash({intent:round.intent,terminal:round.terminal}),
    })};
  }
  const binding=qaCompletionPlanSchema.parse({version:previous ? QA_KINGDOM_TAIL_CAPACITY : kingdomAgeEight ? QA_KINGDOM_COMPLETION_CAPACITY : QA_COMPLETION_CAPACITY,
    state,baseCapMicroUsd:previous ? QA_KINGDOM_COMPLETION_CAP : 4_000_000,
    capMicroUsd:previous ? QA_KINGDOM_TAIL_CAP : kingdomAgeEight ? QA_KINGDOM_COMPLETION_CAP : QA_COMPLETION_CAP,
    jobId:job.id,jobSha256:hash(jobRecoveryEvidence(job)),ledgerRevision:stored.revision,ledgerSha256:hash(stored.snapshot),rowsSha256:hash(rows),
    committedMicroUsd:audit.committedMicroUsd,reservedMicroUsd:audit.reservedMicroUsd,
    unknowns:stored.snapshot.requests.filter(r=>r.state==="unknown").map(r=>({requestKey:r.requestKey,operationFingerprint:r.operationFingerprint,reserveMicroUsd:r.reserveMicroUsd})).sort((a,b)=>a.requestKey.localeCompare(b.requestKey)),
    ...tail});
  return {binding,planSha256:hash(binding),job};
}

/** Capacity and one requeue only. No request, image, verdict, attempt or
 * UNKNOWN reserve changes; the ordinary job still diagnoses and qualifies art. */
export async function authorizeQaCompletionCapacity(c: Container,input:{gameId:string;operatorId:string;expectedPlanSha256:string;
  ownerAuthorizationSha256:string;confirmation?:string}) {
  demand(qualified(c)&&/^[a-f0-9]{64}$/.test(input.expectedPlanSha256)&&/^[a-f0-9]{64}$/.test(input.ownerAuthorizationSha256),"Bound owner authorization required");
  const user=await c.db.user.findUnique({where:{id:input.operatorId}});
  demand(user&&c.adminEmails?.some(email=>email.trim().toLowerCase()===user.email.trim().toLowerCase()),"Owner administrator required");
  const previous=input.confirmation===qaCompletionConfirmation(QA_KINGDOM_TAIL_CAP)
    ? await readQaKingdomTailReceipt(c.db,input.gameId) : await receiptOf(c.db,input.gameId);
  if(previous){demand(previous.operatorId===input.operatorId&&previous.planSha256===input.expectedPlanSha256
    &&previous.ownerAuthorizationSha256===input.ownerAuthorizationSha256
    &&(input.confirmation ?? qaCompletionConfirmation(QA_COMPLETION_CAP)) === qaCompletionConfirmation(previous.capMicroUsd)
    &&await readQaCompletionCapacity(c,previous.state.worldId),"Existing authorization differs");return previous;}
  const plan=await planQaCompletionCapacity(c,input.gameId);
  demand(plan.planSha256===input.expectedPlanSha256&&plan.binding.state.ownerId===input.operatorId,"Owner or completion plan changed");
  demand((input.confirmation ?? qaCompletionConfirmation(QA_COMPLETION_CAP)) === qaCompletionConfirmation(plan.binding.capMicroUsd),
    "Confirmation must bind the planned budget");
  return withTransactionRetry(c.db, async tx=>{
    await fenceLocalPatchImages(tx,input.gameId);
    const scoped={...c,db:tx as Container["db"],storage:new DbStorage(tx)},fresh=await planQaCompletionCapacity(scoped,input.gameId);
    demand(fresh.planSha256===plan.planSha256,"Concurrent completion state changed");
    const body={...fresh.binding,planSha256:fresh.planSha256,operatorId:input.operatorId,ownerAuthorizationSha256:input.ownerAuthorizationSha256,
      authorizedAt:new Date().toISOString(),automaticExtension:false as const,requestsPreserved:true as const,attemptsPreserved:true as const,qualityPolicyPreserved:true as const};
    const receipt=qaCompletionReceiptSchema.parse({...body,authorizationSha256:hash(body)});
    const ledger=await tx.worldBudgetLedger.updateMany({where:{worldId:receipt.state.worldId,revision:receipt.ledgerRevision},data:{revision:{increment:1}}});
    const job=await tx.generationJob.updateMany({where:{id:receipt.jobId,status:fresh.job.status,currentStep:fresh.job.currentStep,attempts:fresh.job.attempts,
      updatedAt:fresh.job.updatedAt,lastError:fresh.job.lastError},data:{status:"QUEUED",currentStep:"local-patch",lastError:null}});
    demand(ledger.count===1&&job.count===1,"Completion hold changed before authorization");
    const tail=receipt.version===QA_KINGDOM_TAIL_CAPACITY;
    await tx.auditLog.create({data:{id:tail ? qaKingdomTailCapacityId(input.gameId) : qaCompletionCapacityId(input.gameId),
      actorType:"ADMIN",actorId:input.operatorId,action:tail ? TAIL_ACTION : ACTION,entityType:"Game",entityId:input.gameId,metaJson:JSON.stringify(receipt)}});
    return receipt;
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:30000});
}

/** Read-only wake preview. Only an active, unchanged completion authority may
 * resume its own engine rest. New unknown outcomes require diagnosis first. */
export async function planQaCompletionRecovery(c: Container, gameId: string) {
  if (!qualified(c) || !/^[A-Za-z0-9_-]{1,160}$/.test(gameId)) return null;
  const job = await c.db.generationJob.findUnique({ where: { id: "job_" + gameId } });
  if (!job || job.gameId !== gameId || job.status !== "FAILED" || !isOneHideWaitStep(job.currentStep)
    || !qaCompletionEngineRest(job.lastError)) return null;
  const receipt = await effectiveReceipt(c.db, gameId); if (!receipt) return null;
  let live; try { live = await stateOf(c, gameId); } catch (error) { propagateWriteConflict(error); return null; }
  if (live.game.status !== "TARGETS_GENERATING" || live.game.configJson || live.game.readyAt
    || JSON.stringify(live.state) !== JSON.stringify(receipt.state)) return null;
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(c.db).read(receipt.state.worldId);
  if (!ledger || ledger.revision >= WORLD_BUDGET_LEDGER_MAX_REVISION) return null;
  const audit = applyBoardWizardBudgetCap(auditWorldBudget(ledger.snapshot, receipt.capMicroUsd), receipt.capMicroUsd);
  if (audit.held || audit.pendingRequestKeys.length || audit.conflictRequestKeys.length || audit.overrunRequestKeys.length) return null;
  if (!qaCompletionUnknownsPreserved(ledger.snapshot.requests, receipt.unknowns)) return null;
  const rows = await c.db.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } }, orderBy: { id: "asc" } });
  const ready = rows.filter(row => !!row.assetId && localPatchReadyReviewOwed(row, { required: true, identitySha256: receipt.state.identitySha256 }));
  const diagnose = rows.filter(row => qaCompletionGuidedRepair(row, receipt.state.sceneVersion, true) || row.status === "FAILED" && nativeSizeSelfRepairWork(row.judgeJson)
    || legacyHeadCorrectionCandidate(row) || visibleHeadPolicyRecoveryCandidate(row) || retainedNormalHeadRecoveryCandidate(row)
    || localPatchVarietyExhaustedUndecided(row));
  if (!ready.length && !diagnose.length) return null;
  // Job timestamps and our revision fence are deliberately absent from the
  // wake identity: unchanged failed work can never wake itself every minute.
  const rowsSha256 = hash(rows), ledgerSha256 = hash(ledger.snapshot);
  const wakeId = "aud_qa_medium_continue_" + hash({ authorizationSha256: receipt.authorizationSha256, rowsSha256, ledgerSha256 });
  if (await c.db.auditLog.findUnique({ where: { id: wakeId } })) return null;
  const body = { version: QA_COMPLETION_RECOVERY, gameId, authorizationSha256: receipt.authorizationSha256,
    rowsSha256, ledgerSha256, ledgerRevision: ledger.revision, jobSha256: hash(jobRecoveryEvidence(job)),
    readyRows: ready.map(row => row.id), diagnosisRows: diagnose.map(row => row.id) };
  return { ...body, wakeId, planSha256: hash(body), job, worldId: receipt.state.worldId };
}

class CompletionRecoveryChanged extends Error {}

/** Requeues only. The ordinary worker reuses paid evidence first, diagnoses a
 * changed recipe within the existing cycle bound, and still requires MEDIUM. */
export async function resumeQaCompletionRecovery(c: Container, gameId: string): Promise<boolean> {
  const plan = await planQaCompletionRecovery(c, gameId); if (!plan) return false;
  try {
    return await withTransactionRetry(c.db, async tx => {
      await fenceLocalPatchImages(tx, gameId);
      const scoped = { ...c, db: tx as Container["db"], storage: new DbStorage(tx) };
      const fresh = await planQaCompletionRecovery(scoped, gameId);
      if (!fresh || fresh.planSha256 !== plan.planSha256) throw new CompletionRecoveryChanged();
      const ledger = await tx.worldBudgetLedger.updateMany({ where: { worldId: plan.worldId, revision: plan.ledgerRevision }, data: { revision: { increment: 1 } } });
      const job = await tx.generationJob.updateMany({ where: { id: plan.job.id, gameId, status: "FAILED", currentStep: plan.job.currentStep,
        attempts: plan.job.attempts, updatedAt: plan.job.updatedAt, lastError: plan.job.lastError }, data: { status: "QUEUED", currentStep: "local-patch", lastError: null } });
      if (ledger.count !== 1 || job.count !== 1) throw new CompletionRecoveryChanged();
      await tx.auditLog.create({ data: { id: plan.wakeId, actorType: "SYSTEM", action: "generation:qa-medium-completion-resumed",
        entityType: "Game", entityId: gameId, metaJson: JSON.stringify({ version: plan.version, authorizationSha256: plan.authorizationSha256,
          planSha256: plan.planSha256, readyRows: plan.readyRows, diagnosisRows: plan.diagnosisRows,
          attemptsPreserved: true, requestsPreserved: true, unknownsPreserved: true, qualityPolicyPreserved: true }) } });
      return true;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 });
  } catch (error) {
    if (error instanceof CompletionRecoveryChanged || error instanceof Prisma.PrismaClientKnownRequestError
      && ["P2002", "P2034"].includes(error.code)) return false;
    throw error;
  }
}

export async function nextQaCompletionRecovery(c: Container): Promise<string | null> {
  if (!qualified(c)) return null;
  // Grants are permanent history, not a work queue. A page full of finished
  // games must not starve later recoverable work. Stream only current failed
  // candidates. planQaCompletionRecovery still verifies the exact signed-off
  // receipt, owner, version, ledger, rest, evidence and one-time wake.
  const pageSize = 20;
  let after: { createdAt: Date; id: string } | undefined;
  for (;;) {
    const jobs: { id: string; gameId: string; createdAt: Date; lastError: string | null }[] =
      await c.db.generationJob.findMany({
        where: {
          status: "FAILED", currentStep: { in: [ONE_HIDE_HOLD, ONE_HIDE_AWAITING_OWNER] },
          game: { status: "TARGETS_GENERATING", deletedAt: null, readyAt: null },
          ...(after && { OR: [
            { createdAt: { gt: after.createdAt } },
            { createdAt: after.createdAt, id: { gt: after.id } },
          ] }),
        },
        select: { id: true, gameId: true, createdAt: true, lastError: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: pageSize,
      });
    for (const job of jobs) {
      if (job.id !== "job_" + job.gameId || !qaCompletionEngineRest(job.lastError)) continue;
      try { if (await planQaCompletionRecovery(c, job.gameId)) return job.gameId; }
      catch { /* An invalid receipt cannot authorize this job or block a later one. */ }
    }
    if (jobs.length < pageSize) return null;
    const last = jobs[jobs.length - 1]!;
    after = { createdAt: last.createdAt, id: last.id };
  }
}

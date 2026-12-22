import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import type { Prisma } from '@prisma/client';
import sharp from 'sharp';
import { PLAYER_CHOICE_PROMPT, PLAYER_CHOICE_VERSION, playerChoice, playerChoiceFits } from '../../domain/generation/player-choice';
import { trialPlayerChoiceFits } from '../../domain/generation/image26-rolling-floor';
import { localPatchBoardForVersion } from '../../domain/scene/local-patch-catalog';
import { env } from '../../lib/env';
import { SUNBURST_REVIEW_COVERAGE_MICRO_USD } from '../../domain/generation/sunburst-painter';
import { sameChargeEvidence, type BudgetJson } from '../../domain/generation/world-budget';
import { PrismaRetainedPurchaseStore } from '../../infra/db/prisma-retained-purchase-store';
import { PrismaWorldBudgetStore } from '../../infra/db/prisma-world-budget-store';
import { visualReviewCharge } from '../../infra/generation/visual-review-pricing';
import type { Container } from '../container';
import { assertGenerationSpendAllowed, boardWizardBudgetOf, trialComparisonBudgetOf } from './board-conditioned-wizard';
import { sha256Bytes as sha } from './fixed-sprite';
import { LocalPatchRetainedPurchaseStore, fenceLocalPatchImages } from './local-patch-lifecycle';
import { purchaseOnce } from './paid-operation';
import { prepareVisualReview,visualReviewMaxCharge } from './visual-review';

export async function playerQuestion(shots: readonly Buffer[], hideId:string) {
  if(shots.length!==3) throw Error('PLAYER_CHOICE: expected three paintings');
  const images=await Promise.all(shots.map(async png=>{
    const {width,height}=await sharp(png).metadata();
    if(width!==512||height!==768)throw Error('PLAYER_CHOICE: native scene required');
    return sharp(png).resize(256,384).png().toBuffer();
  }));
  const question=prepareVisualReview({role:'scene-quality',effort:'medium',judge:'gpt-6.1-sol',
    prompt:PLAYER_CHOICE_PROMPT,images,labels:['Choice 1','Choice 2','Choice 3']});
  const requestKey='player-choice:'+sha(Buffer.from(JSON.stringify([PLAYER_CHOICE_VERSION,hideId,shots.map(sha)])));
  return {question,requestKey,bound:visualReviewMaxCharge(question)};
}

type View=Awaited<ReturnType<typeof playerQuestion>>;
class ComparisonDeferred extends Error {}
type Context={ c:Container; ownerId:string; gameId:string; owed:number; deadlineAt?:number;
  fence:(tx:Prisma.TransactionClient)=>Promise<void>; unchanged:(tx:Prisma.TransactionClient)=>Promise<boolean> };

/** Only the normal fenced worker calls this. No provider I/O in a database
 * transaction. A missing comparison can never supersede identity or quality. */
export async function requestPlayerChoice({c,ownerId,gameId,owed,deadlineAt,fence,unchanged}:Context, view:View){
  const {question,requestKey,bound}=view;
  if(!bound.ok || !c.visualReview) return;
  // image26-production/v1 (enrollment step 7, class QA): a production enrollment never asks the player comparison.
  // Its judge is c.visualReview, which sends on the platform fetch outside the child grant's transport, and opening
  // it in production is an owner decision not yet taken. Nothing is reserved or sent; no acceptance depends on it.
  const enrolled = await (await import('./image26-enrollment')).image26EnrollmentOf(c.db, gameId);
  if (enrolled?.authority.kind === 'production') return;
  const worldId=gameId+':board-wizard',ledger=boardWizardBudgetOf(c);
  const bill=await ledger.readRequest(worldId,requestKey);
  if(bill && bill.state!=='pending')return;
  const budget=await ledger.audit(worldId);
  if(!bill && (budget.held || !playerChoiceFits(budget.capMicroUsd,budget.remainingMicroUsd,owed,
    SUNBURST_REVIEW_COVERAGE_MICRO_USD,bound.microUsd))) return;
  if(!bill)await assertGenerationSpendAllowed(c,ownerId,gameId);
  const safe=await withTransactionRetry(c.db, async tx=>{
    await fenceLocalPatchImages(tx,gameId);
    await fence(tx);
    return unchanged(tx);
  });
  if(!safe) return;
  const trial = !bill && env().QA_IMAGE26_TRIAL;
  // When another reservation wins the race, recompute against that revision.
  // Throw inside the ledger transaction so no optional hold survives refusal.
  const purchaseLedger = !trial ? ledger : trialComparisonBudgetOf(c, async (tx, prior) => {
      const { image26EnrollmentOf, image26Selection } = await import('./image26-enrollment');
      const pin = await image26EnrollmentOf(tx, gameId);
      if (!pin || pin.trial !== trial || pin.trial !== env().QA_IMAGE26_TRIAL || pin.version !== 13 ||
        prior.worldId !== worldId || !await unchanged(tx)) throw new ComparisonDeferred();
      const game = await tx.game.findUniqueOrThrow({ where: { id: gameId }, select: { searchLevel: true,
        scenes: { select: { sceneSlug: true, sceneVersion: true } } } });
      const selection = image26Selection(game.scenes, game.searchLevel);
      if (selection.world !== pin.world || selection.level !== pin.level) throw new ComparisonDeferred();
      const firstKeys = new Set(game.scenes.flatMap(scene =>
        localPatchBoardForVersion(scene.sceneSlug, pin.version)?.hides.map(hide => hide.id + ':' + hide.pose + ':render:1') ?? []));
      if (!trialPlayerChoiceFits(prior, firstKeys, owed, bound.microUsd)) throw new ComparisonDeferred();
      const { trialSpendConfirmed } = await import('./image26-financial');
      if (!await trialSpendConfirmed(tx, gameId, 'TARGETS_GENERATING', { requestKey, scope: 'judge',
        operationFingerprint: question.fingerprint, reserveMicroUsd: bound.microUsd })) throw new ComparisonDeferred();
  });
  const judge=c.visualReview;
  await purchaseOnce({ledger:purchaseLedger,store:new LocalPatchRetainedPurchaseStore(c,gameId,purchaseLedger)},{
    worldId,requestKey,operationFingerprint:question.fingerprint,scope:'judge',reserveMicroUsd:bound.microUsd,
    ...(deadlineAt===undefined?{}:{dispatchWindow:{deadlineAt,needMs:60_000,retainMs:15_000}}),
    buy:async({timeoutMs})=>{
      if (trial) await (await import('./qa-trial-stop')).requireQaTrialSend(c.db, trial, gameId);
      const reply=await judge.request(question,Math.min(40_000,timeoutMs??40_000));
      const charge=visualReviewCharge(question.policy,reply.model,reply.usage);
      const choice=reply.wireFault || reply.finishReason!=='stop'?null:playerChoice(reply.raw);
      const bytes=Buffer.from(JSON.stringify({version:PLAYER_CHOICE_VERSION,choice}));
      if(reply.costUnknown||charge.costUnknown||!reply.requestId) return {bytes,unknownReason:'Player comparison charge unresolved'};
      return {bytes,evidence:{providerNamespace:question.policy.provider+':find-me-existing',providerRequestId:reply.requestId,
        usageId:sha(Buffer.from(JSON.stringify(reply.usage))),rawUsage:reply.usage as BudgetJson,model:reply.model!,
        amountMicroUsd:Math.ceil(charge.costCents*10_000),costBasis:'conservative-upper-estimate' as const}};
    }}).catch(error => { if (!(error instanceof ComparisonDeferred)) throw error; });
}

/** Always verify the game-specific settled answer, both for adoption and
 * publication. A newly changed comparison cannot replace a stored decision. */
export async function readPlayerChoice(db:Prisma.TransactionClient,gameId:string,view:View) {
  const worldId=gameId+':board-wizard',key=view.requestKey;
  const prior=await new PrismaRetainedPurchaseStore(db).get(worldId,key);
  if(!prior)return null;
  const ledger=await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
  const bill=ledger?.snapshot.requests.find(r=>r.requestKey===key);
  if(!bill || bill.state!=='settled'||!prior.evidence) return null;
  if(bill.scope!=='judge'||prior.scope!=='judge'||bill.conflicts.length||!sameChargeEvidence(prior.evidence,bill.evidence)
    ||bill.operationFingerprint!==view.question.fingerprint||prior.operationFingerprint!==view.question.fingerprint
    ||!view.bound.ok||bill.reserveMicroUsd!==view.bound.microUsd) throw Error('PLAYER_CHOICE: mismatched retained answer');
  const stored=JSON.parse(prior.bytes.toString());
  if(stored.version!==PLAYER_CHOICE_VERSION||![1,2,3].includes(stored.choice))return null;
  return {attempt:stored.choice as number, fingerprint:view.question.fingerprint, answerSha256:prior.payloadSha256};
}

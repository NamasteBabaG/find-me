import type { Prisma } from '@prisma/client';
import sharp from 'sharp';
import { PLAYER_CHOICE_PROMPT, PLAYER_CHOICE_VERSION, playerChoice, playerChoiceFits } from '../../domain/generation/player-choice';
import { SUNBURST_REVIEW_COVERAGE_MICRO_USD } from '../../domain/generation/sunburst-painter';
import { sameChargeEvidence, type BudgetJson } from '../../domain/generation/world-budget';
import { PrismaRetainedPurchaseStore } from '../../infra/db/prisma-retained-purchase-store';
import { PrismaWorldBudgetStore } from '../../infra/db/prisma-world-budget-store';
import { visualReviewCharge } from '../../infra/generation/visual-review-pricing';
import type { Container } from '../container';
import { assertGenerationSpendAllowed, boardWizardBudgetOf } from './board-conditioned-wizard';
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
type Context={ c:Container; ownerId:string; gameId:string; owed:number; deadlineAt?:number;
  fence:(tx:Prisma.TransactionClient)=>Promise<void>; unchanged:(tx:Prisma.TransactionClient)=>Promise<boolean> };

/** Only the normal fenced worker calls this. No provider I/O in a database
 * transaction. A missing comparison can never supersede identity or quality. */
export async function requestPlayerChoice({c,ownerId,gameId,owed,deadlineAt,fence,unchanged}:Context, view:View){
  const {question,requestKey,bound}=view;
  if(!bound.ok || !c.visualReview) return;
  const worldId=gameId+':board-wizard',ledger=boardWizardBudgetOf(c);
  const bill=await ledger.readRequest(worldId,requestKey);
  if(bill && bill.state!=='pending')return;
  const budget=await ledger.audit(worldId);
  if(!bill && (budget.held || !playerChoiceFits(budget.capMicroUsd,budget.remainingMicroUsd,owed,
    SUNBURST_REVIEW_COVERAGE_MICRO_USD,bound.microUsd))) return;
  if(!bill)await assertGenerationSpendAllowed(c,ownerId,gameId);
  const safe=await c.db.$transaction(async tx=>{
    await fenceLocalPatchImages(tx,gameId);
    await fence(tx);
    return unchanged(tx);
  });
  if(!safe) return;
  const judge=c.visualReview;
  await purchaseOnce({ledger,store:new LocalPatchRetainedPurchaseStore(c,gameId,ledger)},{
    worldId,requestKey,operationFingerprint:question.fingerprint,scope:'judge',reserveMicroUsd:bound.microUsd,
    ...(deadlineAt===undefined?{}:{dispatchWindow:{deadlineAt,needMs:60_000,retainMs:15_000}}),
    buy:async({timeoutMs})=>{
      const reply=await judge.request(question,Math.min(40_000,timeoutMs??40_000));
      const charge=visualReviewCharge(question.policy,reply.model,reply.usage);
      const choice=reply.wireFault || reply.finishReason!=='stop'?null:playerChoice(reply.raw);
      const bytes=Buffer.from(JSON.stringify({version:PLAYER_CHOICE_VERSION,choice}));
      if(reply.costUnknown||charge.costUnknown||!reply.requestId) return {bytes,unknownReason:'Player comparison charge unresolved'};
      return {bytes,evidence:{providerNamespace:question.policy.provider+':find-me-existing',providerRequestId:reply.requestId,
        usageId:sha(Buffer.from(JSON.stringify(reply.usage))),rawUsage:reply.usage as BudgetJson,model:reply.model!,
        amountMicroUsd:Math.ceil(charge.costCents*10_000),costBasis:'conservative-upper-estimate' as const}};
    }});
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

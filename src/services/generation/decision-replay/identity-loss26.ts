import { createHash } from 'node:crypto';
import { CROP26, IDENTITY26, identity26Route, type Image26Scope } from '@/domain/generation/planner/image26';
import { loss26Decision, type InitialLoss, type InvestigatedLoss } from '@/domain/generation/planner/identity-loss26';
import { sameChargeEvidence } from '@/domain/generation/world-budget';
import { boardWizardWorldId } from '../board-conditioned-wizard';
import type { CharacterInput } from '@/infra/generation/types';
import { emptyReceiptHash, materialize26, prepare26 } from '@/infra/generation/decision-replay/identity26';
import { RETAINED_PURCHASE_VERSION, retainedPayloadDigest } from '../paid-operation';
import { guardedPurchase, type Intent } from './dispatch';
import { acquireIdentity26, type Identity26Boundary } from './identity26';

type Grant = Readonly<{ review: InvestigatedLoss; checkAt: number; deadline: number }>;
export type Recovery26 = Identity26Boundary & {
  /** Never inferred from a timeout or from the empty receipt itself. */
  investigation(first: InitialLoss): Promise<Grant | null>;
  /** Must atomically recheck the prior settlement, authorization, epoch,
   * protected remainder and single replacement while reserving. This returns
   * true for the same still-authorized prior hold, not for another operation. */
  reserveReplacement(first: InitialLoss, grant: Grant, intent: Intent): Promise<boolean>;
};

/** Only after a completed, independently investigated empty first response.
 * Neither a missing ledger row nor a transport error is a replacement grant.
 * A separate second loss is terminal for this strategy. No attempt parameter. */
export async function recoverIdentity26(deps: Recovery26, snapshot: Image26Scope, input: CharacterInput,
  firstTimes: {checkAt:number; deadline:number}) {
  const scope = structuredClone(snapshot);
  const fail = { kind:'FAULT' } as const, stop = { kind:'STOP' } as const;
  if (identity26Route(scope)!=='CREATE' || !await deps.current(scope)) return stop;
  const prepared = await prepare26(scope,input).catch(() => null);
  if (!prepared) return fail;
  const first:Intent = { ...firstTimes, worldId:boardWizardWorldId(scope.worldId), epoch:scope.epoch, scope:'identity',
    requestKey:'offline-v2:identity:1', reserveMicroUsd:IDENTITY26.holdMicroUsd,
    operationFingerprint:prepared.fingerprint, policy:scope.identityPin };
  const row=await deps.ledger.readRequest(first.worldId,first.requestKey);
  if (!row || row.state!=='settled' || row.origin!=='reserved' || row.conflicts.length || row.unknownReasons.length ||
      row.requestKey!==first.requestKey || row.scope!==first.scope || row.reserveMicroUsd!==first.reserveMicroUsd ||
      row.operationFingerprint!==prepared.fingerprint || await deps.gate.read(first)!=='ISSUED') return fail;
  const kept=await deps.store.get(first.worldId,first.requestKey);
  if (!kept || kept.version!==RETAINED_PURCHASE_VERSION || kept.worldId!==first.worldId ||
      kept.scope!==first.scope || kept.requestKey!==first.requestKey || kept.operationFingerprint!==prepared.fingerprint ||
      !kept.evidence || kept.unknownReason!==null || !sameChargeEvidence(row.evidence,kept.evidence) ||
      kept.payloadSha256!==retainedPayloadDigest(kept.bytes)) return fail;
  if (kept.payloadSha256!==emptyReceiptHash) return stop;
  const empty=await materialize26(kept.bytes,kept.evidence).then(()=>false,
    (e:unknown)=> e instanceof Error && e.message==='MISSING_PIXELS');
  if (!empty) return fail;
  const proof=Object.freeze({ world:first.worldId, epoch:first.epoch, operation:prepared.fingerprint,
    receipt:row.evidence.providerRequestId, billed:row.evidence.amountMicroUsd, payload:emptyReceiptHash });
  const grant=structuredClone(await deps.investigation(proof));
  if (!grant) return stop;
  const g=Object.freeze({...grant,review:Object.freeze(grant.review)});
  const verdict=loss26Decision(proof,g.review,deps.now());
  if (verdict==='FAULT') return fail;
  // One key per world even if a permit or receipt is regenerated.
  const requestKey='offline-v2:identity:2';
  const operationFingerprint=createHash('sha256').update(JSON.stringify([scope.identityPin,
    requestKey,proof,g.review.permit,g.checkAt,g.deadline])).digest('hex');
  const intent=Object.freeze({ ...first, requestKey, operationFingerprint, checkAt:g.checkAt,
    deadline:g.deadline, policy:scope.identityPin===CROP26.version ? CROP26.replacement : 'identity-sheet/sunburst-2.6/loss-v1' });
  const issued=await deps.gate.read(intent)==='ISSUED';
  // An issued request may be reconciled even after expiry, never resent.
  if (!issued && (verdict!=='RESERVE_ONCE' || g.checkAt>g.review.expires || !await prepared.authorized(deps.client))) return stop;
  if (!await deps.current(scope)) return stop;
  const blocked=new Error('REPLACEMENT_BLOCKED');
  const result=await guardedPurchase({ ...deps,ledger:{
    readRequest:deps.ledger.readRequest.bind(deps.ledger), settle:deps.ledger.settle.bind(deps.ledger),
    markUnknown:deps.ledger.markUnknown.bind(deps.ledger),
    async reserve() {
      if (issued || loss26Decision(proof,g.review,deps.now())!=='RESERVE_ONCE' ||
        !await prepared.authorized(deps.client) || !await deps.current(scope) || !await deps.reserveReplacement(proof,g,intent)) throw blocked;
      return {acquired:true};
    } } }, intent, async()=>{
      if (issued || !await deps.current(scope)) throw Error('DISPATCH_NOT_ALLOWED');
      const remaining=Math.min(120000,(g.checkAt-deps.now())*1000);
      if (remaining<=0) throw Error('DISPATCH_NOT_ALLOWED');
      return prepared.send(deps.client, AbortSignal.timeout(remaining));
    },deps.now()).catch((e:unknown)=>{if(e===blocked) return stop; throw e;});
  if (result.kind!=='bought') return result;
  const settled=await deps.ledger.readRequest(first.worldId,requestKey);
  if (settled?.state!=='settled' || settled.conflicts.length || settled.unknownReasons.length ||
      settled.operationFingerprint!==operationFingerprint || !sameChargeEvidence(settled.evidence,result.evidence) ||
      result.evidence.providerRequestId===proof.receipt) return fail;
  if (verdict==='STOP' || !await deps.current(scope)) return stop;
  const character=await materialize26(result.bytes,result.evidence).catch((e:unknown)=>
    e instanceof Error && e.message==='REFUSAL' ? 'SAFETY_REFUSAL' as const :
    e instanceof Error && ['MISSING_PIXELS','SIZE','SHEET'].includes(e.message) ? 'EXHAUSTED' as const : 'FAULT' as const);
  if (!await deps.current(scope)) return stop;
  if (typeof character==='string') return {kind:character};
  return {kind:'CANDIDATE',character,replayed:result.replayed,fingerprint:operationFingerprint} as const;
}

/** Single offline entry for both a first run and a restart. Re-read the first
 * purchase on every wake. An ambiguous or disputed bill never enters recovery. */
export async function progressIdentity26(deps: Recovery26, snapshot: Image26Scope, input: CharacterInput | null,
    firstTimes: {checkAt:number;deadline:number}) {
  const frozen=structuredClone(snapshot);
  const first=await acquireIdentity26(deps,frozen,input,firstTimes);
  if (first.kind!=='MISSING_PIXELS' || !input) return first;
  return recoverIdentity26(deps,frozen,input,firstTimes);
}

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { BoardFacts } from '@/domain/generation/planner/approval26';
import { optionsFor } from '@/domain/generation/planner/candidates';
import type { Approval26 } from '@/domain/generation/planner/handoff26';
import type { Snapshot, Slot } from '@/domain/generation/planner/model';
import { grant } from '@/domain/generation/planner/paths';
import { reviewKey26, reviewTarget26, type ReviewInput26 } from '@/domain/generation/planner/review-route26';
import { prepareHandoff26 } from '../../decision-replay/handoff26';
import { runOutbox26, type Notice26, type Ready26, type Receipt26 } from '../../decision-replay/outbox26';
import { planReview26 } from '../../decision-replay/plan-review26';
import { progressWizard26, wizard26Scope, wizardBinding26 } from '../../decision-replay/wizard26';
import { clone, cost, fixture, route } from './fixtures';
import { ready26 } from './outbox26-fixture';
import { reviewWire26 } from './review-route26-fixture';
import { makeWizard26 } from './wizard26-fixture';

const sha = (b:Buffer) => createHash('sha256').update(b).digest('hex');
const wallet = (id:string) => id + ':board-wizard';

// The fake identity, review and approval readers are independent. Never use
// any of these synthetic authorities to backfill an order or issue a grant.
async function sample(world:Ready26['world']='journey',level:Ready26['level']='detectives',reuse=false) {
  const h = await makeWizard26(world,level,'synthetic-' + world + '-' + level);
  const f = h.facts, p = f.pin;
  if (reuse) {
    const child = f.game.childProfile!;
    child.originalPhotoAssetId = child.photoCropJson = f.selection = null;
    child.identityAssetId = f.asset.id = 'synthetic-sheet';
    f.asset.type = 'IDENTITY_SHEET';
    f.modelAvailable = false;
    p.allowedChanges = [];
    f.prior = { approved:true, reachable:true, owner:p.gameId, originalModel:'gpt-image-2',
      fingerprint:'f'.repeat(64), epoch:p.epoch, childProfileId:child.id, ageYears:8,
      orderId:p.orderId, catalog:p.catalog, assetId:f.asset.id, sheetSha256:sha(h.sheet) };
  }
  const identity = await progressWizard26(h.deps,p.gameId,h.times);
  const enrollment = wizardBinding26(f, wizard26Scope(f,p.gameId)!);
  const ready = ready26(world,level,p.gameId,sha(h.sheet));
  ready.configSha256 = enrollment;
  const operation = f.prior?.fingerprint ?? [...h.retained.values()][0]!.operationFingerprint;
  const approval:Approval26 = { source:'offline-identity-approval/v1', status:'APPROVED', ownerEpoch:2,
    ownerId:p.ownerId, gameId:p.gameId, childProfileId:p.childProfileId, orderId:p.orderId,
    authorizationEpoch:p.epoch, receipt:'synthetic-review', enrollment, operation, sheetSha256:sha(h.sheet) };
  const budget = await h.ledger.audit(wallet(p.gameId));
  const base = clone(world);
  const boards = ready.boards.map(({snapshot,claims}) => {
    const b:BoardFacts = JSON.parse(snapshot);
    return { id:b.board, complete:true, triples:b.triples, slots:claims.map(c => {
      const x = b.candidates.find(x => x.key === c.key)!;
      const index = (c.slot+1) as Slot['index'];
      const approved = route('APPROVED', c.position, { id:c.seal, asset:x.current.asset, recipe:x.receipt });
      return { index, home:c.position, routes:[approved], approval:x.current.asset, adjudications:0, bannedRecipes:[],
        approvalBinding:grant(ready.catalog,b.board+'/'+index,approved) };
    }) };
  });
  const expected = boards.map(b => b.id);
  const pin = { ...base.contract, boards:expected, identity:ready.identity, catalog:ready.catalog, world,
    policy:ready.policy, difficulty:level };
  const snapshot:Snapshot = { ...base, contract:pin, boards, expected, budget, revision:{ ...base.revision, ...pin,
    order:p.gameId, ownerEpoch:ready.ownerEpoch, authorizationEpoch:p.epoch } };
  return { h, enrollment:f, identity, approval, snapshot, ready, budget, now:2 };
}

// Replay the moment just before the 27th approval from a complete local
// projection. The selection can propose COMMIT but cannot mint the 27th row.
function priorTurn(s:Awaited<ReturnType<typeof sample>>) {
  const b:BoardFacts = JSON.parse(s.ready.boards[8]!.snapshot);
  const x = b.candidates[2]!;
  const scope = { snapshot:fixture(s.snapshot, b.board, 3, [], {allow:false}), board:b.board, slot:3,
    version:s.ready.level==='explorers' ? 12 : 13 } as const;
  const c = { key:x.key, attempt:1 as const, position:x.position, asset:x.current.asset,
    click:x.current.click, geometry:x.current.geometry, pixels:x.current.pixels,
    checks:route('COMMIT').checks, recipe:'approved-geometry', finishBy:120, derived:false };
  const target = reviewTarget26(scope,c);
  const policy = { maxReview:cost.review, adjudication:false, minorAtPlayScale:false };
  const pregrant = optionsFor({ ...c, key:reviewKey26(target,x.receipt),
    state:{ kind:'REVIEWED', bound:true, verdict:'PASS' } },policy).routes[0]!;
  const snapshot = { ...scope.snapshot, grants:[grant(b.policy,b.board+'/3',pregrant)] };
  const input:ReviewInput26 = { ...scope, snapshot, policy, complete:true, candidates:[{ ...c, receipts:[
    { target, responseId:x.receipt, step:'REVIEW', wire:reviewWire26(x.receipt,x.raw) },
  ] }] };
  return input;
}

describe('synthetic handoff, never an order or an actual inbox', () => {
  it.each([['journey','explorers'],['journey','detectives'],['kingdom','explorers'],['kingdom','detectives']] as const)
    ('agrees on identity, wallet, 27 approved assets and exactly one notice in %s/%s',async(world,level)=>{
      const s = await sample(world,level);
      const input = priorTurn(s);
      const review = planReview26(input);
      expect(review.review.kind,review.review.missing).toBe('SELECT');
      expect(review.decision.actions.map(a=>a.action)).toEqual(['COMMIT']);
      expect(prepareHandoff26({ ...s, snapshot:input.snapshot }).kind).toBe('RELOAD_GAME');
      const first = prepareHandoff26(s);
      if(first.kind !== 'PREPARED') throw Error(first.kind);
      let current:Notice26 = first.notice;
      const events:Receipt26[] = [];
      const run = () => runOutbox26({ kind:'local-stub', async transact(key,work) {
        expect(key).toBe(current.key);
        const r = await work({ready:s.ready,notice:current,events,now:s.now});
        if (r.next) current=r.next;
        return r;
      }, async dispatch(message) {
        const receipt = { ...message, providerId:'local', kind:'SERVER_RECEIVED' } as const;
        events.push(receipt);
        return { ...receipt, kind:'ACCEPTED' };
      } },first.notice.key);
      expect((await run()).kind).toBe('TRACK');
      expect((await run()).kind).toBe('SERVER_RECEIVED');
      expect((await run()).kind).toBe('SERVER_RECEIVED');
      expect(events).toHaveLength(1);
      expect(s.h.calls).toHaveLength(1);
    });

  it('adopts an approved prior sheet without accessing the photo or buying another identity',async()=>{
    const s=await sample('kingdom','explorers',true);
    expect(prepareHandoff26(s).kind).toBe('PREPARED');
    expect(s.h.calls).toHaveLength(0);
    expect(s.h.reads).toEqual(['synthetic-sheet']);
    expect(prepareHandoff26({ ...s, identity:{kind:'REUSE',source:'b'.repeat(64)} }).kind).toBe('INCOMPLETE_IDENTITY');
  });

  it('never approves a sheet on the basis of payment, a candidate, a different family or another order',async()=>{
    const s=await sample(), other=await sample('kingdom');
    expect(prepareHandoff26({ ...s, approval:null }).kind).toBe('UNBOUND_IDENTITY');
    expect(prepareHandoff26({ ...s, approval:other.approval }).kind).toBe('UNBOUND_IDENTITY');
    expect(prepareHandoff26({ ...s, identity:other.identity }).kind).toBe('UNBOUND_IDENTITY');
    for (const patch of [{ ownerEpoch:1 },{ authorizationEpoch:9 },{ operation:'e'.repeat(64) },
      { sheetSha256:'a'.repeat(64) },{ childProfileId:'foreign' },{ orderId:'other' }]) {
      expect(prepareHandoff26({ ...s, approval:{ ...s.approval, ...patch } }).kind).toBe('UNBOUND_IDENTITY');
    }
    if (s.identity.kind !== 'CANDIDATE') throw Error('no candidate');
    s.identity.character.sheetPng[0]=0;
    expect(prepareHandoff26(s).kind).toBe('UNBOUND_IDENTITY');
    s.enrollment.game.orders[0]!.events=[];
    expect(prepareHandoff26(s).kind).toBe('INVALID_ENROLLMENT');
  });

  it('requires the real board wallet, matching stable facts, no open holds and the original deadline',async()=>{
    const s=await sample();
    for(const budget of [{ ...s.budget, worldId:s.ready.order },{ ...s.budget, held:true },
      { ...s.budget, pendingRequestKeys:['unfinished'] },{ ...s.budget, unknownRequestKeys:['unknown'] },
      { ...s.budget, settledMicroUsd:0, committedMicroUsd:0, remainingMicroUsd:s.budget.capMicroUsd }]) {
      expect(prepareHandoff26({ ...s,budget }).kind).toBe('RELOAD_GAME');
    }
    expect(prepareHandoff26({ ...s,now:s.snapshot.deadline }).kind).toBe('NOT_READY');
    const old = s.snapshot.boards[0]!.slots[0]!.routes[0]!;
    for(const patch of [{id:'f'.repeat(64)},{recipe:'stale'},{asset:'different'}]){
      const r = { ...old,...patch };
      const snapshot=fixture(s.snapshot,s.snapshot.expected[0]!,1,[r],{allow:false,patch:{approval:r.asset}});
      expect(prepareHandoff26({ ...s,snapshot }).kind).toBe('RELOAD_GAME');
    }
    s.ready.assets[0]!.reachable=false;
    expect(prepareHandoff26(s).kind).toBe('NOT_READY');
  });

  it.each([0,1])('respects the complete 27-paint and 27-review tail at the exact limit plus %i',async(over)=>{
    const h=await makeWizard26(), game=h.facts.game.id;
    const existing=5_000_000-500_000-27*(cost.paint+cost.review)+over;
    await h.existingWork.reserve(wallet(game),{requestKey:'existing',operationFingerprint:'fixture',
      scope:'image',reserveMicroUsd:existing});
    const outcome=await progressWizard26(h.deps,game,h.times);
    expect(outcome.kind).toBe(over ? 'wait':'CANDIDATE');
    expect(h.calls).toHaveLength(over ? 0:1);
    const after=await h.ledger.audit(wallet(game));
    expect(after.reservedMicroUsd).toBe(existing);
    expect(after.committedMicroUsd).toBe(existing+(over ? 0:1145));
  });

  it('respects a prior ambiguous receipt and never clears its reservation',async()=>{
    const h=await makeWizard26(), game=h.facts.game.id;
    await h.existingWork.reserve(wallet(game),{requestKey:'old',operationFingerprint:'prior',
      scope:'image',reserveMicroUsd:100_000});
    await h.existingWork.markUnknown(wallet(game),'old','test-unknown');
    expect(await progressWizard26(h.deps,game,h.times)).toMatchObject({kind:'wait',reason:'BUDGET_RECHECK'});
    expect(await h.ledger.audit(wallet(game))).toMatchObject({ held:true,reservedMicroUsd:100_000,unknownRequestKeys:['old'] });
    expect(h.calls).toHaveLength(0);
  });

  it('reserves for the remaining game on the same snapshot when two identities race',async()=>{
    const h=await makeWizard26(), w=wallet(h.facts.game.id);
    const compete=(n:number)=>h.ledger.reserve(w,{ requestKey:'offline-v2:identity:'+n,
      operationFingerprint:'synthetic-'+n, scope:'identity',reserveMicroUsd:500_000 });
    const outcomes=await Promise.allSettled([compete(1),compete(2)]);
    expect(outcomes.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(outcomes.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'cap_exceeded'}});
    expect(await h.ledger.audit(w)).toMatchObject({reservedMicroUsd:500_000});
    expect(h.calls).toHaveLength(0);
  });

  it('does not treat a database outage as a confirmed budget refusal',async()=>{
    const h=await makeWizard26();
    h.deps.ledger.reserve=async()=>{throw Error('DB_RESULT_UNKNOWN');};
    await expect(progressWizard26(h.deps,h.facts.game.id,h.times)).rejects.toThrow('DB_RESULT_UNKNOWN');
    expect(h.calls).toHaveLength(0);
  });

  it('a pending purchase on the normal wizard ledger blocks the edit without a second account',async()=>{
    const h=await makeWizard26(), game=h.facts.game.id;
    const remaining=(await h.ledger.audit(wallet(game))).remainingMicroUsd;
    await h.existingWork.reserve(wallet(game),{requestKey:'already-held',operationFingerprint:'fixture',
      scope:'image',reserveMicroUsd:remaining-1});
    expect(await progressWizard26(h.deps,game,h.times)).toMatchObject({
      kind:'wait', owner:'reconciler', reason:'BUDGET_RECHECK', checkAt:90, deadline:180,
    });
    h.deps.now=()=>h.times.checkAt;
    expect(await progressWizard26(h.deps,game,h.times)).toMatchObject({kind:'service',reason:'DISPATCH_WINDOW_CLOSED'});
    expect(h.calls).toHaveLength(0);
    expect((await h.ledger.audit(wallet(game))).remainingMicroUsd).toBe(1);
    expect((await h.ledger.audit(game)).committedMicroUsd).toBe(0);
  });
});

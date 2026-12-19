import { it, expect } from 'vitest';
import { transition, type Ready, type Pool } from '@/domain/generation/planner/lane-turn';

const pool:Pool={lane:{provider:'local',project:'shared',kind:'image',revision:1,ceiling:2,limit:2,
  active:[],blocked:false,pauseUntil:0,failures:0,probe:null},turns:[]};
const job=(id:string):Ready=>({id,binding:'a1',order:id,created:1,eligibleAt:1,deadline:2500,lastTurn:0,
  costMax:150000,tail:20000,exposure:3400000,cap:6000000,granted:true});
const a=job('a'), b=job('b'), c=job('c');
const take=(s:Pool,tasks:Ready[],now=2)=>transition(s,{op:'take',tasks,worker:'a',leaseSeconds:10},now);
const first=take(pool,[a,b]);
const token=first.token!;
const running=transition(first.pool,{op:'begin',token,current:a},2);
it('only applies a callback to a matching started claim once',()=>{
  expect(transition(first.pool,{op:'finish',token,signal:'SUCCESS'},3).kind).toBe('STALE');
  expect(transition(running.pool,{op:'begin',token,current:a},3).kind).toBe('STALE');
  const done=transition(running.pool,{op:'finish',token,signal:'SUCCESS'},3);
  expect(done.kind).toBe('DONE');
  expect(transition(done.pool,{op:'finish',token,signal:'SUCCESS'},4)).toMatchObject({pool:done.pool,kind:'REPEATED'});
  expect(transition(done.pool,{op:'finish',token,signal:'OUTAGE'},4)).toMatchObject({pool:done.pool,kind:'STALE'});
  expect(take(done.pool,[a],5).kind).toBe('REST');
});
it.each([{granted:false},{deadline:3},{binding:'a2'},{tail:2800000},{eligibleAt:6},{order:'other'}])
  ('checks current evidence before starting %j',patch=>{
    const stopped=transition(first.pool,{op:'begin',token,current:{...a,...patch}},3);
    expect(stopped.kind).toBe('STOP');
    expect(stopped.pool.lane.active).toEqual([]);
  });
it('does not give a newly reclaimed turn to the old claimant',()=>{
  const replacement=take(first.pool,[a,b],12);
  expect(replacement.token!.id).toBe(token.id);
  expect(replacement.token!.sequence).toBeGreaterThan(token.sequence);
  expect(transition(replacement.pool,{op:'begin',token,current:a},13).kind).toBe('STALE');
});
it('fences an expired started turn and never repeats its attempt after a timeout',()=>{
  const late=transition(running.pool,{op:'finish',token,signal:'SUCCESS'},12);
  expect(late).toMatchObject({kind:'RECONCILE',pending:['a']});
  expect(take(late.pool,[a,b],13).kind).toBe('REST');
  expect(take(late.pool,[a,b],14).token?.id).toBe('b');
  expect(take(late.pool,[a],14).kind).toBe('REST');
});
it.each(['CAPACITY','QUOTA','CREDENTIALS','OUTAGE'] as const)('stops pre-existing unissued claims after %s',signal=>{
  const sibling=take(running.pool,[b],3);
  const slow=transition(sibling.pool,{op:'finish',token,signal,retryAfter:80,jitter:3},4);
  expect(transition(slow.pool,{op:'begin',token:sibling.token!,current:b},5).kind).toBe('STOP');
  expect(take(slow.pool,[c],6).token).toBeUndefined();
});
it('keeps an order from occupying both slots even when other work is due',()=>{
  const second=take(running.pool,[{...b,order:a.order},c]);
  expect(second.token?.id).toBe(c.id);
  expect(take(second.pool,[b]).kind).toBe('REST');
});
it('rejects a stale worker, another project, or a mismatched revision',()=>{
  for(const token2 of [{...token,worker:'other'},{...token,lane:'other'},{...token,sequence:9}])
    expect(transition(running.pool,{op:'finish',token:token2,signal:'SUCCESS'},3).kind).toBe('STALE');
  expect(()=>transition({...running.pool,turns:[]},{op:'reap'},3)).toThrow('INVALID_LANE_HISTORY');
});
it('rejects missing permits at a JSON boundary before they enter the lane',()=>{
  const bad=JSON.parse(JSON.stringify({...a,binding:undefined})) as Ready;
  expect(()=>take(pool,[bad])).toThrow('INVALID_CLAIM');
});
it('a capacity response from a sibling stops new grants until the exact deadline and then one probe',()=>{
  const second=take(running.pool,[b]);
  const other=transition(second.pool,{op:'begin',token:second.token!,current:b},2);
  const paused=transition(other.pool,{op:'finish',token,signal:'CAPACITY',retryAfter:400,jitter:4},3);
  const late=transition(paused.pool,{op:'finish',token:second.token!,signal:'SUCCESS'},4);
  expect(take(late.pool,[c],406).kind).toBe('REST');
  const probe=take(late.pool,[c,job('d')],407);
  expect(probe.kind).toBe('CLAIM');
  expect(take(probe.pool,[job('d')],408).kind).toBe('REST');
  expect(transition(probe.pool,{op:'begin',token:probe.token!,current:c},408).kind).toBe('BEGIN');
});

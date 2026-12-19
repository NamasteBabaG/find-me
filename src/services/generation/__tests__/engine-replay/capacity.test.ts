import { expect,it } from 'vitest';
import { take, returned, type Lane } from '@/domain/generation/planner/capacity';
import { providerEligibility, type Grant, type Use } from '@/domain/generation/planner/provider-authority';
const lane:Lane={ provider:'offline', project:'test-only', kind:'image', revision:0, ceiling:2, limit:2,
  active:[], blocked:false, pauseUntil:0, failures:0, probe:null };
const task=(n:number)=>({ id:'t'+n, order:'x'+n, created:n, lastTurn:0, eligibleAt:0,
  deadline:40000, granted:true, costMax:130000, tail:20000, exposure:150000, cap:6000000 });
const tasks=Array.from({length:50},(_,i)=>task(i));
it('allocates a fair first turn to all, even when a prior order is waiting',()=>{
  const queue=tasks.map(t=>({...t}));
  queue[0]!.eligibleAt=1000;
  for(let r=0;r<25;r++) {
    const result=take(lane,queue,100+r,true);
    expect(result.owners).toHaveLength(2);
    for(const t of queue) if (result.owners.includes(t.id)) t.lastTurn=100+r;
  }
  expect(queue.slice(1).every(t=>t.lastTurn>=100)).toBe(true);
  expect(take(lane,queue,1000,true).owners[0]).toBe(queue[0]!.id);
});
it.each([60,300,1800])('never claims when the business database is unavailable for %d seconds',secs=>{
  expect(take(lane,tasks,100,false)).toMatchObject({kind:'STOP',alert:true,owners:[]});
  expect(take(lane,tasks,100+secs,true).owners).toHaveLength(2);
});
it.each([300,3600])('obeys Retry-After for %d seconds plus jitter and allows one probe',duration=>{
  const held=returned({...lane,active:['a','b']},'a','CAPACITY',100,duration,7);
  const at=100+duration+7;
  expect(held.limit).toBe(1);
  const late=returned(held,'b','SUCCESS',110);
  expect(late.pauseUntil).toBe(at);
  expect(take(late,tasks,at-1,true).owners).toEqual([]);
  const result=take(late,tasks,at,true);
  if (result.kind==='STOP') throw Error('missing probe');
  expect(result.owners).toHaveLength(1);
  expect(take(result.lane,tasks,at+1,true).owners).toEqual([]);
  const open=returned(result.lane,result.owners[0]!,'SUCCESS',at+1);
  expect(open.limit).toBe(2);
  expect(()=>returned(open,result.owners[0]!,'SUCCESS',at+2)).toThrow('INVALID_RETURN');
  expect(take({...lane,kind:'judge'},tasks,110,true).owners).toHaveLength(2);
});
it.each(['CREDENTIALS','QUOTA'] as const)('halts admission on %s',fault=>{
  const blocked=returned({...lane,active:['a']},'a',fault,100);
  expect(take(blocked,tasks,1000,true)).toMatchObject({kind:'STOP',alert:true});
});
it('does not reacquire an active job, starve the remainder or miss the service deadline',()=>{
  const held={...lane,active:['t0']};
  const result=take(held,[task(0),{...task(1),deadline:100},{...task(2),exposure:5850001},task(3)],100,true);
  expect(result).toMatchObject({owners:['t3'], expired:['t1','t2']});
});
const use:Use={environment:'offline',project:'fixture',credentialProject:'fixture',endpoint:'/v1/images/edits',
  model:'gpt-image-2.6-sunburst',background:false,store:false,files:false,tools:false,data:'minor'};
const grant:Grant={...use,validFrom:1,validUntil:500,ownerApproval:'synthetic-only',version:'v-test',zdr:true,retirement:400};
it('requires an exact authority and effective ZDR for each identifiable route even before payment',()=>{
  const matching=providerEligibility(use,[grant],10);
  expect(matching).toBe('RECHECK_BEFORE_SEND');
  expect(providerEligibility(use,[],10)).toBe('BLOCK');
  expect(providerEligibility(use,[grant,grant],10)).toBe('BLOCK');
  expect(providerEligibility(use,[{...grant,zdr:false}],10)).toBe('BLOCK');
  expect(providerEligibility({...use,background:true},[{...grant,background:true}],10)).toBe('BLOCK');
  for(const change of [{project:'other'},{credentialProject:'other'},{endpoint:'/v1/moderations'},{endpoint:'/v1/chat/completions'},
    {files:true},{store:true},{tools:true},{environment:'other'},{model:'gpt-image-2'}]) {
    expect(providerEligibility({...use,...change},[grant],10)).toBe('BLOCK');
  }
});
it('never resurrects the old model after retirement for a new purchase',()=>{
  const old={...use,model:'gpt-image-2'};
  expect(providerEligibility(old,[{...grant,model:old.model}],400)).toBe('BLOCK');
  expect(providerEligibility(use,[grant],500)).toBe('BLOCK');
});

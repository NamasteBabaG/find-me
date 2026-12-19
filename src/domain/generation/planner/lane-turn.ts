import { take, returned, type Lane, type Signal } from './capacity';

type Task = Parameters<typeof take>[1][number];
export type Ready = Task & Readonly<{ binding: string }>;
type Token = Readonly<{ lane: string; id: string; worker: string; sequence: number }>;
type Turn = Token & Readonly<{
  order: string; binding: string; until: number; state:'CLAIMED'|'STARTED'|'CLOSED'|'RECONCILE'; signal?: Signal;
}>;
export type Pool = Readonly<{ lane: Lane; turns: readonly Turn[] }>;
export type Command =
  | { op:'take'; worker:string; tasks:readonly Ready[]; leaseSeconds:number }
  | { op:'begin'; token:Token; current:Ready }
  | { op:'finish'; token:Token; signal:Signal; retryAfter?:number; jitter?:number }
  | { op:'reap' };

const labels=/^[a-zA-Z0-9_:.\-]{1,192}$/;
const label=(x:unknown)=>typeof x==='string' && labels.test(x);
const active=(x:Turn)=>x.state==='CLAIMED'||x.state==='STARTED';
const same=(x:Token,y:Token)=>x.id===y.id && x.worker===y.worker && x.lane===y.lane && x.sequence===y.sequence;
export const laneName=(lane:Lane)=>JSON.stringify([lane.provider,lane.project,lane.kind]);
const valid=(n:number)=>Number.isSafeInteger(n)&&n>=0;

/** A lane is serialized in storage. A turn carries NO permission to spend.
 * Re-check the independent order, ledger and one-shot purchase at the point of use.
 * IDs name immutable attempts. Old completed IDs are tombstones for the replay window. */
export function transition(pool:Pool, cmd:Command, now:number) {
  let lane=pool.lane, turns=[...pool.turns];
  const key=laneName(lane);
  const occupied=turns.filter(active);
  if (!valid(now) || now>Number.MAX_SAFE_INTEGER-600 || !['image','judge'].includes(lane.kind) ||
      !label(lane.provider) || !label(lane.project) || lane.revision>=Number.MAX_SAFE_INTEGER-turns.length-2 ||
      turns.some(t=>t.lane!==key || !valid(t.until) || !valid(t.sequence) || t.sequence>lane.revision ||
        !['CLAIMED','STARTED','CLOSED','RECONCILE'].includes(t.state) || !label(t.worker) || !label(t.id) || !label(t.binding) || !label(t.order)) ||
      occupied.length!==lane.active.length || occupied.some(t=>!lane.active.includes(t.id)) ||
      new Set(turns.map(x=>x.id)).size!==turns.length) throw Error('INVALID_LANE_HISTORY');
  take(lane,[],now,true); // validate even when processing a replay or idle tick
  const pending:string[]=[];
  function replace(t:Turn,target:Turn|null) {
    turns=turns.flatMap(x=>x===t ? target ? [target] : [] : [x]);
  }
  function release(t:Turn) {
    lane={...lane, revision:lane.revision+1,active:lane.active.filter(id=>id!==t.id),
      probe:lane.probe===t.id?null:lane.probe};
    replace(t,null);
  }
  for (const t of occupied) {
    if (now<t.until) continue;
    if (t.state==='CLAIMED') { release(t); continue; }
    // A dead process might have sent a request. Free its capacity after the
    // bounded call window, keep its attempt in reconciliation and slow admission.
    lane=returned(lane,t.id,'OUTAGE',now);
    replace(t,{...t,state:'RECONCILE',signal:'OUTAGE'});
    pending.push(t.id);
  }
  const result=(kind:'CLAIM'|'REST'|'STOP'|'BEGIN'|'STALE'|'DONE'|'REPEATED'|'RECONCILE'|'REAP',
      token?:Token, due=now+2, expired:readonly string[]=[])=>{
    const next=turns.filter(active).reduce((n,t)=>Math.min(n,t.until),due);
    return {pool:{lane,turns},kind,token,wakeAt:next,expired,pending};
  };
  if (cmd.op==='reap') return result('REAP');
  if (cmd.op==='take') {
    if (!label(cmd.worker) || !valid(cmd.leaseSeconds) || cmd.leaseSeconds<1 || cmd.leaseSeconds>600 ||
        cmd.tasks.some(t=>!label(t.id)||!label(t.order)||!label(t.binding))) throw Error('INVALID_CLAIM');
    const busy=new Set(turns.filter(active).map(t=>t.order));
    const used=new Set(turns.map(t=>t.id));
    const plan=take(lane,cmd.tasks.filter(t=>!busy.has(t.order) && !used.has(t.id)),now,true);
    if (plan.kind==='STOP') return result('STOP');
    const chosen=cmd.tasks.find(t=>t.id===plan.owners[0]);
    if (!chosen) return result('REST',undefined,plan.wakeAt,plan.expired);
    // A worker takes one slot. Other free slots remain available to contenders.
    const grant=take(lane,[chosen],now,true);
    if (grant.kind==='STOP' || grant.owners.length!==1) throw Error('CAPACITY_CHANGED');
    lane=grant.lane;
    const token={lane:key,id:chosen.id,worker:cmd.worker,sequence:lane.revision};
    turns.push({...token,state:'CLAIMED',binding:chosen.binding,order:chosen.order,
      until:Math.min(chosen.deadline,now+cmd.leaseSeconds)});
    return result('CLAIM',token,plan.wakeAt,plan.expired);
  }
  const t=turns.find(row=>same(row,cmd.token));
  if (!t) return result('STALE');
  if (t.state==='RECONCILE') return result('RECONCILE');
  if (cmd.op==='begin') {
    if (t.state!=='CLAIMED') return result('STALE');
    const job=cmd.current;
    const eligible=take({...lane,active:[],probe:null},[job],now,true);
    if ((lane.failures && lane.probe!==t.id) || job.id!==t.id || job.order!==t.order || job.binding!==t.binding || lane.active.length>lane.limit ||
        eligible.kind!=='CLAIM') {
      release(t);
      return result('STOP');
    }
    replace(t,{...t,state:'STARTED'});
    lane={...lane,revision:lane.revision+1};
    return result('BEGIN',cmd.token);
  }
  if (cmd.op!=='finish' || !['SUCCESS','OUTAGE','CAPACITY','CREDENTIALS','QUOTA'].includes(cmd.signal))
    throw Error('INVALID_SIGNAL');
  if (t.state==='CLOSED') return result(t.signal===cmd.signal?'REPEATED':'STALE');
  if (t.state!=='STARTED') return result('STALE');
  lane=returned(lane,t.id,cmd.signal,now,cmd.retryAfter,cmd.jitter);
  replace(t,{...t,state:'CLOSED',signal:cmd.signal});
  return result('DONE');
}

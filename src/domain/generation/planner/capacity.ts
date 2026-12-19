/** Decisions for a single shared lane, in seconds. The caller must CAS this
 * revision and recheck payment, epoch, evidence, budget and lease before sending. */
export type Lane = Readonly<{
  provider: string; project: string; kind: 'image' | 'judge'; revision: number;
  ceiling: number; limit: number; active: readonly string[]; blocked: boolean;
  pauseUntil: number; failures: number; probe: string | null;
}>;
type Task = Readonly<{
  id:string; order:string; created:number; lastTurn:number; eligibleAt:number;
  deadline:number; granted:boolean; costMax:number; tail:number; exposure:number; cap:number;
}>;
const valid=(x:number)=>Number.isSafeInteger(x) && x>=0;
function validate(s: Lane) {
  if (![s.revision,s.ceiling,s.limit,s.active.length,s.pauseUntil,s.failures].every(valid) ||
      !s.provider || !s.project || s.limit>s.ceiling || !s.limit || s.active.length>s.ceiling || new Set(s.active).size!==s.active.length || s.active.some(x=>!x) ||
      typeof s.blocked!=='boolean' || (s.probe!==null && (!s.probe || !s.active.includes(s.probe)))) throw Error('INVALID_CAPACITY');
}
export function take(s: Lane, tasks: readonly Task[], now: number, dbUp:boolean) {
  validate(s);
  if (!valid(now) || !dbUp || s.blocked) return {kind:'STOP', owners:[] as string[], alert:true} as const;
  const expired: string[]=[], waiting: number[]=[], ready: Task[]=[];
  const ids=new Set<string>();
  for (const t of tasks) {
    const validFacts=[t.created,t.lastTurn,t.eligibleAt,t.deadline,t.costMax,t.tail,t.exposure,t.cap].every(valid);
    if (!t.id || !t.order || ids.has(t.id) || !validFacts || !t.costMax || t.created>now || t.lastTurn>now)
      throw Error('INVALID_TASK');
    ids.add(t.id);
    if (t.granted!==true || s.active.includes(t.id)) continue;
    if (t.deadline<=now || Math.max(t.eligibleAt,s.pauseUntil)>=t.deadline || t.exposure+t.costMax+t.tail>t.cap) {
      expired.push(t.id);
      continue;
    }
    if (t.eligibleAt>now) waiting.push(t.eligibleAt);
    else ready.push(t);
  }
  const next:Task[]=[];
  if (now>=s.pauseUntil && !s.probe) {
    const free=Math.min(s.limit-s.active.length,s.failures?1:s.limit);
    for (const t of ready.sort((a,b)=>a.lastTurn-b.lastTurn || a.deadline-b.deadline ||
        a.created-b.created || (a.id<b.id?-1:1))) {
      if (next.length>=free) break;
      if (!next.some(x=>x.order===t.order)) next.push(t);
    }
  }
  const lane={...s, active:[...s.active,...next.map(t=>t.id)], revision:s.revision+Number(next.length>0),
    probe:s.failures && next.length ? next[0]!.id : s.probe};
  const wake=s.pauseUntil>now?s.pauseUntil:now+2;
  return {kind:next.length?'CLAIM':'REST', lane, owners:next.map(t=>t.id), expired,
    wakeAt:Math.min(wake,...waiting,...tasks.filter(x=>x.deadline>now).map(x=>x.deadline))} as const;
}

export type Signal = 'SUCCESS' | 'CAPACITY' | 'QUOTA' | 'CREDENTIALS' | 'OUTAGE';
/** Consume exactly one durable return event after matching its grant ID and revision.
 * No physical attempt here and no mutation of any slot's quality history. */
export function returned(s: Lane, id:string, signal: Signal, now:number, retryAfter=0, jitter=0):Lane {
  validate(s);
  if (!s.active.includes(id) || !id || ![now,retryAfter,jitter].every(valid) || jitter>30) throw Error('INVALID_RETURN');
  const next={...s, revision:s.revision+1, active:s.active.filter(x=>x!==id), probe:s.probe===id ? null : s.probe};
  if (signal==='QUOTA' || signal==='CREDENTIALS') return {...next,blocked:true};
  if (signal==='SUCCESS') {
    // A late success on a sibling cannot clear a shared hold.
    if (s.blocked || now<s.pauseUntil || (s.failures && s.probe!==id)) return next;
    return {...next, failures:0, limit:Math.min(s.ceiling,s.limit+1),pauseUntil:0};
  }
  const failures=s.failures+1;
  const pause=now+Math.max(retryAfter,Math.min(300,2**Math.min(9,failures)))+jitter;
  if (!valid(pause)) throw Error('INVALID_PAUSE');
  return {...next,failures,limit:Math.max(1,Math.floor(s.limit/2)),pauseUntil:Math.max(s.pauseUntil,pause)};
}

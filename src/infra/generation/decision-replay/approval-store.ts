import { createHash } from 'node:crypto';
import { admission, eligibleApproval, type BoardFacts, type Claim } from '@/domain/generation/planner/approval26';

type Db = {query(sql:string,args?:unknown[]):Promise<{rowCount:number|null;rows:Record<string,unknown>[]}>};
type Config = {host:string;database:string;schema:string};
type Action = {op:'approval';order:string;world:string;candidate:string;mode:'prepare'|'commit'|'read';expected?:string};

/** A database experiment. No authority to publish. Facts are synthetic and
 * locked together with claims. Raw evidence must never enter queue messages. */
export async function checkApproval(db:Db, cfg:Config, key:string, cmd:Action) {
  if (cfg.host!=='127.0.0.1' || cfg.database!=='fm_control' || cfg.schema!=='fm_experiment' ||
      cmd.op!=='approval' || !['prepare','commit','read'].includes(cmd.mode)) throw Error('OFFLINE_ONLY');
  const table='"'+cfg.schema+'".approval_replay';
  const scope = [key,cmd.order,cmd.world];
  if (!scope.every(v=>typeof v==='string' && /^[a-z0-9_-]{1,80}$/i.test(v))) return {kind:'FAULT'};
  const where=' WHERE board=$1 AND order_ref=$2 AND world_ref=$3';
  const select='SELECT facts::text AS snapshot, claims FROM '+table+where;
  let count=0;
  const query=(sql:string,args?:unknown[])=>{ count++; return db.query(sql,args); };
  const prepared=(await query(select,scope)).rows[0]?.snapshot;
  if (typeof prepared!=='string' || prepared.length>250000) return {kind:'FAULT'};
  const facts:BoardFacts=JSON.parse(prepared);
  if (facts.board!==key || facts.world!==cmd.world || facts.order!==cmd.order) return {kind:'FAULT'};
  const seal=createHash('sha256').update(prepared).digest('hex');
  if (cmd.expected!==undefined && cmd.expected!==seal) return {kind:'STALE'};
  const eligible=eligibleApproval(facts,cmd.candidate);
  if (!eligible) return {kind:'DENIED'};
  const candidate:Claim={...eligible,seal};
  if (cmd.mode==='prepare') return {kind:'PREPARED',seal};
  // Validate each referenced decision from the same projection outside
  // the transaction. Never create an approval from a caller-supplied flag.
  const options = new Map(facts.candidates.map(c=>[c.key,eligibleApproval(facts,c.key)]));
  const start=process.hrtime.bigint();
  await query('BEGIN');
  try {
    await query("SET LOCAL lock_timeout='2s'");
    const live=(await query(select+' FOR UPDATE',scope)).rows[0];
    const occupied=live?.claims as Claim[] | undefined;
    let kind:string='STALE';
    if (live?.snapshot===prepared && Array.isArray(occupied)) {
      const valid=occupied.every(claim=>{
        const opt=options.get(claim.key);
        return !!opt && opt.slot===claim.slot && opt.position===claim.position;
      });
      kind=valid ? admission(facts,occupied,candidate,seal) : 'FAULT';
      if (kind==='ADMIT' && cmd.mode==='read') kind='ABSENT';
      if (kind==='ADMIT') {
        const updated=await query('UPDATE '+table+' SET claims=$4::jsonb'+where,
          [...scope,JSON.stringify([...occupied,candidate])]);
        if (updated.rowCount!==1) throw Error('WRITE_LOST');
        kind='RECORDED';
      }
    }
    await query('COMMIT');
    return {kind,count,us:Number((process.hrtime.bigint()-start)/1000n)};
  } catch (error) {
    await db.query('ROLLBACK').catch(()=>undefined);
    throw error;
  }
}

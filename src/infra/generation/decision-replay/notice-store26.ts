import type { Notice26, Ready26, Receipt26 } from '@/domain/generation/planner/outbox26';

type LocalDb = { query(sql:string, params?:unknown[]):Promise<{rowCount:number|null;rows:Record<string,unknown>[]}> };
type Scope = {order:string;world:'journey'|'kingdom'};
type Config = {host:string;database:string;schema:string};
type Record26 = {ready: Ready26; notice:Notice26|null; events:readonly Receipt26[]; now:number};

/** Synthetic only. No addresses, email client, links or payment endpoint. A
 * DB-ambiguous result must cause a reload, never a second dispatch on catch. */
export function localNoticeStore26(db:LocalDb, config:Config, scope:Scope) {
  if (config.host!=='127.0.0.1' || config.database!=='fm_control' || config.schema!=='fm_experiment' ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(scope.order) || !['journey','kingdom'].includes(scope.world))
    throw Error('SYNTHETIC_NOTICE_DB_ONLY');
  const ref = [scope.order,scope.world];
  const schema='"'+config.schema+'".';
  const orders=schema+'notice_replay';
  const filter=' WHERE order_ref=$1 AND world_ref=$2';
  // In this physical replay the order row and the nine claims are the
  // sources of truth. Always reload under a deterministic lock order.
  async function locked<T>(job:(snapshot:Record26)=>Promise<{value:T;save:Notice26|null}>) {
    await db.query('BEGIN');
    try {
      await db.query("SET LOCAL lock_timeout='2s'");
      const record=await db.query('SELECT state, notice, events FROM '+orders+filter+' FOR UPDATE',ref);
      const row=record.rows[0];
      if (!row || record.rowCount!==1 || !Array.isArray(row.events)) throw Error('SYNTHETIC_STATE_UNAVAILABLE');
      const state=row.state as Omit<Ready26,'boards'>;
      if (!state || state.order!==ref[0] || state.world!==ref[1] || Object.hasOwn(state,'boards'))
        throw Error('SYNTHETIC_ORDER_MISMATCH');
      const boards=await db.query('SELECT facts::text AS snapshot, claims FROM '+schema+'approval_replay'+
          filter+' ORDER BY board LIMIT 10 FOR SHARE',ref);
      const projections=boards.rows.map(b=>({snapshot:String(b.snapshot),claims:b.claims})) as Ready26['boards'];
      const tick=await db.query('SELECT floor(extract(epoch FROM clock_timestamp()))::bigint AS now');
      const ready:Ready26={...state,boards:projections};
      const now=Number(tick.rows[0]?.now);
      if(!Number.isSafeInteger(now) || now<0) throw Error('INVALID_DB_CLOCK');
      const result=await job({ready,now,notice:row.notice as Notice26|null,events:row.events});
      if (result.save) {
        const saved=await db.query('UPDATE '+orders+' SET notice=$3::jsonb'+filter,[...ref,result.save]);
        if (saved.rowCount!==1) throw Error('NOTICE_WRITE_LOST');
      }
      await db.query('COMMIT');
      return result.value;
    } catch (error) {
      await db.query('ROLLBACK').catch(()=>undefined);
      throw error;
    }
  }
  return { locked };
}

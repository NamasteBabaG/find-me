import { laneName, transition, type Command, type Pool, type Ready } from '@/domain/generation/planner/lane-turn';

type Client={query(sql:string,args?:unknown[]):Promise<{rowCount:number|null;rows:Record<string,unknown>[]}>};
type Config={host:string;database:string;schema:string};
type Input=Omit<Extract<Command,{op:'take'}>,'tasks'> | Omit<Extract<Command,{op:'begin'}>,'current'> |
  Extract<Command,{op:'finish'|'reap'}>;

/** One synthetic provider/project/type per row in the offline PostgreSQL harness.
 * Facts are projected by the fixture writer, never by a worker request. The
 * row is also the serialization point for withdrawal and capacity feedback.
 * A connection with ambiguous commit must be discarded. Never infer a BEGIN
 * grant from a second read. No provider, asset, budget or network I/O in the lock. */
export async function turn(client:Client, db:Config, key:string, input:Input) {
  if (db.host!=='127.0.0.1' || db.database!=='fm_control' || db.schema!=='fm_experiment')
    throw Error('LOCAL_TEST_DB_REQUIRED');
  const table='"'+db.schema+'".lane_replay';
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout='2s'");
    const locked=await client.query('SELECT revision, pool, tasks FROM '+table+' WHERE lane=$1 FOR UPDATE',[key]);
    const row=locked.rows[0];
    if (locked.rowCount!==1 || !row) throw Error('MISSING_LANE');
    const state=row.pool as Pool, tasks=row.tasks as Ready[];
    if (row.revision!==state.lane.revision || laneName(state.lane)!==key || !Array.isArray(tasks) ||
        new Set(tasks.map(t=>t.id)).size!==tasks.length) throw Error('CORRUPT_BINDING');
    const clock=await client.query('SELECT floor(extract(epoch FROM clock_timestamp()))::bigint AS tick');
    const now=Number(clock.rows[0]?.tick);
    const command=():Command=>{
      if(input.op==='take') return {...input,tasks};
      if(input.op!=='begin') return input;
      const current=tasks.find(t=>t.id===input.token.id);
      // Withdrawal of a queued job is a denial. It leaves no claim on capacity.
      return {...input,current:current??{id:input.token.id,order:'gone',binding:'gone',granted:false,
        created:now,lastTurn:0,eligibleAt:now,deadline:now,costMax:1,tail:0,exposure:0,cap:0}};
    };
    const {pool,...receipt}=transition(state,command(),now);
    if (pool.lane.revision!==row.revision) {
      const written=await client.query('UPDATE '+table+' SET revision=$1,pool=$2 WHERE lane=$3 AND revision=$4',
        [pool.lane.revision,pool,key,row.revision]);
      if(written.rowCount!==1) throw Error('LOST_LANE');
    }
    await client.query('COMMIT');
    return {...receipt,active:pool.lane.active.length,revision:pool.lane.revision,at:now};
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>undefined);
    throw error;
  }
}

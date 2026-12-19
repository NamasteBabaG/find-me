'use strict'
const assert = require('node:assert/strict')
const {createHash}=require('node:crypto')
const digest = s=>createHash('sha256').update(s).digest('hex')

// Independent durable local recipient journal. The worker cannot undo acceptance
// by losing its own commit. No address, token, external connection or mail client.
async function worker(db,cfg,input,recipient) {
  const {localNoticeWorker26}=require('../../src/services/generation/decision-replay/notice-worker26')
  let accepted=false,cut=false,failure
  const scoped={query:async (sql,args)=>{
    if (input.loseAck && accepted && sql.startsWith('UPDATE ')) {
      cut=true
      throw Error('LOST_WRITE_AFTER_ACCEPTANCE')
    }
    return db.query(sql,args)
  }}
  const store=localNoticeWorker26(scoped,cfg,{order:input.order,world:input.world})
  if(input.mode==='freeze') return {key:await store.freeze()}
  const send=async ({key,payload})=>{
    assert.ok(recipient && recipient!==db)
    try {
      const target='"'+cfg.schema+'".receiver_replay'
      const id='local_'+digest(key).slice(0,20)
      const recorded=await recipient.query('INSERT INTO '+target+
        ' AS journal VALUES ($1,$2,$3,1) ON CONFLICT (key) DO UPDATE SET calls=journal.calls+1 WHERE journal.payload=EXCLUDED.payload RETURNING provider',
        [key,payload,id])
      assert.equal(recorded.rowCount,1)
      accepted=true
      return {kind:'ACCEPTED',key,payload,providerId:recorded.rows[0].provider}
    } catch(err) { failure=err; throw err }
  }
  try {
    const out=await store.run(input.key,send)
    if(failure) throw failure
    if(cut) return {kind:'LOST_COMMIT'}
    return {kind:out.kind}
  } catch(err) {
    if(cut && accepted) return {kind:'LOST_COMMIT'}
    throw err
  }
}

async function probe(sql,a,b){
  require('tsx/cjs')
  const {ready26}=require('../../src/services/generation/__tests__/engine-replay/outbox26-fixture')
  await sql('CREATE TABLE LAB.notice_replay(order_ref text NOT NULL, world_ref text NOT NULL, state jsonb NOT NULL, notice jsonb, events jsonb NOT NULL, PRIMARY KEY(order_ref,world_ref))')
  await sql('CREATE TABLE LAB.receiver_replay(key text PRIMARY KEY, payload text NOT NULL, provider text NOT NULL, calls integer NOT NULL)')
  const report=[]
  const seed=async(order,world,level)=>{
    const {boards,...state}=await ready26(world,level,order)
    assert.equal(boards.length,9)
    assert.equal(state.order,order)
    state.link.expiresAt=null
    await sql("INSERT INTO LAB.notice_replay VALUES ($1,$2,$3,NULL,'[]'::jsonb)",[order,world,state])
    const remaining=[]
    for(const item of boards) {
      const f=JSON.parse(item.snapshot)
      await sql("INSERT INTO LAB.approval_replay VALUES ($1,$2,$3,$4,'[]'::jsonb)",[order,world,f.board,f])
      for(const claim of item.claims) remaining.push({board:f.board,candidate:claim.key})
    }
    const lock=(w=a)=>w.send('stub',{op:'notice',mode:'freeze',order,world}).then(x=>x.key)
    const run=(w,key,loseAck=false)=>w.send('stub',{op:'notice',mode:'run',order,world,key,loseAck}).then(x=>x.kind)
    const commit=async(w,i)=>{
      const {board,candidate}=remaining[i]
      const r=await w.send(board,{op:'approval',mode:'commit',order,world,candidate})
      assert.equal(r.kind,'RECORDED')
    }
    for(let i=0;i<26;i+=2) await Promise.all([commit(a,i),commit(b,i+1)])
    assert.equal(await lock(),null)
    await commit(a,26)
    const pair=await Promise.all([lock(a),lock(b)])
    assert.ok(pair[0] && pair[0]===pair[1])
    return {run,key:pair[0],state,lock,board:remaining[0].board,order,world}
  }
  const receipt=async key=>(await sql('SELECT * FROM LAB.receiver_replay WHERE key=$1',[key])).rows[0]
  const seen=async item=>{
    const row=await receipt(item.key)
    assert.ok(row)
    const event={key:row.key,payload:row.payload,kind:'SERVER_RECEIVED',providerId:row.provider}
    await sql('UPDATE LAB.notice_replay SET events=$3::jsonb WHERE order_ref=$1 AND world_ref=$2',
      [item.order,item.world,JSON.stringify([event,event])])
    assert.equal(await item.run(b,item.key),'SERVER_RECEIVED')
    assert.equal(await item.run(a,item.key),'SERVER_RECEIVED')
    assert.equal((await receipt(item.key)).calls,1)
  }
  const first=await seed('local_order_a','journey','detectives')
  const results=await Promise.all([first.run(a,first.key),first.run(b,first.key)])
  assert.ok(results.includes('TRACK'))
  assert.ok(results.every(kind=>kind==='TRACK'||kind==='BUSY'))
  await seen(first)
  report.push('26 blocked, 27 approved, two workers, one notice, duplicate status receipts')
  const loss=await seed('local_order_b','kingdom','explorers')
  assert.equal(await loss.run(a,loss.key,true),'LOST_COMMIT')
  await seen(loss)
  report.push('receiver acceptance survived rolled-back local write and another process recovered the receipt')
  const changed=await seed('local_order_c','journey','explorers')
  await sql("UPDATE LAB.approval_replay SET facts=jsonb_set(facts,'{allowed}','false') WHERE order_ref=$1 AND world_ref=$2 AND board=$3",
    [changed.order,changed.world,changed.board])
  assert.equal(await changed.lock(),null)
  await changed.run(b,changed.key)
  assert.equal(await receipt(changed.key),undefined)
  report.push('approval revoked after freeze prevented dispatch')
  const cancelled=await seed('local_order_d','kingdom','detectives')
  await sql("UPDATE LAB.notice_replay SET state=jsonb_set(state,'{cancelled}','true') WHERE order_ref=$1 AND world_ref=$2",
    [cancelled.order,cancelled.world])
  await cancelled.run(b,cancelled.key)
  assert.equal(await receipt(cancelled.key),undefined)
  report.push('withdrawal after freeze prevented dispatch')
  const aggregate=(await sql('SELECT count(*)::int AS receipts, sum(calls)::int AS attempted FROM LAB.receiver_replay')).rows[0]
  assert.deepEqual(aggregate,{receipts:2,attempted:2})
  return {scope:'four synthetic projections with fixture assets, local independent receipt table only',
    acceptedByInbox:false,boards:36,claims:108,report,...aggregate}
}
module.exports={probe,worker}

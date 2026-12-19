'use strict'
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const digest = name => createHash('sha256').update(name).digest('hex')
const raw = JSON.stringify({identity:'ok',age:'ok',face:'ok',anatomy:'ok',style:'ok',difficulty:'ok',
  hitArea:'ok',composition:'ok',seam:'none',play:'clear',zoom:'clear',reason:''})
function synthetic(board,order='copy',world='test') {
  const common={world,order,ownerEpoch:1,authorizationEpoch:1,identity:digest('i'),policy:'strict'}
  function candidate(slot,position) {
    const key='pick_'+slot+'_'+position
    const current={...common,asset:key,pixels:digest('asset'+key),geometry:digest('g'+position),
      click:digest('c'+position),assetEpoch:1}
    const reviewed={...current,board,catalog:digest('catalog'),version:13,slot,position,receipt:key}
    return {slot,key,position,current,reviewed,receipt:key,settled:true,stored:true,raw}
  }
  return {...common,source:'synthetic',contract:'offline-approval/v1',level:'detectives',version:13,
    catalog:digest('catalog'),board,paid:true,allowed:true,revision:1,
    triples:[['a','b','c'],['spare','b','c'],['a','spare','c']],
    candidates:[candidate(0,'a'),candidate(1,'b'),candidate(2,'c'),candidate(0,'spare'),candidate(1,'spare')]}
}
module.exports = async function approvals(sql,a,b) {
  await sql('CREATE TABLE LAB.approval_replay(order_ref text NOT NULL, world_ref text NOT NULL, board text NOT NULL, facts jsonb NOT NULL, claims jsonb NOT NULL, PRIMARY KEY(order_ref,world_ref,board))')
  const seed = async fact => sql("INSERT INTO LAB.approval_replay VALUES($1,$2,$3,$4,'[]'::jsonb)",[fact.order,fact.world,fact.board,fact])
  const step = (worker,key,candidate,mode='commit',expected,order='copy',world='test') =>
    worker.send(key,{op:'approval',candidate,mode,expected,order,world})
  const claims = async (key,order='copy',world='test') => (await sql(
    'SELECT claims FROM LAB.approval_replay WHERE board=$1 AND order_ref=$2 AND world_ref=$3',[key,order,world])).rows[0].claims
  const stats={writes:[],reads:[]}
  const complete=[]
  const key='contended'
  await seed(synthetic(key))
  const pair=await Promise.all([step(a,key,'pick_0_spare'),step(b,key,'pick_1_spare')])
  assert.deepEqual(pair.map(r=>r.kind).sort(),['CONFLICT','RECORDED'])
  const winners=await claims(key)
  assert.equal(winners.length,1)
  const won=winners[0]
  assert.equal((await step(b,key,won.key)).kind,'REUSE')
  assert.equal((await step(a,key,won.slot===0?'pick_1_b':'pick_0_a')).kind,'RECORDED')
  assert.equal((await step(a,key,'pick_2_c')).kind,'RECORDED')
  assert.equal(new Set((await claims(key)).map(c=>c.position)).size,3)
  complete.push('two workers compete for one alternate, compatible triple survives')
  await seed(synthetic(key,'other'))
  await seed(synthetic(key,'copy','second'))
  const other=await step(a,key,'pick_2_c','read',undefined,'other')
  assert.equal(other.kind,'ABSENT')
  assert.equal((await step(b,key,'pick_2_c','commit',won.seal,'other')).kind,'STALE')
  assert.equal((await step(b,key,'pick_2_c','commit',won.seal,'copy','second')).kind,'STALE')
  assert.equal((await step(b,key,'pick_0_a','commit',undefined,'copy','second')).kind,'RECORDED')
  assert.equal((await claims(key,'other')).length,0)
  assert.equal((await claims(key,'copy','second')).length,1)
  assert.equal((await claims(key)).length,3)
  complete.push('same board name and candidate in other orders and other worlds remain independent')
  const go='twice'
  await seed(synthetic(go))
  assert.equal((await step(a,go,'pick_0_a','read')).kind,'ABSENT')
  assert.deepEqual((await Promise.all([a,b].map(w=>step(w,go,'pick_0_a')))).map(r=>r.kind).sort(),['RECORDED','REUSE'])
  assert.equal((await claims(go)).length,1)
  complete.push('same candidate concurrent commit and replay')
  const variants={
    cancel:f=>{f.allowed=false},paid:f=>{f.paid=false},owner:f=>{f.ownerEpoch++},
    authorization:f=>{f.authorizationEpoch++},identity:f=>{f.identity=digest('changed')},
    policy:f=>{f.policy='changed'},catalog:f=>{f.catalog=digest('v2')},
    version:f=>{f.version=12},cost:f=>{f.candidates[0].settled=false},deleted:f=>{f.candidates[0].stored=false},
    geometry:f=>{f.candidates[0].current.geometry=digest('changed')},click:f=>{f.candidates[0].current.click=digest('changed')},
    bytes:f=>{f.candidates[0].current.pixels=digest('changed')},asset:f=>{f.candidates[0].current.assetEpoch++},
    judgment:f=>{f.candidates[0].raw=raw.replace('"face":"ok"','"face":"fail"')},
    malformed:f=>{f.candidates[0].raw='{'},receipt:f=>{f.candidates[0].receipt=''},
    withdrawn:f=>{f.triples=[['spare','b','c']]},revision:f=>{f.revision++},
    boardSwap:f=>{f.candidates[0].reviewed.board='other'},positionSwap:f=>{f.candidates[0].position='spare'},
    slotSwap:f=>{f.candidates[0].reviewed.slot=1},receiptSwap:f=>{f.candidates[0].receipt='other'}
  }
  for(const [name,change] of Object.entries(variants)) {
    const k='change_'+name, data=synthetic(k)
    await seed(data)
    const preliminary=await step(a,k,'pick_0_a','prepare')
    assert.equal(preliminary.kind,'PREPARED')
    assert.equal((await step(b,k,'pick_0_a')).kind,'RECORDED')
    change(data)
    await sql('UPDATE LAB.approval_replay SET facts=$2 WHERE board=$1 AND order_ref=$3 AND world_ref=$4',[k,data,data.order,data.world])
    assert.equal((await step(a,k,'pick_0_a','commit',preliminary.seal)).kind,'STALE')
    assert.ok(['STALE','DENIED','FAULT'].includes((await step(b,k,'pick_0_a','read')).kind))
    assert.equal((await claims(k)).length,1)
    if (name!=='revision') {
      const untrusted=synthetic('first_'+name)
      change(untrusted)
      await seed(untrusted)
      assert.equal((await step(b,untrusted.board,'pick_0_a')).kind,'DENIED')
      assert.equal((await claims(untrusted.board)).length,0)
    }
  }
  complete.push('changing any projected dependency prevents stale commit and reuse')
  // Commit the withdrawal only after worker B has actually reached the lock.
  const mid='withdrawal'
  await seed(synthetic(mid))
  await sql('BEGIN')
  let receipt,observed=false
  try{
    const revoked=synthetic(mid)
    revoked.allowed=false
    await sql('UPDATE LAB.approval_replay SET facts=$2 WHERE board=$1 AND order_ref=$3 AND world_ref=$4',[mid,revoked,revoked.order,revoked.world])
    receipt=step(b,mid,'pick_0_a')
    const deadline=Date.now()+1600
    while(!observed && Date.now()<deadline) {
      observed=(await sql('SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_locks WHERE NOT granted) AS waiting')).rows[0].waiting
      if (!observed) await new Promise(resolve=>setTimeout(resolve,10))
    }
  }finally{await sql('COMMIT')}
  assert.equal((await receipt).kind,'STALE')
  assert.ok(observed)
  assert.equal((await claims(mid)).length,0)
  complete.push('revocation between prepare and actual write with observed lock contention')
  for(let i=0;i<36;i++) {
    const k='sample_'+i
    await seed(synthetic(k))
    for(const [group,w,mode,kind] of [['writes',a,'commit','RECORDED'],['reads',b,'read','REUSE']]){
      const r=await step(w,k,'pick_0_a',mode)
      assert.equal(r.kind,kind)
      assert.ok(r.count<=10 && r.us>=0)
      stats[group].push({calls:r.count,microseconds:r.us})
    }
  }
  complete.push('36 fresh writes and 36 re-reads from another process')
  return {scope:'synthetic locked projection, no live grants, no provider, no publication',
    invalidations:Object.keys(variants),complete,stats}
}

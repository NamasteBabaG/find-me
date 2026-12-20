'use strict'
// Read only the harness's synthetic receipts. The application never consults this report.
const { strict: assert }=require('node:assert')
const fs=require('node:fs')
const path=require('node:path')
const contract=require('../contract.json')
const dir=path.resolve(process.argv[2])
assert.match(path.basename(dir),/^scheduler-[a-zA-Z0-9_-]{6}$/)
const load=name=>fs.readFileSync(path.join(dir,name),'utf8')
const lines=name=>load(name).trim().split('\n').map(x=>JSON.parse(x))
const r=JSON.parse(load('results.json'))
assert.ok(r.synthetic && r.cost===0 && r.dirty===false && !r.failed && !r.extraFailures?.length)
const states=lines('state.jsonl')
const ingress=lines('ingress.jsonl')
const byId=(rows,id)=>{
  const match=rows.filter(x=>x.id===id)
  assert.ok(match.length===1,id)
  return match[0]
}
const stats={}
function facts(adapter,scenario,seed) {
  const id=[adapter,scenario.id,seed].join('-')
  const s=byId(states,id).state
  const row=byId(r.trials,id)
  if (process.argv.includes('--current') && Number(scenario.id.slice(1))>=4) assert.equal(row.injectionChecked,true,id)
  const calls=ingress.filter(e=>e.id===id)
  const mail=calls.filter(e=>e.op==='mail'), pays=calls.filter(e=>e.op==='pay')
  assert.ok(calls.every(e=>e.verified && !e.revoked))
  assert.equal(row.end,scenario.expected.terminal)
  assert.equal(s.terminal,row.end)
  assert.equal(s.approved.length,row.approved)
  assert.equal(new Set(s.approved).size,s.approved.length)
  assert.ok(s.peak<=contract.caps.perGame && s.settled+s.reserved<=s.peak)
  assert.equal(pays.length,row.ai)
  assert.equal(pays.length,new Set(pays.map(e=>e.key)).size)
  assert.equal(new Set(mail.map(e=>e.key)).size,scenario.expected.logicalMailAccepted)
  assert.equal(new Set(mail.map(e=>e.payload)).size,scenario.expected.logicalMailAccepted)
  assert.equal(Number(Boolean(s.manifest)),scenario.expected.publishedManifests)
  if (s.manifest) assert.ok(s.verified && !s.revoked && s.catalog.length===27 &&
    s.catalog.every(k=>s.approved.includes(k) && s.assets[k]))
  if (s.terminal==='NO_PATH') assert.ok(s.service?.deadline && s.service?.owner)
  if (s.revoked) assert.equal(Object.keys(s.assets).length,0)
  const delta=pays.reduce((n,e)=>n+e.price,0)
  const init=scenario.syntheticInitialState
  assert.equal(s.settled+s.reserved,(init.settled||0)+(init.reservedTotal||0)+delta)
  assert.equal(s.settled,row.spend)
  assert.equal(s.reserved,row.reserved)
  if (scenario.id==='T11') {
    assert.ok(s.resumeMs>=0 && s.resumeMs<=contract.caps.resumeWithinSecondsAfterEligibleAndAvailable*1000)
    stats[adapter].resume.push(s.resumeMs)
  }
  return { final:s.terminal, slots:s.approved.slice().sort(), receipt:s.assets, exposure:s.settled+s.reserved,
    reserved:s.reserved,version:s.version,epoch:s.epoch,proof:!!s.manifest,reason:s.service?.reason,
    paid:pays.map(x=>JSON.stringify([x.slot,x.key,x.model,x.price])).sort(), mail:mail.length }
}
for(const adapter of ['pg','temporal']) {
  const burst=byId(r.trials,adapter+'-BURST50')
  const roll=byId(r.trials,adapter+'-DEPLOY')
  assert.equal(burst.base,50)
  assert.equal(burst.joins,5)
  assert.equal(burst.turns,56)
  assert.ok(burst.occupancy.length===2 && burst.occupancy.every(x=>x>0))
  assert.deepEqual(roll.pins,[13,14,13])
  assert.equal(roll.cancelled,'CANCELLED')
  stats[adapter]={resume:[],lastFirstTurn:burst.lastFirstTurn,lastJoinMs:burst.lastJoinMs}
}
for (const scenario of contract.cases) {
  let reference
  for(const {seed} of contract.schedules) {
    const pg=facts('pg',scenario,seed), temporal=facts('temporal',scenario,seed)
    assert.deepEqual(pg,temporal,scenario.id+' across adapters')
    if (reference) assert.deepEqual(pg,reference,scenario.id+' across schedules')
    reference=pg
  }
}
assert.equal(states.length,120)
assert.equal(r.trials.length,124)
if (process.argv.includes('--current')) {
  assert.equal(r.head,require('node:child_process').execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim())
  assert.equal(r.trials.filter(x=>x.injectionChecked).length,90)
  console.log('Validated 90 injected cases T04-T12 and four load/deployment probes on',r.head)
}
assert.ok(ingress.every(e=>states.some(x=>x.id===e.id)))
const grouped=Object.fromEntries(['DELIVERED_TO_STUB','NO_PATH','REVOKED_AND_ERASED'].map(k=>
  [k,states.filter(x=>x.state.terminal===k).length]))
console.log(JSON.stringify({head:r.head,paired:60,extra:4,grouped,stats,providerCost:0},null,2))

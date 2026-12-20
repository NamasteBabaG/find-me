'use strict'
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const contract = require('../contract.json')
const { fixture } = require('./synthetic.cjs')
const { receiver } = require('./receiver.cjs')
const lab = require('./lab.cjs')
const { bundle,adapter } = require('./adapter.cjs')
const { database, until, sleep } = require('./local.cjs')
assert.equal(process.argv[2],'--offline')
assert.equal(contract.environment.realSpendAuthorizedMicroUSD,0)
assert.ok(!Object.keys(process.env).some(k=>/DATABASE_URL|DIRECT_URL|API_KEY|SECRET|AUTH_TOKEN|PASSWORD/i.test(k)))
assert.ok(!fs.readdirSync('.').some(n=>n.startsWith('.env') && n!=='.env.example'))
assert.equal(path.resolve(__dirname,'../../..'),process.cwd())
const out = fs.mkdtempSync(path.join(process.argv[3],'scheduler-'))
const file = path.join(out,'results.json')
const git = (...args)=>execFileSync('git',args,{encoding:'utf8'}).trim()
const report={ head:git('rev-parse','HEAD'), dirty:!!git('status','--porcelain'), cost:0, synthetic:true,
  scope:'isolated scheduler and modeled actions only', trials:[] }
const filter = new Set(process.argv.slice(4).flatMap(arg=>arg.split(',')).filter(Boolean))
const save = () => fs.writeFileSync(file,JSON.stringify(report,null,2))
let phase='init', active, catalog, projections
const provider = receiver(path.join(out,'ingress.jsonl'),()=>active.db)
async function table(config) {
  const db=database(config.db)
  try {
    await db.query('CREATE SCHEMA '+db.schema)
    await db.query(`CREATE TABLE LAB.runs (id text PRIMARY KEY,state jsonb NOT NULL);
      CREATE TABLE LAB.tasks(id text PRIMARY KEY,job jsonb NOT NULL,due timestamptz NOT NULL,
        lease timestamptz,owner text,attempt int NOT NULL DEFAULT 0)`)
  } finally { await db.end() }
}
async function put(id,state) { await active.db.query('INSERT INTO LAB.runs(id,state) VALUES ($1,$2)',[id,state]) }
function inspect(s, entries, spec) {
  const pay=entries.filter(x=>x.op==='pay'), mail=entries.filter(x=>x.op==='mail')
  assert.equal(new Set(pay.map(x=>x.key)).size,pay.length)
  assert.ok(entries.every(x=>!x.revoked && x.verified))
  const unknown = Object.values(s.holds).filter(x=>x.phase==='unknown').reduce((sum,x)=>sum+x.max,0)
  assert.ok(s.reserved>=unknown && s.peak<=s.cap)
  assert.equal(new Set(s.writes.map(w=>w.slot)).size,s.writes.length)
  const facts = {
    terminal:s.terminal,validApprovals:s.approved.length,remainingApprovals:s.approved.length,
    publishedManifests:Number(!!s.manifest),logicalMailAccepted:mail.filter(x=>x.logical).length,
    newPaidAiDispatches:pay.length,unchangedPriorApprovals:s.frozen.filter(k=>s.assets[k]==='prior-'+k).length,
    endExposure:s.settled+s.reserved,reason:s.service?.reason,serviceIntents:Number(!!s.service),
    newPaints:pay.filter(x=>x.key.startsWith('PAINT')).length,newParisReviews:pay.filter(x=>x.key==='REVIEW-PARIS/3').length,
    newSydneyReviews:pay.filter(x=>x.key==='ADJUDICATE-SYDNEY/3').length,
    optionalAccepted:pay.filter(x=>x.key.startsWith('OPTIONAL')).length,tailFunded:s.tail,startingExposure:s.startingExposure,
    stubAiIngress:pay.length,unknownHeld:unknown,stubPaintIngress:pay.filter(x=>x.model!=='synthetic-review').length,
    physicalMailAttempts:mail.length,uniqueMailPayloads:new Set(mail.map(x=>x.payload)).size,uniqueMailKeys:new Set(mail.map(x=>x.key)).size,
    settlements:Object.values(s.holds).filter(x=>x.phase==='settled').length,
    logicalApprovalsForTarget:s.writes.length,firstIdentitySends:pay.filter(x=>x.key==='identity').length,
    sendsBeforeVerification:pay.filter(x=>!x.verified).length,acceptedApprovalOwners:new Set(s.writes.map(x=>x.owner)).size,
    staleApprovalWrites:s.writes.filter(x=>x.epoch!==s.epoch || x.owner!==s.owner).length,
    dispatchAfterRevocation:pay.filter(x=>x.revoked).length,lateActiveAssets:Object.keys(s.assets).length,
    costReconciledOnce:s.settled===pay[0]?.price && s.reserved===0 && pay.length===1,
    newMarrakeshPosts:pay.filter(e=>e.slot==='MARRAKECH/3').length,gizaAttempts:pay.filter(x=>x.slot==='GIZA/3').length,
    gizaCandidates:s.candidates.length,gizaUnknownHeld:unknown,repaidSavedVerdicts:pay.filter(e=>e.slot==='GIZA/3').length,
    unfundedPhysicalSends:pay.filter(e=>s.permitted[e.key]!==e.price).length,
    newAiDuringApprovalRecovery:pay.filter(e=>e.at>s.rollbackAt).length,
    newAiAfterRetain:pay.filter(e=>e.at>s.retainedAt).length,
    activeProductionOwnersAtMost:Math.max(...s.writes.map(x=>Number(!!x.owner))),
  }
  if (s.terminal==='DELIVERED_TO_STUB') {
    assert.ok(s.manifest && s.catalog.every(x=>s.approved.includes(x)&&s.assets[x]))
    assert.equal(mail.length,s.kind==='T12'?2:1)
  } else assert.ok(!s.manifest && !mail.length)
  const proof={
    T04:()=>s.protectedOptional,
    T05:()=>s.missingEvidence && s.rankingReused && s.rolledBack && s.rollbackAt && s.getFailed &&
      entries.filter(x=>x.op==='poll').length===2,
    T06:()=>s.crashed && s.blocked && s.payEvents===2 && pay.length===55,
    T07:()=>s.reclaims>0 && s.service && unknown>0,
    T08:()=>s.crashed && s.retainedAt && s.lostAck,
    T09:()=>s.reclaims>0 && s.staleRefused===1 && s.turns[0].worker!==s.turns[1].worker,
    T10:()=>s.revoked && s.epoch===2 && !Object.keys(s.assets).length,
    T11:()=>s.turns.length && pay.length===1 && s.recovered && s.outage.firstEligible===3600 && s.outage.probes===1 && s.outage.blocked===6,
    T12:()=>mail.length===2 && s.reclaims>0 && s.events.join(',')==='receiving-server,accepted',
  }
  if (proof[s.kind]) assert.ok(proof[s.kind](),s.kind+'-injection')
  for (const [key,v] of Object.entries(spec.expected)) {
    if (key==='resumeWithinSecondsAfterEligibleAndAvailable') assert.ok(s.resumeMs<=v*1000)
    else assert.equal(facts[key],v,s.kind+'-'+key)
  }
  return {end:s.terminal,injectionChecked:!!proof[s.kind],approved:s.approved.length,spend:s.settled,reserved:s.reserved,max:s.peak,ai:pay.length,
    mail:mail.length,uniqueMail:facts.logicalMailAccepted,reclaims:s.reclaims,resumeMs:s.resumeMs}
}
async function trial(type,spec,seed) {
  const kind=spec.id, id=[type,kind,seed].join('-')
  const s=fixture(kind,seed,catalog,projections.find(x=>x.id===kind))
  if(kind==='T11') s.outage={t:0,dbAt:1800,retryAfter:3600,blocked:0,probes:0}
  const base={id,epoch:1,version:13}
  const jobs=[]
  const submit=async (suffix,job=base,due) => {
    jobs.push(id+suffix)
    await active.submit(id+suffix,job,due)
  }
  const wait=async f=>until(async()=> { active.check();return f(await active.db.state(id)) },45000)
  await until(active.ready)
  await put(id,s)
  const sibling=id+'-sibling'
  await put(sibling,fixture('sibling',seed,catalog))
  const control=()=>submit('-ctrl',{ ...base,id:sibling })
  if (seed===53) await control()
  if (seed===233) await active.replaceIdle()
  const due=Date.now()+(kind==='T11'?5000:0)
  await submit('-primary',base,due)
  if (seed!==53) { if (seed===89) await sleep(35); await control() }
  if (seed===131 && kind!=='T11') await submit('-extra')
  if (seed===89 && kind!=='T11') await submit('-race')
  if (kind==='T06') {
    await wait(x=>x.blocked)
    for(let i=0;i<2;i++) await active.db.update(id,x=>{ x.payEvents=(x.payEvents||0)+1;if (!x.revoked) x.verified=true })
    await submit('-start')
  }
  if (kind==='T07') {
    await until(()=>provider.list(id).length)
    await submit('-dup')
  }
  if (kind==='T09') {
    await until(()=>provider.list(id).length)
    await sleep(610)
    await submit('-reclaim')
  }
  if (kind==='T10') {
    await until(()=>provider.list(id).length)
    await active.db.update(id,x=>{ x.revoked=true;x.verified=false;x.epoch++;x.assets={};x.approved=[];x.frozen=[] })
    await submit('-revoked')
  }
  if (kind==='T11') {
    await until(()=>active.armed(id+'-primary'))
    await until(async()=>!!(await active.db.state(sibling)).terminal)
    const up=await active.restart()
    await wait(x=>x.terminal)
    await active.db.update(id,x=>{ x.recovered=true;x.resumeMs=Math.max(0,x.outage.firstWall-Math.max(up,due)) })
  }
  await wait(x=>x.terminal)
  await active.idle(jobs)
  await until(active.ready)
  const end=await active.db.state(id)
  assert.ok((await active.db.state(sibling)).terminal)
  const row={id,...inspect(end,provider.list(id),spec)}
  fs.appendFileSync(path.join(out,'state.jsonl'),JSON.stringify({id,state:end})+'\n')
  return row
}
async function extra(type,id,repeat=0) {
  const name = type+'-'+id+(repeat ? '-'+repeat : '')
  const jobs=[]
  const submit=async (key, job, due=Date.now())=>{ jobs.push(key);await active.submit(key,job,due) }
  const at = Date.now()
  if(id==='BURST50') {
    const wave=async (n,prefix,delay) => {
      const batch = Array.from({length:n},(_,i)=>name+'-'+prefix+'-'+String(i).padStart(2,'0'))
      for (const [i,k] of batch.entries()) {
        const s=fixture('load',17,catalog)
        s.pause=prefix==='first' && i===0
        s.waitMs=s.pause?2000:0
        await put(k,s)
      }
      const due=Date.now()+delay
      await Promise.all(batch.map(k=>submit(k,{id:k,epoch:1,version:13,admissionOnly:true},due)))
      return batch
    }
    const first=await wave(50,'first',1600)
    await until(async()=>{ active.check();return (await active.db.state(first[0])).waited })
    const arrivals=Date.now()
    const second=await wave(5,'join',0)
    const ready=Date.now()
    await active.idle(jobs)
    const states=await Promise.all([...first,...second].map(id=>active.db.state(id)))
    const line=states.map(x=>x.turns.map(t=>t.at-at))
    fs.writeFileSync(path.join(out,type+'-burst'+(repeat ? '-'+repeat : '')+'.json'),JSON.stringify({announced:arrivals-at,queued:ready-at,turns:line}))
    assert.ok(states.every(x=>x.terminal==='SERVED' && x.turns.length && x.peak===0 && x.owner))
    const slow=states[0]
    assert.ok(slow.turns.length===2 && slow.turns[1].at-slow.turns[0].at>=slow.waitMs-10)
    assert.equal(states.slice(0,50).reduce((n,s)=>n+s.cap,0),300000000)
    const turns=states.flatMap((s,i)=>s.turns.map(t=>({...t,i}))).sort((a,b)=>a.at-b.at)
    assert.ok(states.slice(0,50).every((s,i)=>turns.findIndex(t=>t.i===i)<100))
    assert.ok(states.slice(50).every(s=>s.turns[0].at<slow.turns[1].at))
    assert.equal(new Set(turns.map(t=>t.worker)).size,2)
    return {id:name,turns:turns.length,base:50,joins:5,elapsed:Date.now()-at,
      lastJoinMs:Math.max(...states.slice(50).map(s=>s.turns[0].at-arrivals)),
      lastFirstTurn:Math.max(...states.slice(0,50).map((_,i)=>turns.findIndex(t=>t.i===i)+1)),
      occupancy:[...new Set(turns.map(t=>t.worker))].map(w=>turns.filter(t=>t.worker===w).length)}
  }
  const previous=fixture('roll',17,catalog), old=name+'-old'
  previous.pause=true
  previous.waitMs=6000
  previous.intent='existing'
  await put(old,previous)
  await submit(old,{id:old,epoch:1,version:13})
  await until(async()=>{ active.check();return (await active.db.state(old)).waited })
  const route=name+'-new'
  const next=fixture('roll',17,catalog)
  next.version=14
  await put(route,next)
  await submit(route,{id:route,version:14,epoch:1})
  await until(async()=> (await active.db.state(route)).terminal)
  await active.db.update(route,s=>{ s.epoch++;s.revoked=true;s.terminal='CANCELLED' })
  await active.restart()
  await submit(name+'-stale',{id:route,version:14,epoch:1})
  await submit(name+'-wrong',{id:old,version:14,epoch:1})
  const rollback=name+'-rollback'
  await put(rollback,fixture('roll',17,catalog))
  await submit(rollback,{id:rollback,epoch:1,version:13})
  await active.idle(jobs)
  const [a,b,c]=await Promise.all([old,route,rollback].map(id=>active.db.state(id)))
  assert.ok(a.version===13 && a.terminal==='SERVED' && a.intent==='existing' && a.turns.length===2)
  assert.ok(b.terminal==='CANCELLED' && b.turns.length===1 && b.version===14 && b.epoch===2)
  assert.ok(c.terminal==='SERVED' && c.version===13)
  assert.ok([old,route,rollback].every(id=>!provider.list(id).length))
  return {id:name,pins:[a.version,b.version,c.version],cancelled:b.terminal,elapsed:Date.now()-at}
}

async function main() {
  phase='projections'
  const policy=execFileSync(process.execPath,[path.join(__dirname,'project-current.cjs'),'--offline',out],
    {env:lab.minimal,encoding:'utf8',timeout:110000,stdio:['ignore','pipe','pipe']})
  const folder=fs.readdirSync(out).filter(x=>x.startsWith('findme-offline-'))
  assert.equal(folder.length,1)
  const projectionPath=path.join(out,folder[0])
  assert.ok(policy.includes(folder[0]))
  projections=JSON.parse(fs.readFileSync(path.join(projectionPath,'decisions.json'),'utf8')).projections
  catalog=projections[0].frames[0].input.map(x=>x.slot)
  assert.equal(catalog.length,27)
  phase='bundle'
  const workflow=await bundle(out)
  phase='lab'
  const config=await lab.start()
  await table(config)
  for(const type of ['pg','temporal']) {
    if ((filter.has('pg')||filter.has('temporal'))&&!filter.has(type)) continue
    phase=type+'-init'
    active=await adapter(type,config,workflow,provider.handle)
    await active.start()
    const seeds=contract.schedules.map(x=>x.seed).filter(x=>(!filter.has('first')||x===17) &&
      (![...filter].some(f=>/^seed\d+$/.test(f)) || filter.has('seed'+x)))
    for (const spec of filter.has('extra') ? [] : contract.cases) {
      if ([...filter].some(x=>/^T\d\d$/.test(x)) && !filter.has(spec.id)) continue
      for (const seed of seeds) {
        phase=[type,spec.id,seed].join('-')
        const started=Date.now()
        const row=await trial(type,spec,seed)
        report.trials.push({ ...row, duration:Date.now()-started })
        console.log(phase,'pass')
        save()
      }
    }
    if (!filter.size || filter.has('extra')) {
      for (const {id} of contract.extraRunsPerAdapter) {
        if (filter.has('skip-load') && id==='BURST50') continue
        if (filter.has('burst-only') && id!=='BURST50') continue
        for(const repeat of filter.has('repeat') && id==='BURST50' ? [0,1,2] : [0]){
          phase=type+'-'+id+(repeat ? '-'+repeat : '')
          try { report.trials.push(await extra(type,id,repeat)) } catch (error) {
            report.extraFailures ??= []
            report.extraFailures.push({id:phase,code:error.code||error.name,at:error.stack.match(/run\.cjs:\d+/)?.[0]})
            process.exitCode=1
          }
          save()
        }
      }
    }
    await active.shutdown()
    active=null
  }
}
main().catch(e=>{
  report.failed=phase
  save()
  const at=e.stack?.split('\n').filter(x=>x.includes('.cjs:')).slice(0,3).map(v=>v.match(/[a-z-]+\.cjs:\d+/)?.[0])
  const why=String(e.message).match(/^[\w.,-]{1,90}$/)?.[0]
  console.error('Failed',phase,e.code || e.name,why,at)
  process.exitCode=1
}).finally(async()=>{
  try { if(active) await active.shutdown() } finally { lab.cleanup() }
  console.log('Saved',report.trials.length,out)
})

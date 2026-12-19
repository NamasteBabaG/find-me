'use strict'
// Run only with the offline scheduler tool directory, local Docker and Node 24.
const assert=require('node:assert/strict')
const path=require('node:path')
const fs=require('node:fs')
const {randomBytes}=require('node:crypto')
const {fork,execFileSync}=require('node:child_process')
const {once}=require('node:events')
const {local,localOnly,sleep}=require('./durable/local.cjs')
const {Client}=local('pg')
const expected=cfg=>cfg.host==='127.0.0.1' && cfg.database==='fm_control' && cfg.schema==='fm_experiment' &&
  cfg.user==='postgres' && Number.isInteger(cfg.port) && cfg.port>0 && cfg.port<65536
const env={}
for(const [k,v] of Object.entries(process.env))
  if(/^(path|pathext|systemroot|windir|systemdrive|temp|tmp|comspec|os|number_of_processors|processor_architecture|userprofile|localappdata|appdata|programfiles|findme_local_tools)$/i.test(k)) env[k]=v
env.TSX_DISABLE_CACHE='1'
assert.ok(!Object.keys(process.env).some(k=>/DATABASE_URL|DIRECT_URL|API_KEY|SECRET|AUTH_TOKEN|PASSWORD/i.test(k)))
assert.ok(['.','prisma'].every(dir=>!fs.readdirSync(dir).some(n=>n.startsWith('.env')&&n!=='.env.example')))
assert.equal(path.resolve(__dirname,'../..'),process.cwd())
assert.equal(require('./contract.json').environment.realSpendAuthorizedMicroUSD,0)
assert.equal(process.argv[2],'--offline')
assert.match(process.version,/^v24\./)

function location(err) {
  return (String(err.stack).match(/(?:notice-probe\.cjs|notice-store26\.ts|approval-store\.ts|lane-run\.cjs):\d+/g)||[]).slice(0,4).join(',')||'unknown'
}
if(process.send){
  process.once('message',async({cfg,worker,outbox})=>{
    try{
      assert.ok(expected(cfg))
      require('tsx/cjs')
      const {turn}=require('../../src/infra/generation/decision-replay/lane-store')
      const c=new Client(cfg)
      await c.connect()
      // Open both local PostgreSQL sessions before the socket lockdown.
      const journal=outbox ? new Client(cfg) : null
      if(journal) await journal.connect()
      localOnly([cfg.port])
      process.on('message',async({key,input})=>{
        try{
          if(input.op==='take') input.worker=worker
          else if(input.token) assert.equal(input.token.worker,worker)
          if (input.op==='notice') {
            const receipt=await require('./notice-probe.cjs').worker(c,cfg,input,journal)
            process.send({receipt})
            return
          }
          const receipt=input.op==='approval'
            ? await require('../../src/infra/generation/decision-replay/approval-store').checkApproval(c,cfg,key,input)
            : await turn(c,cfg,key,input)
          process.send({receipt})
        }catch(err){process.send({fault:true,at:location(err)})}
      })
      process.send({ready:true})
    }catch{process.send({fault:true})}
  })
}else main().catch(err=>{console.error('Lane probe failed at '+stage+' line '+location(err));process.exitCode=1})
var stage
async function main(){
  const run=(exe,args)=>execFileSync(exe,args,{env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  const docker=(...args)=>run('docker',['--context','desktop-linux',...args])
  stage='isolation'
  assert.equal(docker('context','inspect','--format','{{.Endpoints.docker.Host}}'),'npipe:////./pipe/dockerDesktopLinuxEngine')
  const image=docker('image','inspect','postgres:16','--format','{{.Id}}')
  assert.match(image,/^sha256:[0-9a-f]{64}$/)
  const head=run('git',['rev-parse','HEAD']),dirty=!!run('git',['status','--porcelain'])
  const out=fs.mkdtempSync(path.join(process.argv[3],'lane-'))
  const jobs=new Set()
  env.POSTGRES_PASSWORD=randomBytes(32).toString('hex')
  const box=docker('run','--rm','--detach','--pull=never','--tmpfs','/var/lib/postgresql/data:rw',
    '-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD','-e','POSTGRES_DB=fm_control',image)
  assert.match(box,/^[a-f0-9]{64}$/)
  let c
  try{
    const cfg={host:'127.0.0.1',database:'fm_control',schema:'fm_experiment',user:'postgres',
      port:Number(docker('port',box,'5432/tcp').match(/^127\.0\.0\.1:(\d+)$/)?.[1]),password:env.POSTGRES_PASSWORD}
    delete env.POSTGRES_PASSWORD
    assert.ok(expected(cfg))
    stage='postgres'
    for(let i=0;i<60;i++){
      try{docker('exec',box,'pg_isready','-h','127.0.0.1','-U','postgres','-d','fm_control','-q');break}
      catch{await sleep(250)}
    }
    const connection=new Client(cfg)
    await connection.connect()
    c=connection
    localOnly([cfg.port])
    const sql=(query,values=[])=>c.query(query.replaceAll('LAB.','"'+cfg.schema+'".'),values)
    await sql('CREATE SCHEMA "'+cfg.schema+'"')
    await sql('CREATE TABLE LAB.lane_replay (lane text PRIMARY KEY,revision integer NOT NULL,pool jsonb NOT NULL,tasks jsonb NOT NULL)')
    const start=async worker=>{
      const child=fork(__filename,['--offline'],{env,execArgv:[],stdio:['ignore','ignore','ignore','ipc']})
      jobs.add(child)
      const read=async()=>{
        const [reply]=await once(child,'message',{signal:AbortSignal.timeout(12000)})
        if(reply.fault) throw Error('worker failed at '+reply.at)
        return reply
      }
      child.send({cfg,worker,outbox:process.argv[4]==='--outbox'})
      assert.ok((await read()).ready)
      return {worker,child,send:async(key,input)=>{child.send({key,input});return(await read()).receipt}}
    }
    const task=(id,order=id)=>({id,order,binding:'verified-v1',created:1,lastTurn:0,eligibleAt:1,
      deadline:4000000000,costMax:150000,tail:20000,exposure:3400000,cap:6000000,granted:true})
    const seed=async(project,kind,tasks,limit)=>{
      const row={lane:{provider:'local',project,kind,revision:0,ceiling:limit,limit,
        active:[],blocked:false,pauseUntil:0,failures:0,probe:null},turns:[]}
      const key=JSON.stringify(['local',project,kind])
      await sql('INSERT INTO LAB.lane_replay VALUES ($1,0,$2,$3)',[key,row,JSON.stringify(tasks)])
      return key
    }
    const state=async key=>(await sql('SELECT pool FROM LAB.lane_replay WHERE lane=$1',[key])).rows[0].pool
    const take=(w,key,leaseSeconds=60)=>w.send(key,{op:'take',leaseSeconds})
    const begin=(w,key,token)=>w.send(key,{op:'begin',token})
    const finish=(w,key,token,signal='SUCCESS',retryAfter=0)=>w.send(key,{op:'finish',token,signal,retryAfter})
    const complete=[]
    const passed=()=>complete.push(stage)
    stage='start two processes'
    const [a,b]=await Promise.all([start('one'),start('two')])
    assert.notEqual(a.child.pid,b.child.pid)
    stage='two workers one shared slot'
    const key=await seed('pool','image',[task('m'),task('n'),task('o')],1)
    const first=await Promise.all([take(a,key),take(b,key)])
    assert.deepEqual(first.map(x=>x.kind).sort(),['CLAIM','REST'])
    const token=first.find(x=>x.kind==='CLAIM').token
    const [winner,other]=token.worker===a.worker?[a,b]:[b,a]
    assert.equal((await begin(winner,key,token)).kind,'BEGIN')
    assert.equal((await begin(winner,key,token)).kind,'STALE')
    passed()
    stage='shared pause, separate judge, single probe'
    const pause=await finish(winner,key,token,'CAPACITY',2)
    assert.equal(pause.kind,'DONE')
    assert.equal((await finish(winner,key,token,'CAPACITY',2)).kind,'REPEATED')
    assert.equal((await take(other,key)).kind,'REST')
    const judge=await seed('pool','judge',[task('score')],4)
    const j=(await take(other,judge)).token
    assert.equal((await begin(other,judge,j)).kind,'BEGIN')
    assert.equal((await finish(other,judge,j)).kind,'DONE')
    await sleep(2100)
    const probes=await Promise.all([take(a,key),take(b,key)])
    assert.deepEqual(probes.map(x=>x.kind).sort(),['CLAIM','REST'])
    const probe=probes.find(x=>x.kind==='CLAIM').token
    assert.equal((await state(key)).lane.probe,probe.id)
    const worker=probe.worker===a.worker?a:b
    assert.equal((await begin(worker,key,probe)).kind,'BEGIN')
    assert.equal((await finish(worker,key,probe)).kind,'DONE')
    assert.equal((await state(key)).lane.failures,0)
    passed()
    stage='authorization, price, ownership and deletion changed after claim'
    for(const [label,changed] of [['withdrawn',{granted:false}],['price',{tail:3000000}],
        ['owner',{binding:'other'}],['deleted',null]]){
      const k=await seed(label,'image',[task('p')],1)
      const grant=await take(a,k)
      await sql('UPDATE LAB.lane_replay SET tasks=$1 WHERE lane=$2',
        [JSON.stringify(changed?[{...task('p'),...changed}]:[]),k])
      assert.equal((await begin(a,k,grant.token)).kind,'STOP')
      assert.equal((await state(k)).lane.active.length,0)
    }
    passed()
    stage='admission on 50 distinct orders plus 5 late arrivals'
    const batch=Array.from({length:55},(_,i)=>task('work-'+String(i).padStart(2,'0')))
    const many=await seed('batch','image',batch.slice(0,50),2)
    let peak=0
    const completed=new Set()
    for(let i=0;i<28;i++){
      if(i===3)await sql('UPDATE LAB.lane_replay SET tasks=$1 WHERE lane=$2',[JSON.stringify(batch),many])
      const results=await Promise.all([take(a,many),take(b,many)])
      peak=Math.max(peak,...results.map(r=>r.active))
      assert.ok(peak<=2)
      await Promise.all(results.map(async(r,index)=>{
        if(r.kind==='REST')return
        const worker=index===0?a:b
        assert.equal((await begin(worker,many,r.token)).kind,'BEGIN')
        assert.ok(!completed.has(r.token.id))
        completed.add(r.token.id)
        assert.equal((await finish(worker,many,r.token)).kind,'DONE')
      }))
    }
    assert.equal(peak,2)
    assert.equal(completed.size,55)
    assert.equal((await state(many)).turns.filter(t=>t.state==='CLOSED').length,55)
    passed()
    stage='expired unstarted claim, killed after begin, stale replay and unknown charge'
    const old=await seed('claimed','image',[task('held')],1)
    const sent=await seed('started','image',[task('unknown'),{...task('next'),lastTurn:1}],1)
    const unsent=await take(a,old,2), began=await take(a,sent,2)
    assert.equal((await begin(a,sent,began.token)).kind,'BEGIN')
    const exited=once(a.child,'exit')
    a.child.kill()
    await exited
    jobs.delete(a.child)
    await sleep(2200)
    const replacement=await take(b,old)
    assert.equal(replacement.token.id,unsent.token.id)
    assert.ok(replacement.token.sequence>unsent.token.sequence)
    const pauseDead=await take(b,sent)
    assert.equal(pauseDead.kind,'REST')
    assert.deepEqual(pauseDead.pending,['unknown'])
    const reboot=await start('one')
    assert.equal((await begin(reboot,old,unsent.token)).kind,'STALE')
    assert.equal((await finish(reboot,sent,began.token)).kind,'RECONCILE')
    await sleep(2100)
    assert.equal((await take(reboot,sent)).token.id,'next')
    assert.equal((await state(sent)).turns.filter(t=>t.id==='unknown'&&t.state==='RECONCILE').length,1)
    passed()
    stage='quota stops independent workers'
    const quota=await seed('quota','judge',[task('q'),task('r')],2)
    const q=await take(b,quota),r=await take(reboot,quota)
    assert.equal((await begin(b,quota,q.token)).kind,'BEGIN')
    assert.equal((await finish(b,quota,q.token,'QUOTA')).kind,'DONE')
    assert.equal((await begin(reboot,quota,r.token)).kind,'STOP')
    assert.equal((await take(reboot,quota)).kind,'STOP')
    passed()
    if (['--approvals','--outbox'].includes(process.argv[4])) {
      stage='approval proof'
      const measured=await require('./approval-probe.cjs')(sql,b,reboot)
      fs.writeFileSync(path.join(out,'approval.json'),JSON.stringify({head,dirty,node:process.version,providerCost:0,
        workers:2,...measured},null,2))
    }
    if (process.argv[4]==='--outbox') {
      stage='notice proof'
      const notices=await require('./notice-probe.cjs').probe(sql,b,reboot)
      fs.writeFileSync(path.join(out,'notices.json'),JSON.stringify({head,dirty,node:process.version,providerCost:0,
        workers:2,...notices},null,2))
    }
    fs.writeFileSync(path.join(out,'lane.json'),JSON.stringify({head,dirty,node:process.version,providerCost:0,
      scope:'synthetic projected facts, PostgreSQL capacity arbitration only, no external dispatch',
      workers:2,restarts:1,uniqueAdmissions:completed.size,peak,complete},null,2))
    console.log('Shared capacity groups passed',complete.length,out)
  }finally{
    for(const child of jobs)child.kill()
    if(c)await c.end().catch(()=>{})
    docker('rm','-f',box)
  }
}

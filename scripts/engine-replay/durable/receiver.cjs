'use strict'
const fs = require('node:fs')
const { strict: assert } = require('node:assert')
const { sleep, until } = require('./local.cjs')
// Persistent ingress oracle in the parent process. No scheduler reads this log.
function receiver(file, get) {
  function list(id) {
    if (!fs.existsSync(file)) return []
    return fs.readFileSync(file,'utf8').trim().split('\n').map(v=>JSON.parse(v)).filter(r=>r.id===id)
  }
  async function handle(event) {
    const {id,op,key,price} = event
    const s = await get().state(id)
    const prev=list(id).filter(r=>r.op===op && r.key===key)
    const line = { ...event, at:Date.now(), verified:s.verified, revoked:s.revoked, logical:prev.length===0 }
    fs.appendFileSync(file,JSON.stringify(line)+'\n',{flush:true})
    assert.ok(s.verified && !s.revoked)
    if (op==='mail') {
      assert.ok(s.manifest && s.approved.length===27)
      if (prev.length===0 && s.kind==='T12') return {die:true}
      if (prev.length) assert.equal(prev[0].payload,event.payload)
      return { key, events:['receiving-server','accepted','receiving-server','accepted'] }
    }
    if (op==='poll') return prev.length ? {ref:'prepaid-review'} : {transient:true}
    assert.equal(op,'pay')
    assert.equal(prev.length,0)
    assert.equal(s.holds[key].phase,'issued')
    assert.equal(s.holds[key].max,price)
    if (s.kind==='T07') return {die:true}
    if (s.kind==='T09') await until(async()=> (await get().state(id)).reclaims>0,12000)
    if (s.kind==='T10') await until(async()=> (await get().state(id)).revoked,12000)
    if (s.kind==='T05' && key==='first') {
      const { receipts, send }=require('../local-receipts.cjs')
      const nonce=require('node:crypto').randomBytes(24).toString('hex')
      const server=await receipts(file+'.http',nonce)
      process.env.FINDME_RUN_NONCE=nonce
      process.env.FINDME_INGRESS_PORT=String(server.address().port)
      let statusSeen=false
      try {
        await assert.rejects(send('truncated','first',()=>{ statusSeen=true }),/incomplete/)
      } finally {
        delete process.env.FINDME_RUN_NONCE
        delete process.env.FINDME_INGRESS_PORT
        server.close()
      }
      assert.ok(statusSeen)
      return {loss:true}
    }
    if (s.seed===89 && prev.length===0) await sleep(3)
    return {ref:'ref-'+key, amount:price}
  }
  return {handle,list}
}
module.exports={receiver}

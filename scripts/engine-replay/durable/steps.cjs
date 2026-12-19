'use strict'
// The same economic and publication actions execute inside both schedulers.
// This is a synthetic adapter exercising persistence, not the live compositor.
const { strict: assert } = require('node:assert')
const { randomUUID } = require('node:crypto')
const { sleep } = require('./local.cjs')
const { identityModel } = require('./synthetic.cjs')
function approve(s, slot, token) {
  assert.equal(s.owner, token)
  assert.ok(s.verified && !s.revoked && s.catalog.includes(slot))
  if (s.approved.includes(slot)) return
  assert.ok(s.assets[slot])
  s.approved.push(slot)
  s.writes.push({ slot, owner: token, epoch:s.epoch })
}
function service(s, reason) {
  assert.ok(!s.manifest)
  s.service = { action: 'resolve', reason, deadline: s.deadline, owner: 'service' }
  s.terminal = 'NO_PATH'
}
async function advanceCase(db, job, worker, provider) {
  const { id } = job
  const token = worker + '-' + randomUUID()
  const claim = await db.update(id,s => {
    if (s.terminal || job.epoch !== s.epoch || job.version !== s.version) return 'closed'
    if (s.revoked) return 'closed'
    if (s.owner !== 'queue' && s.lease > Date.now()) return 'later'
    if (s.owner !== 'queue') s.reclaims++
    s.owner = token
    s.lease = Date.now() + (s.kind === 'T09' ? 550 : 1200)
    s.turns.push({ at:Date.now(), worker })
    if (s.kind === 'sibling' || s.kind === 'load' || s.kind === 'roll') {
      if (s.pause && !s.waited) {
        s.waited = true
        s.owner = 'queue'
        return 'later'
      }
      s.terminal = 'SERVED'
      return 'closed'
    }
    if (s.outage) {
      // Compressed clock is a separate control, independent of the physical restart.
      const clock=s.outage
      if (clock.t < clock.dbAt) {
        clock.blocked++
        clock.t=Math.min(clock.dbAt,clock.t+300)
        s.owner='queue'
        return 'later'
      }
      if (clock.t < clock.retryAfter) {
        clock.probes++
        clock.t=clock.retryAfter
        s.owner='queue'
        return 'later'
      }
      clock.firstEligible=clock.t
      clock.firstWall=Date.now()
    }
    if (!s.verified) { s.blocked++; s.owner = 'queue';return 'later' }
    return 'ok'
  })
  if (claim === 'closed') return 0
  if (claim === 'later') return Date.now()+((await db.state(id)).waitMs || 140)
  for (let tick = 0; tick < 200; tick++) {
    const action = await db.update(id,s => {
      if (s.owner !== token || s.terminal || s.revoked || !s.verified) return { op:'done' }
      if (s.lease < Date.now()) { s.owner='queue';return {op:'wait'} }
      s.lease = Date.now() + (s.kind === 'T09' ? 550 : 1200)
      const a = s.plan[s.cursor]
      if (!a) {
        assert.equal(s.catalog.length,27)
        assert.equal(new Set(s.approved).size,27)
        assert.ok(s.catalog.every(slot => s.approved.includes(slot) && s.assets[slot]))
        assert.equal(new Set(s.catalog.map(x=>x.split('/')[0])).size,9)
        s.manifest ||= 'verified-' + id
        assert.ok(!s.mail || Date.now() < s.mail.created + 86400000)
        s.mail ||= { key:'deliver-' + id, payload: s.manifest + '-recipient-v1', created: Date.now() }
        return { op:'mail', ...s.mail }
      }
      if (a.op === 'service') { service(s,a.reason); return { op:'done' } }
      if (a.op === 'approve') {
        if (s.kind === 'T05' && !s.rolledBack && a.slot === 'GIZA/3') return {op:'rollback', slot:a.slot}
        approve(s,a.slot,token)
        s.cursor++
        if (s.kind === 'T08' && !s.lostAck) { s.lostAck=true; return {op:'ackLost'} }
        return { op:'next' }
      }
      if (a.op === 'saved') {
        assert.ok(a.proof)
        s.assets[a.slot] = a.proof
        s.cursor++
        return { op:'next' }
      }
      if (a.op === 'rank') {
        const valid = s.candidates.slice().sort().join(',')
        assert.ok(valid && s.badRank !== valid && s.goodRank === valid && s.scaleReview === s.candidates[1])
        s.assets[a.slot] = s.scaleReview
        s.rankingReused = true
        s.cursor++
        return {op:'next'}
      }
      if (a.op === 'poll') return {op:'poll', key:a.key}
      assert.equal(a.op,'pay')
      assert.ok(!s.approved.includes(a.slot))
      let r = s.holds[a.key]
      if (!r) {
        assert.equal(s.permitted[a.key],a.price)
        const tail = s.plan.slice(s.cursor+1).reduce((sum,x) => sum + (x.price||0),0)
        assert.ok(s.settled+s.reserved+a.price+tail<=s.cap)
        r = s.holds[a.key] = {phase:'reserved',max:a.price}
        s.reserved += a.price
        if (s.kind === 'T06' && !s.crashed) { s.crashed=true; return {op:'kill'} }
      }
      if (r.phase === 'retained') {
        assert.equal(r.cost,r.max)
        s.reserved -= r.max
        s.settled += r.cost
        r.phase = 'settled'
        if (!s.revoked) s.assets[a.slot] = r.ref
        if (s.kind === 'T05') s.candidates.push(r.ref)
        s.cursor++
        return {op:'next'}
      }
      if (r.phase === 'issued') {
        if (Date.now()>=r.expiry) {
          r.phase='unknown'
          if (!s.replacement) { service(s,'UNRESOLVED_NO_REPLACEMENT'); return {op:'done'} }
          throw Error('explicit-new-recipe-required')
        }
        s.owner='queue'
        return {op:'wait'}
      }
      assert.equal(r.phase,'reserved')
      r.phase='issued'
      r.expiry=Date.now()+(s.kind==='T07'?1500:18000)
      return {op:'pay', key:a.key, slot:a.slot, price:a.price, model:a.model}
    })
    if (action.op === 'done') return 0
    if (action.op === 'next') continue
    if (action.op === 'wait') return Date.now()+100
    if (action.op === 'kill') process.exit(77)
    if (action.op === 'ackLost') {
      // An acknowledgement vanished after the business update committed.
      // Discard the return value, reread the committed cursor on the next turn.
      await db.update(id,s => { if (s.owner===token) s.owner='queue' })
      return Date.now()+50
    }
    if (action.op === 'rollback') {
      await assert.rejects(db.update(id,s => { approve(s,action.slot,token);throw Error('rollback') }),/rollback/)
      await db.update(id,s=> { assert.ok(!s.approved.includes(action.slot));s.rolledBack=true;s.rollbackAt=Date.now() })
      continue
    }
    assert.ok(['pay','poll','mail'].includes(action.op))
    if (action.op==='pay' && action.key === 'identity') assert.equal(action.model,identityModel)
    const answer = await provider({ id, ...action })
    if (action.op === 'poll') {
      await db.update(id,s => {
        assert.equal(s.owner,token)
        if (answer.transient) { s.getFailed=true;return }
        assert.ok(s.getFailed && answer.ref)
        s.assets['MARRAKECH/3'] = answer.ref
        s.reserved -= 20000
        s.settled += 20000
        s.cursor++
      })
      continue
    }
    if (action.op === 'mail') {
      await db.update(id,s => {
        assert.equal(s.mail.key,answer.key)
        if (s.owner===token && !s.revoked) {
          s.events = [...new Set(answer.events)]
          s.terminal = s.events.includes('receiving-server') ? 'DELIVERED_TO_STUB' : null
        }
      })
      return 0
    }
    const state = await db.update(id,s => {
      const hold = s.holds[action.key]
      assert.equal(hold.phase,'issued')
      if (s.revoked) {
        assert.equal(answer.amount,hold.max)
        hold.phase = 'settled'
        s.settled += answer.amount
        s.reserved -= hold.max
        s.terminal = 'REVOKED_AND_ERASED'
        return 'deleted'
      }
      if (answer.loss) {
        assert.ok(s.replacement && !answer.ref)
        hold.phase = 'unknown'
        s.missingEvidence=true
        s.cursor++
        return 'lost'
      }
      assert.ok(answer.ref)
      Object.assign(hold,{phase:'retained',cost:answer.amount,ref:answer.ref})
      if (s.owner !== token || s.lease <= Date.now()) {
        s.staleRefused++
        return 'stale'
      }
      if (s.kind==='T08' && !s.crashed) { s.crashed=true;s.retainedAt=Date.now();return 'kill' }
      return 'ok'
    })
    if (state==='kill') process.exit(77)
    if (state==='stale') return Date.now()+60
    if (state==='deleted') return 0
    await sleep(0)
  }
  throw Error('advance-limit')
}
module.exports = { advanceCase }

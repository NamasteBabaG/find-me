'use strict'
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')

// Keep a charge book completely separate from Prisma and the product budget.
// Every POST is recorded before answering, even if the product rolls back.
// Polls replay a stored answer and cannot create a charge.
function provider(slot, version, judge) {
  const { syntheticImage26Wire } = require('../../src/services/generation/__tests__/image26-complete-wire')
  const wire = syntheticImage26Wire(version, judge?.refusals, judge?.refusalRounds, judge?.gameViewSeam, judge?.finalArt)
  const receipts = new Map(), submissions = new Map(), charges = []
  let receiptOrdinal = 0
  let originalFailedQuestion, recoveredQuestion
  async function send(url, init) {
    const target = new URL(String(url))
    assert.equal(target.origin, 'https://api.openai.com')
    const path = target.pathname
    if (init?.method === 'GET') {
      const id = path.split('/').at(-1)
      const original = submissions.get(id)
      assert(original && path === '/v1/responses/' + id)
      if (original.fail) return Response.json({ id,model:'gpt-6.1-sol',service_tier:original.tier,status:'failed',
        output:[],usage:null,error:{code:'server_error',message:'Synthetic server error after accepting the question'} })
      const answer = await wire.send('https://api.openai.com/v1/responses/' + original.wireId, init)
      const result = { ...await answer.json(), id }
      judge?.observe?.(result)
      return Response.json(result)
    }
    assert.equal(init?.method, 'POST')
    const form = init.body instanceof FormData ? init.body : null
    const role = form ? form.get('quality') === 'medium' ? 'portrait' : 'paint'
      : path === '/v1/responses' ? 'review' : 'likeness'
    const receipt = (role === 'review' ? 'resp_' : 'req_') + 'local' + slot + '_' + ++receiptOrdinal
    const h = createHash('sha256').update(role)
    if (form) {
      for (const [key, item] of form.entries()) {
        h.update(key)
        h.update(typeof item === 'string' ? item : Buffer.from(await item.arrayBuffer()))
      }
    } else h.update(init.body)
    if (role === 'portrait' && judge?.portraitAttempt)
      h.update('verified-rejection-attempt-' + judge.portraitAttempt(wire.stats().portraits))
    const key = h.digest('hex')
    const charge = { role, key, receipt }
    charges.push(charge)
    assert(!receipts.has(key), 'repeat provider POST for the same inputs')
    receipts.set(key, receipt)
    const body = role === 'likeness' && judge?.portrait
      ? judge.portrait(path, JSON.parse(init.body), wire.stats().portraits)
      : await (await wire.send(url, init)).json()
    if (role === 'likeness' && judge?.softPortrait)
      body.choices[0].message.content = judge.softPortrait(JSON.parse(init.body))
    if (role === 'review') {
      const question=JSON.parse(init.body)
      judge?.question?.(receipt, question)
      let fail=false
      if (judge?.serverFailureHide) {
        const { boundHide } = require('../../src/services/generation/__tests__/local-patch-dual-fixtures')
        const { STRUCTURED_SERVER_DIRECTION } = require('../../src/services/generation/structured-server-marker')
        const [input] = question.input
        const [prompt, ...images] = input.content
        if (boundHide(prompt.text).hideId === judge.serverFailureHide) {
          assert(prompt.text.includes('PLAYER ART FAULT SEVERITY.'))
          if (!originalFailedQuestion) {
            assert.equal(question.service_tier,judge.serverFailureTier)
            originalFailedQuestion = {key,receipt,tier:question.service_tier}
            fail=true
          } else {
            assert(!recoveredQuestion && question.service_tier==='default' && prompt.text.endsWith(STRUCTURED_SERVER_DIRECTION))
            const rebuilt={...question,service_tier:originalFailedQuestion.tier,input:[{...input,content:[
              {...prompt,text:prompt.text.slice(0,-STRUCTURED_SERVER_DIRECTION.length)},...images]}]}
            assert.equal(createHash('sha256').update(role).update(JSON.stringify(rebuilt)).digest('hex'),originalFailedQuestion.key,
              'Default recovery must reproduce the original question and unchanged pixels')
            recoveredQuestion=receipt
          }
        }
      }
      submissions.set(receipt, {wireId:body.id,fail,tier:question.service_tier})
      return Response.json({ ...body, id: receipt })
    }
    if (form) {
      // Fictional usage only. Keep ten games under the normal aggregate daily
      // guard, including simultaneous holds, without overriding any budget.
      body.usage.output_tokens = 500
      body.usage.total_tokens = 610
    }
    return Response.json(body, { headers: { 'x-request-id': receipt } })
  }
  function check(snapshot) {
    assert.deepEqual(wire.stats(), { images: 28, portraits: 1, portraitChecks: 1, reviews: 27, errors: [] })
    assert.equal(charges.length, 56)
    assert.equal(receipts.size, 56)
    checkReceipts(snapshot)
  }
  function checkReceipts(snapshot) {
    assert.equal(receipts.size, charges.length)
    assert.equal(snapshot.requests.length, charges.length)
    const roles = new Map(charges.map(r => [r.receipt, r.role]))
    const scopes = { portrait: 'identity', paint: 'image', likeness: 'judge', review: 'judge' }
    let held=0, reserved=0
    for (const request of snapshot.requests) {
      if (request.state==='unknown' && originalFailedQuestion) {
        assert.equal(request.scope,'judge')
        assert.equal(request.unknownReasons.length,1)
        assert.equal(request.unknownReasons[0], request.requestKey + ': background response ' +
          originalFailedQuestion.receipt + ' ended failed (server_error) without a charge that can be stated')
        held++
        reserved+=request.reserveMicroUsd
        continue
      }
      assert.equal(request.state, 'settled')
      assert(request.evidence.amountMicroUsd > 0)
      const receipt = request.evidence.providerRequestId
      assert.equal(request.scope, scopes[roles.get(receipt)])
      if (request.scope === 'identity' && judge?.portrait) {
        const ordinal = charges.filter(ch => ch.role === 'portrait').findIndex(ch => ch.receipt === receipt) + 1
        assert.equal(request.requestKey, 'wizard:identity:' + ordinal)
      }
      assert(roles.delete(receipt))
    }
    if (judge?.serverFailureHide) {
      assert(originalFailedQuestion&&recoveredQuestion)
      assert.equal(held,1)
      assert.equal(roles.delete(originalFailedQuestion.receipt),true)
    }
    assert.equal(roles.size, 0)
    return reserved
  }
  return { send, charges, check, checkReceipts, stats: wire.stats }
}
module.exports = { provider }

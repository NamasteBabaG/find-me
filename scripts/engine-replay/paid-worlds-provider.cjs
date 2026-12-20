'use strict'
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')

// Keep a charge book completely separate from Prisma and the product budget.
// Every POST is recorded before answering, even if the product rolls back.
// Polls replay a stored answer and cannot create a charge.
function provider(slot, version) {
  const { syntheticImage26Wire } = require('../../src/services/generation/__tests__/image26-complete-wire')
  const wire = syntheticImage26Wire(version)
  const receipts = new Map(), submissions = new Map(), charges = []
  async function send(url, init) {
    const target = new URL(String(url))
    assert.equal(target.origin, 'https://api.openai.com')
    const path = target.pathname
    if (init?.method === 'GET') {
      const id = path.split('/').at(-1)
      const original = submissions.get(id)
      assert(original && path === '/v1/responses/' + id)
      const answer = await wire.send('https://api.openai.com/v1/responses/' + original, init)
      return Response.json({ ...await answer.json(), id })
    }
    assert.equal(init?.method, 'POST')
    const form = init.body instanceof FormData ? init.body : null
    const role = form ? form.get('quality') === 'medium' ? 'portrait' : 'paint'
      : path === '/v1/responses' ? 'review' : 'likeness'
    const receipt = (role === 'review' ? 'resp_' : 'req_') + 'local' + slot + '_' + (charges.length + 1)
    const h = createHash('sha256').update(role)
    if (form) {
      for (const [key, item] of form.entries()) {
        h.update(key)
        h.update(typeof item === 'string' ? item : Buffer.from(await item.arrayBuffer()))
      }
    } else h.update(init.body)
    const key = h.digest('hex')
    const charge = { role, key, receipt }
    charges.push(charge)
    assert(!receipts.has(key), 'repeat provider POST for the same inputs')
    receipts.set(key, receipt)
    const answer = await wire.send(url, init)
    const body = await answer.json()
    if (role === 'review') {
      submissions.set(receipt, body.id)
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
    assert.equal(snapshot.requests.length, 56)
    const roles = new Map(charges.map(r => [r.receipt, r.role]))
    const scopes = { portrait: 'identity', paint: 'image', likeness: 'judge', review: 'judge' }
    for (const request of snapshot.requests) {
      assert.equal(request.state, 'settled')
      assert(request.evidence.amountMicroUsd > 0)
      const receipt = request.evidence.providerRequestId
      assert.equal(request.scope, scopes[roles.get(receipt)])
      assert(roles.delete(receipt))
    }
    assert.equal(roles.size, 0)
  }
  return { send, charges, check, stats: wire.stats }
}
module.exports = { provider }

'use strict'
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')

// The real transport submits its real schema and image references. Only the
// answer is invented. A wrong prompt, an extra comparison against candidate 1
// or changing the face crop between attempts cannot pass as a policy test.
function identityJudge(passAt) {
  const questions = []
  const candidates = new Set()
  let face, atlas, candidate
  const portrait = (path, body, attempt) => {
    assert.equal(path, '/v1/chat/completions')
    assert.equal(body.model, 'gpt-6.1-sol')
    assert.equal(body.reasoning_effort, 'high')
    assert.equal(body.max_completion_tokens, 6500)
    assert.equal(body.store, false)
    const [{ text }, ...pictures] = body.messages[0].content
    const images = pictures.map(p => {
      assert.equal(p.image_url.detail, 'high')
      assert(p.image_url.url.startsWith('data:image/png;base64,'))
      return createHash('sha256').update(p.image_url.url).digest('hex')
    })
    const likeness = text.startsWith('IDENTITY26_DIRECT_LIKENESS_V2_SYNTHETIC.')
    const style = text.startsWith('IDENTITY26_DIRECT_STYLE_V2.')
    assert(attempt > 0 && attempt <= 6 && !(likeness && style))
    const compare = attempt === 2 || attempt === 3
    assert.equal(likeness || style, attempt >= 4)
    assert.equal(images.length, compare ? 4 : style ? 2 : 3)
    if (attempt === 1) [face, , atlas] = images
    if (style) {
      assert.deepEqual(images, [candidate, atlas])
      assert(text.includes('facialVolume') && !text.includes('sourceFaceVisible'))
    } else {
      if (likeness) assert(text.includes('sourceFaceVisible') && !text.includes('facialVolume'))
      assert(images[0] === face && images[2] === atlas)
      candidate = images[1]
      candidates.add(candidate)
      assert.equal(candidates.size, attempt)
      if (compare) assert(images[3] === candidates.values().next().value)
    }
    const kind = style ? 'style' : likeness ? 'likeness' : compare ? 'compare' : 'first'
    const fail = attempt !== passAt && !style
    questions.push({ attempt, kind, fail })
    const checks = {
      ...(!style ? { identity: fail ? 'fail' : 'pass', age: 'pass', sourceFaceVisible: 'pass',
        viewConsistency: 'pass' } : {}),
      ...(!likeness ? { paintedStyle: 'pass', sheetLayout: 'pass', facialVolume: 'pass' } : {})
    }
    const content = JSON.stringify({ checks, ...(compare ? { preferredCandidate: 'second' } : {}),
      reason: fail ? 'The synthetic candidate has wider eye spacing and a different jaw.' : 'Synthetic checks passed.' })
    return { model: body.model, usage: { prompt_tokens: 2000, completion_tokens: 400 },
      choices: [{ finish_reason: 'stop', message: { content } }] }
  }
  function check() {
    const n = passAt ?? 6
    assert.equal(candidates.size, n)
    assert.deepEqual(questions.map(q => q.kind), ['first','compare','compare',
      ...Array.from({ length: n - 3 }, () => ['likeness','style']).flat()])
    assert.deepEqual(questions.filter(q => q.fail).map(q => q.attempt), passAt ? [1,2,3,4] : [1,2,3,4,5,6])
    return { portraits: n, assessments: questions.length, rejected: questions.filter(q => q.fail).length, passAt: passAt ?? null }
  }
  // Sanitized repair prompts may intentionally be identical. Mint a distinct
  // attempt only once a paid verdict rejected the previous portrait. A retry
  // without a new answer is the same operation and must be refused by the book.
  function portraitAttempt(previous) {
    assert(previous < (passAt ?? 6))
    assert.equal(questions.filter(q => q.fail).length, previous)
    if (previous >= 4) assert.equal(questions.at(-1).kind, 'style')
    return previous + 1
  }
  return { portrait, portraitAttempt, check, questions }
}

// Eight is the closest whole number to 30% of 27. Choose the sample before
// the first paint, never by inspecting a candidate. syntheticImage26Wire
// issues schema-valid seam refusals for the first TWO readings of each.
async function hideJudge(db, target, single = false) {
  const { localPatchBoardForVersion } = require('../../src/domain/scene/local-patch-catalog')
  const { boundHide } = require('../../src/services/generation/__tests__/local-patch-dual-fixtures')
  const scenes = await db.gameScene.findMany({ where: { gameId: target.id }, orderBy: { orderIndex: 'asc' } })
  const ids = scenes.flatMap(scene => localPatchBoardForVersion(scene.sceneSlug, scene.sceneVersion).hides.map(h => h.id))
  assert.equal(new Set(ids).size, 27)
  const refusals = single ? ids.slice(0, 1) : ids.slice(-8)
  const submitted = new Map(), answered = new Set(), initial = new Map(), repeated = new Set()
  function question(receipt, body) {
    const { hideId, attempts } = boundHide(body.input[0].content[0].text)
    assert(ids.includes(hideId) && attempts > 0)
    submitted.set(receipt, { hideId, attempts })
  }
  function observe(response) {
    if (answered.has(response.id)) return
    const { hideId, attempts } = submitted.get(response.id)
    const review = JSON.parse(response.output[0].content[0].text)
    const verdict = (review.assessment.assessment ?? review.assessment).quality.hides[0]
    assert.equal(verdict.hideId, hideId)
    if (!initial.has(hideId)) {
      assert.equal(attempts, 1)
      const refused = verdict.verdict.verdict === 'fail'
      assert.equal(refused, refusals.includes(hideId))
      initial.set(hideId, refused)
    } else {
      assert(initial.get(hideId) && !repeated.has(hideId))
      assert.equal(attempts, 2)
      assert.equal(verdict.verdict.verdict, 'fail')
      repeated.add(hideId)
    }
    answered.add(response.id)
  }
  function check() {
    assert.equal(initial.size, 27)
    const declined = [...initial].filter(([, failed]) => failed).length
    assert.equal(declined, 8)
    assert.equal(answered.size, initial.size + repeated.size)
    return { firstHides: initial.size, declined, repeatedDeclines: repeated.size, assessments: answered.size }
  }
  return { refusals, question, observe, initial, repeated, check }
}

module.exports = { identityJudge, hideJudge }

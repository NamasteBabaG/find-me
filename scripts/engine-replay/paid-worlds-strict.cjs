'use strict'
const assert = require('node:assert/strict')
const { setTimeout: sleep } = require('node:timers/promises')
const { identityJudge, hideJudge } = require('./paid-worlds-judge.cjs')
const { provider } = require('./paid-worlds-provider.cjs')
const { QA_STALL_AFTER_MS, qaPaidAt } = require('../../src/domain/generation/qa-generation-watch')
const { boardWizardBudgetOf, boardWizardWorldId } = require('../../src/services/generation/board-conditioned-wizard')
const { PrismaWorldBudgetStore } = require('../../src/infra/db/prisma-world-budget-store')
const { qaTrialProgress, qaTrialStopped, qaTrialPurchasesOpen } = require('../../src/services/generation/qa-trial-stop')
const { watchQaTrial, QA_WATCH_SERVICE_ACTION } = require('../../src/services/generation/qa-generation-watch')

const scope = { mode: 'authorized-qa', commit: 'a'.repeat(40) }
const current = async () => true
const log = fields => console.log(JSON.stringify({ strict: true, ...fields }))

async function read(db, id) {
  const game = await db.game.findUniqueOrThrow({ where: { id }, include: { jobs: true, childProfile: true, orders: true } })
  const paidAt = qaPaidAt(game.paidAt, game.orders[0].paidAt, Date.now())
  assert(paidAt)
  const progress = await qaTrialProgress(db, id, game.ownerId, paidAt, true)
  return { game, paidAt, ...progress }
}

// Record all independent watch sends. An extra send with an identical key is
// still an extra attempt and fails the test. No recipient or content in logs.
function mailbox(c, target) {
  const mail = [], ready = c.email.send
  c.alertEmails = ['ops@example.invalid']
  c.email.send = async (item, opts) => {
    if (item.tag === 'game-ready') return ready(item, opts)
    assert(item.idempotencyKey && !mail.some(m => m.key === item.idempotencyKey))
    if (item.tag === 'admin-alert') assert(item.to === c.alertEmails[0] && item.subject.includes(target.id))
    else assert(item.tag === 'game-delayed' && item.to === target.email)
    mail.push({ tag: item.tag, key: item.idempotencyKey, at: Date.now() })
    return { id: 'offline_notice_' + mail.length }
  }
  return mail
}

async function runTarget(c, target, jobs, judge, mode) {
  const hides = mode === '--strict-hides', always = mode === '--strict-identities'
  const denied = new Set(), repeatFailures = new Set()
  let priorProgress, priorApproved, denialsWithoutProgress = 0
  for (let turn = 0; turn < (hides ? 70 : 12); turn++) {
    await jobs.run(target.id, false)
    if (hides) await jobs.collect()
    const { game, paidAt, approved, progress, identityApproved } = await read(c.db, target.id)
    const job = game.jobs[0], stats = target.wire.stats()
    const variants = hides ? await c.db.targetVariantAsset.findMany({
      where: { targetInstance: { gameScene: { gameId: target.id } }, variant: 'A' },
      select: { assetId: true, attempts: true, rejectedAssetIdsJson: true, judgeJson: true, status: true }
    }) : []
    // An old sprite can also be retired by a free crown correction. Count
    // only a negative board verdict against the purchased, still-bound asset.
    const before = denied.size + repeatFailures.size
    for (const row of variants) {
      const decision = JSON.parse(row.judgeJson ?? '{}')
      if (row.status !== 'FAILED' || decision.verdict?.verdict !== 'fail') continue
      assert(decision.boardReview && !decision.wireFault && decision.qualityDisposition?.state &&
        decision.qualityDisposition.state !== 'acceptable')
      assert(row.assetId && JSON.parse(row.rejectedAssetIdsJson).includes(row.assetId))
      assert(judge.initial.get(decision.hide))
      if (row.attempts === 1) denied.add(decision.hide)
      else if (row.attempts === 2 && judge.repeated.has(decision.hide)) repeatFailures.add(decision.hide)
    }
    const failures = denied.size + repeatFailures.size - before
    if (failures && priorApproved === approved) {
      assert.equal(progress, priorProgress)
      denialsWithoutProgress += failures
    }
    priorProgress = progress
    priorApproved = approved
    log({ turn, stage: game.status, job: job.status, portraits: stats.portraits, reviews: stats.reviews,
      questions: judge.questions?.length, first: judge.initial?.size, rejected: denied.size, repeated: repeatFailures.size, approved,
      worker: job.currentStep, duplicates: target.wire.charges.length - new Set(target.wire.charges.map(ch => ch.key)).size,
      paidCount: target.wire.charges.length, last: job.lastError?.match(/^(?:board-wizard: |local-patch: )?[A-Z_-]+/i)?.[0]?.slice(0, 38),
      retries: variants.filter(v => v.attempts > 1).length, wireErrors: stats.errors.length })
    assert.equal(stats.errors.length, 0)
    if (hides && judge.initial.size === 27 && denied.size === 8 && repeatFailures.size) {
      // All eight initial refusals and at least one unsuccessful paid repair
      // are real decisions. A further gap without progress is simulated.
      assert.deepEqual(denied, new Set(judge.refusals))
      assert.deepEqual(repeatFailures, judge.repeated)
      assert(identityApproved && approved === 19 && progress > paidAt && denialsWithoutProgress > 0)
      return { ...judge.check(), persistedRejections: denied.size, approvedAtPause: approved, denialsWithoutProgress }
    }
    if (!hides && (game.status === 'TARGETS_GENERATING' || game.status === 'MANUAL_REVIEW')) {
      const proof = judge.check()
      assert.equal(game.status, always ? 'MANUAL_REVIEW' : 'TARGETS_GENERATING')
      assert.equal(stats.images, always ? 6 : 5)
      assert.equal(stats.reviews, 0)
      assert.equal(identityApproved, !always)
      if (always) {
        assert.equal(job.status, 'DONE')
        assert.equal(job.lastError, 'board-wizard: identity-attempt-limit')
        assert.equal(progress, paidAt)
      } else {
        assert(game.childProfile.identityAssetId && progress > paidAt && progress - paidAt < QA_STALL_AFTER_MS)
        const decision = await c.db.auditLog.findMany({ where: { action: 'board-wizard:identity-style-reviewed',
          entityType: 'Asset', entityId: game.childProfile.identityAssetId }, select: { metaJson: true } })
        assert(decision.some(row => JSON.parse(row.metaJson).approved === true))
      }
      return proof
    }
    assert(job.status !== 'FAILED' && !['READY','DELIVERED','MANUAL_REVIEW','GENERATION_FAILED'].includes(game.status))
    await sleep(Math.max(60, (job.nextEligibleAt?.getTime() ?? Date.now()) - Date.now() + 5))
  }
  throw Error('Strict scenario failed to reach the requested decisions')
}

// Only the maintenance clock advances. No live worker, purchase or settlement
// is in progress during this interval. Do not alter payment or evidence dates.
async function at(instant, work) {
  const original = Date.now
  try {
    Date.now = () => instant
    return await work()
  } finally { Date.now = original }
}

async function begin({ c, context, accounts, mode, qaWorkerJobs }) {
  assert.equal(accounts.length, 3)
  const always = mode === '--strict-identities'
  // The Detectives kingdom paces a single new paint and gives untried
  // appearances priority. Its two peers cover both Explorers worlds.
  const target = accounts[1]
  const others = accounts.filter(a => a !== target)
  assert(accounts.every(a => a.trial === target.trial && !a.wire.charges.length))
  const { db } = c
  const mail = mailbox(c, target)
  const judge = mode === '--strict-hides' ? await hideJudge(db, target) : identityJudge(always ? null : 5)
  target.wire = provider(target.slot, target.version, judge)
  const worker = () => qaWorkerJobs(c, scope, current)
  const inTarget = fn => context.run(target, fn)
  const watch = () => inTarget(() => watchQaTrial(c, { deadlineAt: Date.now() + 45_000 }))
  const proof = await inTarget(() => runTarget(c, target, worker(), judge, mode))
  const { progress, paidAt } = await read(db, target.id)
  const before = target.wire.charges.length
  const world = boardWizardWorldId(target.id)
  const receipts = async () => {
    const audit = await inTarget(() => boardWizardBudgetOf(c).audit(world))
    assert.equal(audit.overCapMicroUsd, 0)
    assert.equal(audit.reservedMicroUsd, 0)
    assert(audit.remainingMicroUsd > 0)
    target.wire.checkReceipts((await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(world)).snapshot)
  }
  await receipts()
  if (always) {
    assert(await qaTrialStopped(db, target.trial, target.id))
    assert.deepEqual(await watch(), { sent: 2, failed: 0 })
  } else {
    // Demonstrate a timely fifth approval (or admitted hide recovery) before
    // separately withholding further turns from this game alone.
    assert.deepEqual(await watch(), { sent: 0, failed: 0 })
    assert(!await qaTrialStopped(db, target.trial, target.id))
    assert.equal(mail.length, 0)
  }
  await sleep(750)
  // The peers are actual sealed and paid orders. Give them a later milestone
  // so that a maintenance scan can distinguish their clocks from the stalled one.
  await Promise.all(others.map(a => context.run(a, async () => {
    await worker().run(a.id, false)
    const state = await read(db, a.id)
    assert.equal(state.game.status, 'TARGETS_GENERATING')
    assert(state.progress > progress + 250)
  })))
  if (!always) {
    const threshold = progress + QA_STALL_AFTER_MS
    assert(Date.now() < threshold)
    assert.deepEqual(await at(threshold - 1, watch), { sent: 0, failed: 0 })
    assert.deepEqual(await at(threshold + 250, watch), { sent: 2, failed: 0 })
    assert.deepEqual(await at(threshold + 250, watch), { sent: 0, failed: 0 })
  } else assert.deepEqual(await watch(), { sent: 0, failed: 0 })

  assert.deepEqual(mail.map(item => item.tag).sort(), ['admin-alert', 'game-delayed'])
  const noticeMs = Math.max(...mail.map(m => m.at)) - (always ? paidAt : progress)
  assert(noticeMs >= 0 && noticeMs <= 20 * 60_000)
  const services = await db.auditLog.findMany({ where: { action: QA_WATCH_SERVICE_ACTION }, select: { entityId: true, metaJson: true } })
  assert.equal(services.length, 1)
  assert.equal(services[0].entityId, target.id)
  const kind = JSON.parse(services[0].metaJson).code
  assert.equal(kind, always ? 'HOLD' : 'STALLED')
  assert.equal(await db.auditLog.count({ where: { entityId: target.id, action: 'generation:qa-watch-sent/v1' } }), 2)

  const assertBlocked = () => inTarget(async () => {
    assert(!await qaTrialStopped(db, target.trial))
    assert(await qaTrialStopped(db, target.trial, target.id))
    assert(!await qaTrialPurchasesOpen(db, target.trial, target.id))
    assert.equal(await worker().run(target.id, false), false)
    assert.equal(await worker().run(target.id, true), false)
    assert.equal(target.wire.charges.length, before)
    await receipts()
  })
  await assertBlocked()
  for (const other of others) assert(await context.run(other, () => qaTrialPurchasesOpen(db, target.trial, other.id)))
  log({ mode, ...proof, held: kind, noticeMs, operator: 1, customer: 1, clockAdvanced: !always })
  return { target, async finish(stops) {
    assert.deepEqual(stops, [{ kind, slot: target.slot }])
    await assertBlocked()
    assert.equal(mail.length, 2)
    assert.equal(target.sent, 0)
    assert.equal(others.filter(a => a.stage === 'DELIVERED').length, 2)
    log({ mode, completed: true, ...proof, held: kind, noticeMs, operator: 1, customer: 1,
      blockedAfterHold: true, heldGameReceipts: before, deliveredPeers: 2, peerApprovals: 54, clockAdvanced: !always })
  } }
}

module.exports = { begin, mailbox }

'use strict'
const assert = require('node:assert/strict')
const { setTimeout: sleep } = require('node:timers/promises')
const { hideJudge } = require('./paid-worlds-judge.cjs')
const { provider } = require('./paid-worlds-provider.cjs')
const { mailbox } = require('./paid-worlds-strict.cjs')
const { watchQaTrial, QA_WATCH_SERVICE_ACTION } = require('../../src/services/generation/qa-generation-watch')
const { reviewedFailure26 } = require('../../src/domain/generation/planner/route-inventory26')
const { QA_PLANNER_NO_PATH, qaPaidAt } = require('../../src/domain/generation/qa-generation-watch')
const { boardWizardWorldId } = require('../../src/services/generation/board-conditioned-wizard')
const { PrismaWorldBudgetStore } = require('../../src/infra/db/prisma-world-budget-store')
const { qaTrialStopped, qaTrialPurchasesOpen, qaTrialProgress } = require('../../src/services/generation/qa-trial-stop')

async function verify(c, target, qaWorkerJobs) {
  assert(target.version === 12 && target.world === 'journey' && target.level === 'explorers')
  const mail = mailbox(c, target)
  const watch = () => watchQaTrial(c, { deadlineAt: Date.now() + 45_000 })
  const judge = await hideJudge(c.db, target, true)
  const [hide] = judge.refusals
  target.wire = provider(target.slot, target.version, judge)
  const jobs = qaWorkerJobs(c, { mode: 'authorized-qa', commit: 'a'.repeat(40) }, async () => true)
  const store = PrismaWorldBudgetStore.forReadOnlyTransaction(c.db)
  for (let turn = 0; turn < 20; turn++) {
    await jobs.run(target.id, false)
    await jobs.collect()
    const game = await c.db.game.findUniqueOrThrow({ where: { id: target.id }, include: { jobs: true, orders: true } })
    const job = game.jobs[0]
    const { snapshot } = await store.read(boardWizardWorldId(target.id))
    const shots = snapshot.requests.filter(x => x.scope === 'image' && x.requestKey.startsWith(hide + ':'))
    const [first, second, third] = [1, 2, 3].map(i => shots.find(x => x.requestKey.endsWith(':render:' + i)))
    const duplicates = target.wire.charges.length - new Set(target.wire.charges.map(x => x.key)).size
    if (job.status === 'FAILED') {
      const answer = (await c.db.targetVariantAsset.findMany({
        where: { targetInstance: { gameScene: { gameId: target.id } }, variant: 'A', status: 'FAILED' }
      })).find(v => JSON.parse(v.judgeJson ?? '{}').hide === hide)
      const last = await c.db.auditLog.findFirst({ where: { action: 'local-patch:rest-diagnostics/v1',
        entityType: 'Game', entityId: target.id }, orderBy: { createdAt: 'desc' } })
      const observed = JSON.parse(last?.metaJson ?? '{}')
      const rest = observed.hides?.find(item => item.hideId === hide)
      const alternative = observed.alternatives?.find(item => item.hideId === hide)
      console.log(JSON.stringify({ strict: true, turn, verifiedFailure: !!answer && reviewedFailure26(answer, hide, 12),
        code: job.lastError?.match(/^(?:FAULT|NO_PATH) [A-Z0-9_]+/)?.[0], rest: rest?.rest,
        routeProof: rest?.routeProof, remaining: observed.hides?.length, alternatives: alternative?.options,
        complete: alternative?.complete, decisionCalls: observed.additionalProviderCallsAtDecision }))
      assert(answer && reviewedFailure26(answer, hide, 12))
      assert.equal(observed.hides.length, 1)
      assert.equal(observed.alternatives.length, 1)
      assert.equal(observed.additionalProviderCallsAtDecision, 0)
      assert(alternative.complete && alternative.maxNewSpendMicroUsd === 0)
      assert.deepEqual(alternative.options.map(option => option.route), ['EXISTING','RECOMPOSE','SPARE','NEW_STRATEGY'])
      assert(alternative.options.every(option => option.status === 'EXCLUDED'))
    }
    console.log(JSON.stringify({ strict: true, turn, firstDenied: judge.initial.get(hide), repeated: judge.repeated.has(hide),
      stage: game.status, job: job.status, worker: job.currentStep, duplicates,
      states: shots.map(x => x.state), firstChange: second && first.operationFingerprint !== second.operationFingerprint,
      repeatMatches: third && third.operationFingerprint === second.operationFingerprint,
      distinctRequest: third && third.requestKey !== second.requestKey,
      errors: target.wire.stats().errors.length, approved: [...judge.initial.values()].filter(x => !x).length }))
    assert.equal(duplicates, 0)
    assert.equal(target.wire.stats().errors.length, 0)
    assert(!third)
    if (job.status === 'FAILED' || game.status === 'MANUAL_REVIEW') {
      assert.equal(job.currentStep, QA_PLANNER_NO_PATH)
      assert(judge.initial.get(hide) && judge.repeated.has(hide))
      assert(first.operationFingerprint !== second.operationFingerprint && first.requestKey !== second.requestKey)
      assert.equal(shots.length, 2)
      // The unstarted third recipe cannot erase or overwrite the two paid
      // decisions, even when it has different internal guide metadata.
      assert(shots.every(x => x.state === 'settled' && !x.conflicts.length))
      const failures = await c.db.targetVariantAsset.findMany({
        where: { targetInstance: { gameScene: { gameId: target.id } }, variant: 'A', status: 'FAILED' },
      })
      assert.equal(failures.length, 1)
      assert.equal(failures[0].attempts, 2)
      assert.equal(judge.initial.size, 27)
      assert.equal(judge.repeated.size, 1)
      const paidAt = qaPaidAt(game.paidAt, game.orders[0].paidAt, Date.now())
      assert(paidAt)
      const progress = await qaTrialProgress(c.db, target.id, game.ownerId, paidAt)
      assert.equal(progress.approved, 26)
      assert(progress.identityApproved && !game.readyAt && !game.deliveredAt)
      target.wire.checkReceipts(snapshot)
      assert(!await qaTrialPurchasesOpen(c.db, target.trial, target.id))
      assert(await qaTrialStopped(c.db, target.trial, target.id))
      assert(!await qaTrialStopped(c.db, target.trial))
      const charges = target.wire.charges.length
      assert.deepEqual(await watch(), { sent: 2, failed: 0 })
      assert.deepEqual(await watch(), { sent: 0, failed: 0 })
      assert.deepEqual(mail.map(m => m.tag).sort(), ['admin-alert', 'game-delayed'])
      const rows = await c.db.auditLog.findMany({ where: { action: QA_WATCH_SERVICE_ACTION, entityId: target.id } })
      assert.equal(rows.length, 1)
      assert.equal(JSON.parse(rows[0].metaJson).code, 'NO_PATH')
      assert.equal(await jobs.run(target.id, false), false)
      assert.equal(await jobs.run(target.id, true), false)
      assert.equal(target.wire.charges.length, charges)
      target.wire.checkReceipts((await store.read(boardWizardWorldId(target.id))).snapshot)
      console.log(JSON.stringify({ pass: true, mode: '--repeat', refusals: 2, paidAttempts: 2, duplicatePosts: 0,
        firstRepairChanged: true, approvedHides: progress.approved, held: 'NO_PATH', operator: 1, customer: 1, reservedMicroUsd: 0 }))
      return
    }
    await sleep(Math.max(60, (job.nextEligibleAt?.getTime() ?? Date.now()) - Date.now() + 5))
  }
  throw Error('Repeated rejection did not produce an explicit stop')
}

module.exports = { verify }

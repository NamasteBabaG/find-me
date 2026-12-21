'use strict'
// Loaded only by paid-worlds-pg --offline --outage. The harness creates
// one paid synthetic seat using the real wizard services and a mock webhook.
// The scheduler owns its own pool. Killing it leaves no cleanup hook, renewal,
// watchdog or email sender alive there. The web clock is a separate process.
const assert = require('node:assert/strict')
const { fork } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const path = require('node:path')
const fs = require('node:fs')
const key = () => randomBytes(32).toString('hex')
const commit = 'd'.repeat(40)

async function scheduler({ client, settings }) {
  globalThis.fetch = () => { throw Error('No transport in the offline worker') }
  const url = new URL(process.env.DATABASE_URL)
  assert(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.port &&
    url.pathname === '/fm_offline' && url.searchParams.get('schema') === 'qa')
  const base = path.resolve('node_modules')
  assert(fs.realpathSync(client) === client && client.startsWith(path.join(base, '.fm-paid-pg-')) &&
    path.dirname(path.dirname(path.dirname(client))) === base && path.basename(path.dirname(client)) === 'client')
  require('tsx/cjs')
  const { PrismaClient } = require(client)
  require.cache[require.resolve('@prisma/client')] = require.cache[client]
  require.cache[require.resolve('../../src/lib/env.ts')] = { loaded: true, exports: { env: () => settings } }
  const { acquireQaWorkerLease } = require('../../src/services/generation/qa-worker-lease')
  const { runQaWorkerLoop } = require('../../src/services/generation/qa-worker-loop')
  const db = new PrismaClient()
  const lock = await acquireQaWorkerLease({ db, databaseUrl: process.env.DATABASE_URL }, { mode: 'authorized-qa', commit })
  assert(lock && await lock.current())
  const unreachable = () => { throw Error('No work authorized') }
  await runQaWorkerLoop({
    discover: async () => {
      process.send('active')
      return new Promise(() => {})
    }, run: unreachable, deliver: unreachable,
  }, lock, new AbortController().signal, () => {})
}

if (require.main === module) {
  assert(process.send && process.argv[2] === '--lease-only')
  process.once('message', args => scheduler(args).catch(error => {
    const line = error.stack?.match(/paid-worlds-outage\.cjs:(\d+)/)?.[1]
    process.send({ error: error.name, line }, () => process.exit(2))
  }))
  process.once('disconnect', () => process.exit(3))
}

async function loseMachine(settings) {
  const worker = fork(__filename, ['--lease-only'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  const stopped = once(worker, 'exit')
  const timeout = AbortSignal.timeout(45_000)
  try {
    worker.send({ client: require.cache[require.resolve('@prisma/client')].filename, settings })
    const result = await Promise.race([once(worker, 'message', { signal: timeout }), stopped])
    if (result[0] !== 'active') console.log('offline lease failed', result)
    assert.equal(result[0], 'active')
    assert.equal(worker.exitCode, null)
    assert(worker.kill('SIGKILL'))
    const [code, signal] = await stopped
    assert(signal === 'SIGKILL' || (process.platform === 'win32' && code !== 0))
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL')
  }
}

exports.verify = async function verify(c, account, settings) {
  const db = c.db
  const { QA_WORKER_LEASE_ID } = require('../../src/services/generation/qa-worker-lease')
  const { qaTrialPurchasesOpen, qaTrialStopReason } = require('../../src/services/generation/qa-trial-stop')
  const { qaPaidAt } = require('../../src/domain/generation/qa-generation-watch')
  const { qaWorkerDeployment } = require('../../src/services/generation/qa-worker-gate')
  const cron = key()
  Object.assign(process.env, { CRON_SECRET: cron, APP_ENV: 'qa', NODE_ENV: 'production',
    QA_ACCESS_PASSWORD: key(), SESSION_SECRET: key() })
  assert.deepEqual(require('../../vercel.json').crons.filter(x => x.path === '/api/jobs/maintenance'),
    [{ path: '/api/jobs/maintenance', schedule: '* * * * *' }])
  Object.assign(settings, { SESSION_SECRET: process.env.SESSION_SECRET, APP_COMMIT: commit,
    APP_URL: 'https://qa.findmeworlds.com', CRON_SECRET: cron, RESEND_API_KEY: key(),
    ANTHROPIC_API_KEY: key(), EMAIL_FROM: 'offline@example.invalid', QA_TESTER_EMAILS: account.email })
  assert(qaWorkerDeployment('authorized-qa', true))
  let external = 0
  globalThis.fetch = () => { external++; throw Error('Network forbidden') }
  const game = await db.game.findUniqueOrThrow({ where: { id: account.id }, include: { orders: true } })
  const start = qaPaidAt(game.paidAt, game.orders[0].paidAt, Date.now())
  assert(start)
  await loseMachine({ ...settings, QA_IMAGE26_TRIAL: account.trial })
  const lease = () => db.auditLog.findUniqueOrThrow({ where: { id: QA_WORKER_LEASE_ID } })
  const stale = await lease()
  assert.equal(JSON.parse(stale.metaJson).trial, account.trial)
  const mail = []
  c.email.send = async message => {
    assert(message.idempotencyKey)
    assert.equal(message.to, message.tag === 'admin-alert' ? settings.ALERT_EMAILS : account.email)
    mail.push({ tag: message.tag, ms: Date.now() - start })
    return { id: 'offline-' + mail.length }
  }
  c.alertEmails = [settings.ALERT_EMAILS]
  require.cache[require.resolve('../../src/services/container.ts')] = { loaded: true, exports: { getContainer: () => c } }
  const { GET } = require('../../src/app/api/jobs/maintenance/route')
  const tick = token => GET(new Request(settings.APP_URL + '/api/jobs/maintenance',
    { headers: { authorization: 'Bearer ' + token } }))
  const scan = async () => {
    const response = await tick(cron)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, failed: 0, skipped: 'independent-qa-worker' })
  }
  const actual = Date.now
  try {
    let offset = 899_999
    Date.now = () => start + offset
    assert(JSON.parse(stale.metaJson).expiresAt < Date.now())
    await scan()
    assert.equal(mail.length, 0)
    offset++
    assert.notEqual((await tick('denied')).status, 200)
    assert.equal(mail.length, 0)
    await Promise.all([scan(), scan()])
    assert.deepEqual(mail.map(m => m.tag).sort(), ['admin-alert', 'game-delayed'])
    assert(mail.every(m => m.ms === 900_000))
    offset += 5 * 60_000
    await scan()
    assert.equal(mail.length, 2)
    assert.equal(await qaTrialStopReason(db, account.trial, account.id), 'STALLED')
    assert.equal(await qaTrialStopReason(db, account.trial), null)
    assert.equal(await qaTrialPurchasesOpen(db, account.trial, account.id), false)
    assert.deepEqual(await lease(), stale)
    assert.equal(await db.worldBudgetLedger.count(), 0)
    assert.equal(external, 0)
    console.log(JSON.stringify({ outage: 'SIGKILL', staleLeaseUnchanged: true, simulatedClock: true,
      mail, purchases: 0, network: external, maintenance: 'GET' }))
  } finally { Date.now = actual }
}

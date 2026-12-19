'use strict'
// Local integration experiment only. Start a brand new disposable database on loopback
// from an existing Docker Desktop image. No application URL or credential is accepted.
const { strict: assert } = require('node:assert')
const { randomBytes } = require('node:crypto')
const { execFileSync, fork } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
assert.equal(process.argv[2], '--offline')
assert.equal(process.cwd(), path.resolve(__dirname, '../..'))
const prefix = path.join(process.argv[3] || require('node:os').tmpdir(), 'findme-pg-')
const out = fs.mkdtempSync(prefix)
const cwd = process.cwd()
for (const folder of ['.', 'prisma']) assert.ok(!fs.readdirSync(folder).some(n => n.startsWith('.env') && n !== '.env.example'))
const env = {}
for (const [k, v] of Object.entries(process.env)) if (/^(path|pathext|systemroot|windir|systemdrive|temp|tmp|comspec|os|number_of_processors|processor_architecture|userprofile|localappdata|appdata|programfiles)$/i.test(k)) env[k] = v
Object.assign(env, { TSX_DISABLE_CACHE: '1', npm_config_offline: 'true', CHECKPOINT_DISABLE: '1',
  PRISMA_HIDE_UPDATE_MESSAGE: 'true', PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true', NO_COLOR: '1' })
function docker(...args) {
  return execFileSync('docker', ['--context', 'desktop-linux', ...args], { env, cwd,
    timeout: 40_000, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim()
}
const workers = new Set()
let ingress
let started = '', stage = 'preflight'
function node(...args) {
  return execFileSync(process.execPath, args, { cwd, env, timeout: 90_000,
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}
function worker(job) {
  const child = fork(path.join(__dirname, 'pg-worker.cjs'), [], { cwd, env, silent: true })
  workers.add(child)
  let receipt
  let ready
  const waiting = new Promise(resolve => { ready = resolve })
  const timer = setTimeout(() => child.kill(), 60_000)
  child.on('message', m => { if (m.kind === 'ready') ready(true); else receipt = m })
  child.stderr.resume()
  child.stdout.resume()
  const exit = new Promise(resolve => child.once('exit', code => {
    clearTimeout(timer)
    workers.delete(child)
    ready(false)
    resolve({ code, receipt })
  }))
  return { waiting, go: () => child.send(job), exit }
}
async function execute(...jobs) {
  const group = jobs.map(worker)
  const ready = await Promise.all(group.map(w => w.waiting))
  if (!ready.every(Boolean)) throw Error('worker-startup')
  group.forEach(w => w.go())
  const results = await Promise.all(group.map(w => w.exit))
  for (const result of results) {
    if (result.code !== 0 && result.code !== 77) throw Error(result.receipt?.diagnostic || 'unexpected-worker-exit')
  }
  return results
}
function entries(world) {
  const file = path.join(out, 'ingress.jsonl')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.world === world) : []
}
const previewDdl = `
model ReplayIntent {
  worldId String
  requestKey String
  epoch Int
  policy String
  scope String
  operationFingerprint String
  reserveMicroUsd Int
  state String @default("PREPARED")
  checkAt Int
  deadline Int
  revoked Boolean @default(false)
  service Boolean @default(false)
  @@id([worldId, requestKey])
}
`
const report = []
async function experiment() {
  const run = async (world, opts = {}) => (await execute({ world, ...opts }))[0].receipt
  for (const cut of ['afterReserve', 'afterCharge', 'afterRetain', 'afterSettle']) {
    stage = cut
    const [first] = await execute({ world: cut, cut })
    assert.equal(first.code, 77)
    const later = await run(cut)
    assert.equal(entries(cut).length, cut === 'afterReserve' ? 0 : 1)
    const recovered = ['afterRetain', 'afterSettle'].includes(cut)
    assert.equal(later.kind, recovered ? 'bought' : 'in-progress')
    assert.equal(later.exposure, recovered ? 48_000 : 150_000)
    if (recovered) assert.equal(later.replayed, true)
    report.push({ cut, recovery: later, dispatches: entries(cut).length })
  }
  for (const cut of ['afterReserve', 'afterPermission', 'afterCharge', 'afterRetain', 'afterSettle']) {
    stage = 'guarded ' + cut
    const world = 'guard-' + cut
    const opts = { guarded: true }
    const [first] = await execute({ world, cut, ...opts })
    assert.equal(first.code, 77)
    const later = await run(world, opts)
    const ambiguous = cut === 'afterCharge' || cut === 'afterPermission'
    assert.equal(later.kind, ambiguous ? 'wait' : 'bought')
    if (ambiguous) {
      const last = await run(world, { ...opts, now: 90 })
      assert.equal(last.kind, 'service')
      assert.equal(last.exposure, 150000)
      assert.equal(last.unknown, 1)
      const again = await run(world, { ...opts, now: 91 })
      assert.equal(again.services, 1)
      report.push({ cut, guarded: true, later, last, dispatches: entries(world).length })
    } else report.push({ cut, guarded: true, later, dispatches: entries(world).length })
    assert.equal(entries(world).length, cut === 'afterPermission' ? 0 : 1)
  }
  stage = 'guarded competitors'
  const pair = await execute({ world: 'guard-race', guarded: true }, { world: 'guard-race', guarded: true })
  assert.equal(entries('guard-race').length, 1)
  assert.ok(pair.every(x => ['bought', 'wait'].includes(x.receipt.kind)))
  assert.equal((await run('guard-race', { guarded: true })).kind, 'bought')
  report.push({ guardedRace: pair.map(x => x.receipt.kind), dispatches: 1 })
  stage = 'revocation'
  const revoked = { world: 'revoked', guarded: true }
  assert.equal((await execute({ ...revoked, cut: 'afterReserve' }))[0].code, 77)
  const refused = await run(revoked.world, { guarded: true, revoke: true })
  assert.equal(refused.kind, 'stop')
  assert.equal(entries(revoked.world).length, 0)
  report.push({ revoked: true, afterReservation: refused, dispatches: 0 })
  stage = 'retained bytes without usable bill'
  const kept = await run('unpriced', { guarded:true, cut:'unpriced' })
  assert.equal(kept.kind, 'wait')
  const service = await run('unpriced', { guarded:true, now:90 })
  assert.equal(service.kind,'service')
  assert.equal(service.blobs,1)
  assert.equal(service.reserved,150000)
  assert.equal(service.unknown,1)
  assert.equal(entries('unpriced').length,1)
  assert.equal((await run('unpriced',{ guarded:true, now:91 })).services,1)
  report.push({ retainedUnpriced: service, dispatches:1 })
  stage = 'truncated HTTP 200'
  const torn = await run('truncated', { guarded: true })
  assert.equal(torn.kind, 'wait')
  assert.equal(torn.unknown, 1)
  assert.equal(torn.reserved, 150000)
  assert.equal((await run('truncated', { guarded: true, now: 30 })).checkAt, 90)
  assert.equal((await run('truncated', { guarded: true, now: 90 })).kind, 'service')
  assert.equal(entries('truncated').length, 1)
  report.push({ truncated200: torn, dispatches: 1 })
  stage = 'lost permission commit reply'
  const lost = await run('ack', { guarded: true, cut: 'loseAck' })
  assert.equal(lost.kind, 'wait')
  assert.equal((await run('ack', { guarded: true, now: 90 })).kind, 'service')
  assert.equal(entries('ack').length, 0)
  report.push({ lostPermission: lost, dispatches: 0 })
  stage = 'revocation while in flight'
  const late = await run('late', { guarded: true, cut: 'late' })
  assert.equal(late.kind, 'stop')
  assert.equal(late.exposure, 48000)
  assert.equal(late.blobs, 0)
  assert.equal(entries('late').length, 1)
  report.push({ afterRevocation: late, dispatches: 1 })
  stage = 'double claim'
  const raced = await execute({ world: 'race' }, { world: 'race' })
  const replay = await run('race')
  assert.equal(entries('race').length, 1)
  assert.equal(replay.kind, 'bought')
  assert.equal(replay.exposure, 48_000)
  assert.ok(raced.every(x => ['in-progress', 'bought'].includes(x.receipt.kind)))
  report.push({ race: raced.map(r => r.receipt.kind), replay, dispatches: 1 })
  stage = 'conflict'
  const changed = await run('race', { different: true })
  assert.equal(changed.kind, 'unresolved')
  assert.equal(entries('race').length, 1)
  report.push({ changedFingerprint: changed.kind, additional: 0 })
  stage = 'hold and cap'
  const seeded = await run('tight', { seed: true })
  assert.equal(seeded.exposure, 5_820_000)
  const requests = await execute({ world: 'tight', key: 'optional' }, { world: 'tight', key: 'paint' })
  assert.equal(requests[0].receipt.kind, 'cap_exceeded')
  assert.equal(requests[1].receipt.kind, 'bought')
  const [a, b] = await execute({ world: 'tight', key: 'reviewA' }, { world: 'tight', key: 'reviewB' })
  assert.equal(a.receipt.kind, 'bought')
  assert.equal(b.receipt.kind, 'bought')
  const final = await run('tight', { key: 'reviewA' })
  assert.equal(final.exposure, 5_990_000)
  assert.equal(final.reserved, 150_000)
  assert.equal(entries('tight').length, 3)
  assert.equal(entries('tight').some(e => e.key === 'optional'), false)
  report.push({ protectedTail: final, fakeDispatches: entries('tight').length, optional: requests[0].receipt.kind })
}
async function main() {
  assert.equal(docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'), 'npipe:////./pipe/dockerDesktopLinuxEngine')
  const pg = docker('image', 'inspect', 'postgres:16', '--format', '{{.Id}}')
  assert.match(pg, /^sha256:[a-f0-9]{64}$/)
  stage = 'new local postgres'
  const password = randomBytes(32).toString('hex')
  env.POSTGRES_PASSWORD = password
  started = docker('run', '--detach', '--rm', '--pull=never', '-p', '127.0.0.1::5432', '--tmpfs',
    '/var/lib/postgresql/data:rw', '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_DB=fm_offline', pg)
  assert.match(started, /^[0-9a-f]{64}$/)
  delete env.POSTGRES_PASSWORD
  const port = docker('port', started, '5432/tcp').match(/^127\.0\.0\.1:(\d+)$/)?.[1]
  assert.ok(port)
  let live = false
  for (let i = 0; i < 40; i++) {
    try {
      docker('exec', started, 'pg_isready', '-h', '127.0.0.1', '-d', 'fm_offline', '-U', 'postgres')
      live = true
      break
    } catch { await sleep(500) }
  }
  assert.ok(live)
  env.DATABASE_URL = 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/fm_offline?schema=fm_replay&connection_limit=1&connect_timeout=6'
  stage = 'local guard'
  node('--require', 'tsx/cjs', 'scripts/guard-db-target.ts')
  const dir = fs.mkdtempSync(path.join(cwd, 'node_modules', '.findme-pg-'))
  const schema = path.join(dir, 'local.prisma')
  fs.writeFileSync(schema, fs.readFileSync('prisma/schema.prisma', 'utf8')
    .replace('provider = "sqlite"', 'provider = "postgresql"')
    .replace('provider = "prisma-client-js"', 'provider = "prisma-client-js"\n  output = "./pg-client"') + previewDdl)
  stage = 'generate local client'
  node('node_modules/prisma/build/index.js', 'generate', '--schema', schema)
  stage = 'fresh schema only'
  node('node_modules/prisma/build/index.js', 'db', 'push', '--skip-generate', '--schema', schema)
  env.FINDME_LOCAL_CLIENT = path.join(dir, 'pg-client')
  env.FINDME_RUN_NONCE = randomBytes(24).toString('hex')
  ingress = await require('./local-receipts.cjs').receipts(path.join(out, 'ingress.jsonl'), env.FINDME_RUN_NONCE)
  env.FINDME_INGRESS_PORT = String(ingress.address().port)
  env.FINDME_REPLAY_BASIS = require('./contract.json').basisCommit
  env.FINDME_EGRESS_MARKER = path.join(out, 'blocked')
  env.NODE_OPTIONS = '--require="' + path.join(__dirname, 'offline.cjs').replaceAll('\\', '/') + '"'
  stage = 'database probes'
  await experiment()
  assert.ok(!fs.existsSync(env.FINDME_EGRESS_MARKER))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  fs.writeFileSync(path.join(out, 'postgres.json'), JSON.stringify({ postgres: 16, synthetic: true, providerSpend: 0,
    basis: env.FINDME_REPLAY_BASIS, head: git('rev-parse', 'HEAD'), dirty: !!git('status', '--porcelain'),
    durableTransport: 'loopback', schemaScope: 'temporary', report }, null, 2))
  console.log('PostgreSQL local probes passed:', report.length, out)
}
main().catch(error => {
  // Never log stderr, connection strings, subprocess arguments or untrusted exception text.
  const code = String(error.message).match(/^(?:[A-Za-z0-9_-]{1,64})$/)?.[0] || error.code || error.name
  console.error('PostgreSQL probes failed at', stage, code, out)
  process.exitCode = 1
}).finally(() => {
  ingress?.close()
  for (const c of workers) c.kill()
  if (/^[0-9a-f]{64}$/.test(started)) docker('stop', '--time', '3', started)
})

'use strict'
// node scripts/engine-replay/paid-worlds-pg.cjs --offline
// Node 24 + installed dependencies + a cached postgres:16 image, no pulls.
// One disposable PostgreSQL and a private generated client. No supplied DB.
// Default acceptance: ten paid games, parallel after the signed mock webhook.
// One real worker turn at a time per game, real time, four isolated test cohorts
// (3+3+3+1). No scheduler daemon, browser, network provider, mail or visual QA.
// Synthetic image usage is 10 text + 100 image in, 500 out. The shared daily
// cap is real. One PG rollback per listed site across the run, not per seat.
// --split runs the same ten games across two independent worker processes.
// --checkpoints tests the older source and observation storage separately.
// --stop injects a global loss of authority with two live reservations.
// --outage kills a separate scheduler process, then runs the real maintenance
// GET against an isolated qa schema on this disposable database.
// --strict-identities, --strict-hides and --strict-fifth test one stalled game
// in a three-seat cohort. The clock advances only for the maintenance check.
// --repeat tests one Explorer hide with the same located refusal twice.
// --player-art-three runs three full test games, including a verified Journey spare, with synthetic providers.
// --player-art-three-serial starts each game's worker after the preceding game's simulated delivery.
// --player-art-three-game-view tests minor art defects and keeping a better first picture.
// --player-art-three-final-choice tests graded joins, spent spares and original hints.
// --player-art-three-final-choice-hard-stop tests an explicit wrong child after a spare is taken.
// --smoke, --control, --identity, --writes and --probe are diagnostics only.
const assert = require('node:assert/strict')
const { execFileSync, fork } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '../..')
assert.equal(process.cwd(), root)
const prefix = path.join(root, 'node_modules', '.fm-paid-pg-')
let stage = 'preflight'

async function launch() {
  assert.equal(process.argv[2], '--offline')
  assert(process.argv.length <= 4 && ['--probe', '--smoke', '--identity', '--control', '--writes', '--stop', '--checkpoints', '--split',
    '--outage', '--repeat', '--strict-identities', '--strict-hides', '--strict-fifth', '--player-art-three', '--player-art-three-serial', '--player-art-three-spare-stop',
    '--player-art-three-transport', '--player-art-three-transport-qa-worlds', '--player-art-three-game-view',
    '--player-art-three-final-choice', '--player-art-three-final-choice-hard-stop', undefined].includes(process.argv[3]))
  for (const folder of ['.', 'prisma']) assert(!fs.readdirSync(folder).some(n => n.startsWith('.env') && n !== '.env.example'))
  const env = { TSX_DISABLE_CACHE: '1', npm_config_offline: 'true', CHECKPOINT_DISABLE: '1',
    PRISMA_HIDE_UPDATE_MESSAGE: '1', PRISMA_GENERATE_SKIP_AUTOINSTALL: '1' }
  for (const [k,v] of Object.entries(process.env))
    if (/^(path|pathext|systemroot|windir|systemdrive|temp|tmp|comspec|os|number_of_processors|processor_architecture|userprofile|localappdata|appdata|programfiles)$/i.test(k)) env[k] = v
  if (process.platform !== 'win32') env.HOME = require('node:os').homedir()
  const host = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock'
  const docker = (...args) => execFileSync('docker', ['--host', host, ...args], { env, encoding: 'utf8', stdio: 'pipe', timeout: 40_000 }).trim()
  const image = docker('image', 'inspect', 'postgres:16', '--format', '{{.Id}}')
  assert.match(image, /^sha256:[0-9a-f]{64}$/)
  const dir = fs.mkdtempSync(prefix)
  let id
  try {
    stage = 'local PostgreSQL'
    env.POSTGRES_PASSWORD = randomBytes(32).toString('hex')
    id = docker('run', '--detach', '--rm', '--pull=never', '-p', '127.0.0.1::5432', '--tmpfs',
      '/var/lib/postgresql/data:rw', '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_DB=fm_offline', image)
    assert.match(id, /^[0-9a-f]{64}$/)
    const port = docker('port', id, '5432/tcp').match(/^127\.0\.0\.1:(\d+)$/)?.[1]
    assert(port)
    const local = new URL('postgresql://127.0.0.1/fm_offline')
    local.port = port
    local.username = 'postgres'
    local.password = env.POSTGRES_PASSWORD
    local.search = '?schema=fm_paid&connection_limit=55&connect_timeout=8&pool_timeout=20'
    if ((['--outage'].includes(process.argv[3]) || process.argv[3]?.startsWith('--player-art-three'))) local.searchParams.set('schema', 'qa')
    env.DATABASE_URL = local.toString()
    delete env.POSTGRES_PASSWORD
    for (let i = 0; ; i++) {
      try { docker('exec', id, 'pg_isready', '-h', '127.0.0.1', '-d', 'fm_offline', '-U', 'postgres'); break }
      catch { if (i >= 40) throw Error('pg readiness'); await sleep(400) }
    }
    const schema = path.join(dir, 'schema.prisma')
    const isolated = fs.readFileSync('prisma/schema.prisma', 'utf8')
      .replace('provider = "sqlite"', 'provider = "postgresql"')
      .replace('provider = "prisma-client-js"', 'provider = "prisma-client-js"\n  output = "./client"')
    // Fail before generate if future schema changes would target the main client.
    assert.equal(isolated.match(/^\s*generator\s+/gm)?.length, 1)
    assert.match(isolated, /generator client\s*{\s*provider = "prisma-client-js"\s*output = "\.\/client"\s*}/)
    assert.match(isolated, /datasource db\s*{\s*provider = "postgresql"\s*url\s*=\s*env\("DATABASE_URL"\)\s*}/)
    fs.writeFileSync(schema, isolated)
    for (const args of [['generate'], ['db', 'push', '--skip-generate']]) {
      stage = 'Prisma ' + args[0]
      execFileSync(process.execPath, ['node_modules/prisma/build/index.js', ...args, '--schema', schema], { stdio: 'pipe', env, timeout: 90_000 })
    }
    stage = 'paid worlds'
    env.UV_THREADPOOL_SIZE = '12'
    // Each process has its own connection pool and its own in-memory
    // coordination. Only the disposable PostgreSQL instance is shared.
    const mode = process.argv[3]
    const lanes = mode === '--split' ? [0, 1] : [0]
    const statuses = await Promise.all(lanes.map(lane => new Promise((resolve, reject) => {
      const worker = fork(__filename, ['--worker'], { env, execArgv: ['--max-old-space-size=4096'] })
      worker.once('error', reject)
      worker.once('exit', resolve)
      worker.send({ dir, mode, lane })
    })))
    assert(statuses.every(s => s === 0))
  } finally {
    if (id && /^[a-f0-9]{64}$/.test(id)) docker('rm', '-f', id)
    if (path.dirname(dir) === path.dirname(prefix) && dir.startsWith(prefix) &&
        fs.realpathSync(dir) === dir && !fs.lstatSync(dir).isSymbolicLink()) fs.rmSync(dir, { recursive: true })
  }
}

// Setup is staggered on purpose. Install the abort triggers only after
// all ten mock webhooks committed. Both processes start generating together.
// The private Prisma client directory is created and removed by the parent.
function splitStart(dir, lane) {
  assert(lane === 0 || lane === 1)
  const mark = name => fs.writeFileSync(path.join(dir, name), '', { flag: 'wx' })
  const wait = async name => {
    const start = Date.now()
    while (!fs.existsSync(path.join(dir, name))) {
      assert(Date.now() - start < 180_000, 'handoff timeout')
      await sleep(30)
    }
  }
  return {
    lane,
    async beforeCheckout() { if (lane === 1) await wait('first-paid') },
    async paid() {
      if (lane === 1) mark('all-paid')
      else { mark('first-paid'); await wait('all-paid') }
    },
    async armed() {
      if (lane === 1) await wait('armed')
      else mark('armed')
    }
  }
}

async function run({ dir, mode, lane }) {
  stage = 'client'
  assert(process.send && dir.startsWith(prefix) && fs.realpathSync(dir) === dir && path.dirname(dir) === path.dirname(prefix))
  const url = new URL(process.env.DATABASE_URL)
  assert(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.pathname === '/fm_offline')
  const schema = (mode === '--outage' || mode?.startsWith('--player-art-three')) ? 'qa' : 'fm_paid'
  assert(url.port && url.search === '?schema=' + schema + '&connection_limit=55&connect_timeout=8&pool_timeout=20')
  globalThis.fetch = () => { throw Error('Unexpected network access') }
  require('tsx/cjs')
  require('tsx/esm/api').register()
  const clientPath = require.resolve(path.join(dir, 'client'))
  const { PrismaClient } = require(clientPath)
  require.cache[require.resolve('@prisma/client')] = require.cache[clientPath]
  const db = new PrismaClient()
  try {
    stage = 'abort calibration'
    if (lane === 0 && schema === 'fm_paid') await require('./paid-worlds-conflicts.cjs').probe(db)
    if (mode === '--probe') return
    if (mode === '--checkpoints') return await require('./paid-worlds-checkpoints.cjs').verify(db)
    stage = 'synthetic worker'
    await require('./paid-worlds-exercise.cjs').run(db, ['--smoke','--writes','--outage','--repeat'].includes(mode) ? 1 : mode === '--stop' || mode?.startsWith('--player-art-three') || mode?.startsWith('--strict-') ? 3 : 10,
      mode, mode === '--split' ? splitStart(dir, lane) : null)
  } finally { await db.$disconnect() }
}

function stop(error) {
  if (error.name === 'TransformError')
    console.error('Transform failed', error.message?.match(/[a-zA-Z0-9_-]+\.tsx?:\d+:\d+/g)?.slice(0, 3))
  console.error('FAIL', stage, /^[A-Z0-9_]{1,30}$/.test(error.code) ? error.code : error.name,
    error.stack?.split('\n').filter(l => l.includes('paid-worlds-')).slice(0, 3).map(l => l.split('paid-worlds-').pop()))
  process.exitCode = 1
}
if (process.send && process.argv[2] === '--worker') process.once('message', input => run(input).catch(stop))
else launch().catch(stop)

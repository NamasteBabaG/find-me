'use strict'
// Node 24: node scripts/engine-replay/select-worlds-pg.cjs --offline [3|10|50] [single|double]
// --offline 10 double --full also races creation, profile selection and upload in separate bursts.
// Add --split to 10 single or 10 double for two independent Node app processes.
// Requires an already cached local postgres:16. Never accepts a connection URL.
// Like pg-run.cjs, generate a separate Prisma client, run only against tmpfs,
// and use exactly the same Prisma error constructor in the application.
const assert = require('node:assert/strict')
const { execFileSync, fork } = require('node:child_process')
const { AsyncLocalStorage } = require('node:async_hooks')
const { randomBytes, createHash } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '../..')
assert.equal(process.cwd(), root)
const prefix = path.join(root, 'node_modules', '.fm-wizard-pg-')
let stage = 'preflight'
const full = process.argv.includes('--full')

async function launch() {
  assert.equal(process.argv[2], '--offline')
  const split = process.argv.includes('--split')
  const args = process.argv.slice(3).filter(arg => !['--full', '--split'].includes(arg))
  const [count = full ? '10' : undefined, mode] = args
  assert(args.length <= 2 && ['3', '10', '50', undefined].includes(count))
  assert(['single', 'double', undefined].includes(mode))
  assert(!(split || full) || count === '10')
  for (const folder of ['.', 'prisma']) assert(!fs.readdirSync(folder).some(n => n.startsWith('.env') && n !== '.env.example'))
  const env = { TSX_DISABLE_CACHE: '1', npm_config_offline: 'true', CHECKPOINT_DISABLE: '1',
    PRISMA_HIDE_UPDATE_MESSAGE: '1', PRISMA_GENERATE_SKIP_AUTOINSTALL: '1' }
  for (const [k,v] of Object.entries(process.env))
    if (/^(path|pathext|systemroot|windir|systemdrive|temp|tmp|comspec|os|number_of_processors|processor_architecture|userprofile|localappdata|appdata|programfiles)$/i.test(k)) env[k] = v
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
    local.search = '?schema=fm_wizard&connection_limit=55&connect_timeout=8&pool_timeout=20'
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
    // A separate process releases the native Prisma DLL before cleanup on Windows.
    stage = 'wizard regression'
    const sizes = split ? [5] : count ? [Number(count)] : [3, 10, 50]
    const workers = Array.from({ length: split ? 2 : 1 }, () => fork(__filename, full ? ['--worker', '--full'] : ['--worker'], { env }))
    const waiting = new Map()
    const statuses = await Promise.all(workers.map((worker, index) => new Promise((resolve, reject) => {
      worker.once('error', reject)
      worker.once('exit', code => {
        if (code !== 0) for (const other of workers) if (other.connected) other.send('stop')
        resolve(code)
      })
      worker.on('message', phase => {
        waiting.set(index, phase)
        if (workers.every((_, i) => waiting.get(i) === phase)) {
          waiting.clear()
          for (const other of workers) other.send(phase)
        }
      })
      worker.send({ dir, sizes, mode, lane: split ? String(index + 1) : '' })
    })))
    assert(statuses.every(code => code === 0))
  } finally {
    if (id && /^[a-f0-9]{64}$/.test(id)) docker('rm', '-f', id)
    if (path.dirname(dir) === path.dirname(prefix) && dir.startsWith(prefix) &&
        fs.realpathSync(dir) === dir && !fs.lstatSync(dir).isSymbolicLink()) fs.rmSync(dir, { recursive: true, force: true })
  }
}

const trial = new AsyncLocalStorage()
const digest = photo => createHash('sha256').update(photo).digest('hex')
let forbidden = 0
function deny() { forbidden++; throw Error('No external work') }
async function run({ dir, sizes, mode, lane }) {
  stage = 'local client'
  assert(process.send && dir.startsWith(prefix) && fs.realpathSync(dir) === dir && path.dirname(dir) === path.dirname(prefix))
  const url = new URL(process.env.DATABASE_URL)
  assert(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.pathname === '/fm_offline' && url.searchParams.get('schema') === 'fm_wizard')
  assert(url.port && url.search === '?schema=fm_wizard&connection_limit=55&connect_timeout=8&pool_timeout=20')
  globalThis.fetch = deny
  require('tsx/cjs')
  require('tsx/esm/api').register()
  const clientPath = require.resolve(path.join(dir, 'client'))
  const { PrismaClient } = require(clientPath)
  require.cache[require.resolve('@prisma/client')] = require.cache[clientPath]
  let deferred = 0
  const warn = console.warn
  console.warn = label => {
    if (label === '[passport] post-payment family reconciliation deferred') deferred++
    else warn('wizard: provider-independent warning')
  }
  if (lane) {
    url.searchParams.set('connection_limit', '27')
    process.env.DATABASE_URL = url.toString()
  }
  const db = new PrismaClient()
  try {
    const photo = await require('sharp')({ create: { width: 480, height: 480, channels: 3, background: '#335599' } }).png().toBuffer()
    const testers = []
    const settings = { APP_ENV: 'qa', SEARCH_LEVEL_CHOICE: 'on', GENERATION_ENABLED: 'on', GENERATION_DAILY_CENTS: 1800,
      QA_AUTO_APPROVE: 'false', QA_DELIVER_WITH_PROBLEMS: 'false', PAYMENT_PROVIDER: 'mock', QA_WIZARD_MOCK: 'off',
      GENERATION_PROVIDER: 'openai', GENERATION_MODEL: 'gpt-image-2.6-sunburst', GENERATION_QUALITY: 'medium',
      LOCAL_PATCH_VISUAL_REVIEW: 'dual-high-v3', LOCAL_PATCH_LEAN: 'lean-v1', LOCAL_PATCH_PAINTER: 'sunburst-v1',
      LOCAL_PATCH_SPARE_SPOTS: full ? 'v2' : 'v1', DETECTIVES_WINDOW_RELEASE: 'v1', STORAGE_PROVIDER: 'db',
      LOCAL_PATCH_PROMPT_RELEASE: 'v19', LOCAL_PATCH_IDENTITY_SOURCE: 'face-crop-v1', KINGDOM_GENERATION_RELEASE: 'v8',
      ALERT_EMAILS: 'ops@example.invalid', QA_IMAGE26_SYNTHETIC_SHA256: digest(photo) }
    // Same synthetic release as image26-wizard-product.test.ts. Larger batches model
    // concurrent independent three-seat cohorts in one DB, never a wider trial.
    require.cache[require.resolve('../../src/lib/env.ts')] = { loaded: true, exports: {
      env: () => ({ ...settings, QA_IMAGE26_TRIAL: trial.getStore() }), flag: () => false, adminEmails: () => [],
      spendGuard: () => ({ appEnv: 'qa', realGeneration: true, testers }) } }
    for (const size of sizes) {
      if (mode !== 'double') await exercise(db, size, lane, testers, photo, false)
      if (mode !== 'single') await exercise(db, size, lane, testers, photo, true)
    }
    assert.equal(forbidden, 0)
    assert.equal(deferred, 0)
  } finally {
    console.warn = warn
    if (deferred) console.log(JSON.stringify({ familyReconciliationDeferred: deferred }))
    await db.$disconnect()
  }
}

async function exercise(db, size, lane, testers, photo, double) {
  // Synchronize the two processes immediately before each burst. An app's
  // local retry queue must not be shared with the other process.
  async function start(phase) {
    stage = phase
    if (!lane) return
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('phase timeout')), 60_000)
      process.once('message', ack => { clearTimeout(timer); if (ack === phase) resolve(); else reject(Error('peer failed')) })
      process.send(phase)
    })
  }
  const flow = require('../../src/services/create-flow.service')
  const { chooseDraftChild } = require('../../src/services/family.service')
  const { DbStorage } = require('../../src/infra/storage/db')
  const { boardsOfWorlds } = require('../../src/services/world-catalog.service')
  const { startCheckout, handlePaymentWebhook } = require('../../src/services/order.service')
  const { MockPaymentProvider } = require('../../src/infra/payment/mock')
  const { LEGAL_VERSION } = require('../../src/domain/legal')
  const { image26TrialGameIds, image26EnrollmentOf } = require('../../src/services/generation/image26-enrollment')
  const { nextPendingGame } = require('../../src/services/generation/queue')
  const appUrl = 'http://localhost:3000'
  const payment = new MockPaymentProvider(appUrl, randomBytes(32).toString('hex'))
  const opened = []
  const createCheckout = payment.createCheckout.bind(payment)
  payment.createCheckout = input => { opened.push(input.orderId); return createCheckout(input) }
  const c = { db, storage: new DbStorage(db), appUrl, payment, analytics: { track() {} }, adminEmails: [],
    photoSafety: require('../../src/infra/photo-safety/types').mockPhotoSafety, visualReview: { request: deny },
    email: { send: deny }, avatars: { createCharacter: deny }, jobs: { enqueue: deny },
    pinDualVisualReview: true, dualVisualReviewRelease: require('../../src/services/generation/visual-review-release').DUAL_VISUAL_REVIEW_V3,
    leanRelease: require('../../src/services/generation/lean-release').LOCAL_PATCH_LEAN_RELEASE,
    localPatchPainter: require('../../src/services/generation/painter-release').LOCAL_PATCH_SUNBURST_PAINTER,
    detectivesWindowRelease: require('../../content/detectives/journey-window-release-v1').JOURNEY_WINDOW_RELEASE,
    detectivesOperationalRelease: require('../../src/domain/generation/detectives-operational-policy').DETECTIVES_OPERATIONAL_RELEASE,
    explorersOperationalRelease: require('../../src/domain/generation/explorers-operational-policy').EXPLORERS_OPERATIONAL_RELEASE,
    worldCostRule: require('../../src/services/generation/world-cost-rule').WORLD_COST_RULE }
  const drafts = []
  for (let i = 0; i < size; i++) {
    const cohort = 'syntheticwizardpg' + lane + (double ? 'd' : 's') + size + 'x' + Math.floor(i / 3)
    const email = 'fixture' + lane + (double ? 'd' : 's') + size + '-' + (size === 3 ? 'shared' : i) + '@example.invalid'
    if (!testers.includes(email)) testers.push(email)
    const name = ['Asterfixture', 'Cobaltfixture', 'Juniperfixture'][i % 3]
    const level = size === 3 || i % 2 === 0 ? 'detectives' : 'explorers'
    const world = size === 3 || i % 4 < 2 ? 'journey' : 'kingdom'
    drafts.push({ cohort, email, name, level, world })
  }
  const batch = fn => Promise.all(drafts.map(d => trial.run(d.cohort, () => fn(d))))
  const summary = { lane, drafts: size, double, full, accounts: new Set(drafts.map(d => d.email)).size, cohorts: new Set(drafts.map(d => d.cohort)).size, createManyP2034: 0 }
  const seen = new Set()
  const errors = {}
  const observed = db.$extends({ query: { $allModels: { async $allOperations({ model, operation, args, query }) {
    try { return await query(args) }
    catch (e) {
      const k = stage + ' ' + model + '.' + operation + ' ' + (e.code ?? e.name)
      errors[k] = (errors[k] ?? 0) + 1
      throw e
    }
  } }, gameScene: { async createMany({ args, query }) {
    // Widen only the three-draft overlap between DELETE and INSERT. No fake
    // exception, no retry in the harness, no delay in the load test.
    const key = args.data[0].gameId
    if (size === 3 && !seen.has(key)) { seen.add(key); await sleep(80) }
    try { return await query(args) }
    catch (error) { if (error.code === 'P2034') summary.createManyP2034++; throw error }
  } } } })
  summary.errors = errors
  const setup = full ? { ...c, db: observed } : c
  const create = async d => Object.assign(d, await flow.createDraft(setup, null, 'he', { askSearchLevel: true, searchLevel: d.level }))
  const choose = d => chooseDraftChild(setup.db, { gameId: d.gameId, draftToken: d.draftToken, actorId: null,
    familyChildId: null, name: d.name, ageYears: 8, searchLevel: d.level })
  const crop = { x: .2, y: .2, w: .6, h: .6 }
  const upload = d => flow.attachPhoto(setup, d.gameId, { buffer: photo, mimeType: 'image/png', crop })
  if (!full) {
    // Preserve the isolated selection race, with setup of one draft at a time.
    for (const d of drafts) await trial.run(d.cohort, async () => {
      stage = 'draft'
      await create(d)
      stage = 'child'
      assert((await choose(d)).ok)
      stage = 'photo'
      assert((await upload(d)).ok)
    })
  } else {
    // Each wave finishes before the next. Read durable state without invoking a
    // repair path. A rolled-back ChildProfile.create must never look successful.
    for (const [phase, work] of [['draft', create], ['child', choose], ['photo', upload]]) {
      await start(phase)
      const at = Date.now()
      const replies = await batch(d => work(d).catch(e => ({ ok: false, code: e.code ?? 'THROWN' })))
      const games = await db.game.findMany({ where: { id: { in: drafts.map(d => d.gameId).filter(Boolean) } },
        include: { childProfile: true } })
      const linked = new Set(games.map(g => g.childProfileId).filter(Boolean))
      const photos = [...new Set(games.map(g => g.childProfile?.originalPhotoAssetId).filter(Boolean))]
      const denied = replies.filter(r => r.ok === false).map(r => r.code)
      summary[phase] = { ms: Date.now() - at, denied, games: games.length, profiles: linked.size, photos: photos.length }
      console.log(JSON.stringify({ lane, phase, ...summary[phase], errors }))
      assert.equal(denied.length, 0)
      assert.equal(games.length, size)
      assert.equal(linked.size, phase === 'draft' ? 0 : size)
      assert.equal(photos.length, phase === 'photo' ? size : 0)
      for (const d of drafts) {
        const g = games.find(game => game.id === d.gameId)
        assert(g && !g.ownerId && !g.familyChildId && g.draftToken === d.draftToken && g.searchLevel === d.level)
        assert.equal(g.status, phase === 'photo' ? 'PHOTO_APPROVED' : 'DRAFT')
        if (phase === 'draft') continue
        const child = g.childProfile
        assert(child && !child.deletedAt && child.displayName === d.name && child.ageYears === 8)
        if (phase === 'child') d.profileId = child.id
        else assert(child.id === d.profileId && child.photoCropJson === JSON.stringify(crop))
      }
      if (phase === 'photo') assert.equal(await db.asset.count({ where: { id: { in: photos },
        type: 'ORIGINAL_PHOTO', ownerId: null, visibility: 'PRIVATE', status: 'READY' } }), size)
    }
  }
  const ids = drafts.map(d => d.gameId)
  const group = { gameId: { in: ids } }
  await start('selection')
  const selectionAt = Date.now()
  const result = await batch(d => flow.selectWorlds({ ...c, db: observed }, d.gameId, [d.world]))
  summary.selectMs = Date.now() - selectionAt
  summary.selected = result.filter(r => r.ok).length
  summary.denials = result.filter(r => !r.ok).map(r => r.code)
  console.log(JSON.stringify(summary))
  assert.equal(summary.selected, size)
  async function boards(d) {
    const scenes = await db.gameScene.findMany({ where: { gameId: d.gameId }, orderBy: { orderIndex: 'asc' } })
    assert.equal(scenes.length, 9)
    assert.equal(new Set(scenes.map(s => s.sceneSlug)).size, 9)
    assert.deepEqual(scenes.map(s => [s.sceneSlug, s.sceneVersion, s.orderIndex]),
      boardsOfWorlds([d.world]).map((slug, i) => [slug, d.level === 'detectives' ? 13 : 12, i]))
  }
  await batch(boards)
  assert.equal(await db.order.count({ where: group }), 0)
  await start('checkout')
  c.db = new Proxy(observed, { get(target, key) {
    if (key !== '$transaction') return Reflect.get(target, key)
    return async (...args) => {
      try { return await target.$transaction(...args) }
      catch (e) {
        const k = stage + ' transaction ' + (e.code ?? e.name)
        errors[k] = (errors[k] ?? 0) + 1
        throw e
      }
    }
  } })
  const checkoutAt = Date.now()
  const starts = await batch(async d => {
    const input = { gameId: d.gameId, email: d.email, currency: 'ILS', legalVersion: LEGAL_VERSION,
      access: { draftToken: d.draftToken, userId: null } }
    return Promise.all(Array.from({ length: double ? 2 : 1 }, () => startCheckout(c, input).catch(e => ({ ok: false, code: e.code ?? 'THROWN' }))))
  })
  summary.checkoutMs = Date.now() - checkoutAt
  summary.checkouts = starts.filter(pair => pair.some(r => r.ok)).length
  summary.rejects = starts.filter(pair => pair.every(r => !r.ok)).map(pair => pair.map(r => r.code))
  summary.orders = await db.order.count({ where: group })
  summary.sessions = opened.length
  summary.seats = 0
  for (const cohort of new Set(drafts.map(d => d.cohort))) {
    const seats = await trial.run(cohort, () => image26TrialGameIds(db))
    summary.seats += seats.length
    assert(seats.length <= 3)
    assert(seats.every(id => drafts.some(d => d.gameId === id && d.cohort === cohort)))
  }
  console.log(JSON.stringify(summary))
  assert.equal(summary.checkouts, size)
  assert.equal(summary.orders, size)
  assert(starts.flat().every(r => r.ok || ['DRAFT_LOCKED', 'DRAFT_NOT_FOUND', 'CHECKOUT_IN_PROGRESS'].includes(r.code)))
  assert.equal(summary.seats, size)
  assert.equal(summary.sessions, size)
  assert.equal(new Set(opened).size, size)
  const orders = await db.order.findMany({ where: group })
  await start('payments')
  const paymentAt = Date.now()
  const callbacks = await batch(async d => {
    const order = orders.find(o => o.gameId === d.gameId)
    assert(order && order.amountAgorot > 0 && order.provider === 'mock' && order.paymentStatus === 'PENDING')
    assert(opened.includes(order.id))
    for (const reply of starts[drafts.indexOf(d)]) if (reply.ok)
      assert.equal(new URL(reply.checkoutUrl).searchParams.get('orderId'), order.id)
    const raw = JSON.stringify({ orderId: order.id, eventId: 'synthetic-' + order.id, kind: 'PAID',
      amountAgorot: order.amountAgorot, currency: order.currency })
    const sign = { 'x-mock-signature': payment.sign(raw) }
    return Promise.all(Array.from({ length: double ? 2 : 1 }, () =>
      handlePaymentWebhook(c, raw, sign).catch(e => ({ status: e.code ?? e.name }))))
  })
  summary.paymentMs = Date.now() - paymentAt
  summary.callbackFailures = callbacks.flat().filter(r => r.status !== 200).map(r => r.status)
  summary.acknowledged = callbacks.flat().filter(r => r.status === 200).length
  summary.paid = await db.game.count({ where: { id: { in: ids }, status: 'PAID', paidAt: { not: null } } })
  summary.events = await db.paymentEvent.count({ where: { orderId: { in: orders.map(o => o.id) } } })
  summary.jobs = await db.generationJob.count({ where: group })
  const owners = [...new Set(orders.map(o => o.userId))]
  summary.familyChildren = await db.familyChild.count({ where: { ownerId: { in: owners } } })
  summary.uniqueBindings = new Set((await db.game.findMany({
    where: { id: { in: ids }, familyChildId: { not: null } }, select: { familyChildId: true }
  })).map(g => g.familyChildId)).size
  console.log(JSON.stringify(summary))
  assert.equal(summary.acknowledged, size * (double ? 2 : 1))
  assert.equal(summary.paid, size)
  assert.equal(summary.events, size)
  assert.equal(summary.jobs, 0)
  assert.equal(owners.length, summary.accounts)
  assert.equal(summary.familyChildren, size)
  assert.equal(summary.uniqueBindings, size)
  for (const pair of callbacks) {
    assert.equal(pair.filter(r => r.body === 'ok').length, 1)
    assert.equal(pair.filter(r => r.body === 'duplicate event ignored').length, double ? 1 : 0)
  }
  stage = 'evidence'
  await batch(async d => {
    await boards(d)
    const pin = await image26EnrollmentOf(db, d.gameId)
    if (d.level === 'detectives') {
      const { detectiveSourceScopeOf, detectiveFamilyV2Of } = require('../../src/services/generation/source-family-scope')
      const { QA_SPARES_SHA256, QA_FLOWERS_SHA256 } = require('../../content/detectives/spare-release')
      const expected = full ? QA_FLOWERS_SHA256 : QA_SPARES_SHA256
      assert.equal((await detectiveSourceScopeOf(db, d.gameId))?.sparePlacementSha256, expected)
      const selected = await detectiveFamilyV2Of(db, d.gameId)
      assert.equal(selected.sparePlacementSha256, d.world === 'journey' ? expected : undefined)
      const { resolveLocalPatchBoardsForGame } = require('../../src/services/generation/source-placement-release')
      const context = await resolveLocalPatchBoardsForGame(db, d.gameId, 13)
      assert.equal(context.primaryPlacement?.profile.placementId,
        full && d.world === 'journey' ? 'paris-flowers-v1' : undefined)
    }
    assert(pin?.trial === d.cohort && pin.world === d.world && pin.level === d.level && pin.source === 'face-crop-v1')
    const order = await db.order.findFirstOrThrow({ where: { gameId: d.gameId }, include: { events: true } })
    assert(order.paymentStatus === 'PAID' && order.paidAt && order.events.length === 1 && order.events[0].kind === 'PAID')
    // Read the actual rows before any family page can repair them on demand.
    const game = await db.game.findUniqueOrThrow({ where: { id: d.gameId }, include: {
      owner: { select: { email: true } }, childProfile: true, familyChild: true } })
    assert(game.ownerId === order.userId && game.owner.email === d.email)
    if (full) assert.equal(game.childProfileId, d.profileId)
    for (const child of [game.childProfile, game.familyChild])
      assert(child && !child.deletedAt && child.ownerId === order.userId && child.displayName === d.name)
    assert.equal(game.familyChildId, 'fam_' + createHash('md5').update('passport-family:' + d.gameId).digest('hex').slice(0, 20))
    assert.equal(await db.asset.count({ where: { id: game.childProfile.originalPhotoAssetId,
      ownerId: order.userId, type: 'ORIGINAL_PHOTO', visibility: 'PRIVATE' } }), 1)
  })
  // PAID is the durable queue. A generation job exists only after the worker claims a game.
  if (size === 3) {
    const others = (await db.game.findMany({ where: { id: { notIn: ids } }, select: { id: true } })).map(g => g.id)
    const pending = []
    for (let i = 0; i < size; i++) pending.push(await trial.run(drafts[0].cohort, () => nextPendingGame(c, { exclude: [...others, ...pending] })))
    assert.deepEqual(pending.sort(), ids.sort())
  }
  console.log('PASS', size)
}

function stop(error) {
  // Never print a URL, fixture identifiers, provider payload or database error text.
  console.error('FAIL', stage, /^[A-Z0-9_]{1,30}$/.test(error.code) ? error.code : error.name)
  process.exitCode = 1
}
if (process.send && process.argv[2] === '--worker') process.once('message', input => run(input).catch(stop))
else launch().catch(stop)

'use strict'
const assert = require('node:assert/strict')
const { createHash, randomBytes } = require('node:crypto')
const { AsyncLocalStorage } = require('node:async_hooks')
const { setTimeout: sleep } = require('node:timers/promises')
const { provider } = require('./paid-worlds-provider.cjs')
const context = new AsyncLocalStorage()
const log = console.log
let denied = 0
function deny() { denied++; throw Error('External service prohibited') }

async function run(db, count, mode, split) {
  const strict = mode?.startsWith('--strict-')
  const playerArt = mode?.startsWith('--player-art-three') === true
  const spareStop = mode === '--player-art-three-spare-stop'
  const exactQaTransport = mode === '--player-art-three-transport-qa-worlds'
  const gameView = mode === '--player-art-three-game-view'
  const wrongChild = mode === '--player-art-three-final-choice-hard-stop'
  const finalArt = wrongChild || mode === '--player-art-three-final-choice'
  const transportRecovery = mode === '--player-art-three-transport' || exactQaTransport
  const serialPlayerArt = mode === '--player-art-three-serial'
  const spares = exactQaTransport || gameView || finalArt ? [] : ['greatwall-v12-1', 'paris-detectives-hide-1', 'sweetworkshop-detectives-hide-3']
  const transportHides = [exactQaTransport ? 'giantlibrary-v12-1' : 'newyork-v12-1',
    'paris-detectives-hide-2', 'giantlibrary-detectives-hide-1']
  const painters = { active: 0, peak: 0, allWorldsAtFullWidth: false }
  // Simulate a provider whose first responses take time. The worker must
  // dispatch all nine itself. The latch never creates or advances a request.
  const firstBatch = Promise.withResolvers()
  const firstBatchTimeoutMs = 20_000
  let peakRssBytes = process.memoryUsage().rss
  const sharp = require('sharp')
  sharp.concurrency(1)
  sharp.cache({ memory: 64, files: 0, items: 20 })
  const photo = await sharp({ create: { width: 480, height: 480, channels: 3, background: '#335599' } }).png().toBuffer()
  const testers = Array.from({ length: count }, (_, i) => 'load' + i + '@example.invalid')
  // The existing fixture imports vi for an unrelated mock. Do not execute it.
  require.cache[require.resolve('vitest')] = { loaded: true, exports: { vi: Object.freeze({}) } }
  const settings = { APP_ENV: 'qa', EMAIL_PROVIDER: 'resend', OPENAI_API_KEY: 'synthetic-never-live', DATABASE_URL: process.env.DATABASE_URL, SEARCH_LEVEL_CHOICE: 'on', GENERATION_ENABLED: 'on', GENERATION_DAILY_CENTS: 1800,
    QA_AUTO_APPROVE: 'false', QA_DELIVER_WITH_PROBLEMS: 'false', PAYMENT_PROVIDER: 'mock', QA_WIZARD_MOCK: 'off',
    GENERATION_PROVIDER: 'openai', GENERATION_MODEL: 'gpt-image-2.6-sunburst', GENERATION_QUALITY: 'medium',
    LOCAL_PATCH_VISUAL_REVIEW: 'dual-high-v3', LOCAL_PATCH_LEAN: 'lean-v1', LOCAL_PATCH_PAINTER: 'sunburst-v1',
    LOCAL_PATCH_SPARE_SPOTS: 'v1', DETECTIVES_WINDOW_RELEASE: 'v1', STORAGE_PROVIDER: 'db',
    LOCAL_PATCH_PROMPT_RELEASE: 'v19', LOCAL_PATCH_IDENTITY_SOURCE: 'face-crop-v1', KINGDOM_GENERATION_RELEASE: 'v8',
    ALERT_EMAILS: 'ops@example.invalid', QA_IMAGE26_SYNTHETIC_SHA256: createHash('sha256').update(photo).digest('hex'),
    ...(playerArt ? { LOCAL_PATCH_IDENTITY_REVIEW: 'soft-v2', LOCAL_PATCH_PAINT_WIDTH: '3' } : {}),
    ...(gameView || finalArt ? { LOCAL_PATCH_PLAYER_ART_VIEW: finalArt
      ? require('../../src/domain/generation/player-art-faults').PLAYER_ART_FINAL_CHOICE_V3
      : require('../../src/domain/generation/player-art-faults').PLAYER_ART_GAME_VIEW } : {}) }
  // Same synthetic release as image26-wizard-product.test.ts. Larger batches model
  // concurrent independent three-seat cohorts in one DB, never a wider trial.
  if (playerArt) Object.assign(process.env, settings, {
    APP_URL: 'https://qa.findmeworlds.com', QA_IMAGE26_TRIAL: 'syntheticpaidworlds0', QA_TESTER_EMAILS: testers.join(',')
  })
  else require.cache[require.resolve('../../src/lib/env.ts')] = { loaded: true, exports: {
    env: () => ({ ...settings, QA_IMAGE26_TRIAL: context.getStore()?.trial }), flag: () => false, adminEmails: () => [],
    spendGuard: () => ({ appEnv: 'qa', realGeneration: true, testers }) } }
  const flow = require('../../src/services/create-flow.service')
  const { boardsOfWorlds } = require('../../src/services/world-catalog.service')
  const { chooseDraftChild } = require('../../src/services/family.service')
  const { DbStorage } = require('../../src/infra/storage/db')
  const { startCheckout, handlePaymentWebhook } = require('../../src/services/order.service')
  const { Prisma } = require('@prisma/client')
  const { MockPaymentProvider } = require('../../src/infra/payment/mock')
  const { LEGAL_VERSION } = require('../../src/domain/legal')
  const { image26EnrollmentOf } = require('../../src/services/generation/image26-enrollment')
  const appUrl = 'http://localhost:3000'
  const payment = new MockPaymentProvider(appUrl, randomBytes(32).toString('hex'))
  const opened = []
  const createCheckout = payment.createCheckout.bind(payment)
  payment.createCheckout = input => { opened.push(input.orderId); return createCheckout(input) }
  const c = { db, databaseUrl: settings.DATABASE_URL, storage: new DbStorage(db), appUrl, payment, analytics: { track() {} }, adminEmails: [],
    photoSafety: require('../../src/infra/photo-safety/types').mockPhotoSafety, visualReview: { request: deny },
    jobs: { enqueue: deny },
    pinDualVisualReview: true, dualVisualReviewRelease: require('../../src/services/generation/visual-review-release').DUAL_VISUAL_REVIEW_V3,
    leanRelease: require('../../src/services/generation/lean-release').LOCAL_PATCH_LEAN_RELEASE,
    localPatchPainter: require('../../src/services/generation/painter-release').LOCAL_PATCH_SUNBURST_PAINTER,
    detectivesWindowRelease: require('../../content/detectives/journey-window-release-v1').JOURNEY_WINDOW_RELEASE,
    detectivesOperationalRelease: require('../../src/domain/generation/detectives-operational-policy').DETECTIVES_OPERATIONAL_RELEASE,
    explorersOperationalRelease: require('../../src/domain/generation/explorers-operational-policy').EXPLORERS_OPERATIONAL_RELEASE,
    worldCostRule: require('../../src/services/generation/world-cost-rule').WORLD_COST_RULE }

  const { OpenAiAvatarProvider } = require('../../src/infra/generation/openai')
  const { OpenAiBackgroundReviews } = require('../../src/infra/generation/openai-background-review')
  const { qaWorkerJobs } = require('../../src/services/generation/qa-generation-worker')
  const { boardWizardBudgetOf, boardWizardWorldId } = require('../../src/services/generation/board-conditioned-wizard')
  const { PrismaWorldBudgetStore } = require('../../src/infra/db/prisma-world-budget-store')
  // First ten seats alternate version. Matrix totals are 3 / 2 / 2 / 3.
  const accounts = testers.map((email, slot) => {
    const version = playerArt ? slot === 0 ? 12 : 13 : slot % 2 ? 13 : 12
    const kingdom = playerArt ? slot === 2 || (slot === 0 && (exactQaTransport || gameView || finalArt)) : slot % 4 === 1 || slot % 4 === 2
    return { email, slot, trial: 'syntheticpaidworlds' + Math.floor(slot / 3),
      world: kingdom ? 'kingdom' : 'journey',
      level: version === 13 ? 'detectives' : 'explorers', version,
      wire: provider(slot, version, playerArt ? { refusals: spares[slot] ? [spares[slot]] : [], softPortrait,
        gameViewSeam: gameView && slot === 1,
        finalArt: finalArt ? wrongChild && slot === 2 ? 'wrong-child' : 'deliver' : undefined,
        serverFailureHide:transportRecovery ? transportHides[slot] : undefined,
        serverFailureTier:transportRecovery ? slot===2?'default':'flex' : undefined,
        refusalRounds: spareStop && slot === 0 ? 3 : 2 } : undefined),
      errors: {}, sent: 0, stage: 'draft', activePaints: 0, peakPaints: 0, paintStarts: 0, mailTags: [] }
  })
  if (split) {
    // Never put different processes in the same three-seat trial.
    if (split.lane === 0) accounts.splice(6)
    else accounts.splice(0, 6)
    count = accounts.length
    assert.equal(count, split.lane === 0 ? 6 : 4)
    await split.beforeCheckout()
  }
  globalThis.fetch = async (url, init) => {
    const account = context.getStore()
    if (!account) return deny()
    const painting = playerArt && init?.body instanceof FormData && init.body.get('quality') === 'high'
    if (painting) {
      painters.peak = Math.max(painters.peak, ++painters.active)
      account.peakPaints = Math.max(account.peakPaints, ++account.activePaints)
      account.paintStarts++
      peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss)
      if (accounts.every(item => item.activePaints === 3)) {
        painters.allWorldsAtFullWidth = true
        firstBatch.resolve()
      }
    }
    try {
      if (painting && !serialPlayerArt && account.paintStarts <= 3)
        await Promise.race([firstBatch.promise, sleep(firstBatchTimeoutMs, undefined, { ref: false })])
      return await account.wire.send(url, init)
    } finally {
      if (painting) {
        painters.active--
        account.activePaints--
      }
    }
  }
  const sentMail = new Map()
  Object.assign(c, {
    secret: randomBytes(32).toString('hex'), autoApprove: false, deliverWithProblems: false,
    opsEmails: [], alertEmails: spareStop || wrongChild ? ['ops@example.invalid'] : [],
    financeEmails: [], emailFallbackTo: null,
    email: { id: 'resend', send: async m => {
      const user = playerArt ? accounts.find(a => m.tag === 'admin-alert' ? m.subject.endsWith(a.id) : m.to === a.email)
        : context.getStore()
      assert(user && m.idempotencyKey)
      // An outbox write can retry after the mail was accepted. Model the mail
      // provider's contract and verify that one key always has the same body.
      const prior = playerArt && sentMail.get(m.idempotencyKey)
      if (prior) {
        assert.deepEqual(prior.message, m)
        return prior.receipt
      }
      user.sent++
      user.mailTags.push(m.tag)
      const receipt = { id: 'offline' + user.slot + '_' + user.sent }
      if (playerArt) sentMail.set(m.idempotencyKey, { message: m, receipt })
      return receipt
    } },
    avatars: new OpenAiAvatarProvider(settings.OPENAI_API_KEY, { model: settings.GENERATION_MODEL, quality: 'medium' }),
    backgroundReview: new OpenAiBackgroundReviews(settings.OPENAI_API_KEY, globalThis.fetch)
  })
  const crop = { x: .2, y: .2, w: .6, h: .6 }
  const warning = console.warn
  console.warn = () => {}
  console.info = () => {}
  console.error = () => {}
  try {
    // Before the measured phase: regular service calls, signed synthetic webhook,
    // distinct three-seat cohorts on a single database. No direct order writes.
    for (const a of accounts) await context.run(a, async () => {
      const draft = await flow.createDraft(c, null, 'he', { askSearchLevel: true, searchLevel: a.level })
      const { gameId, draftToken } = draft
      a.id = gameId
      assert((await chooseDraftChild(db, { ...draft, actorId: null, familyChildId: null,
        name: playerArt ? ['Tamar', 'Noam', 'Yuval'][a.slot] : 'Asterfixture', ageYears: 8, searchLevel: a.level })).ok)
      assert((await flow.attachPhoto(c, gameId, { buffer: photo, mimeType: 'image/png', crop })).ok)
      assert((await flow.selectWorlds(c, gameId, [a.world])).ok)
      a.stage = 'checkout'
      const checkout = await startCheckout(c, { gameId, email: a.email, currency: 'ILS', legalVersion: LEGAL_VERSION,
        access: { draftToken, userId: null } })
      assert(checkout.ok)
      const order = await db.order.findFirstOrThrow({ where: { gameId } })
      const raw = JSON.stringify({ eventId: 'paid-' + order.id, orderId: order.id, kind: 'PAID',
        amountAgorot: order.amountAgorot, currency: order.currency })
      const paid = await handlePaymentWebhook(c, raw, { 'x-mock-signature': payment.sign(raw) })
      assert.deepEqual(paid, { status: 200, body: 'ok' })
      const pin = await image26EnrollmentOf(db, gameId)
      assert(pin?.trial === a.trial && pin.source === 'face-crop-v1')
      assert(pin.level === a.level && pin.version === a.version && pin.world === a.world)
      assert.equal(pin.kingdomRelease, a.world === 'kingdom' && a.version === 13 ? 'kingdom-generation/v8' : null)
      assert.equal(await db.gameScene.count({ where: { gameId, sceneVersion: a.version } }), 9)
      if (playerArt) {
        assert.equal(await require('../../src/services/generation/identity-source-release').playerArtReviewOf(db, gameId), 'player-art-review/v1')
        assert.equal(await require('../../src/services/generation/paint-width-release').readPaintWidth(db, gameId), 3)
        const { resolveLocalPatchBoardsForGame } = require('../../src/services/generation/source-placement-release')
        const placements = await resolveLocalPatchBoardsForGame(db, gameId, a.version)
        assert.equal(placements.spares.filter(item => item.release.profile.version === 'spare-placement/v2').length, 27)
        if (spares[a.slot]) {
          const spare = placements.spares.find(item => item.release.profile.hideId === spares[a.slot]).release
          const primary = placements.boards.find(board => board.board === spare.profile.boardId).hides.find(hide => hide.id === spare.profile.hideId)
          assert.equal(primary.left, spare.profile.originalCrop.left)
          assert.equal(primary.top, spare.profile.originalCrop.top)
          if (a.slot === 1) assert.deepEqual([primary.left, primary.top], [1040, 890])
          if (a.slot === 2) assert.deepEqual([primary.left, primary.top], [2144, 72])
        }
      }
      a.stage = 'paid'
    })
    assert.equal(opened.length, count)
    if (split) await split.paid()
    assert.equal(await db.game.count({ where: { status: 'PAID' } }), split ? 10 : count)
    const worlds = Object.fromEntries(Object.entries(Object.groupBy(accounts, a => a.world + '/' + a.version))
      .map(([name, assigned]) => [name, assigned.length]))
    log(JSON.stringify({ paid: count, worlds }))
    if (mode === '--outage') {
      assert.equal(denied, 0)
      return await context.run(accounts[0], () => require('./paid-worlds-outage.cjs').verify(c, accounts[0], settings))
    }
    if (mode === '--stop') {
      await stopDuringSend(c, accounts, qaWorkerJobs, boardWizardWorldId, PrismaWorldBudgetStore)
      return
    }
    if (mode === '--repeat') {
      await context.run(accounts[0], () => require('./paid-worlds-repeat.cjs').verify(c, accounts[0], qaWorkerJobs))
      assert.equal(denied, 0)
      return
    }
    const drill = strict ? await require('./paid-worlds-strict.cjs').begin({ c, context, accounts, mode, qaWorkerJobs }) : null
    const active = drill ? accounts.filter(a => a !== drill.target) : accounts
    const evidence = !strict && !playerArt && !split?.lane && !['--control','--smoke'].includes(mode) ? await require('./paid-worlds-conflicts.cjs').install(db, mode) : null
    if (split) {
      await split.armed()
      log(JSON.stringify({ lane: split.lane, count, start: Date.now() }))
    }
    const failuresBySite = {}
    let expiredClaim
    const observe = (site, error) => {
      const key = site + ' ' + (error.code ?? error.name) + (error.cause?.code ? '/' + error.cause.code : '')
      failuresBySite[key] = (failuresBySite[key] ?? 0) + 1
      const a = context.getStore()
      if (a) { a.errors[key] = (a.errors[key] ?? 0) + 1; a.lastDb = key }
    }
    const monitored = db.$extends({ query: { $allModels: { async $allOperations({ model, operation, args, query }) {
      try {
        const result = await query(args)
        const world = context.getStore()
        if (split && !expiredClaim && world && model === 'GenerationJob' && operation === 'updateMany' &&
            args.data.currentStep === 'local-patch' && args.data.status === 'RUNNING' && result.count === 1) {
          // Throw while the transaction callback is still active, after the
          // CAS. The same observed attempt must be claimable after rollback.
          expiredClaim = { slot: world.slot, attempts: args.where.attempts, retried: false }
          throw new Prisma.PrismaClientKnownRequestError('Synthetic claim transaction expired', {
            code: 'P2028', clientVersion: Prisma.prismaVersion.client })
        }
        if (expiredClaim && world?.slot === expiredClaim.slot && model === 'GenerationJob' && operation === 'updateMany' &&
            args.data.currentStep === 'local-patch' && args.data.status === 'RUNNING' && result.count === 1 &&
            args.where.attempts === expiredClaim.attempts) expiredClaim.retried = true
        return result
      }
      catch (e) {
        const subtype = model === 'AuditLog' ? args.data?.action : model === 'Asset' ? args.data?.type : undefined
        observe(model + '.' + operation + (subtype ? '.' + subtype : ''), e)
        throw e
      }
    } } } })
    c.db = new Proxy(monitored, { get(target, key) {
      if (key !== '$transaction') return Reflect.get(target, key)
      return async (...args) => {
        const site = (new Error().stack ?? '').replaceAll('\\','/').split('\n')
          .find(line => line.includes('/src/') && !line.includes('retry-write-conflict'))?.split('/').pop()
        try { return await target.$transaction(...args) }
        catch (e) { observe(site ?? 'transaction', e); throw e }
      }
    } })
    const start = Date.now()
    const summary = () => ({ seconds: Math.round((Date.now() - start) / 1000),
      stages: active.map(a => a.stage), charges: active.map(a => a.wire.charges.length) })
    const clock = setInterval(() => log(JSON.stringify(summary())), 30_000)
    try {
      const runAccount = a => context.run(a, async () => {
        const jobs = qaWorkerJobs(c, { mode: 'authorized-qa', commit: 'a'.repeat(40) }, async () => true)
        for (let turn = 0; turn < 150; turn++) {
          a.stage = 'run'
          try { await jobs.run(a.id, false) }
          catch (error) {
            a.stage = 'exception'
            const trace = (error.stack ?? '').replaceAll('\\','/').split('\n')
              .filter(l => l.includes('/src/')).slice(0, 4).map(l => l.split('/').pop())
            log(JSON.stringify({ slot: a.slot, turn, stage: a.stage, trace,
              code: error.code ?? error.name, cause: error.cause?.code, errors: a.errors }))
            throw error
          }
          const g = await db.game.findUniqueOrThrow({ where: { id: a.id }, include: { jobs: true, childProfile: true } })
          a.stage = g.status
          if (mode === '--control' || mode === '--identity') {
            log(JSON.stringify({ slot: a.slot, stage: g.status, job: g.jobs[0]?.status, reason: g.jobs[0]?.lastError?.match(/^board-wizard: [a-z-]+/)?.[0],
              charges: a.wire.charges.length, errors: a.errors, lastDb: a.lastDb }))
            assert.equal(g.status, 'TARGETS_GENERATING')
            return
          }
          if (g.status === 'READY') await jobs.deliver(a.id)
          if (g.status === 'DELIVERED') {
            assert.equal(g.childProfile.originalPhotoAssetId, null)
            const config = JSON.parse(g.configJson)
            assert.equal(config.scenes.length, 9)
            assert.deepEqual(config.scenes.map(scene => scene.slug).sort(), [...boardsOfWorlds([a.world])].sort())
            assert(config.scenes.every(s => s.targets.length === 3))
            assert.equal(await db.targetVariantAsset.count({ where: { targetInstance: { gameScene: { gameId: a.id } }, status: 'GENERATED' } }), 27)
            // A stored asset alone is not permission to publish it. The
            // product already verified the complete immutable proof on use.
            const variants = await db.targetVariantAsset.findMany({
              where: { targetInstance: { gameScene: { gameId: a.id } }, variant: 'A', status: 'GENERATED' },
              select: { id: true, assetId: true, attempts: true, ...(gameView || finalArt ? { judgeJson: true } : {}) }
            })
            const approvals = (await db.auditLog.findMany({
              where: { entityType: 'Game', entityId: a.id, actorType: 'SYSTEM', actorId: null, action: 'local-patch:published-by-policy' },
              select: { metaJson: true }
            })).map(row => JSON.parse(row.metaJson))
            assert.equal(variants.length, 27)
            for (const v of variants) assert(v.assetId && approvals.some(p => p.decision === 'allowed-by-policy' &&
              p.gameId === a.id && p.variantId === v.id && p.assetId === v.assetId && p.attempts === v.attempts))
            if (playerArt) assert.deepEqual(a.mailTags, ['game-ready'])
            else assert.equal(a.sent, 1)
            const world = boardWizardWorldId(a.id)
            const audit = await boardWizardBudgetOf(c).audit(world)
            assert.equal(audit.pendingRequestKeys.length,0)
            assert.equal(audit.unknownRequestKeys.length,transportRecovery?1:0)
            if(!transportRecovery) assert.equal(audit.reservedMicroUsd, 0)
            assert.equal(audit.held, false)
            assert.equal(audit.overCapMicroUsd, 0)
            const ledger = (await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(world)).snapshot
            if (playerArt && spares[a.slot]) {
              assert.equal(variants.filter(v => v.attempts === 3).length, 1)
              assert(variants.every(v => v.attempts <= 3))
              const choices = await db.auditLog.findMany({ where: { entityId: a.id, action: 'local-patch:spare-choice/v1' },
                select: { metaJson: true } })
              assert.equal(choices.length, 1)
              const decision = JSON.parse(choices[0].metaJson)
              assert.equal(decision.pairPolicy, 'distinct-material-spare-pair/v1')
              if (a.slot === 1) {
                const { PrismaRetainedPurchaseStore } = require('../../src/infra/db/prisma-retained-purchase-store')
                const { readSingleVisualReview } = require('../../src/domain/generation/single-visual-review')
                const { readSubjectQualityBundle } = require('../../src/domain/generation/subject-quality-bundle')
                const { SOURCE_NEIGHBOR_BUNDLE_VERSION } = require('../../src/domain/scene/local-patch-source-neighbors')
                const retained = new PrismaRetainedPurchaseStore(db)
                const verdicts = await Promise.all([decision.first, decision.second].map(async refusal => {
                  const bill = await retained.original(world, refusal.reviewRequestKey)
                  assert(bill)
                  const answer = readSingleVisualReview(JSON.parse(bill.bytes.toString()).raw)
                  assert(answer, 'retained Paris review has no readable assessment')
                  const sourceEnvelope = JSON.parse(answer.assessment)
                  assert.equal(sourceEnvelope.version, SOURCE_NEIGHBOR_BUNDLE_VERSION)
                  const bundle = readSubjectQualityBundle(JSON.stringify(sourceEnvelope.assessment))
                  assert(bundle, 'retained Paris review has no bound quality bundle')
                  const { hides } = JSON.parse(bundle.quality)
                  assert.equal(hides.length, 1)
                  assert.equal(hides[0].hideId, refusal.hideId)
                  return hides[0].verdict
                }))
                assert.equal(verdicts[0].severeSeam, 'fail')
                assert.equal(verdicts[1].groundContact, 'fail')
              }
              assert.equal(await db.auditLog.count({ where: { entityId: a.id, action: 'local-patch:board-spare-used/v1' } }), 1)
              assert.equal(variants.find(v => v.attempts === 3).id, decision.second.rowId)
              if (a.slot === 0) {
                const pairs = await db.auditLog.findMany({ where: { entityId: a.id, action: 'local-patch:player-art-pair/v1' },
                  select: { metaJson: true } })
                assert.equal(pairs.length, 1)
                const pair = JSON.parse(pairs[0].metaJson)
                assert.equal(pair.selectedAttempt, 1)
                assert(variants.some(v => v.attempts === 2 && v.assetId === pair.first.assetId))
              }
              assert.equal(ledger.requests.filter(r => r.scope === 'image' && r.requestKey.startsWith(spares[a.slot] + ':')).length, 3)
              if (a.slot === 2) {
                assert.equal(ledger.requests.filter(r => r.scope === 'image' && r.requestKey.startsWith('dragoncave-detectives-hide-1:')).length, 1)
                const retainedWindow = await db.targetVariantAsset.findFirst({ where: { variant: 'A', targetInstance: {
                  targetId: 'hide-1', gameScene: { gameId: a.id, sceneSlug: 'dragoncave' } } }, select: { judgeJson: true } })
                assert(JSON.parse(retainedWindow?.judgeJson ?? 'null')?.retainedWindow)
              }
            }
            if (playerArt) {
              a.reserved = a.wire.checkReceipts(ledger)
              if(transportRecovery){
                assert.equal(audit.reservedMicroUsd,a.reserved)
                assert(a.reserved>0)
                assert.equal(ledger.requests.filter(r=>r.scope==='image'&&r.requestKey.startsWith(transportHides[a.slot]+':')).length,1)
              }
            } else a.wire.check(ledger)
            if (gameView) {
              const { PLAYER_ART_GAME_VIEW } = require('../../src/domain/generation/player-art-faults')
              const hideId = ['giantlibrary-v12-1', 'amazon-detectives-hide-3', 'sweetworkshop-detectives-hide-2'][a.slot]
              const shots = variants.map(v => ({ row: v, receipt: JSON.parse(v.judgeJson ?? 'null') }))
              const shot = shots.find(x => x.receipt?.hide === hideId)
              assert(shot, 'the measured or reviewed regression hide must be published')
              assert.equal(shot.receipt.boardReview.dual.quality.playerArtContext, PLAYER_ART_GAME_VIEW)
              assert.equal(shot.receipt.qualityDisposition.state, 'acceptable')
              assert.equal(shot.row.attempts, a.slot === 0 ? 2 : 1)
              assert.equal(ledger.requests.filter(r => r.scope === 'image' && r.requestKey.startsWith(hideId + ':')).length, shot.row.attempts)
              if (a.slot === 0) {
                const choices = await db.auditLog.findMany({ where: { entityId: a.id, action: 'local-patch:player-art-pair/v1' } })
                assert.equal(choices.length, 1)
                const pair = JSON.parse(choices[0].metaJson)
                assert.equal(pair.selectedAttempt, 1)
                assert.equal(shot.row.assetId, pair.first.assetId)
              }
              if (a.slot === 1) {
                assert.equal(shot.receipt.compositionPermission, 'pending-game-view-review')
                assert(shot.receipt.seam.borderMeanDiff > 24)
              }
              if (a.slot === 2) assert.equal(shot.receipt.verdict.childComplete, 'pass')
            }
            if (finalArt) {
              const { comparePlayerArtSeams, gradePlayerArtSeam, PLAYER_ART_FINAL_CHOICE_V3 } = require('../../src/domain/generation/player-art-faults')
              const { FINAL_ART_CHOICE_ACTION, readFinalArtShot } = require('../../src/services/generation/player-art-final-receipt')
              const decisions = (await db.auditLog.findMany({ where: { entityId: a.id, action: FINAL_ART_CHOICE_ACTION } }))
                .map(row => JSON.parse(row.metaJson))
              const checked = async (hide, reason) => {
                const decision = decisions.find(d => d.hideId === hide)
                assert(decision)
                assert.equal(decision.reason, reason)
                const variant = variants.find(v => v.id === decision.variantId)
                assert.equal(variant.attempts, decision.attempts)
                const selected = await readFinalArtShot(db, decision, decision.selectedAttempt)
                assert.equal(variant.assetId, selected.assetId)
                assert.equal(ledger.requests.filter(r => r.scope === 'image' && r.requestKey.startsWith(hide + ':')).length, decision.attempts)
                const binding = approvals.find(p => p.variantId === variant.id)
                const { allowedDualPublication } = require('../../src/services/generation/local-patch-dual-publication')
                const { readQualityStage } = require('../../src/services/generation/local-patch-dual-evidence')
                const receipt = JSON.parse(variant.judgeJson)
                const proof = receipt.boardReview.dual.quality
                assert.equal(proof.playerArtContext, PLAYER_ART_FINAL_CHOICE_V3)
                assert.equal(await allowedDualPublication(db, { ...binding, judgeJson: variant.judgeJson }), true)
                const context = proof.playerArtContext
                proof.playerArtContext = undefined
                assert.equal(readQualityStage(proof, hide, a.version, true, true), null)
                assert.equal(await allowedDualPublication(db, { ...binding, judgeJson: JSON.stringify(receipt) }), false)
                proof.playerArtContext = context
                proof.playerArtSeam = { ...proof.playerArtSeam, borderMeanDiff: -1 }
                assert.equal(readQualityStage(proof, hide, a.version), null)
                assert.equal(await allowedDualPublication(db, { ...binding, judgeJson: JSON.stringify(receipt) }), false)
                return decision
              }
              if (a.slot === 0) {
                const selected = await checked('giantlibrary-v12-1', 'compare-primary-paints')
                assert.equal(selected.selectedAttempt, 1)
              }
              if (a.slot === 1) {
                const selected = await checked('amazon-detectives-hide-3', 'compare-primary-paints')
                const evidence = await Promise.all([1, 2].map(async n => JSON.parse((await readFinalArtShot(db, selected, n)).judgeJson)))
                for (const receipt of evidence) {
                  assert.equal(receipt.compositionPermission, 'pending-game-view-review')
                  assert(receipt.seam.borderMeanDiff > 24)
                }
                const compare = comparePlayerArtSeams(...evidence.map(receipt => gradePlayerArtSeam(receipt.seam)))
                assert.notEqual(compare, 0)
                assert.equal(selected.selectedAttempt, compare < 0 ? 1 : 2)
              }
              if (a.slot === 2) {
                const spare = decisions.find(d => d.reason === 'spare-failed')
                const original = decisions.find(d => d.reason === 'spare-unavailable')
                assert(spare && original && spare.hideId !== original.hideId)
                assert.equal(decisions.length, 2)
                assert.equal(spare.attempts, 3)
                assert(spare.selectedAttempt < 3)
                assert.equal(original.attempts, 2)
                assert.equal(await db.auditLog.count({ where: { entityId: a.id, action: 'local-patch:board-spare-used/v1' } }), 1)
                const { resolveLocalPatchBoardsForGame } = require('../../src/services/generation/source-placement-release')
                const resolved = await resolveLocalPatchBoardsForGame(db, a.id, a.version)
                const claim = resolved.spares.find(s => s.release.profile.hideId === spare.hideId)
                assert.equal(claim.choice.choiceSha256, spare.spareChoiceSha256)
                assert.equal(claim.restoredPrimary, true)
                const receipt = JSON.parse((await readFinalArtShot(db, spare, 3)).judgeJson)
                assert.equal(receipt.compositionPermission, 'pending-game-view-review')
                const { assertRestoredPlacement } = require('../../src/services/generation/__tests__/image26-restored-placement')
                assertRestoredPlacement(config, claim.release, await readFinalArtShot(db, spare, spare.selectedAttempt),
                  g.locale === 'he' ? 'he' : 'en')
                await checked(spare.hideId, 'spare-failed')
                await checked(original.hideId, 'spare-unavailable')
              }
            }
            return
          }
          const job = g.jobs[0]
          if (wrongChild && a.slot === 2 && job?.status === 'FAILED') {
            assert.equal(job.currentStep, 'local-patch:planner-no-path')
            assert.equal(job.lastError, 'NO_PATH EXHAUSTED_APPROVED_ROUTES sweetworkshop-detectives-hide-2=spent')
            assert(g.status !== 'READY' && !g.configJson)
            const choices = (await db.auditLog.findMany({ where: { entityId: a.id, action: 'local-patch:player-art-final-choice/v1' } }))
              .map(row => JSON.parse(row.metaJson))
            assert(choices.every(d => d.hideId !== 'sweetworkshop-detectives-hide-2'))
            const ledger = (await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(boardWizardWorldId(a.id))).snapshot
            assert.equal(ledger.requests.filter(r => r.scope === 'image' && r.requestKey.startsWith('sweetworkshop-detectives-hide-2:')).length, 2)
            a.wire.checkReceipts(ledger)
            await jobs.watch()
            await jobs.watch()
            assert.deepEqual([...a.mailTags].sort(), ['admin-alert', 'game-delayed'])
            a.stage = 'ALERTED'
            return
          }
          if (spareStop && a.slot === 0 && job?.status === 'FAILED') {
            assert.equal(job.currentStep, 'local-patch:planner-no-path')
            assert.equal(job.lastError, 'NO_PATH SPARE_ALREADY_REJECTED ' + spares[0])
            assert(g.status !== 'READY' && !g.configJson)
            const world = boardWizardWorldId(a.id)
            const ledger = (await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(world)).snapshot
            assert.equal(ledger.requests.filter(r => r.scope === 'image' && r.requestKey.startsWith(spares[0] + ':')).length, 3)
            a.wire.checkReceipts(ledger)
            await jobs.watch()
            await jobs.watch()
            assert.equal(a.mailTags.length, 2)
            assert.equal(a.mailTags.filter(tag => tag === 'admin-alert').length, 1)
            a.stage = 'ALERTED'
            return
          }
          if (turn < 4 || job?.status === 'FAILED' || a.wire.stats().errors.length)
            log(JSON.stringify({ slot: a.slot, turn, stage: g.status, job: job?.status,
              step: job?.currentStep, reason: job?.lastError?.match(/^board-wizard: [a-z-]+/)?.[0], counts: a.wire.stats(), delay: (job?.nextEligibleAt?.getTime() ?? Date.now()) - Date.now() }))
          if(transportRecovery&&job?.status==='FAILED'){
            const world=boardWizardWorldId(a.id)
            const budget=await boardWizardBudgetOf(c).audit(world)
            const why={}
            const recovery=await require('../../src/services/generation/subject-upgrade').openAdmittedInterruptions(c,a.id,why)
            const {backgroundRoundOfKey}=require('../../src/services/generation/continuity-background')
            const {structuredServerProof26}=require('../../src/services/generation/structured-server-recovery')
            const {localPatchPublicationGeometryHash}=require('../../src/services/generation/local-patch-publication-policy')
            const reserved=await Promise.all(budget.unknownRequestKeys.map(async key=>{
              const round=await backgroundRoundOfKey(db,a.id,world,key)
              const row=round&&await db.targetVariantAsset.findUnique({where:{id:round.intent.binding.variantId}})
              const receipt=JSON.parse(row?.judgeJson??'null')
              return {question:!!round,kind:round?.terminal?.kind,hasStructuredProof:!!await structuredServerProof26(c,a.id,world,key),
                state:row?.status,localReason:row?.lastError,review:receipt?.reviewState,marker:!!receipt?.reviewInterruption,
                geometry:row&&localPatchPublicationGeometryHash(row)===round.intent.binding.geometrySha256,
                authoredBinding:!!round?.intent.binding.authoredReviewBinding}
            }))
            log(JSON.stringify({fixtureTransportFailure:a.slot, reason:job.lastError, settled:budget.settledMicroUsd,
              reserved:budget.reservedMicroUsd, unknown:budget.unknownRequestKeys.length, pending:budget.pendingRequestKeys.length,
              recovery:recovery==='blocked'?why.reason:recovery.size, proof:reserved}))
          }
          assert(!a.wire.stats().errors.length && job?.status !== 'FAILED' && !['GENERATION_FAILED','MANUAL_REVIEW'].includes(g.status))
          await sleep(Math.max(50, (job?.nextEligibleAt?.getTime() ?? Date.now()) - Date.now() + 5))
        }
        throw Error('turn limit')
      })
      const results = []
      if (serialPlayerArt) {
        for (const account of active) results.push((await Promise.allSettled([runAccount(account)]))[0])
      } else results.push(...await Promise.allSettled(active.map(runAccount)))
      const failures = results.flatMap((r, i) => r.status === 'fulfilled' ? [] : [{
        slot: active[i].slot, code: r.reason.code ?? r.reason.name, mailTags: active[i].mailTags,
        trace: String(r.reason.stack ?? '').split('\n').filter(l => l.includes('/src/') || l.includes('paid-worlds-')).slice(0, 5)
          .map(l => l.replaceAll('\\', '/').split('/').pop()) }])
      const triggers = await db.auditLog.findMany({ where: {action: 'generation:trial26-purchases-stopped/v1'},select:{metaJson:true} })
      const stops = triggers.map(r => {
        const {kind, gameId} = JSON.parse(r.metaJson)
        return { kind, slot: accounts.findIndex(item => item.id === gameId) }
      })
      const points = evidence && await evidence()
      log(JSON.stringify({ ...summary(), failuresBySite, failures, stops, expiredClaim, ...points }))
      if (split) assert.equal(expiredClaim?.retried, true, 'same job claim recovered after an in-transaction expiry')
      if (points && mode !== '--identity') assert.deepEqual(points.missing, [])
      if (drill) await drill.finish(stops)
      else if (wrongChild) {
        assert.deepEqual(stops, [{ kind: 'NO_PATH', slot: 2 }])
        assert.deepEqual(accounts.map(account => account.stage), ['DELIVERED', 'DELIVERED', 'ALERTED'])
      } else if (spareStop) {
        assert.deepEqual(stops, [{ kind: 'NO_PATH', slot: 0 }])
        assert.deepEqual(accounts.map(account => account.stage), ['ALERTED', 'DELIVERED', 'DELIVERED'])
      } else assert.equal(stops.length, 0)
      assert.equal(failures.length, 0)
      assert.equal(denied, 0)
      if (!['--identity','--control'].includes(mode)) {
        const receipts = active.flatMap(item => item.wire.charges.map(charge => charge.receipt))
        const extraReceipts = (finalArt ? 10 : gameView ? 2 : playerArt && !exactQaTransport ? 14 : 0) + (transportRecovery ? active.length : 0)
        assert.equal(new Set(receipts).size, receipts.length)
        if (!spareStop && !wrongChild) assert.equal(receipts.length, 56 * active.length + extraReceipts)
        if (playerArt) {
          const peakPerGame = active.map(account => account.peakPaints)
          const selectedSpares = await db.auditLog.count({ where: {
            entityId: { in: active.map(account => account.id) }, action: 'local-patch:board-spare-used/v1',
          } })
          log(JSON.stringify({ playerArt: true, sequence: serialPlayerArt ? 'serial' : 'parallel',
            peakPaints: painters.peak, peakPerGame, allWorldsAtFullWidth: painters.allWorldsAtFullWidth, selectedSpares, peakRssBytes, syntheticProvider: true }))
          assert.deepEqual(peakPerGame, [3, 3, 3])
          if (serialPlayerArt) assert.equal(painters.peak, 3)
          else assert.equal(painters.allWorldsAtFullWidth, true, 'all three games must paint three hides at the same time')
        }
        const delivered = active.filter(account => account.stage === 'DELIVERED').length
        const stoppedGames = active.length - delivered
        const notices = stoppedGames ? active.flatMap(account => account.mailTags) : []
        log(JSON.stringify({ pass: true, worlds, delivered, approvedHides: delivered * 27,
          ...(stoppedGames ? { stoppedGames, operatorNotices: notices.filter(tag => tag === 'admin-alert').length,
            ownerNotices: notices.filter(tag => tag === 'game-delayed').length } : {}),
          paidReceipts: receipts.length,
          pending: 0, unknown: transportRecovery ? active.length : 0, reservedMicroUsd: active.reduce((sum,account)=>sum+(account.reserved??0),0),
          duplicatePosts: 0, blockedCalls: denied }))
      }
    } finally { clearInterval(clock) }
  } finally {
    console.warn = warning
    console.error = warning
  }
}

function softPortrait(body) {
  const { IDENTITY_FEATURES, SHEET_CHECKS } = require('../../src/domain/generation/identity-sheet-decision')
  assert.equal(body.response_format?.json_schema?.name, 'identity_sheet_soft_v1')
  assert.equal(body.response_format?.json_schema?.strict, true)
  assert.equal(body.store, false)
  return JSON.stringify({
    sourcePhoto: { visibility: 'clear', note: 'Synthetic test image' },
    features: Object.fromEntries(IDENTITY_FEATURES.map(key => [key, { source: 'synthetic', sheet: 'synthetic', match: 'same' }])),
    checks: Object.fromEntries(SHEET_CHECKS.map(key => [key, { severity: 'none', note: 'Synthetic test' }])),
    fixes: [], reason: 'The synthetic fixture matches.'
  })
}

// Inject a shared loss of spending authority at the final send boundary.
// The strict suites separately exercise a per-game HOLD.
async function stopDuringSend(c, accounts, qaWorkerJobs, worldId, BudgetStore) {
  const [a, b] = accounts
  const { stopQaTrial, qaTrialStopped } = require('../../src/services/generation/qa-trial-stop')
  const db = c.db
  const read = async seat => (await BudgetStore.forReadOnlyTransaction(db).read(worldId(seat.id))).snapshot.requests
  const original = c.avatars.createCharacter.bind(c.avatars)
  const waiting = new Set()
  const { promise, resolve, reject } = Promise.withResolvers()
  const timeout = setTimeout(() => reject(Error('Missing second pending request')), 90_000)
  let pending = 0
  c.avatars.createCharacter = async input => {
    const seat = context.getStore()
    assert(seat === a || seat === b)
    assert(!waiting.has(seat))
    waiting.add(seat)
    if (waiting.size === 2) {
      try {
        for (const account of waiting) {
          const rows = await read(account)
          assert.equal(rows.length, 1)
          assert(rows[0].state === 'pending' && rows[0].scope === 'identity')
          pending++
        }
        await stopQaTrial(db, a.trial, { kind: 'AUTHORITY' })
        assert(await qaTrialStopped(db, a.trial))
        for (const item of accounts) assert(await qaTrialStopped(db, a.trial, item.id))
        resolve()
      } catch (e) { reject(e) }
    }
    await promise
    return original(input)
  }
  const run = item => context.run(item, () =>
    qaWorkerJobs(c, { mode: 'authorized-qa', commit: 'a'.repeat(40) }, async () => true).run(item.id, false))
  try { await Promise.all([run(a), run(b)]) } finally { clearTimeout(timeout) }
  assert.equal(pending, 2)
  const stops = await db.auditLog.findMany({ where: { action: 'generation:trial26-purchases-stopped/v1' } })
  const reasons = stops.map(row => JSON.parse(row.metaJson))
  assert.deepEqual(reasons.filter(r => r.gameId === null), [{ kind: 'AUTHORITY', gameId: null }])
  // Explicit per-seat holds can coexist with the prior global stop if a worker
  // records its unresolved reservation after losing the right to send.
  for (const reason of reasons.filter(r => r.gameId !== null))
    assert(reason.kind === 'HOLD' && [a.id, b.id].includes(reason.gameId))
  assert.equal(await run(accounts[2]), false)
  assert.equal(await BudgetStore.forReadOnlyTransaction(db).read(worldId(accounts[2].id)), null)
  for (const item of [a,b]) {
    const rows = await read(item)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].state, 'unknown')
    assert(rows[0].reserveMicroUsd > 0)
  }
  const charges = accounts.reduce((sum, item) => sum + item.wire.charges.length, 0)
  assert.equal(charges, 0)
  assert.equal(denied, 0)
  log(JSON.stringify({ simulatedHold: true, scope: 'trial', cause: 'AUTHORITY', pendingBeforeStop: pending, charges, conservativelyHeld: 2 }))
}

module.exports = { run }

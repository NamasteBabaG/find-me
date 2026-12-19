'use strict'
const { strict: assert } = require('node:assert')
const { send } = require('./local-receipts.cjs')
const path = require('node:path')
const { createHash } = require('node:crypto')
assert.ok(process.send)
const url = new URL(process.env.DATABASE_URL)
assert.equal(url.protocol, 'postgresql:')
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.pathname, '/fm_offline')
assert.equal(url.searchParams.get('schema'), 'fm_replay')
assert.ok(process.env.FINDME_LOCAL_CLIENT.startsWith(path.join(process.cwd(), 'node_modules', '.findme-pg-')))
require('tsx/cjs')
// The application and its adapters must resolve the SAME generated Prisma runtime.
// A second SQLite runtime would reject a real Postgres P2002 at the instanceof check.
const clientPath = require.resolve(process.env.FINDME_LOCAL_CLIENT)
const { PrismaClient, Prisma } = require(clientPath)
require.cache[require.resolve('@prisma/client')] = require.cache[clientPath]
assert.equal(require('@prisma/client').Prisma.PrismaClientKnownRequestError, Prisma.PrismaClientKnownRequestError)
const { WorldBudget } = require('../../src/domain/generation/world-budget')
const { CasWorldBudgetRepository } = require('../../src/infra/db/world-budget-repository')
const { PrismaWorldBudgetStore } = require('../../src/infra/db/prisma-world-budget-store')
const { PrismaRetainedPurchaseStore } = require('../../src/infra/db/prisma-retained-purchase-store')
const { purchaseOnce } = require('../../src/services/generation/paid-operation')
const { request } = require('../../src/services/generation/__tests__/engine-replay/fixtures')
const db = new PrismaClient({ datasources: { db: { url: url.href } } })
const store = new PrismaWorldBudgetStore(db)
const retained = new PrismaRetainedPurchaseStore(db)
const needed = new Map([['paint', 130000], ['reviewA', 20000], ['reviewB', 20000]])
const budget = new WorldBudget(new CasWorldBudgetRepository(store), {
  resolveCapMicroUsd: async () => 6000000,
  resolveReservationPolicy: async (snapshot, input) => {
    if (snapshot.worldId !== 'tight') return null
    // A fixed test plan. Recompute its remaining tail INSIDE each CAS attempt.
    const counted = new Set(snapshot.requests.map(r => r.requestKey))
    let tail = 0
    for (const [key, price] of needed) if (input.requestKey !== key && !counted.has(key)) tail += price
    return { capMicroUsd: 6000000, reservationCapMicroUsd: 6000000 - tail, countedUnknownRequestKeys: new Set(['held']) }
  },
})
async function run({ world, key = 'image', cut, seed, different, guarded = false, now = 0, revoke = false }) {
  const scope = (key === 'image' || key === 'paint') ? 'image' : 'judge'
  const reserve = key === 'image' ? 150000 : needed.get(key) || 20000
  const crash = at => { if (cut === at) process.exit(77) }
  const ledger = {
    readRequest: budget.readRequest.bind(budget), markUnknown: budget.markUnknown.bind(budget),
    reserve: async (...args) => {
      const result = await budget.reserve(...args)
      if (result.acquired) crash('afterReserve')
      return result
    },
    settle: async (...args) => {
      const result = await budget.settle(...args)
      crash('afterSettle')
      return result
    },
  }
  const records = {
    get: retained.get.bind(retained),
    put: async (...args) => { await retained.put(...args); crash('afterRetain') },
  }
  if (seed) {
    assert.equal(world, 'tight')
    assert.equal(await store.insertIfAbsent(world, { worldId: world, requests: [
      request('settled', 5670000, 'settled'), request('pending', 50000, 'pending'), request('held', 100000, 'unknown'),
    ] }), true)
  }
  const payload = {
    worldId: world, requestKey: guarded ? 'offline-v2:' + key : key, scope, reserveMicroUsd: reserve,
    operationFingerprint: createHash('sha256').update(world + '/' + key + '/' + !!different).digest('hex'),
    buy: async () => {
      const { amount, result } = await send(world, key, () => crash('afterCharge'))
      if (cut === 'unpriced') return { bytes: Buffer.from(result), unknownReason: 'unpriced-receipt' }
      if (cut === 'late') await db.replayIntent.updateMany({ where: { worldId: world }, data: { revoked: true } })
      return { bytes: Buffer.from(result), evidence: { providerNamespace: 'local-test',
        providerRequestId: world + '-' + key, usageId: world + '-' + key, rawUsage: { count: 1 },
        model: 'stand-in', amountMicroUsd: amount, costBasis: 'provider-billed' } }
    },
  }
  let result
  if (seed) result = { kind: 'seeded' }
  else if (guarded) {
    const { guardedPurchase } = require('../../src/services/generation/decision-replay/dispatch')
    const { buy, ...base } = payload
    const intent = { ...base, epoch: 1, policy: 'synthetic-only', checkAt: 30, deadline: 90 }
    const id = { worldId: world, requestKey: intent.requestKey }
    if (revoke) await db.replayIntent.updateMany({ where: id, data: { revoked: true } })
    const gate = {
      prepare: async i => { await db.replayIntent.createMany({ data: [i], skipDuplicates: true }) },
      read: async i => {
        const row = await db.replayIntent.findUnique({ where: { worldId_requestKey: id } })
        if (!row) return 'ABSENT'
        if (Object.entries(i).some(([k, v]) => row[k] !== v)) return 'MISMATCH'
        return row.revoked || row.service ? 'REVOKED' : row.state
      },
      issue: async i => {
        if (now >= i.checkAt) return false
        const granted = await db.$transaction(async tx => {
          const snapshot = (await new PrismaWorldBudgetStore(tx).read(i.worldId))?.snapshot
          const held = snapshot?.requests.find(r => r.requestKey === i.requestKey)
          if (!held || held.scope !== i.scope || held.state !== 'pending' ||
              held.reserveMicroUsd !== i.reserveMicroUsd || held.operationFingerprint !== i.operationFingerprint) return false
          const lock = await tx.replayIntent.updateMany({
            where: { ...i, state: 'PREPARED', revoked: false, service: false }, data: { state: 'ISSUED' },
          })
          return lock.count === 1
        }, { isolationLevel: 'Serializable' }).catch(e => {
          if (e.code === 'P2034') return false // no permission on serialization conflict
          throw e
        })
        if (granted && cut === 'loseAck') return false // unknown receipt after a commit. Never grant on this path.
        if (granted) crash('afterPermission')
        return granted
      },
      close: async (i, expectedDigest) => {
        if (now < i.deadline) return false
        return db.$transaction(async tx => {
          const snapshot = (await new PrismaWorldBudgetStore(tx).read(i.worldId))?.snapshot
          const held = snapshot?.requests.find(r => r.requestKey === i.requestKey)
          const r = await new PrismaRetainedPurchaseStore(tx).get(i.worldId, i.requestKey)
          if (held?.state !== 'unknown' || held.operationFingerprint !== i.operationFingerprint ||
              (r?.payloadSha256 ?? null) !== expectedDigest || r?.evidence ||
              (r && (r.operationFingerprint !== i.operationFingerprint || !r.unknownReason))) return false
          const changed = await tx.replayIntent.updateMany({
            where: { ...i, state: 'ISSUED', revoked: false, service: false }, data: { service: true },
          })
          return changed.count === 1
        }, { isolationLevel: 'Serializable' })
      },
    }
    records.put = async (worldId, requestKey, record) => {
      // Revoke and retain serialize on the same grant. A late bill still settles,
      // while the asset must never be reintroduced into an erased scope.
      await db.$transaction(async tx => {
        const allowed = await tx.replayIntent.updateMany({
          where: { ...intent, state: 'ISSUED', revoked: false, service: false }, data: { state: 'ISSUED' },
        })
        if (allowed.count !== 1) return
        await new PrismaRetainedPurchaseStore(tx).put(worldId, requestKey, record)
      })
      crash('afterRetain')
    }
    result = await guardedPurchase({ ledger, store: records, gate,
      markUnknownIfPending: i => budget.markUnknown(i.worldId, i.requestKey, 'offline receipt unresolved', { onlyPending: true }),
    }, intent, buy, now)
  } else result = await purchaseOnce({ ledger, store: records }, payload)
  const facts = await budget.audit(world)
  return { kind: result.kind, blobs: cut === 'late' || world === 'unpriced' ? Number(!!await retained.get(world, payload.requestKey)) : undefined, checkAt: result.checkAt, deadline: result.deadline,
    services: guarded ? await db.replayIntent.count({ where: { worldId: world, service: true } }) : undefined,
    replayed: result.replayed, reserved: facts.reservedMicroUsd, exposure: facts.committedMicroUsd,
    pending: facts.pendingRequestKeys.length, unknown: facts.unknownRequestKeys.length }
}
function finish(receipt, code) { process.send(receipt, () => process.exit(code)) }
process.once('message', job => {
  run(job).then(r => finish(r, 0)).catch(e => {
    if (e.code === 'cap_exceeded') return finish({ kind: 'cap_exceeded' }, 0)
    const diagnostic = String(e.code || e.name).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36)
    finish({ kind: 'error', diagnostic }, 1)
  })
})
db.$connect().then(() => process.send({ kind: 'ready' })).catch(() => process.exit(2))

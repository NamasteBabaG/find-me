'use strict'
// Companion storage check for the older checkpoint path. The Image 2.6
// pipeline uses RetainedPurchase instead. No historical provider is invoked.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const sharp = require('sharp')
const hash = value => createHash('sha256').update(value).digest('hex')

async function verify(db) {
  const { withTransactionRetry } = require('../../src/infra/db/retry-write-conflict')
  const { PrismaBoardConditionedCheckpointStore: Store } = require('../../src/infra/db/board-conditioned-checkpoints')
  const { FIXED_SOURCE_SETTINGS: settings } = require('../../src/infra/generation/openai-fixed-source')
  const { BOARD_POSE_OBSERVER_SETTINGS: observer } = require('../../src/infra/generation/board-pose-observer')
  const { auditWorldBudget } = require('../../src/services/generation/world-budget')
  const worldId = 'offline-checkpoint-world', board = 'tokyo'
  const png = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: 'transparent' } }).png().toBuffer()
  const capture = {
    settings, sourceGroupKey: 'fixture:board-specific:tokyo',
    policy: { timeoutMs: 1000, reserveMicroUsd: 100_000, providerNamespace: 'synthetic:checkpoint',
      rateCard: { imageOutput: 32, id: 'fixture-rates', textInput: 5, imageInput: 8 } },
    promptSha256: hash('fixture prompt'), inputOrder: ['style', 'identity'],
    styleSha256: hash('fixture atlas'), identitySha256: hash('fixture identity')
  }
  const source = { kind: 'generated', png, pngSha256: hash(png), fingerprint: hash(JSON.stringify(capture)), capture,
    evidence: { providerNamespace: 'synthetic:checkpoint', providerRequestId: 'fixture-image', usageId: 'fixture-image-usage',
      rawUsage: { input_tokens: 5, output_tokens: 10, input_tokens_details: { text_tokens: 2, image_tokens: 3 } },
      model: settings.model, amountMicroUsd: 345, costBasis: 'conservative-upper-estimate' },
    modelProvenance: 'requested-endpoint-model-not-returned', audit: auditWorldBudget({ worldId, requests: [] }), semanticApproval: 'pending' }
  const measurement = { sheetSha256: source.pngSha256, fingerprint: hash('fixture observation'), status: 'ok',
    sources: ['front-peek', 'side-lean', 'wave-peek'].map((pose, i) => ({ slotId: 'tokyo-' + i, pose,
      eye: { x: 10 + i * 300, y: 50 }, chin: { x: 11 + i * 300, y: 70 },
      protectedFacePolygon: [{ x: i * 300, y: 40 }, { x: 30 + i * 300, y: 40 }, { x: 30 + i * 300, y: 69 }, { x: i * 300, y: 69 }] })),
    evidence: { ...source.evidence, providerRequestId: 'fixture-observer', usageId: 'fixture-observer-usage', model: observer.model } }
  const evidence = await require('./paid-worlds-conflicts.cjs').install(db, '--checkpoints')
  for (const [kind, data] of [['Source',source],['Measurement',measurement]]) {
    let attempts = 0
    await withTransactionRetry(db, async tx => {
      attempts++
      await new Store(tx)['put' + kind](worldId, board, data)
    }, { isolationLevel: 'Serializable' })
    assert.equal(attempts, 2)
    const store = new Store(db)
    await store['put' + kind](worldId, board, data)
    assert.deepEqual(await store['get' + kind](worldId, board), data)
  }
  const points = await evidence()
  assert.deepEqual(points.missing, [])
  const rows = await db.fileBlob.count()
  assert.equal(rows, 2)
  console.log(JSON.stringify({ ...points, rows, providerCalls: 0 }))
}

module.exports = { verify }

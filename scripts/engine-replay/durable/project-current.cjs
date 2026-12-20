'use strict'
// Project the immutable contract using the current candidate. The older
// run.cjs intentionally only characterizes a restricted diff from V1.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const contract = require('../contract.json')
assert.equal(process.argv[2], '--offline')
assert.equal(process.argv.length, 4)
assert.equal(contract.environment.realSpendAuthorizedMicroUSD, 0)
assert.equal(contract.environment.mode, 'OFFLINE_SYNTHETIC_ONLY')
const file = fs.readFileSync(path.join(__dirname, '../contract.json'), 'utf8')
assert.equal(createHash('sha256').update(file.replace(/\r\n/g,'\n')).digest('hex'),
  '58c0e99872e8f9239227e0ff6a04b25690abfc1c3bb2ffed741c1e8a8ed53896')
const out = fs.mkdtempSync(path.join(process.argv[3], 'findme-offline-'))
const env = { ...process.env, NODE_OPTIONS:'--require="'+path.join(__dirname,'../offline.cjs').replaceAll('\\','/')+'"',
  FINDME_REPLAY_BASIS:contract.basisCommit, FINDME_REPLAY_REPORT:path.join(out,'decisions.json'),
  FINDME_EGRESS_MARKER:path.join(out,'blocked'), TSX_DISABLE_CACHE:'1', NO_COLOR:'1', NEXT_TELEMETRY_DISABLED:'1' }
execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs','run',
  'src/services/generation/__tests__/engine-replay/report.test.ts','--maxWorkers=1'],
  { env,stdio:['ignore','pipe','inherit'] })
assert.ok(!fs.existsSync(env.FINDME_EGRESS_MARKER))
const data = JSON.parse(fs.readFileSync(env.FINDME_REPLAY_REPORT,'utf8'))
assert.equal(data.projections.length,4)
assert.deepEqual(Object.keys(data.selectors),contract.selectorProbes.map(s=>s.id))
assert.equal(data.matrix.comparisons,8192)
console.log(out)

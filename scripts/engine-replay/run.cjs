'use strict'
// node scripts/engine-replay/run.cjs --offline [existing output parent]
// Only the fixed synthetic contract is accepted. Never read .env or look up an order.
const { strict: assert } = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const contract = require('./contract.json')
assert.equal(process.argv[2], '--offline')
assert.ok(process.argv.length <= 4)
assert.equal(contract.environment.realSpendAuthorizedMicroUSD, 0)
assert.equal(contract.environment.mode, 'OFFLINE_SYNTHETIC_ONLY')
const root = path.resolve(__dirname, '../..')
assert.equal(process.cwd(), root)
const hash = createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'contract.json'), 'utf8').replace(/\r\n/g, '\n')).digest('hex')
assert.equal(hash, '58c0e99872e8f9239227e0ff6a04b25690abfc1c3bb2ffed741c1e8a8ed53896')
const basis = contract.basisCommit
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
git('merge-base', '--is-ancestor', basis, 'HEAD')
const suite = 'src/services/generation/__tests__/engine-replay'
git('diff', '--quiet', basis, '--', 'src', 'content', 'prisma', 'package.json', 'package-lock.json',
  'vitest.config.ts', 'tsconfig.json', ':(exclude)src/domain/generation/planner/**', ':(exclude)src/infra/generation/decision-replay/**',
  ':(exclude)src/services/generation/decision-replay/**', ':(exclude)' + suite + '/**')
assert.equal(fs.readdirSync(root).filter(n => n.startsWith('.env') && n !== '.env.example').length, 0)
const out = fs.mkdtempSync(path.join(process.argv[3] || require('node:os').tmpdir(), 'findme-offline-'))
const marker = path.join(out, 'blocked')
const env = {}
for (const [key, value] of Object.entries(process.env)) if (/^(path|pathext|systemroot|windir|systemdrive|temp|tmp|comspec|os|number_of_processors|processor_architecture)$/i.test(key)) env[key] = value
Object.assign(env, { NODE_OPTIONS: '--require="' + path.join(__dirname, 'offline.cjs').replaceAll('\\', '/') + '"',
  FINDME_REPLAY_BASIS: basis, FINDME_REPLAY_REPORT: path.join(out, 'decisions.json'), FINDME_EGRESS_MARKER: marker,
  TSX_DISABLE_CACHE: '1', NO_COLOR: '1', NEXT_TELEMETRY_DISABLED: '1', npm_config_offline: 'true' })
const run = (...args) => execFileSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const write = (name, obj) => fs.writeFileSync(path.join(out, name), JSON.stringify(obj, null, 2) + '\n', { flag: 'wx' })
for (const name of ['review', 'adapters', 'geometry']) {
  const receipt = JSON.parse(run(path.join(__dirname, 'v1-' + name + '.cjs')))
  assert.equal(receipt.networkAttempts, 0)
  if (name === 'review') assert.equal(receipt.passed, 30)
  write('v1-' + name + '.json', receipt)
}
try {
  console.log(run('node_modules/vitest/vitest.mjs', 'run', suite, '--maxWorkers=2'))
} catch (e) { console.error(e.stdout); throw e }
assert.ok(!fs.existsSync(marker))
const results = JSON.parse(fs.readFileSync(env.FINDME_REPLAY_REPORT, 'utf8'))
assert.equal(results.projections.length, 4)
assert.equal(Object.keys(results.selectors).length, contract.selectorProbes.length)
assert.equal(results.matrix.comparisons, 8192)
const summary = { basis, head: git('rev-parse', 'HEAD'), dirty: !!git('status', '--porcelain', '--untracked-files=normal'),
  contractSha256: hash, environment: 'offline, synthetic', physicalNetworkAttempts: 0, providerCost: 0,
  v1: 30, matrix: results.matrix, selectors: Object.keys(results.selectors),
  policyOnly: results.projections.map(p => ({ id: p.id, ...p.result })), infrastructureRuns: 0 }
write('summary.json', summary)
console.log(JSON.stringify(summary, null, 2), out)

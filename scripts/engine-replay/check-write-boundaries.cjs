'use strict'

// CI tripwire, not a substitute for running the database race. New
// transactions must use the shared DB-only replay boundary. In particular,
// never silence this check by wrapping an external dispatch in a retry.
const fs = require('node:fs')
const ts = require('typescript')
const assert = require('node:assert/strict')
const wrappers = new Set(['withTransactionRetry', 'retryDatabaseWrite', 'retryWriteConflict', 'retryImage26Checkout'])
const legacy = new Map([
  // The helper itself and a callback that is rebuilt from scratch in writeEvent.
  ['infra/db/retry-write-conflict.ts#withTransactionRetry', 1],
  ['services/generation/continuity-background.ts#writeRoundEventOnce', 1],
  // These default-isolation upload guards may screen a photo, emit an
  // alert or remove storage. Repeating an external action is unsafe.
  ['services/photo-safety.service.ts#guarded', 1],
  ['services/photo-safety.service.ts#underPhotoGuard', 1],
  ['services/photo-safety.service.ts#screenUpload', 2],
])
let sites = 0, files = 0
const errors = []
for (const path of fs.readdirSync('src', { recursive: true })) {
  const file = path.replaceAll('\\', '/')
  if (!/\.tsx?$/.test(file) || /__tests__|__mocks__|\.test\.|\.spec\./.test(file)) continue
  const source = fs.readFileSync('src/' + file, 'utf8')
  files++
  if (!/\$transaction|withTransactionRetry/.test(source)) continue
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  function check(call) {
    const name = call.expression.getText(tree)
    if (name === 'withTransactionRetry') { sites++; return }
    if (!name.endsWith('.$transaction')) return
    sites++
    let owner
    for (let p = call.parent; p; p = p.parent) {
      if (ts.isCallExpression(p) && wrappers.has(p.expression.getText(tree))) return
      if (!owner && ts.isFunctionLike(p) && p.name) owner = p.name.getText(tree)
    }
    const key = file + '#' + owner
    if (legacy.get(key) && !call.arguments[1]?.getText(tree).includes('Serializable')) {
      legacy.set(key, legacy.get(key) - 1)
      return
    }
    errors.push(file + ':' + (tree.getLineAndCharacterOfPosition(call.getStart()).line + 1))
  }
  function visit(node) {
    if (ts.isCallExpression(node)) check(node)
    ts.forEachChild(node, visit)
  }
  visit(tree)
}
assert(files > 0 && sites > 0)
assert.deepEqual(errors, [], 'Unreviewed database retry boundaries: ' + errors.join(', '))
console.log(JSON.stringify({ files, transactionSites: sites, unreviewed: errors.length }))

'use strict'
const { strict: assert } = require('node:assert')
const { createRequire } = require('node:module')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const tools = path.resolve(process.env.FINDME_LOCAL_TOOLS)
const local = createRequire(path.join(tools, 'package.json'))
function database(config) {
  assert.ok(config.host === '127.0.0.1' && config.database === 'fm_control' && config.schema === 'fm_experiment')
  // Config from the fresh lab only. No request, URL or pooled search path controls the schema.
  const schema = '"' + config.schema + '"'
  const pool = new (local('pg').Pool)({ ...config, max: 5, idleTimeoutMillis: 0, connectionTimeoutMillis: 4000 })
  pool.on('error', () => {}) // connections die during the deliberate restart
  const query = (sql, args) => pool.query(sql.replaceAll('LAB.', schema + '.'), args)
  const one = async (sql, args) => (await query(sql, args)).rows[0]
  const update = async (id, modify) => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const row = (await client.query('SELECT state FROM ' + schema + '.runs WHERE id=$1 FOR UPDATE', [id])).rows[0]
      assert.ok(row)
      const s = row.state
      const result = modify(s)
      const total = s.settled + s.reserved
      assert.ok(Number.isSafeInteger(total) && total >= 0 && total <= s.cap && s.reserved >= 0)
      assert.ok(!s.manifest || (s.approved.length === 27 && !s.revoked))
      if (!s.terminal) assert.ok(s.owner && s.deadline > 0)
      s.peak = Math.max(s.peak, total)
      await client.query('UPDATE ' + schema + '.runs SET state=$2 WHERE id=$1', [id,s])
      await client.query('COMMIT')
      return result
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e } finally { client.release() }
  }
  const state = async id => (await one('SELECT state FROM LAB.runs WHERE id=$1',[id]))?.state
  return { query, one, update, state, end: () => pool.end(), schema }
}
async function until(f, bound = 30000) {
  const deadline = Date.now() + bound
  do {
    const result = await f()
    if (result) return result
    await sleep(25)
  } while (Date.now() < deadline)
  throw Error('expired-wait')
}
function localOnly(ports) {
  // The SDK core also uses native gRPC. Its only address is the pinned loopback bridge.
  const socket = require('node:net').Socket.prototype
  const connect = socket.connect
  socket.connect = function (first) {
    const a = Array.isArray(first) ? first[0] : first
    if (a?.host === '127.0.0.1' && ports.includes(Number(a.port))) return connect.apply(this, arguments)
    if (typeof a?.path === 'string' && a.path.endsWith(process.ppid + '.pipe')) throw Error('no tsx IPC')
    throw Error('external-socket')
  }
  global.fetch = () => { throw Error('no-fetch') }
}
module.exports = { tools, local, database, sleep, until, localOnly }

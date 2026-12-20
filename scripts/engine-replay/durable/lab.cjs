'use strict'
const { strict: assert } = require('node:assert')
const { createHash, randomBytes } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawn } = require('node:child_process')
const { setTimeout: sleep } = require('node:timers/promises')
const { once } = require('node:events')
const net = require('node:net')
const deps = path.resolve(process.env.FINDME_LOCAL_TOOLS)
const minimal = {}
for (const [k,v] of Object.entries(process.env)) if (/^(path|pathext|systemroot|windir|systemdrive|temp|tmp|comspec|os|number_of_processors|processor_architecture|userprofile|localappdata|appdata|programfiles)$/i.test(k)) minimal[k] = v
const linux = process.platform === 'linux'
const context = linux ? 'default' : 'desktop-linux'
const docker = (...args) => execFileSync('docker', ['--context', context, ...args],
  { env: minimal, stdio: ['ignore', 'pipe', 'pipe'], timeout: 45000, encoding: 'utf8' }).trim()
const resource = s => /^[0-9a-f]{64}$/.test(s)
const ports = { pg: 5432, temporal: 7233 }
const running = new Map()
let network
let bridge
const pipes = new Set()
async function bridgeControl() {
  // Internal-only network. Only a local byte stream to this exact gRPC port.
  bridge = net.createServer(client => {
    const stream = spawn('docker', ['--context', context, 'exec', '-i', running.get('temporal'),
      'bash','-c','exec 3<>/dev/tcp/127.0.0.1/7233 || exit 1; cat <&3 & p=$!; cat >&3; kill $p'],
    { windowsHide: true, env: minimal, stdio: ['pipe','pipe','ignore'] })
    pipes.add(stream)
    stream.stdin.on('error', () => client.destroy())
    client.on('error', () => client.destroy())
    client.on('close', () => stream.stdin.end())
    stream.on('exit', () => { pipes.delete(stream); client.destroy() })
    stream.stdout.pipe(client).pipe(stream.stdin)
  })
  bridge.listen(0, '127.0.0.1')
  await once(bridge, 'listening')
}
const port = k => {
  if (k === 'temporal') return bridge.address().port
  const v = docker('port', running.get(k), ports[k] + '/tcp').match(/^127\.0\.0\.1:(\d+)$/)?.[1]
  assert.ok(v)
  return Number(v)
}
async function ready(p) {
  for (let i = 0; i < 125; i++) {
    const socket = net.createConnection({ host: '127.0.0.1', port: p, timeout: 300 })
    try { await Promise.race([once(socket, 'connect'), sleep(350).then(() => { throw Error() })]);return }
    catch { await sleep(150) } finally { socket.destroy() }
  }
  throw Error('listener-not-ready')
}
// A TCP listener exists while the postmaster is still replaying WAL. Probe
// from the same loopback address, database and role as the next worker.
// No job, payment, mutation or lease is retried by this startup check.
async function writable(store, wait = sleep) {
  const transient = new Set(['57P03', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT'])
  const deadline = Date.now() + 20_000
  for (let i = 0; i < 50 && Date.now() < deadline; i++) {
    try {
      const row = await store.one("SELECT NOT pg_is_in_recovery() AND current_setting('transaction_read_only') = 'off' AS writable")
      if (row?.writable === true) return
      if (row?.writable !== false) throw Error('invalid-postgres-probe')
    } catch (error) {
      if (!transient.has(error.code)) throw error
    }
    await wait(Math.min(500, 100 + 50 * i))
  }
  throw Error('postgres-not-writable')
}
async function up(k, db) {
  for (let i = 0; i < 35; i++) {
    try {
      // The Docker proxy can accept and close a socket before the backend
      // even binds. Wait for the actual service inside the container first.
      if (k === 'pg') docker('exec', running.get(k), 'pg_isready', '-q', '-t', '1',
        '-h', '127.0.0.1', '-U', 'postgres', '-d', db.database)
      else docker('exec', running.get(k), 'bash', '-c', 'true <>/dev/tcp/127.0.0.1/' + ports[k])
    } catch (error) {
      if (k === 'pg' && ![1, 2].includes(error.status)) throw error
      await sleep(300)
      continue
    }
    if (k === 'pg') {
      const probe = require('./local.cjs').database(db)
      try { await writable(probe) } finally { await probe.end() }
    }
    return
  }
  throw Error('backend-not-ready')
}
async function restart(k, db) {
  const before = port(k)
  docker('restart', '--timeout', '2', running.get(k))
  assert.equal(docker('inspect', '--format', '{{.State.Running}}', running.get(k)), 'true')
  assert.equal(port(k), before)
  await up(k, db)
}
async function start() {
  assert.equal(docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'),
    linux ? 'unix:///var/run/docker.sock' : 'npipe:////./pipe/dockerDesktopLinuxEngine')
  const image = docker('image', 'inspect', 'postgres:16', '--format', '{{.Id}}')
  assert.ok(/^sha256:[a-f0-9]{64}$/.test(image))
  const cli = path.join(deps, 'temporal')
  assert.equal(createHash('sha256').update(fs.readFileSync(cli)).digest('hex'),
    '0b7d64209a7783f271bddabfb2065bd6022c7137edbd7b0d9acab5f023509c7b')
  network = docker('network', 'create', '--internal', 'local-queue-' + randomBytes(8).toString('hex'))
  assert.ok(resource(network))
  assert.equal(docker('network', 'inspect', '--format', '{{.Internal}}', network), 'true')
  const opts = ['--pull=never']
  const key = randomBytes(32).toString('hex')
  minimal.POSTGRES_PASSWORD = key
  const free = net.createServer().listen(0, '127.0.0.1')
  await once(free, 'listening')
  const pgPort = free.address().port
  free.close()
  running.set('pg', docker('create', ...opts, '-p','127.0.0.1:' + pgPort + ':5432', '-e', 'POSTGRES_PASSWORD',
    '-e', 'POSTGRES_DB=fm_control', image))
  delete minimal.POSTGRES_PASSWORD
  running.set('temporal', docker('create', ...opts, '--network', network,
    '--entrypoint', '/bin/sh', image, '-c', 'chmod 755 /tmp/temporal && exec /tmp/temporal server start-dev --headless --db-filename /tmp/durable.db --ip 127.0.0.1 --port 7233'))
  assert.ok([...running.values()].every(resource))
  docker('cp', cli, running.get('temporal') + ':/tmp/temporal')
  for (const id of running.values()) docker('start', id)
  const db = { host: '127.0.0.1', port: port('pg'), database: 'fm_control', schema: 'fm_experiment', user: 'postgres', password: key }
  await bridgeControl()
  const temporal = port('temporal')
  await ready(db.port)
  await up('pg', db)
  await up('temporal')
  return { db, temporal }
}
function cleanup() {
  bridge?.close()
  for (const proc of pipes) proc.kill()
  for (const id of running.values()) if (resource(id)) docker('rm', '-f','-v', id)
  if (resource(network)) docker('network','rm', network)
}
module.exports = { minimal, start, restart, cleanup, deps, writable }

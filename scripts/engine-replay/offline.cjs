'use strict'
// Required in every replay process, including Vitest forks. No application env or network fallback.
if (process.env.FINDME_REPLAY_BASIS !== require('./contract.json').basisCommit) throw Error('offline guard missing')
const localPg = process.env.FINDME_LOCAL_CLIENT && /^postgresql:\/\/postgres:[a-f0-9]{64}@127\.0\.0\.1:\d+\/fm_offline\?schema=fm_replay&connection_limit=1&connect_timeout=6$/.test(process.env.DATABASE_URL || '')
if (Object.keys(process.env).filter(k => k !== 'DATABASE_URL' || !localPg).some(k => /DATABASE_URL|DIRECT_URL|API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET|PASSWORD/i.test(k)))
  throw Error('unexpected credentials')
const deny = () => {
  process.exitCode = 1
  require('node:fs').writeFileSync(process.env.FINDME_EGRESS_MARKER, 'unexpected network attempt')
  throw Error('network disabled in offline replay')
}
const allowed = a => localPg && a?.host === '127.0.0.1' && /^\d{1,5}$/.test(process.env.FINDME_INGRESS_PORT || '') &&
  String(a.port) === process.env.FINDME_INGRESS_PORT
global.fetch = deny
for (const module of ['node:http', 'node:https']) {
  const client = require(module)
  const request = client.request
  client.get = deny
  client.request = (a, cb) => module === 'node:http' && allowed(a) && a.path === '/fake' && a.method === 'POST'
    ? request(a, cb) : deny()
}
require('node:http2').connect = deny
const connect = require('node:net').Socket.prototype.connect
require('node:net').Socket.prototype.connect = function (first) {
  // tsx optionally looks for its local parent's named pipe. Decline IPC without counting it as TCP.
  const arg = Array.isArray(first) ? first[0] : first
  if (typeof arg?.path === 'string' && arg.path.endsWith(process.ppid + '.pipe'))
    throw Error('tsx IPC disabled')
  if (allowed(arg) && !arg.path) return connect.apply(this, arguments)
  return deny()
}
require('node:dgram').createSocket = deny
require('node:tls').connect = deny
const dns = require('node:dns')
for (const key of ['lookup', 'resolve', 'resolve4', 'resolve6']) dns[key] = dns.promises[key] = deny
// Vite asks DNS about localhost during initialization. Supply a literal without a resolver.
dns.promises.lookup = async name => name === 'localhost' ? { address: '127.0.0.1', family: 4 } : deny()
require('node:module').syncBuiltinESMExports()

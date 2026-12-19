'use strict'
// Parent process owns the only provider journal. Child processes receive a port, not its filename.
const http = require('node:http')
const fs = require('node:fs')
const { once } = require('node:events')
async function receipts(file, nonce) {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.headers['x-run'] !== nonce || req.url !== '/fake') {
      res.writeHead(403).end()
      return
    }
    let body = ''
    req.on('data', part => { body += part; if (body.length > 256) req.destroy() })
    req.on('end', () => {
      let parsed
      try { parsed = JSON.parse(body) } catch { res.writeHead(400).end(); return }
      const { world, key, pid } = parsed || {}
      if (![world, key].every(s => typeof s === 'string' && /^[a-zA-Z0-9-]{1,60}$/.test(s)) || !Number.isSafeInteger(pid)) {
        res.writeHead(422).end()
        return
      }
      const amount = world === 'truncated' && key === 'first' ? 150000 : world === 'tight' ? (key === 'paint' ? 130000 : 20000) : 48000
      fs.appendFileSync(file, JSON.stringify({ world, key, amount, pid }) + '\n', { flush: true })
      const payload = JSON.stringify({ amount, result: 'synthetic-' + key })
      res.writeHead(200, { 'content-length': Buffer.byteLength(payload), connection: 'close' })
      if (world === 'truncated') {
        res.write(payload.slice(0, 6))
        setTimeout(() => res.destroy(), 30)
      } else res.end(payload)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}
function send(world, key, onStatus) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('local transport incomplete'))
    const req = http.request({ method: 'POST', host: '127.0.0.1', port: Number(process.env.FINDME_INGRESS_PORT),
      path: '/fake', headers: { 'X-Run': process.env.FINDME_RUN_NONCE }, agent: false, timeout: 5000 }, res => {
      if (res.statusCode !== 200) { res.resume(); return fail() }
      onStatus()
      let body = ''
      res.on('data', s => { body += s })
      res.on('error', fail).on('aborted', fail).on('end', () => {
        if (!res.complete) return fail()
        try { resolve(JSON.parse(body)) } catch { fail() }
      })
    })
    req.on('error', fail).on('timeout', () => req.destroy())
    req.end(JSON.stringify({ world, key, pid: process.pid }))
  })
}
module.exports = { receipts, send }

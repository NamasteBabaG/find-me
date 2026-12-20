'use strict'
const { strict: assert } = require('node:assert')
const { fork } = require('node:child_process')
const { once } = require('node:events')
const { join } = require('node:path')
const fs = require('node:fs')
const { local, tools, database, until, sleep } = require('./local.cjs')
const lab = require('./lab.cjs')
// Crash only a child forked by this isolated lab. On Linux the Temporal
// runtime handles SIGTERM, and an open IPC listener or DB pool can keep
// that process alive indefinitely. An unavailable worker must really exit
// before we start a replacement or restart the database.
async function crashLabChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(10000) })
  child.kill('SIGKILL')
  await exited
}
async function bundle(out) {
  const { bundleWorkflowCode, DefaultLogger } = local('@temporalio/worker')
  const source = join(tools, 'fm-workflow.cjs')
  fs.copyFileSync(join(__dirname, 'workflow.cjs'),source)
  const { code } = await bundleWorkflowCode({ workflowsPath: source, logger: new DefaultLogger('ERROR') })
  const file = join(out,'workflow-bundle.cjs')
  fs.writeFileSync(file, code)
  return file
}
async function adapter(type, config, file, receive) {
  const queue = 'local-durable'
  const group = new Map()
  const faults = []
  let client, connection, store, stopping = false
  const check = () => { if (faults.length) throw Error(faults.join(',')) }
  const count = { killed: 0, restarts: 0 }
  async function worker(lane) {
    const p = fork(join(__dirname,'process.cjs'), [], { env: { ...lab.minimal, FINDME_LOCAL_TOOLS: tools }, silent: true })
    group.set(lane,p)
    p.stderr.resume()
    p.stdout.resume()
    p.once('exit', code => {
      if (group.get(lane) !== p || stopping) return
      group.delete(lane)
      if (code === 77) {
        count.killed++
        worker(lane).catch(() => faults.push('restart'))
      } else faults.push('process-' + code)
    })
    p.on('message', m => {
      if (m.ready) p.active = true
      if (m.failure) faults.push(m.failure + '-' + (m.location || 'worker'))
      if (m.event) receive(m.event).then(data => {
        if (p.connected) p.send({ ...data, reply: m.id })
      }).catch(() => { faults.push('receiver'); if (p.connected) p.send({ error: true, reply: m.id }) })
    })
    p.send({ ...config, adapter: type, queue, lane, bundle: file })
    await until(() => { check(); return p.active }, 20000)
  }
  async function start() {
    stopping = false
    store = database(config.db)
    await store.query('SELECT 1')
    if (type === 'temporal') {
      const { Client, Connection } = local('@temporalio/client')
      connection = await Connection.connect({ address:'127.0.0.1:' + config.temporal, connectTimeout:'15s' })
      client = new Client({connection})
    }
    await Promise.all(['a','b'].map(worker))
  }
  async function shutdown() {
    stopping = true
    const children = [...group.values()]
    group.clear()
    await Promise.all(children.map(crashLabChild))
    const oldClient=connection, oldDb=store
    connection=store=undefined
    await oldClient?.close()
    await oldDb?.end()
  }
  async function submit(id, job, due = Date.now()) {
    check()
    if (type === 'pg') return store.query('INSERT INTO LAB.tasks(id,job,due) VALUES ($1,$2,to_timestamp($3/1000.0)) ON CONFLICT DO NOTHING',[id, job, due])
    // Let the server release new admission workflows at their due time. The workflow
    // also rechecks the absolute deadline, including after replay.
    const delay = job.admissionOnly && due>Date.now() ? { startDelay:Math.max(1,due-Date.now()) } : {}
    return client.workflow.start('resume',{ workflowId:id,taskQueue:queue,args:[job,due],
      workflowExecutionTimeout:'120s',...delay })
  }
  async function armed(id) {
    if (type === 'pg') return !!await store.one('SELECT id FROM LAB.tasks WHERE id=$1 AND due>clock_timestamp()',[id])
    const history = await client.workflow.getHandle(id).fetchHistory()
    return history.events.some(e => !!e.timerStartedEventAttributes)
  }
  return { start, submit, shutdown, check, count, armed,
    get db(){ return store },
    ready: () => { check();return [...group.values()].filter(p => p.active).length === 2 },
    replaceIdle: async () => {
      const p = group.get('b')
      group.delete('b')
      await crashLabChild(p)
      await worker('b')
    },
    restart: async () => {
      await shutdown()
      await lab.restart(type, config.db)
      count.restarts++
      await start()
      return Date.now()
    },
    idle: async ids => {
      if (type === 'pg') await until(async () => { check();return !(await store.one('SELECT 1 FROM LAB.tasks LIMIT 1')) })
      else {
        await Promise.all(ids.map(id => client.workflow.getHandle(id).result()))
        await sleep(5)
      }
    },
  }
}
module.exports = { bundle, adapter, crashLabChild }

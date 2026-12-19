'use strict'
const { strict: assert } = require('node:assert')
const { local, database, sleep, localOnly } = require('./local.cjs')
const { advanceCase } = require('./steps.cjs')
const { randomUUID } = require('node:crypto')
const replies = new Map()
process.on('message', msg => {
  if (msg.reply) {
    replies.get(msg.reply)?.(msg)
    replies.delete(msg.reply)
  }
})
async function provider(event) {
  const id = randomUUID()
  const response = new Promise(resolve => replies.set(id, resolve))
  process.send({ id, event })
  const result = await response
  if (result.die) process.exit(77)
  assert.ok(!result.error)
  return result
}
async function start({ db, temporal, adapter, bundle, queue, lane }) {
  const store = database(db)
  const token = lane + '-' + process.pid
  await store.query('SELECT 1')
  localOnly([db.port, temporal])
  const advance = async job => advanceCase(store, job, token, provider)
  if (adapter === 'temporal') {
    const { NativeConnection, Worker, Runtime, DefaultLogger } = local('@temporalio/worker')
    Runtime.install({ logger: new DefaultLogger('ERROR') })
    const connection = await NativeConnection.connect({ address: '127.0.0.1:' + temporal })
    const admit = async job => {
      assert.ok(job.admissionOnly && (await store.state(job.id))?.kind==='load')
      return advanceCase(store,job,token,async()=>{ throw Error('admission-is-unpaid') })
    }
    const worker = await Worker.create({ connection, taskQueue: queue, workflowBundle: { codePath: bundle },
      activities: { advance, admit }, maxConcurrentActivityTaskExecutions: 1, maxConcurrentWorkflowTaskExecutions: 12, maxConcurrentLocalActivityExecutions: 4,
      // Poll workflow transitions concurrently, without spending more on provider work.
      maxCachedWorkflows: 64, maxConcurrentActivityTaskPolls: 1, maxConcurrentWorkflowTaskPolls: 8,
      nonStickyToStickyPollRatio: 0.5 })
    const running = worker.run()
    process.send({ ready: true })
    await running
  } else {
    assert.equal(adapter,'pg')
    process.send({ ready: true })
    for (;;) {
      const task = await store.one(`UPDATE LAB.tasks SET lease=clock_timestamp()+interval '2 seconds', owner=$1, attempt=attempt+1
        WHERE id=(SELECT id FROM LAB.tasks WHERE due<=clock_timestamp() AND (lease IS NULL OR lease<=clock_timestamp())
        ORDER BY due,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id,job,attempt`, [token])
      if (!task) { await sleep(18); continue }
      assert.ok(task.attempt <= 100)
      const due = await advance(task.job)
      if (due) await store.query('UPDATE LAB.tasks SET due=to_timestamp($3/1000.0), lease=NULL,owner=NULL WHERE id=$1 AND owner=$2', [task.id,token,due])
      else await store.query('DELETE FROM LAB.tasks WHERE id=$1 AND owner=$2',[task.id,token])
    }
  }
}
process.once('message', m => start(m).catch(e => {
  const location = e.stack?.split('\n').find(l => /steps.cjs:|process.cjs:|local.cjs:/.test(l))?.match(/[a-z]+\.cjs:\d+/)?.[0]
  process.send({ failure: String(e.code || e.name).slice(0,30), location }, () => process.exit(2))
}))

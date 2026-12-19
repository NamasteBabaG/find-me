'use strict'
// Deterministic workflow. Never send pixels, PG credentials or provider data into history.
const { proxyActivities, proxyLocalActivities, sleep } = require('@temporalio/workflow')
const { advance } = proxyActivities({
  startToCloseTimeout: '4s',
  retry: { maximumAttempts: 6, initialInterval: '100ms', maximumInterval: '1s' },
})
// Admission is one idempotent DB transaction without any provider calls. Running
// it locally avoids a round trip through a second queue for every admission.
const { admit } = proxyLocalActivities({ startToCloseTimeout:'4s', retry:{maximumAttempts:3} })
exports.resume = async function resume(job, due) {
  for (let i = 0; i < 100; i++) {
    const remaining = due - Date.now()
    if (remaining > 0) await sleep(remaining)
    due = job.admissionOnly ? await admit(job) : await advance(job)
    if (!due) return
  }
  throw new Error('excessive turns')
}

/** Standalone QA process. No default start and no credential file loader. */
async function qaWorkerMain() {
  const args = process.argv.slice(2);
  const stop = new AbortController();
  const drain = () => stop.abort();
  process.on('SIGINT', drain);
  process.on('SIGTERM', drain);
  // Some existing service diagnostics include raw errors or game IDs. The
  // standalone process emits only its own allowlisted events and counts.
  const write = (event: unknown) => process.stdout.write(JSON.stringify(event) + '\n');
  const silence = () => undefined;
  Object.assign(console, { log: silence, info: silence, debug: silence, warn: silence, error: silence });
  try {
    const { qaWorkerCommand } = await import('../src/services/generation/qa-worker-gate');
    if (!await qaWorkerCommand(args)) {
      write({ kind: 'refused' });
      process.exitCode = 2;
      return;
    }
    const { startQaGenerationWorker } = await import('../src/services/generation/qa-generation-worker');
    const result = await startQaGenerationWorker(args, stop.signal, (event, count) => {
      write(['standby', 'unavailable', 'scope-unverified'].includes(event) ? { event, retrySeconds: count } : { event, count });
    });
    write(result);
    if (result.kind === 'refused') process.exitCode = 2;
  } catch (error) {
    write({ kind: error instanceof Error && error.message === 'QA_WORKER_SCOPE_UNVERIFIED' ? 'scope-unverified' : 'unavailable' });
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', drain);
    process.off('SIGTERM', drain);
  }
}
void qaWorkerMain();

import { setTimeout as wait } from 'node:timers/promises';

export type WorkerEvent = 'active' | 'discovery-failed' | 'turn-failed' | 'delivery-failed' |
  'turn-complete' | 'delivery-complete' | 'skipped' | 'lease-lost' | 'draining' | 'stopped' |
  'standby' | 'unavailable' | 'scope-unverified' | 'watch-failed' | 'collection-failed' | 'traffic-drain';
export type WorkerReport = (event: WorkerEvent, count?: number) => void;
export type QaWorkerJobs = {
  /** Independent, read/reconcile-only lanes. Neither occupies an image turn. */
  watch?(): Promise<void>;
  collect?(): Promise<void>;
  discover(): Promise<{ generation: string[]; recovery: string[]; notices: string[]; failures: number }>;
  run(gameId: string, recovery: boolean): Promise<void | false>;
  deliver(gameId: string): Promise<void | false>;
};
export type DiscoveryHealth = { ok: boolean; active: readonly string[] };
type Ownership = { renew(scan?: DiscoveryHealth): Promise<boolean>; release(): Promise<void>; forget?(id: string): void };
type Clock = { now(): number; pause(ms: number, signal: AbortSignal): Promise<void> };
const realTime: Clock = {
  now: () => performance.now(),
  async pause(ms, signal) {
    try { await wait(ms, undefined, { signal }); }
    catch (error) { if (!signal.aborted) throw error; }
  },
};
const MINUTE = 60_000;

type SessionResult = 'refused' | 'standby' | 'unavailable' | 'lease-lost' | 'stopped';

/** An authorized process may restart before the preceding lease expires.
 * Re-enter through the full admission path on every attempt. Never race a
 * prior session's drain or treat a lost acknowledgement as task failure. */
export async function superviseQaWorker(attempt: () => Promise<SessionResult>, signal: AbortSignal,
    report: WorkerReport, clock = realTime): Promise<'refused' | 'stopped'> {
  let delay = 10_000;
  while (!signal.aborted) {
    const started = clock.now();
    const result = await attempt().catch(error => error instanceof Error && error.message === 'QA_WORKER_SCOPE_UNVERIFIED'
      ? 'scope-unverified' as const : 'unavailable' as const);
    if (result === 'refused' || result === 'stopped') return result;
    if (signal.aborted) break;
    if (clock.now() - started >= MINUTE) delay = 10_000;
    report(result === 'unavailable' || result === 'scope-unverified' ? result : 'standby', delay / 1000);
    await clock.pause(delay, signal);
    delay = Math.min(MINUTE, delay * 2);
  }
  return 'stopped';
}

/** One supervisor per QA schema. Admission is bounded, and slow turns do not
 * block the next round or prevent recovery of an unrelated ready notice. */
export async function runQaWorkerLoop(jobs: QaWorkerJobs, ownership: Ownership, signal: AbortSignal,
    report: WorkerReport, clock = realTime) {
  const running = new Map<string, Promise<void>>();
  const checks = new Map<'watch' | 'collect', Promise<void>>();
  let nextCheck = 0;
  const check = (lane: 'watch' | 'collect') => {
    const run = jobs[lane];
    if (!run || signal.aborted || checks.has(lane)) return;
    checks.set(lane, Promise.resolve().then(() => signal.aborted ? undefined : run())
      .catch(() => report(lane === 'watch' ? 'watch-failed' : 'collection-failed'))
      .finally(() => { checks.delete(lane); }));
  };
  let next = 0, failures = 0, recoveryCursor = 0;
  const start = (id: string, lane: 'generation' | 'recovery' | 'delivery') => {
    if (signal.aborted || running.has(id) || running.size >= 3) return;
    const delivery = lane === 'delivery';
    const task = Promise.resolve().then(async () => {
      if (signal.aborted) return;
      const done = delivery ? await jobs.deliver(id) : await jobs.run(id, lane === 'recovery');
      if (done === false) ownership.forget?.(id);
      report(done === false ? 'skipped' : delivery ? 'delivery-complete' : 'turn-complete');
    }).catch(() => {
      ownership.forget?.(id);
      report(delivery ? 'delivery-failed' : 'turn-failed');
    })
      .finally(() => { running.delete(id); });
    running.set(id, task);
  };
  try {
    report('active');
    while (!signal.aborted) {
      if (!await ownership.renew()) { report('lease-lost'); return 'lease-lost'; }
      if (signal.aborted) break;
      // A discovery backoff or three occupied slots cannot disable monitoring
      // or consume the retention window of an already submitted question.
      if (clock.now() >= nextCheck) {
        nextCheck = clock.now() + MINUTE;
        check('watch');
        check('collect');
      }
      if (clock.now() >= next) {
        const result = await jobs.discover().catch(() => null);
        if (signal.aborted) break;
        // Discovery can wait for the pool. An expired scheduler must never
        // authorize a turn from a snapshot it read before losing ownership.
        const active = result ? [...result.generation, ...result.recovery, ...running.keys()] : [];
        if (!await ownership.renew({ ok: result?.failures === 0, active })) {
          report('lease-lost'); return 'lease-lost';
        }
        if (signal.aborted) break;
        if (result) {
          const ordinary = new Set(result.generation);
          const parked = result.recovery.filter(id => !ordinary.has(id) && !running.has(id));
          for (const id of result.notices) start(id, 'delivery');
          if (parked.length) start(parked[recoveryCursor++ % parked.length]!, 'recovery');
          for (const id of ordinary) start(id, 'generation');
          for (const id of parked) start(id, 'recovery');
        }
        if (!result || result.failures) {
          report('discovery-failed', result?.failures ?? 1);
          failures = Math.min(4, failures + 1);
        } else failures = 0;
        // No immediate retries of effects. The product's nextEligibleAt,
        // parked wakes, claim ages and outbox retry windows still apply.
        next = clock.now() + (failures ? Math.min(300_000, 30_000 * 2 ** failures) : MINUTE);
      }
      await clock.pause(20_000, signal);
    }
    return 'stopped';
  } finally {
    report('draining', running.size);
    // Withdraw readiness immediately. Keep the same scheduler fence while a
    // cooperative product turn drains, which can outlast one 120s lease.
    const drained = new AbortController();
    const pending = Promise.allSettled([...running.values(), ...checks.values()]).then(() => drained.abort());
    while (await ownership.renew({ ok: false, active: [] }).catch(() => false)) {
      if (drained.signal.aborted) break;
      await clock.pause(20_000, drained.signal);
      if (drained.signal.aborted) break;
    }
    await pending;
    await ownership.release();
    report('stopped');
  }
}

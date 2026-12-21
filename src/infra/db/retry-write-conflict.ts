import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma, type PrismaClient } from "@prisma/client";
import { sqlTable } from "./sql-table";
import { generationAdmissionTimeout } from "./generation-admission";

// The trial's daily spending check reads other games' ledgers, assets,
// receipts and proofs. Two independent Node processes cannot coordinate
// those Serializable sweeps with a JS queue. Keep the configured relation
// (never the URL) in this worker's async scope. No lock is held by the
// scope itself, including while it waits for an AI result or an email.
const trialLedger = new AsyncLocalStorage<Prisma.Sql>();

export function withTrialWriteCoordination<T>(databaseUrl: string | undefined, run: () => Promise<T>): Promise<T> {
  if (!databaseUrl || databaseUrl.startsWith("file:")) return run();
  return trialLedger.run(sqlTable("WorldBudgetLedger", databaseUrl), run);
}

export async function beginTrialWrite(tx: Pick<Prisma.TransactionClient, "$executeRaw">) {
  const relation = trialLedger.getStore();
  if (!relation) return;
  // First statement, before a SELECT or DML fixes the snapshot. This mode
  // conflicts with itself and some maintenance, but allows ordinary reads,
  // writes and settlement CAS. Released by PostgreSQL with this transaction.
  await tx.$executeRaw(Prisma.sql`LOCK TABLE ${relation} IN SHARE UPDATE EXCLUSIVE MODE`);
}

// First attempts are concurrent. A retry must also wait for transactions
// that entered *before* the collision. Otherwise a fast writer can exhaust
// every attempt against the same slow transaction. Wait outside the pool.
// This gate only coordinates one process. Database fences are authoritative.
class WriteAdmissionExpired extends Error {
  constructor() { super("Database retry deadline expired"); }
}

export function createWriteLane() {
  type Waiter = { exclusive: boolean; grant: () => void };
  const waiting: Waiter[] = [];
  let running = 0, exclusive = false;

  function admit() {
    // FIFO. Consecutive ordinary requests can run together. Once an
    // exclusive turn is waiting, newcomers cannot overtake it.
    while (!exclusive && waiting.length) {
      const next = waiting[0]!;
      if (next.exclusive && running) break;
      waiting.shift();
      running++;
      exclusive = next.exclusive;
      next.grant();
    }
  }

  return async function coordinate<T>(work: () => Promise<T>, retry = true, until = Date.now() + 25_000): Promise<T> {
    const ms = until - Date.now();
    if (ms <= 0) throw new WriteAdmissionExpired();
    if (!waiting.length && !exclusive && (!retry || !running)) {
      running++;
      exclusive = retry;
    } else {
      await new Promise<void>((resolve, reject) => {
        const next: Waiter = { exclusive: retry, grant: () => { clearTimeout(timer); resolve(); } };
        // An expired waiter must disappear without starting a write or
        // releasing another writer's slot. Never race an in-flight COMMIT.
        const timer = setTimeout(() => {
          const index = waiting.indexOf(next);
          if (index < 0) return;
          waiting.splice(index, 1);
          reject(new WriteAdmissionExpired());
          admit();
        }, ms);
        waiting.push(next);
        admit();
      });
    }
    try {
      if (Date.now() >= until) throw new WriteAdmissionExpired();
      return await work();
    } finally {
      running--;
      if (retry) exclusive = false;
      admit();
    }
  };
}
const serializeConflictRetry = createWriteLane();

/**
 * Only a typed rollback is evidence that the whole DB unit can run again.
 * The pg driver exposes SQLSTATE directly, while Prisma maps it to P2034
 * for model operations and P2010.meta.code for raw SQL. Never parse messages.
 * Storage adapters wrap the original error without logging the cause.
 */
export function confirmedWriteConflict(error: unknown): boolean {
  const seen = new Set<unknown>();
  while (error instanceof Error && !seen.has(error) && seen.size < 8) {
    seen.add(error);
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      return error.code === "P2034" || error.code === "P2010" && error.meta?.code === "40001";
    }
    if ("code" in error && error.code === "40001") return true;
    error = error.cause;
  }
  return false;
}

// A transaction boundary nested in a wizard or ledger retry cannot multiply
// that caller's attempt budget. The outermost DB-only unit owns the retry.
const active = new AsyncLocalStorage<{ until: number; lane?: ReturnType<typeof createWriteLane> }>();

/** Keep validation failures local, but do not mistake a cancelled DB read
 * for missing proof while a transaction can still be rolled back and retried. */
export function propagateWriteConflict(error: unknown): void {
  if (active.getStore() && confirmedWriteConflict(error)) throw error;
}

type RetryPolicy = {
  attempts?: 3 | 5;
  deadlineAt?: number;
  // Only for a known failure to start, or an explicitly safe local conflict.
  retryAdditional?: (error: unknown) => boolean;
  lane?: ReturnType<typeof createWriteLane>;
};
export async function retryDatabaseWrite<T>(write: () => Promise<T>, policy: RetryPolicy = {}): Promise<T> {
  const parent = active.getStore();
  if (parent) return policy.lane && parent.lane !== policy.lane
    ? policy.lane(() => active.run({ ...parent, lane: policy.lane }, write), true, parent.until)
    : write();
  const until = Math.min(Date.now() + 25_000, policy.deadlineAt ?? Infinity);
  const attempts = policy.attempts ?? 3;
  let previous: unknown;
  const run = () => {
    if (Date.now() >= until) throw previous ?? new Error("Database retry deadline expired");
    return active.run({ until, lane: policy.lane }, write);
  };
  for (let n = 0; ; n++) {
    try {
      // Always enter the shared gate first. A separate reservation queue
      // must never bypass a recovery or hold a connection while waiting.
      const enter = policy.lane ? () => policy.lane!(run, true, until) : run;
      return await serializeConflictRetry(enter, n > 0, until);
    }
    catch (error) {
      if (error instanceof WriteAdmissionExpired && previous) throw previous;
      if (n + 1 >= attempts || !(confirmedWriteConflict(error) || policy.retryAdditional?.(error))) throw error;
      previous = error;
      const wait = attempts === 5 ? 30 + Math.floor(Math.random() * 100 * 2 ** n)
        : (30 + Math.floor(Math.random() * 60)) * (n + 1);
      if (until - Date.now() <= wait) throw error;
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
}

export function retryWriteConflict<T>(write: () => Promise<T>, attempts: 3 | 5 = 3): Promise<T> {
  return retryDatabaseWrite(write, { attempts });
}

type Options = { isolationLevel?: Prisma.TransactionIsolationLevel; maxWait?: number; timeout?: number };

type TransactionPolicy = Pick<RetryPolicy, "attempts" | "lane" | "deadlineAt"> & {
  /** Opt-in for a write-free fence only: a P2028 that the callback itself was
   * refused with proves COMMIT was never requested. Replayed exactly once. */
  retryExpiredInCallback?: boolean;
};

function expiredTransaction(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2028";
}

/** Repeat the entire transaction on a fresh connection, including all fences.
 * The original isolation level and first attempt's timeouts are preserved.
 * Never include provider calls, mail, refunds or nontransactional file writes.
 * The deadline limits admission of retries. An in-flight COMMIT is always
 * awaited, even after a deadline, to avoid an ambiguous second transaction. */
export function withTransactionRetry<T>(
  db: Pick<PrismaClient, "$transaction">,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: Options,
  { retryExpiredInCallback, ...policy }: TransactionPolicy = {},
): Promise<T> {
  let entered = false, rejectedInside: unknown, prior: unknown, expiredReplayed = false;
  const replayExpired = (error: unknown) => {
    if (!retryExpiredInCallback || expiredReplayed || !entered || error !== rejectedInside || !expiredTransaction(error)) return false;
    expiredReplayed = true;
    return true;
  };
  return retryDatabaseWrite(async () => {
    let settings = options;
    if (prior) {
      const ms = active.getStore()!.until - Date.now();
      if (ms < 500) throw prior;
      const maxWait = Math.min(options?.maxWait ?? 2_000, Math.floor(ms / 3));
      settings = { ...options, maxWait, timeout: Math.min(options?.timeout ?? 5_000, ms - maxWait) };
    }
    entered = false;
    try {
      rejectedInside = undefined;
      return await db.$transaction(async tx => {
        entered = true;
        // A rejected callback never requested COMMIT. Distinguish it from
        // the same error arriving after the callback returned successfully.
        try {
          if (settings?.isolationLevel === "Serializable") await beginTrialWrite(tx);
          return await work(tx);
        }
        catch (error) { rejectedInside = error; throw error; }
      }, settings);
    } catch (error) {
      prior = error;
      throw error;
    }
  }, { ...policy, retryAdditional: error => (!entered || error === rejectedInside) && generationAdmissionTimeout(error) || replayExpired(error) });
}

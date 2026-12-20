import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma, type PrismaClient } from "@prisma/client";
import { generationAdmissionTimeout } from "./generation-admission";

// A burst of Serializable aborts can repeat when all writers immediately
// try the same indexes again. Wait outside the connection pool. During a
// retry, let new writes join the same queue instead of overtaking it.
// This is local load control. DB fences and attempt limits still apply.
export function createWriteLane() {
  let localRetry: Promise<void> | undefined;
  return async function serializeConflictRetry<T>(work: () => Promise<T>, retry = true): Promise<T> {
    const previous = localRetry;
    if (!retry && !previous) return work();
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    localRetry = current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (previous) await Promise.race([previous, new Promise<void>(resolve => { timer = setTimeout(resolve, 8_000); })]);
      // The queue holds only a signal, never a callback that might fire again.
      clearTimeout(timer);
      return await work();
    } finally {
      if (localRetry === current) localRetry = undefined;
      release();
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
const active = new AsyncLocalStorage<{ until: number }>();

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
  if (active.getStore()) return policy.lane ? policy.lane(write) : write();
  const until = Math.min(Date.now() + 25_000, policy.deadlineAt ?? Infinity);
  const attempts = policy.attempts ?? 3;
  let previous: unknown;
  const run = () => {
    if (Date.now() >= until) throw previous ?? new Error("Database retry deadline expired");
    return active.run({ until }, write);
  };
  for (let n = 0; ; n++) {
    try {
      if (policy.lane) return await policy.lane(run);
      return await serializeConflictRetry(run, n > 0);
    }
    catch (error) {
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

/** Repeat the entire transaction on a fresh connection, including all fences.
 * The original isolation level and first attempt's timeouts are preserved.
 * Never include provider calls, mail, refunds or nontransactional file writes.
 * The deadline limits admission of retries. An in-flight COMMIT is always
 * awaited, even after a deadline, to avoid an ambiguous second transaction. */
export function withTransactionRetry<T>(
  db: Pick<PrismaClient, "$transaction">,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: Options,
  policy: Pick<RetryPolicy, "attempts" | "lane" | "deadlineAt"> = {},
): Promise<T> {
  let entered = false, rejectedInside: unknown, prior: unknown;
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
        try { return await work(tx); }
        catch (error) { rejectedInside = error; throw error; }
      }, settings);
    } catch (error) {
      prior = error;
      throw error;
    }
  }, { ...policy, retryAdditional: error => (!entered || error === rejectedInside) && generationAdmissionTimeout(error) });
}

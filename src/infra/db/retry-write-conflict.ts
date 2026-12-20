import { Prisma } from "@prisma/client";

// A burst of Serializable aborts can repeat when all writers immediately
// try the same indexes again. Wait outside the connection pool. During a
// retry, let new wizard writes join the same queue instead of overtaking it.
// This is local load control. DB fences and attempt limits still apply.
let localRetry: Promise<void> | undefined;
export async function serializeConflictRetry<T>(work: () => Promise<T>, retry = true): Promise<T> {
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
}

/** Only retry a DB-only unit after a confirmed transaction abort. In particular
 * this never retries transport errors, unknown commits or provider dispatch. */
export async function retryWriteConflict<T>(write: () => Promise<T>, attempts: 3 | 5 = 3): Promise<T> {
  for (let n = 0; ; n++) {
    try { return await (attempts === 5 ? serializeConflictRetry(write, n > 0) : write()); }
    catch (error) {
      if (n + 1 >= attempts || !(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2034") throw error;
      // Independent application instances cannot share a local queue. Spread
      // wizard retries over an expanding window, bounded to < 1.7s total sleep.
      const wait = attempts === 5 ? 30 + Math.floor(Math.random() * 100 * 2 ** n)
        : (30 + Math.floor(Math.random() * 60)) * (n + 1);
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
}

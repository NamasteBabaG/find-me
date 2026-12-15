const MAX_WAITING_ASSETS = 32;
const MAX_QUEUE_WAIT_MS = 14_000;
const MAX_ACTIVE_READ_MS = 4_000;

export class AssetReadUnavailable extends Error {
  constructor() { super("Asset read unavailable"); }
}

export function isAssetReadUnavailable(error: unknown): boolean {
  if (error instanceof AssetReadUnavailable) return true;
  if (!error || typeof error !== "object") return false;
  const failure = error as { code?: string; errorCode?: string; meta?: { code?: string } };
  const code = failure.code ?? failure.errorCode;
  return code === "P2010" && failure.meta?.code === "57014"
    || ["P1001", "P1002", "P1008", "P1017", "P2024", "P2028", "P2034", "P2037"].includes(code ?? "")
    // Prisma's model delegates report PostgreSQL cancellation as an unknown request error.
    || (error instanceof Error && error.name === "PrismaClientUnknownRequestError" && /code: (?:SqlState\()?"57014"/.test(error.message));
}

type WaitingRead = { start: () => void; drop: () => void };
const waiting = new Set<WaitingRead>();
let running = false;
let stalled = false;

/** A single PostgreSQL asset read at a time in this runtime, including guests. */
export function withAssetDatabaseRead<T>(read: (signal: AbortSignal) => Promise<T>, request?: AbortSignal): Promise<T> {
  if (request?.aborted || stalled || waiting.size >= MAX_WAITING_ASSETS) return Promise.reject(new AssetReadUnavailable());

  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController();
    const unavailable = () => {
      const error = new AssetReadUnavailable();
      reject(error);
      controller.abort(error);
    };
    const onAbort = () => {
      if (waiting.has(entry)) entry.drop();
      else unavailable();
    };
    const clearQueueWait = () => {
      waiting.delete(entry);
      clearTimeout(queueTimer);
    };
    const entry: WaitingRead = {
      drop: () => {
        clearQueueWait();
        request?.removeEventListener("abort", onAbort);
        unavailable();
      },
      start: async () => {
        clearQueueWait();
        running = true;
        const activeTimer = setTimeout(() => {
          stalled = true;
          unavailable();
          for (const queued of waiting) queued.drop();
        }, MAX_ACTIVE_READ_MS);
        // The HTTP result can time out sooner. Release capacity only after the
        // read (including any DB transaction cleanup) has actually settled.
        try {
          controller.signal.throwIfAborted();
          resolve(await read(controller.signal));
        } catch (error) {
          reject(error);
        } finally {
          clearTimeout(activeTimer);
          request?.removeEventListener("abort", onAbort);
          running = stalled = false;
          waiting.values().next().value?.start();
        }
      },
    };
    const queueTimer = setTimeout(entry.drop, MAX_QUEUE_WAIT_MS);
    request?.addEventListener("abort", onAbort, { once: true });
    if (running) waiting.add(entry);
    else entry.start();
  });
}

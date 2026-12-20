import { inspect } from "node:util";
import { retryDatabaseWrite } from "./retry-write-conflict";

/** Prisma removes $transaction from interactive transaction clients. An
 * aborted transaction must return to its owner before another query runs. */
export function isAutocommitClient(db: object): boolean {
  return "$transaction" in db && typeof db.$transaction === "function";
}

export function storageOperation<T>(db: object, work: () => Promise<T>): Promise<T> {
  return isAutocommitClient(db) ? retryDatabaseWrite(work) : work();
}

/** Keep the original driver error for the transaction boundary. A normal
 * Error.cause data property is included in Node logs and structured clones
 * even when non-enumerable. Only expose it through an explicit cause read. */
export function throwStorageError(error: Error, cause: unknown): never {
  Object.defineProperties(error, {
    cause: { get: () => cause },
    [inspect.custom]: { value: () => error.stack ?? String(error) },
  });
  throw error;
}

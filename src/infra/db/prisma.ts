import { PrismaClient } from "@prisma/client";
import { env } from "@/lib/env";
import { envValue } from "@/lib/env-value";
import { boundedRuntimeDatabaseUrl } from "./runtime-url";

/**
 * Postgres/SQLite is the source of truth. Reuse the pool if more than one
 * server module loads in the same runtime, including during a dev reload.
 */
const globalForPrisma = globalThis as unknown as { __findmePrisma?: PrismaClient };
const runtimeUrl = boundedRuntimeDatabaseUrl(envValue("QA_WIZARD_MOCK", process.env.QA_WIZARD_MOCK) === "on"
  ? env().DATABASE_URL
  : process.env.DATABASE_URL, process.env.VERCEL === "1" && process.env.APP_ENV === "production");

export const prisma: PrismaClient =
  globalForPrisma.__findmePrisma ??
  new PrismaClient({
    ...(runtimeUrl ? { datasources: { db: { url: runtimeUrl } } } : {}),
    // A worker and an active progress page can share the single PG slot.
    // Allow short contention within the pool deadline, without adding clients
    // or extending any transaction after it acquired the connection.
    ...(runtimeUrl && /^postgres(ql)?:\/\//.test(runtimeUrl) ? { transactionOptions: { maxWait: 8_000 } } : {}),
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

globalForPrisma.__findmePrisma = prisma;

export type Db = PrismaClient;

/**
 * The photo screening's own client (Keren, 15.12, round 4): the screening holds a transaction open while the
 * provider answers, and production gives each instance one pooled connection. On PostgreSQL the screening gets a
 * second client with one connection of its own, made on first use, so normal traffic never waits behind a provider
 * call. A screening waits only for another screening on the same instance. SQLite (tests, development) has one
 * writer anyway: the main client serves.
 */
const globalForScreening = globalThis as unknown as { __findmeScreeningPrisma?: PrismaClient };

export function screeningPrisma(): PrismaClient {
  if (!runtimeUrl || !/^postgres(ql)?:\/\//.test(runtimeUrl)) return prisma;
  if (!globalForScreening.__findmeScreeningPrisma) {
    const url = new URL(runtimeUrl);
    url.searchParams.set("connection_limit", "1");
    globalForScreening.__findmeScreeningPrisma = new PrismaClient({ datasources: { db: { url: url.toString() } }, log: ["error"] });
  }
  return globalForScreening.__findmeScreeningPrisma;
}

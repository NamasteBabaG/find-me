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
  : process.env.DATABASE_URL);

export const prisma: PrismaClient =
  globalForPrisma.__findmePrisma ??
  new PrismaClient({
    ...(runtimeUrl ? { datasources: { db: { url: runtimeUrl } } } : {}),
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

globalForPrisma.__findmePrisma = prisma;

export type Db = PrismaClient;

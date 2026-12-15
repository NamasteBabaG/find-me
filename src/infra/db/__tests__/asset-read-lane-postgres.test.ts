import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";

/**
 * Opt-in PostgreSQL load test. On a disposable server listening on 127.0.0.1:56637, run:
 *   CREATE ROLE synthetic_runtime LOGIN CONNECTION LIMIT 1 PASSWORD 'PASSWORD-for-local-test';
 *   CREATE DATABASE synthetic_load OWNER synthetic_runtime;
 * Save a copy of prisma/schema.prisma in a temporary directory outside the checkout, change the
 * datasource provider to "postgresql", and set the client generator's output to "./client".
 * With $pgFixtureDir pointing to that directory, run:
 *   $env:FINDME_PG_ASSET_LOAD_URL = 'postgresql://synthetic_runtime:PASSWORD-for-local-test@127.0.0.1:56637/synthetic_load'
 *   $env:DATABASE_URL = $env:FINDME_PG_ASSET_LOAD_URL
 *   node node_modules/prisma/build/index.js generate --schema "$pgFixtureDir/schema.prisma"
 *   $env:FINDME_PG_ASSET_LOAD_CLIENT = (Resolve-Path "$pgFixtureDir/client/index.js").Path
 *   npx vitest run src/infra/db/__tests__/asset-read-lane-postgres.test.ts
 */
const database = process.env.FINDME_PG_ASSET_LOAD_URL;

const parallel = <T>(read: () => Promise<T>) => read();

it.skipIf(!database)("serves a burst of 27 reads on a Prisma pool with a one-connection Postgres role", async () => {
  const url = new URL(database!);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hostname !== "127.0.0.1"
    || url.username !== "synthetic_runtime" || url.pathname !== "/synthetic_load" || url.search || url.hash) {
    throw new Error("FINDME_PG_ASSET_LOAD_URL must name the dedicated synthetic role and database on 127.0.0.1 without URL parameters");
  }
  const clientPath = process.env.FINDME_PG_ASSET_LOAD_CLIENT;
  if (!clientPath || !isAbsolute(clientPath)) throw new Error("FINDME_PG_ASSET_LOAD_CLIENT must name an isolated generated client index.js");

  url.searchParams.set("connection_limit", "5");
  url.searchParams.set("pool_timeout", "10");
  url.searchParams.set("connect_timeout", "5");
  const connection = url.toString();
  const { PrismaClient: PgClient } = createRequire(import.meta.url)(clientPath) as { PrismaClient: typeof PrismaClient };
  const client = () => new PgClient({ datasources: { db: { url: connection } } });

  const setup = client();
  try {
    const [role] = await setup.$queryRaw<{ limit: number; isSuperuser: boolean }[]>`
      SELECT rolconnlimit AS "limit", rolsuper AS "isSuperuser" FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({ limit: 1, isSuperuser: false });
  } finally {
    await setup.$disconnect();
  }

  const burst = async (schedule: typeof parallel, statementSeconds: number) => {
    const db = client();
    try {
      return await Promise.allSettled(Array.from({ length: 27 }, (_, index) => schedule(async () => {
        const [asset] = await db.$queryRaw<{ id: number }[]>`SELECT ${index}::integer AS id FROM pg_sleep(${statementSeconds})`;
        const [blob] = await db.$queryRaw<{ bytes: Uint8Array }[]>`SELECT convert_to(${`asset-${asset!.id}`}, 'UTF8') AS bytes FROM pg_sleep(${statementSeconds})`;
        return Buffer.from(blob!.bytes).toString();
      })));
    } finally {
      await db.$disconnect();
    }
  };

  vi.stubEnv("DATABASE_URL", connection);
  try {
    const { withAssetDatabaseRead } = await import("../asset-read-lane");
    const baseline = await burst(parallel, 0.02);
    const errors = baseline.flatMap(result => result.status === "rejected" ? [result.reason.code ?? result.reason.errorCode] : []);
    expect(errors).toContain("P2037");

    // 26 × 400ms ≈ 10.4s for the final image to enter the lane, plus 400ms to read it.
    const started = performance.now();
    const bounded = await burst(withAssetDatabaseRead, 0.2);
    const elapsedMs = Math.round(performance.now() - started);
    console.info("Synthetic one-instance PostgreSQL burst", { elapsedMs, p2037Before: errors.filter(code => code === "P2037").length });
    expect(bounded).toEqual(Array.from({ length: 27 }, (_, index) => ({ status: "fulfilled", value: `asset-${index}` })));
    expect(elapsedMs).toBeLessThan(20_000);
  } finally {
    vi.unstubAllEnvs();
  }
});

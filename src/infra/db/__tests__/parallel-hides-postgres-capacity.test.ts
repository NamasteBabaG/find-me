import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { DbStorage } from "@/infra/storage/db";
import { boundedRuntimeDatabaseUrl } from "../runtime-url";

// Opt-in capacity probe using an isolated PostgreSQL Prisma client. On a disposable server:
// CREATE ROLE synthetic_parallel_runtime LOGIN CONNECTION LIMIT 15;
// CREATE DATABASE synthetic_parallel_capacity;
// Set FINDME_PG_PARALLEL_CAPACITY_URL to the loopback URL for synthetic_admin (the
// fixture database administrator), and FINDME_PG_ASSET_LOAD_CLIENT to the generated client.
const fixtureUrl = process.env.FINDME_PG_PARALLEL_CAPACITY_URL;

it.skipIf(!fixtureUrl)("measures three hides per world beside web readers on the R5 connection pool", async () => {
  const observerUrl = new URL(fixtureUrl!);
  if (!["postgresql:", "postgres:"].includes(observerUrl.protocol) || observerUrl.hostname !== "127.0.0.1"
    || observerUrl.username !== "synthetic_admin" || observerUrl.pathname !== "/synthetic_parallel_capacity"
    || observerUrl.search || observerUrl.hash) throw new Error("Use the dedicated loopback capacity database");
  const clientPath = process.env.FINDME_PG_ASSET_LOAD_CLIENT;
  if (!clientPath || !isAbsolute(clientPath)) throw new Error("Set the isolated PostgreSQL client path");
  const { PrismaClient: Pg } = createRequire(import.meta.url)(clientPath) as { PrismaClient: typeof PrismaClient };
  const runtimeUrl = new URL(observerUrl);
  runtimeUrl.username = "synthetic_parallel_runtime";
  runtimeUrl.searchParams.set("connection_limit", "1");
  observerUrl.searchParams.set("connection_limit", "1");
  const connect = (url: URL) => new Pg({ datasources: { db: { url: boundedRuntimeDatabaseUrl(url.toString())! } } });
  const observer = connect(observerUrl);
  const prefix = `synthetic-parallel-${randomUUID()}/`;
  const source = `${prefix}source`, image = `${prefix}web-image`;
  const webInstances = 8;
  const pools = (count: number) => Array.from({ length: count }, () => connect(runtimeUrl));

  async function sample() {
    const [stats] = await observer.$queryRaw<{ total: number; active: number }[]>`
      SELECT count(*)::int AS total, (count(*) FILTER (WHERE state = 'active'))::int AS active
      FROM pg_catalog.pg_stat_activity WHERE usename = 'synthetic_parallel_runtime'`;
    return stats!;
  }

  try {
    const [role] = await observer.$queryRaw<{ limit: number; superuser: boolean }[]>`
      SELECT rolconnlimit AS "limit", rolsuper AS superuser FROM pg_catalog.pg_roles WHERE rolname = 'synthetic_parallel_runtime'`;
    expect(role).toEqual({ limit: 15, superuser: false });
    await observer.$executeRaw`CREATE TABLE IF NOT EXISTS "public"."FileBlob" (
      key text PRIMARY KEY, data bytea NOT NULL, "contentType" text NOT NULL,
      "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`;
    await observer.$executeRaw`GRANT SELECT, INSERT, UPDATE ON "public"."FileBlob" TO synthetic_parallel_runtime`;
    const storage = new DbStorage(observer);
    await storage.put(source, Buffer.alloc(1_080_000), "application/octet-stream");
    await storage.put(image, Buffer.alloc(256_000), "image/png");
    // Synthetic blobs, sized to the hosting study's measured request/reply. The
    // worker's provider wait happens outside every database transaction.
    const rendered = Buffer.alloc(2_670_000);
    for (const worldCount of [1, 4, 8, 20]) {
      const workers = pools(Math.min(5, worldCount));
      const web = pools(webInstances);
      let peak = { total: 0, active: 0 };
      let finished = false;
      const monitor = (async () => {
        while (!finished) {
          const stats = await sample();
          peak = { total: Math.max(peak.total, stats.total), active: Math.max(peak.active, stats.active) };
          await sleep(10);
        }
      })();
      const started = performance.now();
      try {
        const hideRequests = Array.from({ length: worldCount * 3 }, async (_value, hide) => {
          const runtime = workers[Math.floor(hide / 3) % workers.length]!;
          const workerStorage = new DbStorage(runtime);
          const input = await workerStorage.get(source);
          await sleep(75);
          await workerStorage.put(`${prefix}wave-${worldCount}/${hide}`, rendered, "application/octet-stream");
          return input.length;
        });
        const webRequests = web.flatMap(runtime => Array.from({ length: 10 }, async () => {
          await runtime.$queryRaw`SELECT length(key) FROM "public"."FileBlob", pg_catalog.pg_sleep(0.005) WHERE key = ${image}`;
          return (await new DbStorage(runtime).get(image)).length;
        }));
        const results = await Promise.allSettled([...hideRequests, ...webRequests]);
        expect(results).toEqual([
          ...Array.from({ length: worldCount * 3 }, () => ({ status: "fulfilled", value: 1_080_000 })),
          ...Array.from({ length: webInstances * 10 }, () => ({ status: "fulfilled", value: 256_000 })),
        ]);
        expect(peak.total).toBeLessThanOrEqual(webInstances + workers.length);
        console.info("Synthetic PostgreSQL parallel capacity", { worlds: worldCount, hides: worldCount * 3,
          workers: workers.length, web: webInstances, webReads: webInstances * 10, peak, elapsedMs: Math.round(performance.now() - started) });
      } finally {
        finished = true;
        await monitor;
        await Promise.all([...workers, ...web].map(db => db.$disconnect()));
      }
    }
    // Negative control: one cold process per world plus web. The per-process
    // R5 pool respects its limit, and the role has no capacity for 28 clients.
    const cold = pools(20 + webInstances);
    try {
      await Promise.all(cold.slice(0, 15).map(db => db.$connect()));
      const attempts = await Promise.allSettled(cold.slice(15).map(db => db.$connect()));
      expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(0);
      expect((await sample()).total).toBe(15);
      const roleRejections = attempts.filter(result => result.status === "rejected"
        && (result.reason.code === "P2037" || /too many connections for role/.test(result.reason.message)));
      expect(roleRejections).toHaveLength(13);
      console.info("Synthetic PostgreSQL cold-pool control", { attempted: cold.length, admitted: 15, roleRejections: roleRejections.length });
    } finally { await Promise.all(cold.map(db => db.$disconnect())); }
  } finally {
    try { await observer.fileBlob.deleteMany({ where: { key: { startsWith: prefix } } }); }
    finally { await observer.$disconnect(); }
  }
}, 45_000);

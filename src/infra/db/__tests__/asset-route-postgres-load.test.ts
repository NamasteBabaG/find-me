import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { DbStorage } from "@/infra/storage/db";
import { signedAssetUrl } from "@/services/asset.service";
import type { Container } from "@/services/container";
import { runScheduledGeneration } from "@/services/generation/queue";
import { guestPlay, guestSession, manageGuestShare } from "@/services/guest-sharing.service";
import { guestConfig } from "@/services/__tests__/guest-sharing-fixture";

const requestContext = new AsyncLocalStorage<{ container: Container; guestCookie?: string }>();
vi.mock("@/services/container", () => ({ getContainer: () => requestContext.getStore()!.container }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/server/session", () => ({ currentUser: async () => null, isAdminEmail: () => false }));
vi.mock("next/headers", async importOriginal => ({ ...await importOriginal<typeof import("next/headers")>(),
  cookies: async () => ({ get: () => ({ value: requestContext.getStore()!.guestCookie }) }),
}));
vi.mock("@/lib/env", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/env")>(),
  env: () => ({ APP_ENV: "production" }),
}));

/**
 * Opt-in load test. On a disposable loopback PostgreSQL server, create:
 *   CREATE ROLE synthetic_runtime LOGIN CONNECTION LIMIT 3 PASSWORD 'local-test-password';
 *   CREATE DATABASE synthetic_load OWNER synthetic_runtime;
 * Copy prisma/schema.prisma to a scratch directory, set the datasource provider to
 * "postgresql" and client generator output to "./client", then generate the isolated
 * client and apply the schema with Prisma db push --skip-generate against this database.
 * Set FINDME_PG_ASSET_MIXED_URL to the loopback database URL without parameters and
 * FINDME_PG_ASSET_LOAD_CLIENT to the absolute path of the generated client/index.js.
 */
const database = process.env.FINDME_PG_ASSET_MIXED_URL;

it.skipIf(!database)("serves player and guest images alongside an R3 worker on three PostgreSQL connections", async () => {
  const url = new URL(database!);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hostname !== "127.0.0.1"
    || url.username !== "synthetic_runtime" || url.pathname !== "/synthetic_load" || url.search || url.hash) {
    throw new Error("FINDME_PG_ASSET_MIXED_URL must name the dedicated synthetic role and database on 127.0.0.1 without URL parameters");
  }
  const clientPath = process.env.FINDME_PG_ASSET_LOAD_CLIENT;
  if (!clientPath || !isAbsolute(clientPath)) throw new Error("FINDME_PG_ASSET_LOAD_CLIENT must name an isolated generated client index.js");
  const { PrismaClient: Pg } = createRequire(import.meta.url)(clientPath) as { PrismaClient: typeof PrismaClient };
  url.searchParams.set("connection_limit", "1");
  url.searchParams.set("pool_timeout", "10");
  url.searchParams.set("connect_timeout", "5");
  const databaseUrl = url.toString();
  const errors: string[] = [];
  const connect = () => {
    const db = new Pg({ datasources: { db: { url: databaseUrl } }, log: [{ level: "error", emit: "event" }] });
    db.$on("error", event => { if (event.message.includes("too many connections for role")) errors.push("P2037"); });
    return db;
  };
  const container = (db: PrismaClient) => ({ db, storage: new DbStorage(db), secret: "synthetic-friends-load-only-secret",
    appUrl: "https://synthetic.invalid", databaseUrl } as unknown as Container);

  const seedDb = connect();
  const seed = container(seedDb);
  const gameId = `synthetic-mixed-load-${randomUUID()}`, workerId = `${gameId}-worker`, ownerId = `${gameId}-owner`;
  const guestAssetId = `${gameId}-avatar`;
  const playerAssets = Array.from({ length: 27 }, (_, n) => `${gameId}-asset-${n}`);
  let guestUrl: string, guestCookie: string;
  try {
    const [role] = await seedDb.$queryRaw<{ limit: number; isSuperuser: boolean }[]>`
      SELECT rolconnlimit AS "limit", rolsuper AS "isSuperuser" FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({ limit: 3, isSuperuser: false });
    const config = guestConfig(gameId, 1);
    delete config.adventure;
    config.child.avatarUrl = signedAssetUrl(seed, guestAssetId);
    for (const [sceneIndex, scene] of config.scenes.entries()) {
      for (const [targetIndex, target] of scene.targets.entries()) {
        target.sprite = { kind: "image", width: 512, height: 768, url: signedAssetUrl(seed, playerAssets[sceneIndex * 3 + targetIndex]!) };
        delete target.spriteByVariant;
      }
    }
    const paidAt = new Date();
    await seedDb.user.create({ data: { id: ownerId, email: `${ownerId}@example.invalid` } });
    await seedDb.game.createMany({ data: [
      { id: gameId, ownerId, paidAt, status: "DELIVERED", styleVersion: "local-patch-world-v1", configJson: JSON.stringify(config) },
      { id: workerId, ownerId, paidAt, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" },
    ] });
    await seedDb.order.createMany({ data: [gameId, workerId].map(id => ({ id: `${id}-order`, gameId: id, userId: ownerId,
      amountAgorot: 3900, packageTier: "ONE_WORLD", provider: "mock", paymentStatus: "PAID", paidAt })) });
    await seedDb.generationJob.create({ data: { id: `job_${workerId}`, gameId: workerId, status: "RUNNING", currentStep: "synthetic-load-lease" } });
    await seedDb.asset.createMany({ data: [...playerAssets, guestAssetId].map(id => ({ id, ownerId, visibility: "GAME",
      type: id === guestAssetId ? "AVATAR" : "TARGET_SPRITE", provider: "local-patch", providerRequestId: gameId,
      status: "READY", storagePath: id, mimeType: "image/png" })) });
    for (const id of [...playerAssets, guestAssetId]) await seed.storage.put(id, Buffer.from(id), "image/png");

    const share = await manageGuestShare(seed, ownerId, { gameId, worldSlug: "world-1", operation: "create" });
    const token = new URL(share.url!).hash.slice(1);
    const joined = await guestSession(seed, token, null, { operation: "start", nicknameId: "star", joinKey: "synthetic-postgres-burst-join-key-1" });
    guestCookie = joined.cookie!.value;
    guestUrl = (await guestPlay(seed, token, guestCookie, joined.view.participant!.id)).config.child.avatarUrl;
  } finally { await seedDb.$disconnect(); }

  // Simulate two warm server instances, each sharing one Prisma pool across all of its requests.
  const a = await import("@/app/api/assets/[assetId]/route");
  vi.resetModules();
  const b = await import("@/app/api/assets/[assetId]/route");
  const first = container(connect()), second = container(connect()), worker = container(connect());
  try {
    await first.db.$connect();
    await second.db.$connect();
    await worker.db.$connect();
    const read = async (index: number, id: string, href: string, cookie?: string) => {
      const instance = index % 2 ? { route: a, container: first } : { route: b, container: second };
      const response = await requestContext.run({ container: instance.container, guestCookie: cookie }, () =>
        instance.route.GET(new Request(new URL(href, instance.container.appUrl)), { params: Promise.resolve({ assetId: id }) }));
      return { status: response.status, bytes: response.ok ? Buffer.from(await response.arrayBuffer()).toString() : null };
    };
    const started = performance.now();
    const [players, guests, workerTurns] = await Promise.all([
      Promise.allSettled(playerAssets.map((id, index) => read(index, id, signedAssetUrl(seed, id)))),
      Promise.allSettled(Array.from({ length: 27 }, (_, index) => read(index, guestAssetId, guestUrl, guestCookie))),
      Promise.all(Array.from({ length: 6 }, () => runScheduledGeneration(worker, workerId, 30_000, 270_000))),
    ]);
    const elapsedMs = Math.round(performance.now() - started);
    const successes = (results: typeof players) => results.filter(result => result.status === "fulfilled" && result.value.status === 200).length;
    console.info("Synthetic mixed PostgreSQL burst", { elapsedMs, player: successes(players), guest: successes(guests),
      worker: workerTurns.filter(turn => turn.pending).length, p2037: errors.length });
    expect(players).toEqual(playerAssets.map(id => ({ status: "fulfilled", value: { status: 200, bytes: id } })));
    expect(guests).toEqual(Array.from({ length: 27 }, () => ({ status: "fulfilled", value: { status: 200, bytes: guestAssetId } })));
    expect(workerTurns.every(turn => turn.pending)).toBe(true);
    expect(errors).toEqual([]);
    expect(elapsedMs).toBeLessThan(20_000);
  } finally { await Promise.all([first.db.$disconnect(), second.db.$disconnect(), worker.db.$disconnect()]); }
}, 30_000);

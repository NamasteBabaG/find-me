import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { performance } from "node:perf_hooks";
import sharp from "sharp";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DbStorage } from "@/infra/storage/db";
import type { PhotoSafetyVerdict } from "@/infra/photo-safety/types";
import { attachPhoto, createDraft, replacePhotoForPaidGame, setChildName } from "../create-flow.service";
import { deleteGame } from "../game.service";
import type { Container } from "../container";

/**
 * The photo screening's locks on PostgreSQL itself (Keren, 15.12, round 4). SQLite has one writer, so the SQLite
 * tests cannot tell the photo guard's row lock from SQLite's own. Here, as in production, the main client has one
 * connection and the screening a second client with one connection of its own.
 *
 *   1. Lock order: a paid game's new photo and the legacy deletion, at once, many times: no deadlock (40P01).
 *   2. A deletion asked for during a check waits on the guard's row lock until the check and its writes are done,
 *      past Prisma's default five-second transaction.
 *   3. Normal traffic on the main client does not wait while two screenings are held on the screening client.
 *
 * Runs only with FINDME_PG_LOCK_URL: a disposable PostgreSQL database on this machine, never a deployment's. Everything
 * the file writes is in a schema of its own, dropped at the end. Its PostgreSQL client is generated into this checkout's
 * own node_modules/.prisma-pg-photo, on the product's Prisma runtime. Photos are synthetic; the provider is a fake.
 *
 *   docker run --rm -d --name findme-pg-photo -e POSTGRES_PASSWORD=<any> -p 127.0.0.1:55432:5432 postgres:16
 *   FINDME_PG_LOCK_URL=postgresql://postgres:<any>@127.0.0.1:55432/postgres npx vitest run src/services/__tests__/photo-safety.postgres.test.ts
 */
vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "qa" }) }));

const DATABASE = process.env.FINDME_PG_LOCK_URL;
const clear: PhotoSafetyVerdict = { kind: "content-clear", face: { faceCount: 1, realPhoto: true, faceClear: true, apparentAdult: "no" } };
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const gate = () => { let open!: () => void; const opened = new Promise<void>(resolve => { open = resolve; }); return { opened, open }; };

describe.skipIf(!DATABASE)("the photo guard on PostgreSQL (FINDME_PG_LOCK_URL)", () => {
  let schema = "", setup: PrismaClient, main: PrismaClient, screening: PrismaClient, PgClient: new (options: object) => PrismaClient;
  let image: Buffer, other: Buffer;
  const clients: PrismaClient[] = [];
  const urlFor = (name: string, connections: number, pooled: boolean) => {
    const url = new URL(DATABASE!);
    url.searchParams.set("schema", schema);
    url.searchParams.set("application_name", `findme_photo_${name}`);
    url.searchParams.set("connection_limit", String(connections));
    url.searchParams.set("pool_timeout", "10");
    // Production's runtime client: one connection, through a transaction pooler.
    if (pooled) url.searchParams.set("pgbouncer", "true");
    return url.toString();
  };
  const client = (name: string, connections = 1, pooled = true) => {
    const made = new PgClient({ datasources: { db: { url: urlFor(name, connections, pooled) } } });
    clients.push(made);
    return made;
  };

  beforeAll(async () => {
    if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(DATABASE!).hostname))
      throw Error("FINDME_PG_LOCK_URL must name a disposable database on this machine, never a deployment's");
    schema = `findme_photo_${randomBytes(6).toString("hex")}`;
    // This checkout's own folder: never the shared node_modules.
    const dir = path.join("node_modules", ".prisma-pg-photo"), schemaFile = path.join(dir, "schema.prisma"), index = path.resolve(dir, "client", "index.js");
    mkdirSync(dir, { recursive: true });
    writeFileSync(schemaFile, readFileSync(path.join("prisma", "schema.prisma"), "utf8")
      .replace(/generator client \{[^}]*\}/, 'generator client {\n  provider = "prisma-client-js"\n  output   = "./client"\n}')
      .replace(/provider\s*=\s*"sqlite"/, 'provider = "postgresql"').replace('env("DATABASE_URL")', 'env("FINDME_PG_PHOTO_SCHEMA_URL")'));
    const prisma = (...args: string[]) => execFileSync("npx", ["prisma", ...args, "--schema", schemaFile], { stdio: "pipe", shell: process.platform === "win32",
      env: { ...process.env, FINDME_PG_PHOTO_SCHEMA_URL: urlFor("schema", 1, false), CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1" } });
    prisma("generate");
    writeFileSync(index, readFileSync(index, "utf8").replaceAll("require('./runtime/library.js')", "require('@prisma/client/runtime/library.js')"));
    prisma("db", "push", "--skip-generate");
    PgClient = (createRequire(index)(index) as { PrismaClient: new (options: object) => PrismaClient }).PrismaClient;
    setup = client("setup", 4, false);
    main = client("main");
    screening = client("screening");
    image = await sharp({ create: { width: 400, height: 420, channels: 3, background: "#446688" } }).png().toBuffer();
    other = await sharp({ create: { width: 400, height: 420, channels: 3, background: "#886644" } }).png().toBuffer();
  }, 300_000);
  afterAll(async () => {
    if (setup && schema) await setup.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    for (const made of clients) await made.$disconnect();
  });

  function containerFor(check: (...args: unknown[]) => Promise<PhotoSafetyVerdict>) {
    const prepare = vi.fn(async (buffer: Buffer, request?: unknown) => ({ kind: "prepared-photo", buffer, request }));
    return { db: main, screeningDb: () => screening, databaseUrl: urlFor("main", 1, true), storage: new DbStorage(main),
      photoSafety: { prepare, check: vi.fn(check) }, analytics: { track: vi.fn() }, email: { id: "console", send: vi.fn(async () => ({ id: "synthetic-mail" })) },
      alertEmails: ["team@example.invalid"], adminEmails: [], appUrl: "https://example.invalid", secret: "synthetic-photo-guard" } as unknown as Container;
  }

  /** A legacy game that waits for a new photo, with an owner who may delete it. */
  async function waitingGame(c: Container) {
    const { gameId } = await createDraft(c, null, "he");
    await setChildName(c, gameId, "Synthetic", 7);
    expect(await attachPhoto(c, gameId, { buffer: image, mimeType: "image/png", crop: null })).toEqual({ ok: true });
    const owner = await setup.user.create({ data: { id: `${gameId}-owner`, email: `${gameId}@example.invalid` } });
    const game = await setup.game.update({ where: { id: gameId }, data: { ownerId: owner.id, styleVersion: "collage-v1", status: "NEEDS_NEW_PHOTO" } });
    await setup.childProfile.update({ where: { id: game.childProfileId! }, data: { ownerId: owner.id } });
    return { gameId, remove: () => deleteGame(c, gameId, { type: "USER", id: owner.id }, owner.id) };
  }

  /** Who on this schema's connections is waiting for a lock now. */
  const waitingOnLocks = async () => (await setup.$queryRawUnsafe<{ application_name: string }[]>(
    `SELECT application_name FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND application_name LIKE 'findme_photo_%'`)).map(row => row.application_name);
  const livePhotosOf = async (gameId: string) => {
    const game = await setup.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
    return { game, pointer: game.childProfile?.originalPhotoAssetId ?? null };
  };

  it("takes the photo guard, the Game row and the child's profile in one order: no deadlock between a new photo and the legacy deletion", async () => {
    const failures: string[] = [];
    for (let round = 0; round < 8; round++) {
      const c = containerFor(async () => { await sleep(round % 2 ? 150 : 20); return clear; });
      const { gameId, remove } = await waitingGame(c);
      const offset = (round * 37) % 120;
      const [replaced, deleted] = await Promise.allSettled([
        replacePhotoForPaidGame(c, gameId, { buffer: other, mimeType: "image/png", crop: null }),
        sleep(offset).then(remove),
      ]);
      for (const settled of [replaced, deleted]) {
        if (settled.status === "rejected") failures.push(String((settled.reason as { code?: string; message?: string }).code ?? (settled.reason as Error).message));
      }
      expect(deleted).toMatchObject({ status: "fulfilled", value: true });
      // Whichever came first, the deleted game keeps no live photo, and nothing points at one.
      const { game } = await livePhotosOf(gameId);
      expect(game.deletedAt ?? game.status === "DELETED").toBeTruthy();
      expect(await setup.asset.count({ where: { ownerId: game.ownerId, type: "ORIGINAL_PHOTO", status: { not: "DELETED" } } })).toBe(0);
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it("makes a deletion asked for during a check wait on the guard's row lock until the check and its writes are done, past five seconds", async () => {
    const started = gate(), release = gate();
    const events: string[] = [];
    let armed = false;
    const c = containerFor(async () => { if (!armed) return clear; events.push("check"); started.open(); await release.opened; return clear; });
    const { gameId, remove } = await waitingGame(c);
    armed = true;
    const replacing = replacePhotoForPaidGame(c, gameId, { buffer: other, mimeType: "image/png", crop: null });
    await started.opened;
    let finished = false;
    const deletion = remove().then(done => { finished = true; events.push("deleted"); return done; });
    // The main client's connection waits on a row lock: the guard, held by the screening's connection.
    let waiting: string[] = [];
    for (let tries = 0; tries < 50 && !waiting.includes("findme_photo_main"); tries++) { await sleep(100); waiting = await waitingOnLocks(); }
    expect(waiting).toContain("findme_photo_main");
    // Longer than Prisma's default interactive transaction, on both sides.
    await sleep(6_000);
    expect(finished).toBe(false);
    expect(await waitingOnLocks()).toContain("findme_photo_main");
    release.open();
    expect(await replacing).toEqual({ ok: true });
    expect(await deletion).toBe(true);
    expect(events).toEqual(["check", "deleted"]);
    const { game, pointer } = await livePhotosOf(gameId);
    expect(game.deletedAt ?? game.status === "DELETED").toBeTruthy();
    expect(pointer === null || (await setup.asset.findUniqueOrThrow({ where: { id: pointer } })).status === "DELETED").toBe(true);
    expect(await setup.asset.count({ where: { ownerId: game.ownerId, type: "ORIGINAL_PHOTO", status: { not: "DELETED" } } })).toBe(0);
  }, 60_000);

  it("keeps normal traffic on the main connection moving while two screenings are held on their own", async () => {
    const release = gate();
    let inCheck = 0;
    const firstIn = gate();
    let armed = false;
    const c = containerFor(async () => { if (!armed) return clear; inCheck++; firstIn.open(); await release.opened; return clear; });
    const one = await waitingGame(c), two = await waitingGame(c);
    armed = true;
    const screenings = [one, two].map(({ gameId }) => replacePhotoForPaidGame(c, gameId, { buffer: other, mimeType: "image/png", crop: null }));
    await firstIn.opened;
    await sleep(200);
    // Two screenings: one holds the screening connection in its check, the other waits for that connection.
    expect(inCheck).toBe(1);
    // Webhook-like work on the main client meanwhile: reads, and a transaction that writes a game and its trail.
    const { gameId: bystander } = await createDraft(c, null, "he");
    const timings: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      await main.game.findUnique({ where: { id: bystander } });
      await main.$transaction(async tx => {
        await tx.game.update({ where: { id: bystander }, data: { lastError: null } });
        await tx.auditLog.create({ data: { id: `aud_bystander_${i}_${randomBytes(4).toString("hex")}`, actorType: "SYSTEM", action: "synthetic_webhook", entityType: "Game", entityId: bystander } });
      });
      timings.push(performance.now() - t0);
    }
    expect(Math.max(...timings)).toBeLessThan(1_000);
    expect(await waitingOnLocks()).not.toContain("findme_photo_main");
    release.open();
    expect(await Promise.all(screenings)).toEqual([{ ok: true }, { ok: true }]);
    expect(inCheck).toBe(2);
    console.info(`[photo-guard] main-client round trips while two screenings were held: max ${Math.round(Math.max(...timings))} ms over ${timings.length}`);
  }, 60_000);
});

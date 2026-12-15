import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { GET } from "@/app/api/assets/[assetId]/route";
import { DbStorage } from "@/infra/storage/db";
import { SESSION_COOKIE } from "@/lib/server/session";
import { signedAssetUrl } from "@/services/asset.service";
import { createSession } from "@/services/auth.service";
import type { Container } from "@/services/container";
import { guestConfig } from "@/services/__tests__/guest-sharing-fixture";

const adminEmail = vi.hoisted(() => "synthetic-race-admin@example.invalid");
const requestContext = new AsyncLocalStorage<{ container: Container; token?: string; entered?: () => void }>();
vi.mock("@/services/container", () => ({ getContainer: () => {
  const request = requestContext.getStore()!;
  request.entered?.();
  return request.container;
} }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (key: string) =>
  key === "findme_session" ? { value: requestContext.getStore()?.token } : undefined }) }));
vi.mock("@/lib/env", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/env")>(),
  env: () => ({ APP_ENV: "production" }), adminEmails: () => [adminEmail],
}));

// On the disposable loopback PostgreSQL server used by the asset load suite:
// CREATE ROLE synthetic_race LOGIN CONNECTION LIMIT 3;
// CREATE DATABASE synthetic_race OWNER synthetic_race;
// Apply the isolated PostgreSQL Prisma schema to synthetic_race and give this
// suite that URL and the same generated FINDME_PG_ASSET_LOAD_CLIENT.
const database = process.env.FINDME_PG_ASSET_RACES_URL;
const bytes = Buffer.from("synthetic asset bytes for route concurrency tests");

function deferred() {
  let resolve!: () => void;
  return { promise: new Promise<void>(done => { resolve = done; }), resolve };
}

function clients() {
  const url = new URL(database!);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hostname !== "127.0.0.1"
    || url.username !== "synthetic_race" || url.pathname !== "/synthetic_race" || url.search || url.hash) {
    throw new Error("FINDME_PG_ASSET_RACES_URL must name the dedicated synthetic role and database on 127.0.0.1 without URL parameters");
  }
  const clientPath = process.env.FINDME_PG_ASSET_LOAD_CLIENT;
  if (!clientPath || !isAbsolute(clientPath)) throw new Error("FINDME_PG_ASSET_LOAD_CLIENT must name an isolated generated client index.js");
  const { PrismaClient: Pg } = createRequire(import.meta.url)(clientPath) as { PrismaClient: typeof PrismaClient };
  url.searchParams.set("connection_limit", "1");
  url.searchParams.set("pool_timeout", "10");
  const databaseUrl = url.toString();
  const connect = () => new Pg({ datasources: { db: { url: databaseUrl } } });
  const container = (db: PrismaClient) => ({ db, storage: new DbStorage(db), secret: "synthetic-route-races-only-secret",
    appUrl: "https://synthetic.invalid", databaseUrl } as unknown as Container);
  const reader = connect(), writer = connect();
  return { reader, writer, container, close: () => Promise.all([reader.$disconnect(), writer.$disconnect()]) };
}

function request(container: Container, assetId: string, href: string, token?: string, entered?: () => void) {
  return requestContext.run({ container, token, entered }, () => GET(new Request(new URL(href, container.appUrl), {
    headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : undefined,
  }), { params: Promise.resolve({ assetId }) }));
}

it.skipIf(!database)("isolates an owner's private photo from overlapping anonymous and unrelated sessions", async () => {
  const { reader, writer, container, close } = clients();
  const atBlob = deferred(), release = deferred(), anonymousEntered = deferred(), otherEntered = deferred();
  const assetId = `synthetic-private-${randomUUID()}`, ownerId = `${assetId}-owner`, otherId = `${assetId}-other`;
  const href = `/api/assets/${assetId}`;
  try {
    const writerContainer = container(writer);
    await writer.user.createMany({ data: [ownerId, otherId].map(id => ({ id, email: `${id}@example.invalid` })) });
    const owner = await createSession(writerContainer, ownerId), other = await createSession(writerContainer, otherId);
    await writer.asset.create({ data: { id: assetId, ownerId, type: "ORIGINAL_PHOTO", visibility: "PRIVATE", storagePath: assetId, mimeType: "image/png" } });
    await writerContainer.storage.put(assetId, bytes, "image/png");

    let paused = false;
    const db = reader.$extends({ query: { fileBlob: { async findUnique({ args, query }) {
      if (args.where.key === assetId && !paused) {
        paused = true;
        atBlob.resolve();
        await release.promise;
      }
      return query(args);
    } } } }) as unknown as PrismaClient;
    const c = container(db);
    const ownerRead = request(c, assetId, href, owner.sessionToken);
    await Promise.race([atBlob.promise, ownerRead.then(() => { throw new Error("Owner GET finished before reaching the file read"); })]);
    const anonymousRead = request(c, assetId, href, undefined, anonymousEntered.resolve);
    const otherRead = request(c, assetId, href, other.sessionToken, otherEntered.resolve);
    await Promise.all([anonymousEntered.promise, otherEntered.promise]);
    release.resolve();

    const [ownerResponse, anonymousResponse, otherResponse] = await Promise.all([ownerRead, anonymousRead, otherRead]);
    expect(ownerResponse.status).toBe(200);
    expect(Buffer.from(await ownerResponse.arrayBuffer())).toEqual(bytes);
    for (const response of [anonymousResponse, otherResponse]) {
      expect.soft(response.status).toBe(403);
      expect.soft(Buffer.from(await response.arrayBuffer())).not.toEqual(bytes);
    }
  } finally { release.resolve(); await close(); }
}, 15_000);

it.skipIf(!database).each([
  ["delete before blob read", "anonymous"],
  ["delete after blob read", "anonymous"],
  ["unpublish after blob read", "anonymous"],
  ["unpublish after blob read", "owner"],
  ["unpublish after blob read", "admin"],
] as const)(
  "returns 404 for a signed sprite when the game changes concurrently (%s, %s)", async (change, viewer) => {
    const { reader, writer, container, close } = clients();
    const atBlob = deferred(), release = deferred();
    const gameId = `synthetic-race-${randomUUID()}`, userId = `${gameId}-owner`, assetId = `${gameId}-image`;
    try {
      const writerContainer = container(writer);
      const href = signedAssetUrl(writerContainer, assetId);
      const config = guestConfig(gameId, 1);
      delete config.adventure;
      const target = config.scenes[0]!.targets[0]!;
      target.sprite = { kind: "image", width: 512, height: 768, url: href };
      delete target.spriteByVariant;
      await writer.user.create({ data: { id: userId, email: `${userId}@example.invalid` } });
      await writer.game.create({ data: { id: gameId, ownerId: userId, status: "DELIVERED", styleVersion: "local-patch-world-v1", configJson: JSON.stringify(config) } });
      await writer.asset.create({ data: { id: assetId, ownerId: userId, type: "TARGET_SPRITE", visibility: "GAME", storagePath: assetId,
        mimeType: "image/png", provider: "local-patch", providerRequestId: gameId } });
      await writerContainer.storage.put(assetId, bytes, "image/png");
      let sessionToken: string | undefined;
      if (viewer !== "anonymous") {
        const viewerId = viewer === "owner" ? userId : (await writer.user.upsert({
          where: { email: adminEmail }, create: { id: `${gameId}-admin`, email: adminEmail }, update: {},
        })).id;
        sessionToken = (await createSession(writerContainer, viewerId)).sessionToken;
      }
      const baseline = await request(container(reader), assetId, href, sessionToken);
      expect(baseline.status).toBe(200);
      expect(baseline.headers.get("Cache-Control")).toContain("max-age=");

      const db = reader.$extends({ query: { fileBlob: { async findUnique({ args, query }) {
        if (args.where.key !== assetId) return query(args);
        if (change === "delete before blob read") {
          atBlob.resolve();
          await release.promise;
          return query(args);
        }
        const result = await query(args);
        atBlob.resolve();
        await release.promise;
        return result;
      } } } }) as unknown as PrismaClient;
      const started = request(container(db), assetId, href, sessionToken);
      await Promise.race([atBlob.promise, started.then(() => { throw new Error("Signed GET finished before reaching the file read"); })]);
      if (change === "unpublish after blob read") {
        target.sprite = { ...target.sprite, url: signedAssetUrl(writerContainer, `${assetId}-replacement`) };
        await writer.game.update({ where: { id: gameId }, data: { configJson: JSON.stringify(config) } });
      } else {
        const deletedAt = new Date();
        await writer.$transaction([
          writer.game.update({ where: { id: gameId }, data: { status: "DELETED", deletedAt, configJson: null } }),
          writer.asset.update({ where: { id: assetId }, data: { status: "DELETED", deletedAt } }),
          writer.fileBlob.delete({ where: { key: assetId } }),
        ]);
      }
      release.resolve();
      const response = await started;
      expect.soft(response.status).toBe(404);
      expect.soft(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect.soft(Buffer.from(await response.arrayBuffer())).not.toEqual(bytes);
      if (sessionToken) {
        const diagnostic = await request(container(reader), assetId, `/api/assets/${assetId}`, sessionToken);
        expect(diagnostic.status).toBe(200);
        expect(diagnostic.headers.get("Cache-Control")).toBe("private, no-store");
        expect(Buffer.from(await diagnostic.arrayBuffer())).toEqual(bytes);
      }
    } finally { release.resolve(); await close(); }
  }, 15_000,
);

import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { DbStorage } from "../../../infra/storage/db";
import type { Container } from "../../container";
import { deleteLocalPatchGame } from "../local-patch-deletion";
import { LOCAL_PATCH_STYLE, localPatchPrivateInventory } from "../local-patch-world";

// Apply the isolated PostgreSQL Prisma schema to a dedicated loopback database
// owned by synthetic_delete. FINDME_PG_ASSET_LOAD_CLIENT is the isolated client
// generated from that schema, also used by the PostgreSQL asset load fixture.
const database = process.env.FINDME_PG_DELETION_URL;

it.skipIf(!database)("atomically deletes a world with more than 32,767 blob keys on PostgreSQL", async () => {
  const url = new URL(database!);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hostname !== "127.0.0.1"
    || url.username !== "synthetic_delete" || url.pathname !== "/synthetic_deletion" || url.search || url.hash) {
    throw new Error("FINDME_PG_DELETION_URL must name the dedicated loopback deletion fixture without URL parameters");
  }
  const clientPath = process.env.FINDME_PG_ASSET_LOAD_CLIENT;
  if (!clientPath || !isAbsolute(clientPath)) throw new Error("FINDME_PG_ASSET_LOAD_CLIENT must name an isolated PostgreSQL client");
  const { PrismaClient: Pg } = createRequire(import.meta.url)(clientPath) as { PrismaClient: typeof PrismaClient };
  url.searchParams.set("connection_limit", "1");
  const db = new Pg({ datasources: { db: { url: url.toString() } } });
  const gameId = `synthetic-deletion-${randomUUID()}`, ownerId = `${gameId}-owner`;
  const assetId = `${gameId}-asset`, assetKey = `private/${assetId}.png`, unrelatedKey = `${gameId}-unrelated`;
  const actor = { type: "USER", id: ownerId } as const;
  const container = (client: PrismaClient) => ({ db: client, storage: new DbStorage(client), databaseUrl: url.toString() } as unknown as Container);
  const syntheticBlob = (key: string) => ({ key, contentType: "application/octet-stream", data: new Uint8Array([1]) });
  const count = 32_768;
  const batches: string[][] = [];
  try {
    await db.user.create({ data: { id: ownerId, email: `${ownerId}@example.invalid` } });
    await db.game.create({ data: { id: gameId, ownerId, styleVersion: LOCAL_PATCH_STYLE, status: "READY", configJson: "{}" } });
    await db.asset.create({ data: { id: assetId, ownerId, type: "REJECTED_PATCH", visibility: "PRIVATE", provider: "local-patch",
      providerRequestId: gameId, storagePath: assetKey, mimeType: "image/png" } });
    const inventory = [...new Set((await localPatchPrivateInventory({ db }, gameId)).retainedPurchaseKeys)];
    expect(inventory.length).toBeGreaterThan(32_767);
    const keys = [...inventory.slice(0, count), assetKey, unrelatedKey];
    for (let offset = 0; offset < keys.length; offset += 1_000) {
      const batch = keys.slice(offset, offset + 1_000);
      batches.push(batch);
      await db.fileBlob.createMany({ data: batch.map(syntheticBlob) });
    }
    async function countFixtureBlobs() {
      let total = 0;
      for (const keys of batches) total += await db.fileBlob.count({ where: { key: { in: keys } } });
      return total;
    }

    const interrupted = db.$extends({ query: { auditLog: { create({ args, query }) {
      if (args.data.action === "local_patch.deleted") throw new Error("synthetic failure after all delete batches");
      return query(args);
    } } } });
    await expect(deleteLocalPatchGame(container(interrupted as unknown as PrismaClient), gameId, actor, ownerId))
      .rejects.toThrow("synthetic failure after all delete batches");
    expect(await countFixtureBlobs()).toBe(count + 2);
    expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ status: "READY", deletedAt: null, configJson: "{}" });
    expect(await db.asset.findUniqueOrThrow({ where: { id: assetId } })).toMatchObject({ status: "READY", deletedAt: null });

    await expect(deleteLocalPatchGame(container(db), gameId, actor, ownerId)).resolves.toBe(true);
    expect(await countFixtureBlobs()).toBe(1);
    expect(await db.fileBlob.count({ where: { key: unrelatedKey } })).toBe(1);
    expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ status: "DELETED", configJson: null });
    expect(await db.asset.findUniqueOrThrow({ where: { id: assetId } })).toMatchObject({ status: "DELETED" });
    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: gameId, action: "local_patch.deleted" } });
    expect(JSON.parse(audit.metaJson!)).toMatchObject({ privateKeysPurged: count + 1, assetsPurged: 1 });
  } finally {
    try {
      for (const keys of batches) await db.fileBlob.deleteMany({ where: { key: { in: keys } } });
      await db.auditLog.deleteMany({ where: { entityId: gameId } });
      await db.asset.deleteMany({ where: { id: assetId } });
      await db.game.deleteMany({ where: { id: gameId } });
      await db.user.deleteMany({ where: { id: ownerId } });
    } finally { await db.$disconnect(); }
  }
}, 60_000);

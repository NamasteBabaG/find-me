import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { DbStorage } from "../../../infra/storage/db";
import type { Container } from "../../container";
import { deleteLocalPatchGame } from "../local-patch-deletion";
import { HIDE_DECISION, recordHideDecision } from "../hide-decision";
import { LOCAL_PATCH_STYLE, localPatchPrivateInventory } from "../local-patch-world";

// Apply the isolated PostgreSQL Prisma schema to a dedicated loopback database
// owned by synthetic_delete. FINDME_PG_ASSET_LOAD_CLIENT is the isolated client
// generated from that schema, also used by the PostgreSQL asset load fixture.
const database = process.env.FINDME_PG_DELETION_URL;

function postgres() {
  const url = new URL(database!);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hostname !== "127.0.0.1"
    || url.username !== "synthetic_delete" || url.pathname !== "/synthetic_deletion" || url.search || url.hash) {
    throw new Error("FINDME_PG_DELETION_URL must name the dedicated loopback deletion fixture without URL parameters");
  }
  const clientPath = process.env.FINDME_PG_ASSET_LOAD_CLIENT;
  if (!clientPath || !isAbsolute(clientPath)) throw new Error("FINDME_PG_ASSET_LOAD_CLIENT must name an isolated PostgreSQL client");
  const { PrismaClient: Pg } = createRequire(import.meta.url)(clientPath) as { PrismaClient: typeof PrismaClient };
  url.searchParams.set("connection_limit", "1");
  const connect = () => new Pg({ datasources: { db: { url: url.toString() } } });
  const container = (client: PrismaClient) => ({ db: client, storage: new DbStorage(client), databaseUrl: url.toString() } as unknown as Container);
  return { connect, container };
}

it.skipIf(!database)("restarts a deletion whose snapshot lost a race with a committed hide statistic", async () => {
  const { connect, container } = postgres();
  const db = connect(), stats = connect();
  const gameId = "synthetic-deletion-" + randomUUID(), ownerId = gameId + "-owner";
  const record = (attempt: number) => recordHideDecision(container(stats), () => ({
    gameId, hideId: "synthetic-hide", sceneVersion: 13, placementId: "primary", geometry: {}, attempt,
    imageId: null, requestKey: "synthetic:render:" + attempt, phase: "paint", kind: "new-paint",
    decision: "pending-review", charges: [],
  }));
  let snapshots = 0;
  try {
    await db.user.create({ data: { id: ownerId, email: ownerId + "@example.invalid" } });
    await db.game.create({ data: { id: gameId, ownerId, styleVersion: LOCAL_PATCH_STYLE, status: "READY", configJson: "{}" } });
    const overlapping = db.$extends({ query: { game: { async findUnique({args,query}) {
      const result = await query(args);
      // Both transactions read the live row. The writer commits first, so the
      // deletion's original snapshot cannot see the new statistic to scrub.
      if (args.where.id === gameId && args.include?.childProfile && ++snapshots === 1) {
        await record(1);
        expect(await stats.auditLog.count({where:{entityId:gameId, action:HIDE_DECISION, metaJson:{not:null}}})).toBe(1);
      }
      return result;
    }, async updateMany({args,query}) {
      const result = await query(args);
      if (args.data.status === "DELETED") {
        // In the opposite order, statistics must yield to the deletion lock.
        await record(2);
        expect(await stats.auditLog.count({where:{entityId:gameId,action:HIDE_DECISION}})).toBe(1);
      }
      return result;
    } } } });
    await expect(deleteLocalPatchGame(container(overlapping as unknown as PrismaClient), gameId,
      { type:"USER", id:ownerId }, ownerId)).resolves.toBe(true);
    expect(snapshots).toBe(2);
    expect((await db.game.findUniqueOrThrow({where:{id:gameId}})).status).toBe("DELETED");
    await record(3);
    expect(await db.auditLog.findMany({where:{entityId:gameId,action:HIDE_DECISION},select:{metaJson:true}}))
      .toEqual([{metaJson:null}]);
    expect(await db.auditLog.count({where:{entityId:gameId,action:"local_patch.deleted"}})).toBe(1);
  } finally {
    try {
      await db.auditLog.deleteMany({where:{entityId:gameId}});
      await db.game.deleteMany({where:{id:gameId}});
      await db.user.deleteMany({where:{id:ownerId}});
    } finally { await Promise.all([db.$disconnect(), stats.$disconnect()]); }
  }
}, 60_000);

it.skipIf(!database)("atomically deletes a world with more than 32,767 blob keys on PostgreSQL", async () => {
  const { connect, container } = postgres(), db = connect();
  const gameId = `synthetic-deletion-${randomUUID()}`, ownerId = `${gameId}-owner`;
  const assetId = `${gameId}-asset`, assetKey = `private/${assetId}.png`, unrelatedKey = `${gameId}-unrelated`;
  const actor = { type: "USER", id: ownerId } as const;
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

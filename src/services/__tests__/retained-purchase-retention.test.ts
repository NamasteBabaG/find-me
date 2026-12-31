import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import { PrismaRetainedPurchaseStore, RetainedPurchaseError, retainedPurchaseKey } from "../../infra/db/prisma-retained-purchase-store";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../infra/db/world-budget-repository";
import { DbStorage } from "../../infra/storage/db";
import type { Container } from "../container";
import { dailyGenerationSpend } from "../generation/daily-generation-spend";
import { purchaseOnce } from "../generation/paid-operation";
import { WorldBudget } from "../generation/world-budget";
import { FINISHED_GAME_ACTION, finishedGamesToPurge, purgeFinishedGame } from "../retained-purchase-retention";
import { runRetention } from "../retention.service";

let db: PrismaClient, scratch: string, counter = 0;
beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-finished-games-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
});
beforeEach(async () => { await db.auditLog.deleteMany(); await db.game.updateMany({ data: { deletedAt: new Date() } }); });
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(async () => {
  await db.$disconnect();
  const resolved = path.resolve(scratch);
  if (path.dirname(resolved) === realpathSync(tmpdir()) && path.basename(resolved).startsWith("findme-finished-games-")) rmSync(resolved, { recursive: true, force: true });
});

const container = () => ({ db, storage: new DbStorage(db), appUrl: "https://example.invalid", email: { id: "console", send: vi.fn() },
  alertEmails: [], adminEmails: [] }) as unknown as Container;
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const ledgerOf = () => new WorldBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(db)));

const image = (worldId: string, requestKey: string, buy: Parameters<typeof purchaseOnce>[1]["buy"]) =>
  purchaseOnce({ ledger: ledgerOf(), store: new PrismaRetainedPurchaseStore(db) }, {
    worldId, requestKey, scope: "image", operationFingerprint: "a".repeat(64), reserveMicroUsd: 100_000, buy });

/** A game with one paid answer, one shown drawing and three listed ones: free, used by a friend's link, and another game's. */
async function game(status: "DELIVERED" | "REFUNDED" | "TARGETS_GENERATING", finishedDays: number) {
  const id = `fin-game-${++counter}`, worldId = `${id}:board-wizard`, requestKey = "paris-1:standing:render:1";
  const drawing = async (name: string, owner = id) => {
    const asset = { id: `ast_${name}_${counter}`, storagePath: `game/ast_${name}_${counter}.png` };
    await new DbStorage(db).put(asset.storagePath, Buffer.from(name), "image/png");
    await db.asset.create({ data: { ...asset, type: "TARGET_SPRITE", visibility: "GAME", mimeType: "image/png", status: "READY", provider: "local-patch", providerRequestId: owner } });
    return asset;
  };
  const shown = await drawing("shown"), refused = await drawing("refused"), guest = await drawing("guest"), foreign = await drawing("foreign", "another-game");
  await db.game.create({ data: { id, status, styleVersion: "local-patch-world-v1", draftToken: `fin-token-${counter}`,
    deliveredAt: status === "DELIVERED" ? daysAgo(finishedDays) : null, configJson: JSON.stringify({ url: `/api/assets/${shown.id}` }) } });
  if (status === "REFUNDED") {
    const user = await db.user.create({ data: { id: `fin-user-${counter}`, email: `fin-${counter}@example.invalid` } });
    await db.order.create({ data: { id: `fin-order-${counter}`, userId: user.id, gameId: id, amountAgorot: 2900, packageTier: "ONE_WORLD", provider: "mock", paymentStatus: "REFUNDED", refundedAt: daysAgo(finishedDays) } });
  }
  await db.gameScene.create({ data: { id: `fin-scene-${counter}`, gameId: id, sceneSlug: "paris", sceneVersion: 13, orderIndex: 0 } });
  await db.targetInstance.create({ data: { id: `fin-target-${counter}`, gameSceneId: `fin-scene-${counter}`, targetId: "one", targetType: "child", slotAId: "a", slotBId: "b" } });
  await db.targetVariantAsset.create({ data: { id: `fin-row-${counter}`, targetInstanceId: `fin-target-${counter}`, variant: "A", slotId: "a", assetId: shown.id,
    rejectedAssetIdsJson: JSON.stringify([refused.id, guest.id, foreign.id, shown.id]) } });
  await db.guestShare.create({ data: { id: `fin-guest-${counter}`, gameId: id, ownerId: "synthetic", worldSlug: "journey", tokenHash: `fin-hash-${counter}`,
    sourceConfigSha256: "0", configJson: JSON.stringify({ url: `/api/assets/${guest.id}` }), expiresAt: daysAgo(-1), resultsDeleteAt: daysAgo(-1) } });
  const bought = await image(worldId, requestKey, async () => ({ bytes: Buffer.from("synthetic drawing bytes"),
    evidence: { providerNamespace: "openai:find-me-existing", providerRequestId: `req-${id}`, usageId: `usage-${id}`, rawUsage: { output_tokens: 1 }, model: "gpt-image-2", amountMicroUsd: 50_000, costBasis: "provider-billed" } }));
  expect(bought.kind).toBe("bought");
  const key = retainedPurchaseKey(worldId, requestKey);
  await db.fileBlob.update({ where: { key }, data: { createdAt: daysAgo(finishedDays) } });
  return { id, worldId, requestKey, key, shown, refused, guest, foreign, row: `fin-row-${counter}` };
}
const stored = async (a: { storagePath: string }) => await db.fileBlob.count({ where: { key: a.storagePath } }) === 1;

describe("a finished game's raw answers and turned-down drawings", () => {
  it.each(["DELIVERED", "REFUNDED"] as const)("go 14 days after %s, and nothing the game or a friend's link shows goes with them", async status => {
    const g = await game(status, 15), c = container();
    const ledger = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: g.worldId } });
    const before = await db.fileBlob.findUniqueOrThrow({ where: { key: g.key } });
    expect(await finishedGamesToPurge(c)).toEqual([g.id]);
    expect(await purgeFinishedGame(c, g.id)).toEqual({ answers: 1, drawings: 1 });

    const after = await db.fileBlob.findUniqueOrThrow({ where: { key: g.key } });
    expect(Buffer.from(after.data).toString()).not.toContain("bytesBase64");
    expect(after.data.length).toBeLessThan(200);
    expect(after.createdAt).toEqual(before.createdAt);
    expect(await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: g.worldId } })).toEqual(ledger);
    expect([await stored(g.shown), await stored(g.guest), await stored(g.foreign), await stored(g.refused)]).toEqual([true, true, true, false]);
    expect(JSON.parse((await db.targetVariantAsset.findUniqueOrThrow({ where: { id: g.row } })).rejectedAssetIdsJson!)).toEqual([g.guest.id, g.foreign.id, g.shown.id]);
    expect(await finishedGamesToPurge(c)).toEqual([]);
    expect(await db.auditLog.count({ where: { action: FINISHED_GAME_ACTION, entityId: g.id } })).toBe(1);
  });

  it("never lets a removed answer be bought again or read as never bought", async () => {
    const g = await game("DELIVERED", 15), buy = vi.fn();
    await purgeFinishedGame(container(), g.id);
    await expect(new PrismaRetainedPurchaseStore(db).get(g.worldId, g.requestKey)).rejects.toMatchObject({ code: "expired", permanent: true });
    await expect(image(g.worldId, g.requestKey, buy)).rejects.toBeInstanceOf(RetainedPurchaseError);
    expect(buy).not.toHaveBeenCalled();
  });

  it("does not move an old bill into today's spend, even when the ledger row is touched today", async () => {
    const g = await game("DELIVERED", 15);
    const before = (await dailyGenerationSpend(db)).totalCents;
    await purgeFinishedGame(container(), g.id);
    await db.worldBudgetLedger.update({ where: { worldId: g.worldId }, data: { updatedAt: new Date() } });
    expect((await dailyGenerationSpend(db)).totalCents).toBe(before);
  });

  it("leaves a game inside its 14 days, or still being made, untouched", async () => {
    const fresh = await game("DELIVERED", 13), making = await game("TARGETS_GENERATING", 40), c = container();
    expect(await finishedGamesToPurge(c)).toEqual([]);
    for (const g of [fresh, making]) {
      expect(await purgeFinishedGame(c, g.id)).toBeNull();
      expect((await new PrismaRetainedPurchaseStore(db).get(g.worldId, g.requestKey))?.bytes.toString()).toBe("synthetic drawing bytes");
      expect(await stored(g.refused)).toBe(true);
    }
  });

  it("keeps the answer of a call nobody has accounted for, and looks at the game again", async () => {
    const g = await game("DELIVERED", 15), c = container(), key = "paris-1:standing:render:2";
    await ledgerOf().reserve(g.worldId, { requestKey: key, scope: "image", operationFingerprint: "b".repeat(64), reserveMicroUsd: 100_000 });
    const pending = await db.fileBlob.create({ data: { key: retainedPurchaseKey(g.worldId, key), contentType: "application/vnd.findme.retained-purchase+json", data: new Uint8Array(Buffer.from("synthetic unsettled answer")) } });
    expect(await purgeFinishedGame(c, g.id)).toEqual({ answers: 1, drawings: 1 });
    expect(await finishedGamesToPurge(c)).toEqual([g.id]);
    expect(await purgeFinishedGame(c, g.id)).toEqual({ answers: 0, drawings: 0 });
    expect(await db.fileBlob.findUniqueOrThrow({ where: { key: pending.key } })).toEqual(pending);
  });

  it("does nothing in the hourly run until RETENTION_POLICY=v2", async () => {
    const g = await game("DELIVERED", 15), c = container();
    for (const value of ["", "v1"]) {
      vi.stubEnv("RETENTION_POLICY", value);
      expect((await runRetention(c)).failures).toBe(0);
      expect(await stored(g.refused)).toBe(true);
      expect(await new PrismaRetainedPurchaseStore(db).get(g.worldId, g.requestKey)).not.toBeNull();
    }
    vi.stubEnv("RETENTION_POLICY", "v2");
    expect((await runRetention(c)).failures).toBe(0);
    expect(await stored(g.refused)).toBe(false);
    await expect(new PrismaRetainedPurchaseStore(db).get(g.worldId, g.requestKey)).rejects.toMatchObject({ code: "expired" });
  });
});

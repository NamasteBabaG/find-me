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
import { deleteLocalPatchGame } from "../generation/local-patch-deletion";
import { FINISHED_GAME_ACTION, FINISHED_GAMES_PER_RUN, finishedGamesToPurge, purgeFinishedGame, purgeFinishedGames } from "../retained-purchase-retention";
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

/** The first character draft was turned down; the child profile holds the second. */
async function withDrafts(g: { id: string }) {
  const n = ++counter, ownerId = `fin-parent-${n}`, childId = `fin-child-${n}`;
  await db.user.create({ data: { id: ownerId, email: `${ownerId}@example.invalid` } });
  const draft = async (which: string, type: "IDENTITY_SHEET" | "AVATAR") => {
    const visibility = type === "AVATAR" ? "GAME" : "PRIVATE";
    const asset = { id: `ast_${which}_${type}_${n}`, storagePath: `${visibility.toLowerCase()}/ast_${which}_${type}_${n}.png` };
    await new DbStorage(db).put(asset.storagePath, Buffer.from(which), "image/png");
    await db.asset.create({ data: { ...asset, type, visibility, ownerId, mimeType: "image/png", status: "READY", provider: "openai" } });
    return asset;
  };
  const old = [await draft("old", "IDENTITY_SHEET"), await draft("old", "AVATAR")], chosen = [await draft("new", "IDENTITY_SHEET"), await draft("new", "AVATAR")];
  await db.childProfile.create({ data: { id: childId, ownerId, displayName: "Synthetic", identityAssetId: chosen[0]!.id, avatarAssetId: chosen[1]!.id } });
  await db.game.update({ where: { id: g.id }, data: { ownerId, childProfileId: childId } });
  await db.asset.updateMany({ where: { providerRequestId: g.id }, data: { ownerId } });
  await db.auditLog.create({ data: { id: `fin-aud-${n}`, actorType: "SYSTEM", action: "identity-best-of-two:candidate", entityType: "Game", entityId: g.id,
    metaJson: JSON.stringify({ childId, first: { identityAssetId: old[0]!.id, avatarAssetId: old[1]!.id }, second: { identityAssetId: chosen[0]!.id, avatarAssetId: chosen[1]!.id } }) } });
  return { ownerId, childId, old, chosen };
}
const all = (assets: { storagePath: string }[]) => Promise.all(assets.map(stored));

describe("a finished game's raw answers and turned-down drawings", () => {
  it.each(["DELIVERED", "REFUNDED"] as const)("go 14 days after %s, and nothing the game or a friend's link shows goes with them", async status => {
    const g = await game(status, 15), c = container();
    const ledger = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: g.worldId } });
    const before = await db.fileBlob.findUniqueOrThrow({ where: { key: g.key } });
    expect(await finishedGamesToPurge(c)).toEqual([g.id]);
    expect(await purgeFinishedGame(c, g.id)).toEqual({ answers: 1, drawings: 1, drafts: 0, done: true });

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
    expect(await purgeFinishedGame(c, g.id)).toEqual({ answers: 1, drawings: 1, drafts: 0, done: false });
    expect(await finishedGamesToPurge(c)).toEqual([g.id]);
    expect(await purgeFinishedGame(c, g.id)).toEqual({ answers: 0, drawings: 0, drafts: 0, done: false });
    expect(await db.fileBlob.findUniqueOrThrow({ where: { key: pending.key } })).toEqual(pending);
  });

  it("removes the character drafts nobody chose and keeps the chosen ones", async () => {
    const g = await game("DELIVERED", 15), d = await withDrafts(g);
    expect(await purgeFinishedGame(container(), g.id)).toMatchObject({ drafts: 2, done: true });
    expect([await all(d.old), await all(d.chosen)]).toEqual([[false, false], [true, true]]);
    expect(await db.asset.count({ where: { id: { in: d.old.map(a => a.id) }, status: "DELETED" } })).toBe(2);
  });

  it("keeps the drafts while another game of the child is open, then removes them", async () => {
    const g = await game("DELIVERED", 15), d = await withDrafts(g), other = await game("TARGETS_GENERATING", 0), c = container();
    await db.game.update({ where: { id: other.id }, data: { ownerId: d.ownerId, childProfileId: d.childId } });
    expect(await purgeFinishedGame(c, g.id)).toEqual({ answers: 1, drawings: 1, drafts: 0, done: false });
    expect(await all(d.old)).toEqual([true, true]);
    await db.game.update({ where: { id: other.id }, data: { status: "DELIVERED", deliveredAt: daysAgo(15) } });
    expect(await purgeFinishedGame(c, g.id)).toMatchObject({ drafts: 2, done: true });
    expect(await all(d.old)).toEqual([false, false]);
  });

  it("keeps a draft another record still shows", async () => {
    const g = await game("DELIVERED", 15), d = await withDrafts(g);
    await db.guestShare.updateMany({ where: { gameId: g.id }, data: { configJson: JSON.stringify({ url: `/api/assets/${d.old[1]!.id}` }) } });
    await db.childProfile.create({ data: { id: `${d.childId}-b`, ownerId: d.ownerId, displayName: "Synthetic", identityAssetId: d.old[0]!.id } });
    expect(await purgeFinishedGame(container(), g.id)).toMatchObject({ drafts: 0 });
    expect(await all(d.old)).toEqual([true, true]);
  });

  it("a cleaned game can still be deleted by its owner", async () => {
    const g = await game("DELIVERED", 15), d = await withDrafts(g), c = container();
    // The fixture lists a drawing of another game and stores this one's in an older place; a real game does neither.
    await db.guestShare.deleteMany({ where: { gameId: g.id } });
    await db.targetVariantAsset.update({ where: { id: g.row }, data: { rejectedAssetIdsJson: JSON.stringify([g.refused.id]) } });
    await db.asset.update({ where: { id: g.guest.id }, data: { providerRequestId: "another-game" } });
    expect(await purgeFinishedGame(c, g.id)).toMatchObject({ drafts: 2, drawings: 1 });
    expect(await deleteLocalPatchGame({ ...c, storage: new DbStorage(db) }, g.id, { type: "USER", id: d.ownerId }, d.ownerId)).toBe(true);
    expect([await all(d.chosen), await stored(g.shown), await db.fileBlob.count({ where: { key: g.key } })]).toEqual([[false, false], false, 0]);
  });

  it("games that still wait do not hold up the others", async () => {
    const c = container(), key = "paris-1:standing:render:2";
    for (let i = 0; i < FINISHED_GAMES_PER_RUN; i++)
      await ledgerOf().reserve((await game("DELIVERED", 20)).worldId, { requestKey: key, scope: "image", operationFingerprint: "b".repeat(64), reserveMicroUsd: 100_000 });
    const free = await game("DELIVERED", 15);
    await purgeFinishedGames(c, new Date(), (_, work) => work());
    expect(await stored(free.refused)).toBe(false);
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

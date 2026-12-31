import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import { DbStorage } from "../../infra/storage/db";
import type { Container } from "../container";
import { runRetention } from "../retention.service";

let db: PrismaClient, scratch: string, n = 0;
beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-personal-details-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  await db.user.create({ data: { id: "u", email: "synthetic@example.invalid" } });
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => { await db.$disconnect(); rmSync(scratch, { recursive: true, force: true }); });

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
const container = () => ({ db, storage: new DbStorage(db), appUrl: "https://example.invalid", email: { id: "console", send: vi.fn(async () => ({ id: "m" })) },
  alertEmails: [], adminEmails: [] }) as unknown as Container;
async function game(status: string, orders: { paymentStatus: string; refundedAt?: Date }[] = [], childId?: string) {
  const id = ++n, key = `private/pd-${id}.png`;
  if (!childId) {
    await new DbStorage(db).put(key, Buffer.from(`synthetic-${id}`), "image/png");
    await db.asset.create({ data: { id: `photo-${id}`, storagePath: key, type: "ORIGINAL_PHOTO", mimeType: "image/png" } });
    await db.childProfile.create({ data: { id: `child-${id}`, displayName: "Synthetic", ageYears: 6, originalPhotoAssetId: `photo-${id}` } });
  }
  await db.game.create({ data: { id: `game-${id}`, status, ownerId: "u", childProfileId: childId ?? `child-${id}`, title: "Synthetic", giftJson: "{}" } });
  for (const [i, order] of orders.entries()) await db.order.create({ data: { id: `order-${id}-${i}`, userId: "u", gameId: `game-${id}`, amountAgorot: 1, packageTier: "ONE_WORLD", provider: "mock", ...order } });
  return { child: childId ?? `child-${id}`, photo: `photo-${id}`, key, id: `game-${id}` };
}
const photoKept = async (g: { photo: string; key: string }) =>
  (await db.asset.findUniqueOrThrow({ where: { id: g.photo } })).status === "READY" && await db.fileBlob.count({ where: { key: g.key } }) === 1;
const child = (id: string) => db.childProfile.findUniqueOrThrow({ where: { id } });

describe("retention policy v2", () => {
  it("does nothing until switched on, then removes only what the rules name", async () => {
    const old = await game("REFUNDED", [{ paymentStatus: "REFUNDED", refundedAt: ago(15) }]);
    const recent = await game("REFUNDED", [{ paymentStatus: "REFUNDED", refundedAt: ago(13) }]);
    const shared = await game("REFUNDED", [{ paymentStatus: "REFUNDED", refundedAt: ago(15) }]);
    await game("TARGETS_GENERATING", [{ paymentStatus: "PAID" }], shared.child);
    const paidAgain = await game("REFUNDED", [{ paymentStatus: "REFUNDED", refundedAt: ago(15) }, { paymentStatus: "PAID" }]);
    const cancelled = await game("CANCELLED"), ordered = await game("CANCELLED", [{ paymentStatus: "PENDING" }]);
    const deleted = await game("DELETED", [{ paymentStatus: "PAID" }]), delivered = await game("DELIVERED", [{ paymentStatus: "PAID" }]);
    for (const [id, days] of [["old", 31], ["new", 1]] as const) {
      await db.magicLinkToken.create({ data: { id, userId: "u", tokenHash: id, expiresAt: ago(days) } });
      await db.session.create({ data: { id, userId: "u", tokenHash: id, expiresAt: ago(days) } });
    }

    vi.stubEnv("RETENTION_POLICY", "");
    expect((await runRetention(container())).personalDetails).toBeUndefined();
    expect(await photoKept(old)).toBe(true);
    expect((await child(cancelled.child)).displayName).toBe("Synthetic");
    expect(await db.magicLinkToken.count()).toBe(2);

    vi.stubEnv("RETENTION_POLICY", "v2");
    expect(await runRetention(container())).toMatchObject({ failures: 0, personalDetails: { refundedPhotosPurged: 1, childDetailsCleared: 2, loginRowsPurged: 2 } });
    expect(await photoKept(old)).toBe(false);
    expect((await child(old.child)).originalPhotoAssetId).toBeNull();
    for (const kept of [recent, shared, paidAgain, delivered]) expect(await photoKept(kept)).toBe(true);
    for (const cleared of [cancelled, deleted]) {
      expect(await child(cleared.child)).toMatchObject({ displayName: "", ageYears: null });
      expect(await db.game.findUniqueOrThrow({ where: { id: cleared.id } })).toMatchObject({ title: null, giftJson: null });
    }
    for (const kept of [ordered, delivered, old]) expect(await child(kept.child)).toMatchObject({ displayName: "Synthetic", ageYears: 6 });
    expect(await db.magicLinkToken.findMany({ select: { id: true } })).toEqual([{ id: "new" }]);
    expect(await db.order.count()).toBe(9);

    expect((await runRetention(container())).personalDetails).toEqual({ refundedPhotosPurged: 0, childDetailsCleared: 0, loginRowsPurged: 0 });
  });
});

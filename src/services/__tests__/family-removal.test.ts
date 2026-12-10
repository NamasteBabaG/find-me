import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import { DbStorage } from "../../infra/storage/db";
import type { Container } from "../container";
import { discardFamilyDraft, removeEmptyFamilyChild } from "../family-removal.service";
import { familyDrafts } from "../family.service";

let scratch: string, db: PrismaClient, c: Container, sequence = 0;
beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-family-removal-")));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.sqlite").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  await db.user.createMany({ data: [{ id: "parent", email: "parent@example.invalid" }, { id: "other", email: "other@example.invalid" }] });
  c = { db, storage: new DbStorage(db), analytics: { track() {} } } as unknown as Container;
}, 30_000);
afterAll(async () => {
  await db?.$disconnect();
  if (scratch && path.dirname(scratch) === realpathSync(tmpdir()) && path.basename(scratch).startsWith("findme-family-removal-")) rmSync(scratch, { recursive: true, force: true });
});

/** A synthetic draft with a stored (fake) photo. No real child or photo. */
async function draftWithPhoto(status = "PHOTO_UPLOADED", ownerId = "parent") {
  const n = ++sequence, key = `private/synthetic-${n}.jpg`;
  await c.storage.put(key, Buffer.from("not a photo"), "image/jpeg");
  await db.asset.create({ data: { id: `asset-${n}`, ownerId, type: "ORIGINAL_PHOTO", storagePath: key, mimeType: "image/jpeg" } });
  const profile = await db.childProfile.create({ data: { id: `profile-${n}`, ownerId, displayName: "Synthetic", originalPhotoAssetId: `asset-${n}` } });
  const game = await db.game.create({ data: { id: `draft-${n}`, ownerId, status, title: "Where is Synthetic?", childProfileId: profile.id, draftToken: `token-${n}` } });
  return { game, key, assetId: `asset-${n}` };
}
const order = (gameId: string, data: Record<string, unknown>) => db.order.create({ data: { id: `order-${++sequence}`, gameId, userId: "parent",
  amountAgorot: 2900, provider: "mock", packageTier: "ONE_WORLD", ...data } });

describe("a parent deletes an unfinished adventure", () => {
  it("cancels the draft, deletes its photo and takes it off the drafts list", async () => {
    const { game, key, assetId } = await draftWithPhoto();
    expect(await discardFamilyDraft(c, "parent", game.id)).toBe(true);
    const after = await db.game.findUniqueOrThrow({ where: { id: game.id }, include: { childProfile: true } });
    expect(after.status).toBe("CANCELLED");
    expect(after.childProfile?.originalPhotoAssetId).toBeNull();
    expect((await db.asset.findUniqueOrThrow({ where: { id: assetId } })).status).toBe("DELETED");
    expect(await c.storage.exists(key)).toBe(false);
    expect((await familyDrafts(db, "parent")).map(d => d.id)).not.toContain(game.id);
    expect(await db.auditLog.count({ where: { action: "family:draft-discarded", entityId: game.id } })).toBe(1);
  });

  it("walks a photo check that died part-way back before cancelling", async () => {
    const { game } = await draftWithPhoto("PHOTO_VALIDATING");
    expect(await discardFamilyDraft(c, "parent", game.id)).toBe(true);
    expect((await db.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("CANCELLED");
  });

  it("never touches another parent's draft", async () => {
    const { game, key } = await draftWithPhoto("PHOTO_UPLOADED", "other");
    expect(await discardFamilyDraft(c, "parent", game.id)).toBe(false);
    expect((await db.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("PHOTO_UPLOADED");
    expect(await c.storage.exists(key)).toBe(true);
  });

  it("keeps a draft whose payment may still complete, or that was paid", async () => {
    const paying = await draftWithPhoto("CHECKOUT_PENDING");
    expect(await discardFamilyDraft(c, "parent", paying.game.id)).toBe(false);
    const failed = await draftWithPhoto("PAYMENT_FAILED");
    await order(failed.game.id, { paymentStatus: "FAILED", providerPaymentId: "provider-attempt" });
    expect(await discardFamilyDraft(c, "parent", failed.game.id)).toBe(false);
    const paid = await draftWithPhoto("PHOTO_APPROVED");
    await order(paid.game.id, { paymentStatus: "PAID" });
    expect(await discardFamilyDraft(c, "parent", paid.game.id)).toBe(false);
    for (const kept of [paying, failed, paid]) expect(await c.storage.exists(kept.key)).toBe(true);
  });
});

describe("a parent removes an empty child card", () => {
  async function child(ownerId = "parent") {
    return db.familyChild.create({ data: { id: `family-child-${++sequence}`, ownerId, displayName: "Synthetic" } });
  }

  it("removes a card with only cancelled adventures and revokes its passport link", async () => {
    const kid = await child();
    await db.game.create({ data: { id: `gone-${++sequence}`, ownerId: "parent", status: "CANCELLED", familyChildId: kid.id } });
    await db.passportShare.create({ data: { id: `share-${++sequence}`, familyChildId: kid.id, alias: "synthetic", tokenHash: `hash-${sequence}`, expiresAt: new Date(Date.now() + 86_400_000) } });
    expect(await removeEmptyFamilyChild(c, "parent", kid.id)).toBe(true);
    const after = await db.familyChild.findUniqueOrThrow({ where: { id: kid.id } });
    expect(after.deletedAt).not.toBeNull();
    expect(after.displayName).toBe("");
    expect((await db.passportShare.findFirstOrThrow({ where: { familyChildId: kid.id } })).revokedAt).not.toBeNull();
  });

  it("keeps a card that still has a live adventure, and never removes another parent's", async () => {
    const busy = await child();
    await db.game.create({ data: { id: `live-${++sequence}`, ownerId: "parent", status: "DELIVERED", familyChildId: busy.id } });
    expect(await removeEmptyFamilyChild(c, "parent", busy.id)).toBe(false);
    const foreign = await child("other");
    expect(await removeEmptyFamilyChild(c, "parent", foreign.id)).toBe(false);
    for (const id of [busy.id, foreign.id]) expect((await db.familyChild.findUniqueOrThrow({ where: { id } })).deletedAt).toBeNull();
  });
});

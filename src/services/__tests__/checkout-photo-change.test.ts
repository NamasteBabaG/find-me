import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "@/lib/test-schema";
import { MockPaymentProvider } from "@/infra/payment/mock";
import { startCheckout } from "../order.service";
import { boardsOfWorlds } from "../world-catalog.service";
import type { Container } from "../container";

vi.mock("@/domain/spend-policy", () => ({ spendAllowedFor: () => true }));
let scratch: string, db: PrismaClient, sequence = 0;
beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-checkout-photo-change-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
});
afterAll(async () => {
  await db?.$disconnect();
  const absolute = path.resolve(scratch);
  if (path.dirname(absolute) === realpathSync(tmpdir()) && path.basename(absolute).startsWith("findme-checkout-photo-change-")) rmSync(absolute, { recursive: true, force: true });
});

async function draft(status: string, worlds: string[], domain = "example.invalid") {
  const id = `photo-change-${++sequence}`, userId = `${id}-owner`, profileId = `${id}-profile`, photoId = `${id}-photo`, email = `${id}@${domain}`;
  await db.user.create({ data: { id: userId, email } });
  await db.asset.create({ data: { id: photoId, ownerId: userId, type: "ORIGINAL_PHOTO", visibility: "PRIVATE", mimeType: "image/png", storagePath: `private/synthetic-${photoId}.png` } });
  await db.childProfile.create({ data: { id: profileId, ownerId: userId, displayName: "Synthetic", ageYears: 8, originalPhotoAssetId: photoId } });
  const boards = boardsOfWorlds(worlds);
  await db.game.create({ data: { id, ownerId: userId, draftToken: `${id}-cookie`, childProfileId: profileId, locale: "he", status, packageTier: "ONE_WORLD", sceneCount: boards.length,
    scenes: { create: boards.map((sceneSlug, orderIndex) => ({ id: `${id}-${orderIndex}`, sceneSlug, sceneVersion: 12, orderIndex })) } } });
  const payment = new MockPaymentProvider("https://example.invalid", "synthetic-photo-change-secret");
  const c = { db, appUrl: "https://example.invalid", payment, analytics: { track: vi.fn() } } as unknown as Container;
  return { id, userId, email, c, input: { gameId: id, email, currency: "ILS" as const, access: { draftToken: `${id}-cookie`, userId } } };
}

/**
 * A new photo after the world was chosen leaves the draft PHOTO_APPROVED with its world kept. With one world on
 * sale the scenes step skips straight to checkout, so checkout must settle the kept choice, not loop on
 * "finish the previous steps" (two stuck drafts, 2026-12-14).
 */
describe("checkout after a photo change", () => {
  it("settles a kept, complete world choice and opens payment", async () => {
    const f = await draft("PHOTO_APPROVED", ["journey"]);
    expect(await startCheckout(f.c, f.input)).toMatchObject({ ok: true });
    expect((await db.game.findUniqueOrThrow({ where: { id: f.id } })).status).toBe("CHECKOUT_PENDING");
    expect(await db.order.count({ where: { gameId: f.id } })).toBe(1);
  });

  it("stops a plainly mistyped mail provider before any order, with the address that was meant", async () => {
    const f = await draft("PACKAGE_SELECTED", ["journey"]);
    const typed = f.email.replace("@example.invalid", "@gmail.comb");
    expect(await startCheckout(f.c, { ...f.input, email: typed })).toMatchObject({ ok: false, code: "EMAIL_TYPO", params: { suggestion: typed.replace(".comb", ".com") } });
    expect(await db.order.count({ where: { gameId: f.id } })).toBe(0);
  });

  /**
   * The typo check is a guess, and a guess must never stand between a parent and payment: a real address at
   * xmail.com was refused as "gmail.com" (R1 stopped, 2026-12-15), and yahoo.co.jp before it. The parent can say
   * the address is right, and the form sends that exact address back with it.
   */
  it("lets a parent keep a real address the check took for a typo, and the order opens", async () => {
    const f = await draft("PACKAGE_SELECTED", ["journey"]);
    const typed = f.email.replace("@example.invalid", "@xmail.com");
    expect(await startCheckout(f.c, { ...f.input, email: typed })).toMatchObject({ ok: false, code: "EMAIL_TYPO", params: { suggestion: typed.replace("@xmail.com", "@gmail.com") } });
    expect(await startCheckout(f.c, { ...f.input, email: typed, keptEmail: ` ${typed.toUpperCase()} ` })).toMatchObject({ ok: true });
    expect(await db.order.count({ where: { gameId: f.id } })).toBe(1);
  });

  it("keeps only the address the parent confirmed, never another", async () => {
    const f = await draft("PACKAGE_SELECTED", ["journey"]);
    const typed = f.email.replace("@example.invalid", "@xmail.com");
    expect(await startCheckout(f.c, { ...f.input, email: typed, keptEmail: `other-${typed}` })).toMatchObject({ ok: false, code: "EMAIL_TYPO" });
    expect(await startCheckout(f.c, { ...f.input, email: typed.replace("@xmail.com", "@gmail.comb"), keptEmail: typed })).toMatchObject({ ok: false, code: "EMAIL_TYPO" });
    expect(await db.order.count({ where: { gameId: f.id } })).toBe(0);
  });

  it("still stops gmail.comb first, with the suggestion, when nothing was confirmed", async () => {
    const f = await draft("PACKAGE_SELECTED", ["journey"]);
    const typed = f.email.replace("@example.invalid", "@gmail.comb");
    expect(await startCheckout(f.c, { ...f.input, email: typed, keptEmail: "" })).toMatchObject({ ok: false, code: "EMAIL_TYPO", params: { suggestion: typed.replace(".comb", ".com") } });
    expect(await db.order.count({ where: { gameId: f.id } })).toBe(0);
  });

  it("never doubts the signed-in parent's own account address", async () => {
    const f = await draft("PACKAGE_SELECTED", ["journey"], "xmail.com");
    expect(await startCheckout(f.c, { ...f.input, email: ` ${f.email.toUpperCase()} ` })).toMatchObject({ ok: true });
    expect(await db.order.count({ where: { gameId: f.id } })).toBe(1);
  });

  it("still offers the fix first to a visitor who types gmail.comb", async () => {
    const f = await draft("PACKAGE_SELECTED", ["journey"]);
    const typed = f.email.replace("@example.invalid", "@gmail.comb");
    expect(await startCheckout(f.c, { ...f.input, email: typed, access: { ...f.input.access, userId: null } })).toMatchObject({ ok: false, code: "EMAIL_TYPO", params: { suggestion: typed.replace(".comb", ".com") } });
    expect(await db.order.count({ where: { gameId: f.id } })).toBe(0);
  });

  it("still sends a draft with no world chosen back to the previous steps", async () => {
    const f = await draft("PHOTO_APPROVED", []);
    expect(await startCheckout(f.c, f.input)).toMatchObject({ ok: false, code: "PREVIOUS_STEPS" });
    expect(await db.order.count({ where: { gameId: f.id } })).toBe(0);
  });
});

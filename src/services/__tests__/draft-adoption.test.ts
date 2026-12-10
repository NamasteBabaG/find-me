import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import { DbStorage } from "../../infra/storage/db";
import { MockPaymentProvider } from "../../infra/payment/mock";
import type { Container } from "../container";

/**
 * FM-PM-13 A1. Checkout puts an unpaid draft in the name of whatever email is typed. Before this, that person's
 * family area listed the draft and resumed it with the same token its creator still held: a stranger could plant a
 * draft, wait for the parent to add their own child's photo, and open it.
 */
const s = vi.hoisted(() => ({ container: null as unknown, cookie: null as string | null, user: null as { id: string; email: string } | null }));
vi.mock("../../lib/env", () => ({ env: () => ({ APP_ENV: "qa" }), spendGuard: () => ({ appEnv: "qa", realGeneration: false, testers: [] }) }));
vi.mock("../../domain/spend-policy", () => ({ spendAllowedFor: () => true }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/services/container", () => ({ getContainer: () => s.container }));
vi.mock("@/lib/server/session", () => ({ currentUser: async () => s.user, draftTokenFromCookie: async () => s.cookie }));

import { createDraft, setChildName, attachPhoto, selectPackage } from "../create-flow.service";
import { startCheckout, handlePaymentWebhook } from "../order.service";
import { familyDrafts, rotateFamilyDraftToResume, UNVERIFIED_ADOPTION_ACTION } from "../family.service";
import * as auth from "../auth.service";
import { draftBelongsTo } from "@/domain/game/access";
import { GET as draftPhoto } from "@/app/api/drafts/photo/route";

let db: PrismaClient, scratch: string, photo: Buffer, counter = 0;
beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-draft-adoption-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  photo = await sharp({ create: { width: 400, height: 400, channels: 3, background: "#7a8c6d" } }).png().toBuffer();
});
beforeEach(() => { process.env.QA_BOARD_CONDITIONED_WIZARD = "true"; s.cookie = null; s.user = null; });
afterAll(async () => {
  delete process.env.QA_BOARD_CONDITIONED_WIZARD; await db.$disconnect();
  const resolved = path.resolve(scratch);
  if (path.dirname(resolved) === realpathSync(tmpdir()) && path.basename(resolved).startsWith("findme-draft-adoption-")) rmSync(resolved, { recursive: true, force: true });
});

async function fixture() {
  const payment = new MockPaymentProvider("https://example.invalid", "synthetic-adoption-secret");
  const c = { db, storage: new DbStorage(db), payment, appUrl: "https://example.invalid", analytics: { track: vi.fn() } } as unknown as Container;
  s.container = c;
  const { gameId, draftToken } = await createDraft(c, null, "he");
  expect(await setChildName(c, gameId, "Synthetic", 6)).toEqual({ ok: true });
  expect(await attachPhoto(c, gameId, { buffer: photo, mimeType: "image/png", crop: null })).toEqual({ ok: true });
  expect(await selectPackage(c, gameId, "ONE_WORLD")).toEqual({ ok: true });
  const game = await db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
  return { c, payment, gameId, draftToken, game };
}
const parent = async (c: Container) => auth.ensureUser(c, `adoption-parent-${++counter}@example.invalid`);
async function ownedBy(f: Awaited<ReturnType<typeof fixture>>, ownerId: string) {
  await db.$transaction([
    db.game.update({ where: { id: f.gameId }, data: { ownerId } }),
    db.childProfile.update({ where: { id: f.game.childProfileId! }, data: { ownerId } }),
    db.asset.update({ where: { id: f.game.childProfile!.originalPhotoAssetId! }, data: { ownerId } }),
  ]);
}
const markers = (gameId: string) => db.auditLog.findMany({ where: { action: UNVERIFIED_ADOPTION_ACTION, entityType: "Game", entityId: gameId } });
async function photoWith(cookie: string | null, query = "") {
  s.cookie = cookie;
  return draftPhoto(new Request(`https://qa.example.invalid/api/drafts/photo${query}`));
}

describe("a draft checked out in another person's name never becomes that person's draft", () => {
  it("(a) an anonymous stranger's checkout with a parent's email is not listed or resumable for that parent", async () => {
    const f = await fixture(), victim = await parent(f.c);
    expect(await startCheckout(f.c, { gameId: f.gameId, email: victim.email, currency: "ILS", access: { draftToken: f.draftToken, userId: null } })).toMatchObject({ ok: true, userId: victim.id });
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).ownerId).toBe(victim.id);
    expect((await familyDrafts(db, victim.id)).map(d => d.id)).not.toContain(f.gameId);
    expect(await rotateFamilyDraftToResume(db, victim.id, f.gameId)).toBeNull();
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).draftToken).toBe(f.draftToken);
    const [marker] = await markers(f.gameId);
    expect(marker).toMatchObject({ actorType: "SYSTEM", actorId: null });
    expect(JSON.parse(marker!.metaJson!)).toEqual({ signedIn: false });
    expect(marker!.metaJson).not.toContain("@");
    // Reopening the same checkout leaves one marker, not one per attempt.
    expect(await startCheckout(f.c, { gameId: f.gameId, email: victim.email, currency: "ILS", access: { draftToken: f.draftToken, userId: null } })).toMatchObject({ ok: true });
    expect(await markers(f.gameId)).toHaveLength(1);
  });

  it("a signed-in stranger who types someone else's email is marked the same way", async () => {
    const f = await fixture(), stranger = await parent(f.c), victim = await parent(f.c);
    await ownedBy(f, stranger.id);
    expect(await startCheckout(f.c, { gameId: f.gameId, email: victim.email, currency: "ILS", access: { draftToken: f.draftToken, userId: stranger.id } })).toMatchObject({ ok: true, userId: victim.id });
    expect((await familyDrafts(db, victim.id)).map(d => d.id)).not.toContain(f.gameId);
    expect(await rotateFamilyDraftToResume(db, victim.id, f.gameId)).toBeNull();
    expect(await markers(f.gameId)).toEqual([expect.objectContaining({ actorType: "USER", actorId: stranger.id })]);
  });

  it("a signed-in parent checking out in their own name keeps the draft listed and resumable", async () => {
    const f = await fixture(), owner = await parent(f.c);
    await ownedBy(f, owner.id);
    expect(await startCheckout(f.c, { gameId: f.gameId, email: owner.email, currency: "ILS", access: { draftToken: null, userId: owner.id } })).toMatchObject({ ok: true, userId: owner.id });
    expect(await markers(f.gameId)).toHaveLength(0);
    expect((await familyDrafts(db, owner.id)).map(d => d.id)).toContain(f.gameId);
    expect(await rotateFamilyDraftToResume(db, owner.id, f.gameId)).toEqual({ draftToken: expect.any(String) });
  });
});

describe("resume hands out a new token", () => {
  it("(b) after resume the old token opens neither the draft nor its photo; the new one does", async () => {
    const f = await fixture(), owner = await parent(f.c);
    await ownedBy(f, owner.id);
    expect((await photoWith(f.draftToken)).status).toBe(200);
    const resumed = await rotateFamilyDraftToResume(db, owner.id, f.gameId);
    expect(resumed?.draftToken).toBeTruthy(); expect(resumed!.draftToken).not.toBe(f.draftToken);
    const game = await db.game.findUniqueOrThrow({ where: { id: f.gameId } });
    expect(draftBelongsTo(game, f.draftToken, null)).toBe(false);
    expect((await photoWith(f.draftToken)).status).toBe(404);
    expect((await photoWith(f.draftToken, `?draft=${f.gameId}`)).status).toBe(404);
    const fresh = await photoWith(resumed!.draftToken);
    expect(fresh.status).toBe(200); expect(Buffer.from(await fresh.arrayBuffer())).toEqual(photo);
    // A second resume elsewhere takes it from the first browser too.
    const again = await rotateFamilyDraftToResume(db, owner.id, f.gameId);
    expect(again!.draftToken).not.toBe(resumed!.draftToken);
    expect((await photoWith(resumed!.draftToken)).status).toBe(404);
  });

  it("refuses another parent's, a deleted or a paid draft without touching its token", async () => {
    const f = await fixture(), owner = await parent(f.c), other = await parent(f.c);
    await ownedBy(f, owner.id);
    expect(await rotateFamilyDraftToResume(db, other.id, f.gameId)).toBeNull();
    expect(await rotateFamilyDraftToResume(db, "", f.gameId)).toBeNull();
    expect(await rotateFamilyDraftToResume(db, owner.id, "")).toBeNull();
    await db.game.update({ where: { id: f.gameId }, data: { deletedAt: new Date() } });
    expect(await rotateFamilyDraftToResume(db, owner.id, f.gameId)).toBeNull();
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).draftToken).toBe(f.draftToken);
  });
});

describe("after payment the draft token no longer opens the photo", () => {
  it("the buyer keeps the waiting screen, but not the child's photo", async () => {
    const f = await fixture();
    const opened = await startCheckout(f.c, { gameId: f.gameId, email: `adoption-buyer-${++counter}@example.invalid`, currency: "ILS", access: { draftToken: f.draftToken, userId: null } });
    expect(opened.ok).toBe(true);
    expect((await photoWith(f.draftToken)).status).toBe(200);
    const order = await db.order.findFirstOrThrow({ where: { gameId: f.gameId } });
    const body = JSON.stringify({ eventId: `${order.id}-paid`, orderId: order.id, kind: "PAID", amountAgorot: order.amountAgorot, currency: order.currency });
    expect((await handlePaymentWebhook(f.c, body, { "x-mock-signature": f.payment.sign(body) })).status).toBe(200);
    const game = await db.game.findUniqueOrThrow({ where: { id: f.gameId } });
    expect(game.status).toBe("PAID");
    // The signed-out waiting screen (/creating, its status and tick) still recognises the buyer by this token.
    expect(draftBelongsTo(game, f.draftToken, null)).toBe(true);
    expect((await photoWith(f.draftToken)).status).toBe(404);
    expect((await photoWith(f.draftToken, `?draft=${f.gameId}`)).status).toBe(404);
  });
});

import { c, db, draft, photo, sqliteCheckoutWriter, state } from "./image26-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHILD_PROVIDER_GRANT } from "../../../domain/generation/child-provider-grant";
import { FACE_IDENTITY26 } from "../../../domain/generation/child-image-policy";
import { PRODUCTION_IMAGE26 } from "../../../domain/generation/enrollment-authority";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { productionPaidOrder } from "../../../domain/spend-policy";
import { attachPhoto, createDraft } from "../../create-flow.service";
import { startCheckout } from "../../order.service";
import { startOrdinaryCheckout } from "../../world-purchase-checkout.service";
import { image26EnrollmentOf, sealImage26, wizardDraftNeedsRestart, wizardRequiresFaceCrop, wizardSourceAllowed } from "../image26-enrollment";
import { LOCAL_PATCH_SUNBURST_PAINTER } from "../painter-release";
import { sealDetectiveSourceFamily } from "../source-family-scope";
import { qaTrialStopped, requireQaTrialSend } from "../qa-trial-stop";
import { beginWorldPurchase, worldPurchaseContext } from "../../world-purchase.service";
import { identitySourceAuditId, readIdentityReviewPolicy, readIdentitySourcePin } from "../identity-source-release";
import { LOCAL_PATCH_STYLE } from "../local-patch-world";
import { RETENTION_DAYS, runRetention } from "../../retention.service";

/**
 * image26-production/v1 at the service boundary: a launched production under the approved child grant, with synthetic
 * ids, photos and orders only. No provider is called (the fixture blocks fetch) and no real payment exists.
 */
const authority = { kind: "production", release: PRODUCTION_IMAGE26, grant: CHILD_PROVIDER_GRANT.version, payment: "payplus" } as const;
beforeEach(() => {
  state.production = true;
  state.face = true;
  vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("draft creation (step 2: pins)", () => {
  it("enrolls a new launched-production draft under the production authority, with its mandatory soft-v2 review", async () => {
    const { gameId } = await createDraft(c, null, "en");
    expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ styleVersion: LOCAL_PATCH_STYLE, status: "DRAFT" });
    expect(await readIdentitySourcePin(db, gameId)).toMatchObject({ trial: null, face: true, authority });
    expect(await readIdentityReviewPolicy(db, gameId)).toBe("soft-v2");
  });

  it.each<[string, () => void]>([
    ["the switch off", () => { state.image26Release = "off"; }],
    ["no grant", () => { vi.stubEnv("CHILD_PROVIDER_GRANT", ""); }],
    ["another grant version", () => { vi.stubEnv("CHILD_PROVIDER_GRANT", "prod-parity-77e5c20c/v0"); }],
    ["the soft-v1 review, which failed calibration", () => { state.productionReview = "soft-v1"; }],
  ])("keeps today's production path with %s: no engine, no pin, and no throw", async (_, change) => {
    change();
    const { gameId } = await createDraft(c, null, "en");
    expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ styleVersion: "collage-v1", status: "DRAFT" });
    expect(await db.auditLog.findUnique({ where: { id: identitySourceAuditId(gameId) } })).toBeNull();
  });

  it("decides a family's new world draft the same way", async () => {
    const begin = async (n: string) => {
      const ownerId = "usr-world-" + n, familyChildId = "fch-world-" + n;
      await db.user.create({ data: { id: ownerId, email: ownerId + "@example.invalid" } });
      await db.familyChild.create({ data: { id: familyChildId, ownerId, displayName: "Synthetic child" } });
      const result = await beginWorldPurchase(c, { ownerId, familyChildId, worldSlug: "journey", ageYears: 7, locale: "en" });
      if (!result.ok) throw Error("No synthetic world draft: " + result.code);
      return result.gameId;
    };
    const enrolled = await begin("enrolled");
    expect(await db.game.findUniqueOrThrow({ where: { id: enrolled } })).toMatchObject({ styleVersion: LOCAL_PATCH_STYLE });
    expect(await readIdentitySourcePin(db, enrolled)).toMatchObject({ trial: null, authority });
    state.image26Release = "off";
    const plain = await begin("plain");
    expect(await db.game.findUniqueOrThrow({ where: { id: plain } })).toMatchObject({ styleVersion: "collage-v1" });
    expect(await readIdentitySourcePin(db, plain)).toBeNull();
  });
});

/** A family photo: real bytes, never on any synthetic list. */
const real = Buffer.from("a synthetic stand-in for a real family photo, never listed as synthetic");
const face = { x: .2, y: .2, w: .6, h: .6 };
const localPatch = (id: string) => ({ id, styleVersion: LOCAL_PATCH_STYLE });

describe("photo intake (step 3)", () => {
  it("accepts a real photo only with a valid face selection", async () => {
    const f = await draft("prod-intake");
    expect(await wizardRequiresFaceCrop(db, localPatch(f.gameId))).toBe(true);
    expect(await wizardSourceAllowed(db, f.gameId, real, face)).toBe(true);
    expect(await wizardSourceAllowed(db, f.gameId, photo, face)).toBe(true);
    expect(await wizardSourceAllowed(db, f.gameId, real)).toBe(false);
    expect(await wizardSourceAllowed(db, f.gameId, real, null)).toBe(false);
    expect(await wizardSourceAllowed(db, f.gameId, real, { x: 0, y: 0, w: 1, h: 1 })).toBe(false);
    expect(await wizardRequiresFaceCrop(db, { ...localPatch(f.gameId), styleVersion: "collage-v1" })).toBe(false);
    expect(await attachPhoto(c, f.gameId, { buffer: real, mimeType: "image/jpeg", crop: null })).toMatchObject({ ok: false });
  });

  it("follows the enrolled authority, not the release switch: removing the grant closes intake", async () => {
    const f = await draft("prod-intake-live");
    state.image26Release = "off";
    expect(await wizardSourceAllowed(db, f.gameId, real, face)).toBe(true);
    expect(await wizardRequiresFaceCrop(db, localPatch(f.gameId))).toBe(true);
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    expect(await wizardSourceAllowed(db, f.gameId, real, face)).toBe(false);
    expect(await wizardRequiresFaceCrop(db, localPatch(f.gameId))).toBe(false);
  });

  it("never admits a production pin on QA, nor a QA trial pin in production", async () => {
    const prod = await draft("prod-intake-cross");
    state.production = false;
    expect(await wizardSourceAllowed(db, prod.gameId, photo, face)).toBe(false);
    expect(await wizardRequiresFaceCrop(db, localPatch(prod.gameId))).toBe(false);
    const qa = await draft("qa-intake-cross");
    expect(await readIdentitySourcePin(db, qa.gameId)).toMatchObject({ authority: { kind: "qa-trial", trial: state.trial } });
    expect(await wizardSourceAllowed(db, qa.gameId, photo, face)).toBe(true);
    state.production = true;
    expect(await wizardSourceAllowed(db, qa.gameId, photo, face)).toBe(false);
    expect(await wizardSourceAllowed(db, qa.gameId, real, face)).toBe(false);
    expect(await wizardRequiresFaceCrop(db, localPatch(qa.gameId))).toBe(false);
  });

  it("keeps a production pin out of a QA box that runs no trial at all", async () => {
    const prod = await draft("prod-intake-plain-qa");
    Object.assign(state, { production: false, face: false, trial: "", source: "" });
    expect(await wizardSourceAllowed(db, prod.gameId, real)).toBe(false);
  });

  it("asks the browser to continue on a fresh draft when an old upload arrives without a production pin", async () => {
    const f = await draft("prod-intake-unpinned");
    await db.auditLog.deleteMany({ where: { entityId: f.gameId, action: { in: ["generation:identity-source-release", "generation:identity-review-policy"] } } });
    expect(await wizardSourceAllowed(db, f.gameId, real, face)).toBe(false);
    expect(await wizardRequiresFaceCrop(db, localPatch(f.gameId))).toBe(false);
    expect(await wizardDraftNeedsRestart(db, localPatch(f.gameId))).toBe(true);
    expect(await attachPhoto(c, f.gameId, { buffer: photo, mimeType: "image/png", crop: face }))
      .toMatchObject({ ok: false, code: "DRAFT_OUTDATED" });
    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId } }))
      .toMatchObject({ status: "PACKAGE_SELECTED", lastError: null });
    const fresh = await createDraft(c, null, "en");
    expect(await wizardDraftNeedsRestart(db, localPatch(fresh.gameId))).toBe(false);
    expect(await wizardSourceAllowed(db, fresh.gameId, real, face)).toBe(true);
  });
});

const PRODUCTION_SEAL = "generation:production-image26/v1";
const QA_SEAL = "generation:synthetic-image26/v1";
const sealId = (gameId: string) => "aud_image26_" + gameId;
const seal = (gameId: string, payment = "payplus", client: typeof db = db) => client.$transaction(async tx => {
  await sealDetectiveSourceFamily(tx, gameId);
  await sealImage26(tx, gameId, payment);
});
const receipt = (gameId: string, world = "journey", level = "detectives") => ({ release: PRODUCTION_SEAL, gameId, trial: null, world, level,
  version: level === "detectives" ? 13 : 12, model: IMAGE26, contract: FACE_IDENTITY26.version, source: "face-crop-v1", structuredReview: true,
  samePixelReview: "one-unreadable/v1", painter: LOCAL_PATCH_SUNBURST_PAINTER,
  kingdomRelease: world === "kingdom" && level === "detectives" ? "kingdom-generation/v8" : null,
  authority: "production", grant: CHILD_PROVIDER_GRANT.version, payment: "payplus" });
/** QA trial seats held by these games (another test in this file holds one for its own QA game). */
const seatRows = (...gameIds: string[]) => db.auditLog.count({ where: { action: "generation:trial26-seat/v1",
  metaJson: { in: gameIds.map(gameId => JSON.stringify({ gameId })) } } });

/** A PayPlus stand-in: the checkout service sees a provider id, an idempotency contract and a hosted page. No network. */
function payplus() {
  const createCheckout = vi.fn(async (request: { orderId: string }) => ({ checkoutUrl: "https://pay.example.invalid/" + request.orderId,
    providerPaymentId: "pp_" + request.orderId }));
  return { ctx: { ...c, appUrl: "https://shop.example.invalid", payment: { id: "payplus", supportsCheckoutIdempotency: true, createCheckout } } as unknown as typeof c,
    createCheckout };
}
const checkoutInput = (f: { gameId: string; userId: string; email: string }) => ({ gameId: f.gameId, userId: f.userId, email: f.email,
  currency: "ILS" as const, amount: 2900, description: "Synthetic world", locale: "en" as const });

describe("older drafts after the production switch", () => {
  const removePin = (gameId: string) => db.auditLog.delete({ where: { id: identitySourceAuditId(gameId) } });

  it.each([false, true])("returns a wizard error before touching an unpinned checkout (open page: %s)", async open => {
    const { ctx, createCheckout } = payplus();
    const f = await draft(`prod-old-checkout-${open}`, "journey", false);
    await removePin(f.gameId);
    if (open) {
      await db.order.create({ data: { id: `ord-${f.gameId}`, gameId: f.gameId, userId: f.userId, packageTier: "ONE_WORLD",
        currency: "ILS", amountAgorot: 2900, provider: "payplus", paymentStatus: "PENDING",
        checkoutKey: `world-checkout:${f.gameId}`, checkoutUrl: "https://pay.example.invalid/earlier-attempt" } });
      await db.game.update({ where: { id: f.gameId }, data: { status: "CHECKOUT_PENDING" } });
    }
    const where = { gameId: f.gameId };
    const before = await db.game.findUniqueOrThrow({ where: { id: f.gameId }, include: { orders: true } });
    expect(await startCheckout(ctx, { ...checkoutInput(f), access: { userId: f.userId, draftToken: null } }))
      .toMatchObject({ ok: false, code: "DRAFT_OUTDATED" });
    expect(await startOrdinaryCheckout(ctx, checkoutInput(f))).toMatchObject({ ok: false, code: "DRAFT_OUTDATED" });
    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId }, include: { orders: true } })).toEqual(before);
    expect(await db.order.count({ where })).toBe(open ? 1 : 0);
    expect(await db.auditLog.count({ where: { id: sealId(f.gameId) } })).toBe(0);
    expect(createCheckout).not.toHaveBeenCalled();
  });

  async function previousWorld(suffix: string) {
    const ownerId = `usr-old-world-${suffix}`, familyChildId = `fch-old-world-${suffix}`;
    await db.user.create({ data: { id: ownerId, email: `${ownerId}@example.invalid` } });
    await db.familyChild.create({ data: { id: familyChildId, ownerId, displayName: "Synthetic child" } });
    const input = { ownerId, familyChildId, worldSlug: "journey", ageYears: 7, locale: "en" as const };
    const old = await beginWorldPurchase(c, input);
    if (!old.ok) throw Error(old.code);
    await removePin(old.gameId);
    return { input, old };
  }

  it("replaces only the unpaid world intent and keeps the original draft and child profile", async () => {
    const { input, old } = await previousWorld("replaceable");
    const before = await db.game.findUniqueOrThrow({ where: { id: old.gameId }, include: { childProfile: true } });
    expect(await worldPurchaseContext(c, input)).toMatchObject({ active: null, state: "new", ageYears: 7 });
    const attempts = await Promise.all([beginWorldPurchase(c, input), beginWorldPurchase(c, input)]);
    const renewed = attempts.find(result => result.ok && !result.reused);
    if (!renewed?.ok) throw Error("The outdated synthetic world was not replaced");
    expect(attempts).toEqual(expect.arrayContaining([
      expect.objectContaining({ ok: true, gameId: renewed.gameId, reused: false, href: `/create/photo?game=${renewed.gameId}` }),
      expect.objectContaining({ ok: true, gameId: renewed.gameId, reused: true }),
    ]));
    expect(renewed.gameId).not.toBe(old.gameId);
    expect(await readIdentitySourcePin(db, renewed.gameId)).toMatchObject({ trial: null, authority });
    expect(await db.game.findUniqueOrThrow({ where: { id: old.gameId }, include: { childProfile: true } })).toEqual(before);
    expect(await beginWorldPurchase(c, input)).toMatchObject({ ok: true, gameId: renewed.gameId, reused: true });
    expect(await db.game.count({ where: { familyChildId: input.familyChildId } })).toBe(2);
    expect(await db.order.count({ where: { gameId: { in: [old.gameId, renewed.gameId] } } })).toBe(0);
  });

  it("keeps an old world with an outstanding payment attached to its original intent", async () => {
    const { input, old } = await previousWorld("outstanding");
    const order = await db.order.create({ data: { id: "ord-old-world-outstanding", gameId: old.gameId, userId: input.ownerId,
      packageTier: "ONE_WORLD", currency: "ILS", amountAgorot: 2900, provider: "payplus", paymentStatus: "PENDING",
      checkoutUrl: "https://pay.example.invalid/earlier-world" } });
    expect(await beginWorldPurchase(c, input)).toMatchObject({ ok: true, gameId: old.gameId, reused: true,
      href: `/checkout/close?game=${old.gameId}` });
    expect(await db.childWorldPurchase.findUniqueOrThrow({ where: { activeGameId: old.gameId } })).toMatchObject({ familyChildId: input.familyChildId });
    expect(await db.game.count({ where: { familyChildId: input.familyChildId } })).toBe(1);
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toEqual(order);
  });
});

describe("the checkout seal (step 4)", () => {
  it.each([["journey", true], ["journey", false], ["kingdom", true], ["kingdom", false]] as const)(
    "seals a %s world (detectives %s) under the production authority: same id, no seat, no hash", async (world, detectives) => {
      const f = await draft("prod-seal-" + world + detectives, world, detectives);
      await seal(f.gameId);
      const row = await db.auditLog.findUniqueOrThrow({ where: { id: sealId(f.gameId) } });
      const level = detectives ? "detectives" : "explorers";
      expect(row).toMatchObject({ action: PRODUCTION_SEAL, actorType: "SYSTEM", actorId: null, entityType: "Game", entityId: f.gameId,
        metaJson: JSON.stringify(receipt(f.gameId, world, level)) });
      expect(row.metaJson).not.toMatch(/[a-f0-9]{64}/);
      expect(await seatRows(f.gameId)).toBe(0);
      const enrolled = await image26EnrollmentOf(db, f.gameId);
      expect(enrolled).toMatchObject({ release: PRODUCTION_SEAL, gameId: f.gameId, trial: null, world, level, source: "face-crop-v1",
        contract: FACE_IDENTITY26.version, painter: LOCAL_PATCH_SUNBURST_PAINTER });
      expect(enrolled!.authority).toEqual(authority);
    });

  it("is refused when the authority does not hold, and writes nothing", async () => {
    const f = await draft("prod-seal-refused");
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    await expect(seal(f.gameId)).rejects.toThrow("IMAGE26");
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    await expect(seal(f.gameId, "mock")).rejects.toThrow("IMAGE26");
    await db.childProfile.update({ where: { id: f.claim.childId }, data: { photoCropJson: null } });
    await expect(seal(f.gameId)).rejects.toThrow("IMAGE26");
    expect(await db.auditLog.findUnique({ where: { id: sealId(f.gameId) } })).toBeNull();
  });

  it("is not stranded by the release switch: an enrolled draft still checks out with it off", async () => {
    const f = await draft("prod-seal-switch");
    state.image26Release = "off";
    await seal(f.gameId);
    expect((await image26EnrollmentOf(db, f.gameId))!.authority).toEqual(authority);
  });

  it("never reads a QA seal as production, nor a production seal as QA", async () => {
    state.production = false;
    const qa = await draft("qa-seal-cross");
    await qa.checkout();
    state.production = true;
    const read = await image26EnrollmentOf(db, qa.gameId);
    expect(read).toMatchObject({ release: QA_SEAL, trial: state.trial });
    expect(read!.authority).toEqual({ kind: "qa-trial", trial: state.trial });
    expect(JSON.stringify(read)).not.toContain("authority");
    // The QA seal is byte-identical to before image26-production/v1, and so is its enrollment's JSON.
    const qaRow = await db.auditLog.findUniqueOrThrow({ where: { id: sealId(qa.gameId) } });
    expect(qaRow.metaJson).toBe(JSON.stringify({ release: QA_SEAL, gameId: qa.gameId, trial: state.trial, world: "journey", level: "detectives",
      version: 13, model: IMAGE26, contract: FACE_IDENTITY26.version, source: "face-crop-v1", structuredReview: true,
      samePixelReview: "one-unreadable/v1", painter: LOCAL_PATCH_SUNBURST_PAINTER, kingdomRelease: null }));
    expect(JSON.stringify(read)).toBe(qaRow.metaJson);
    expect(Object.keys(read!)).not.toContain("authority");
    await expect(seal(qa.gameId)).rejects.toThrow("IMAGE26");

    const prod = await draft("prod-seal-cross");
    await seal(prod.gameId);
    const row = await db.auditLog.findUniqueOrThrow({ where: { id: sealId(prod.gameId) } });
    await db.auditLog.update({ where: { id: row.id }, data: { action: QA_SEAL } });
    await expect(image26EnrollmentOf(db, prod.gameId)).rejects.toThrow("IMAGE26");
    await db.auditLog.update({ where: { id: row.id }, data: { action: PRODUCTION_SEAL,
      metaJson: JSON.stringify({ ...receipt(prod.gameId), trial: state.trial }) } });
    await expect(image26EnrollmentOf(db, prod.gameId)).rejects.toThrow("IMAGE26");
    // The primary key: a game holds one seal, so a QA seal can never be written beside a production one.
    await db.auditLog.update({ where: { id: row.id }, data: { metaJson: row.metaJson } });
    await expect(db.auditLog.create({ data: { id: sealId(prod.gameId), actorType: "SYSTEM", action: QA_SEAL, entityType: "Game",
      entityId: prod.gameId, metaJson: "{}" } })).rejects.toThrow();
    // A production seal on a QA-pinned game is refused too.
    await db.auditLog.delete({ where: { id: sealId(qa.gameId) } });
    await db.auditLog.create({ data: { ...row, id: sealId(qa.gameId), entityId: qa.gameId, metaJson: JSON.stringify(receipt(qa.gameId)) } });
    await expect(image26EnrollmentOf(db, qa.gameId)).rejects.toThrow("IMAGE26");
  });

  it("reseals an existing order without a second row, and refuses a changed seal", async () => {
    const f = await draft("prod-reseal");
    await seal(f.gameId);
    await db.order.create({ data: { id: "ord-" + f.gameId, gameId: f.gameId, userId: f.userId, provider: "payplus", packageTier: "ONE_WORLD",
      paymentStatus: "PENDING", amountAgorot: 2900 } });
    await seal(f.gameId);
    expect(await db.auditLog.count({ where: { id: sealId(f.gameId) } })).toBe(1);
    const row = await db.auditLog.findUniqueOrThrow({ where: { id: sealId(f.gameId) } });
    await db.auditLog.update({ where: { id: row.id }, data: { metaJson: JSON.stringify({ ...receipt(f.gameId), level: "explorers" }) } });
    await expect(seal(f.gameId)).rejects.toThrow("IMAGE26");
    await db.auditLog.delete({ where: { id: row.id } });
    await expect(seal(f.gameId)).rejects.toThrow("IMAGE26");
  });

  it("seals inside the checkout claim: concurrent checkouts of one world give one seal and one order; three worlds three", async () => {
    const { ctx, createCheckout } = payplus();
    const drafts = [await draft("prod-race-1"), await draft("prod-race-2", "kingdom"), await draft("prod-race-3", "journey", false)];
    const writer = sqliteCheckoutWriter();
    const results = await Promise.all(drafts.flatMap(f => [startOrdinaryCheckout({ ...ctx, db: writer }, checkoutInput(f)),
      startOrdinaryCheckout({ ...ctx, db: writer }, checkoutInput(f))])).finally(() => writer.$disconnect());
    for (const [i, f] of drafts.entries()) {
      expect(results.slice(i * 2, i * 2 + 2).some(r => r.ok)).toBe(true);
      expect(await db.order.count({ where: { gameId: f.gameId } })).toBe(1);
      expect(await db.auditLog.count({ where: { id: sealId(f.gameId), action: PRODUCTION_SEAL } })).toBe(1);
      expect((await image26EnrollmentOf(db, f.gameId))!.authority).toEqual(authority);
    }
    expect(createCheckout).toHaveBeenCalledTimes(3);
    expect(await seatRows(...drafts.map(f => f.gameId))).toBe(0);
  });

  it("keeps the seal through a declined card and a second, paid order", async () => {
    const { ctx, createCheckout } = payplus();
    const f = await draft("prod-declined");
    expect(await startOrdinaryCheckout(ctx, checkoutInput(f))).toMatchObject({ ok: true });
    const first = await db.order.findFirstOrThrow({ where: { gameId: f.gameId } });
    const sealed = await image26EnrollmentOf(db, f.gameId);
    // PayPlus declined it and the hosted page closed: the attempt holds nothing open any more.
    await db.order.update({ where: { id: first.id }, data: { paymentStatus: "FAILED", checkoutUrl: null, providerPaymentId: null,
      events: { create: { id: "evt-declined", provider: "payplus", providerEventId: "pp-declined", kind: "FAILED", payloadJson: "{}" } } } });
    await db.game.update({ where: { id: f.gameId }, data: { status: "PAYMENT_FAILED" } });
    expect(await startOrdinaryCheckout(ctx, checkoutInput(f))).toMatchObject({ ok: true });
    const orders = await db.order.findMany({ where: { gameId: f.gameId }, orderBy: { createdAt: "asc" } });
    expect(orders).toHaveLength(2);
    expect(createCheckout).toHaveBeenCalledTimes(2);
    expect(await db.auditLog.count({ where: { id: sealId(f.gameId) } })).toBe(1);
    expect(await image26EnrollmentOf(db, f.gameId)).toEqual(sealed);
    const second = orders.find(o => o.id !== first.id)!;
    await db.order.update({ where: { id: second.id }, data: { paymentStatus: "PAID", paidAt: new Date(),
      events: { create: { id: "evt-paid", provider: "payplus", providerEventId: "pp-paid", kind: "PAID", payloadJson: "{}" } } } });
    expect(productionPaidOrder(await db.order.findMany({ where: { gameId: f.gameId }, include: { events: true } }), f.userId)).toBe(true);
    expect(await seatRows(f.gameId)).toBe(0);
  });
});

describe("retention of an unpaid production draft (step 10)", () => {
  it("purges the real photo and face selection of a sealed, declined production draft nobody came back to; a paid world is untouched", async () => {
    const { ctx } = payplus();
    const f = await draft("prod-retention-declined");
    expect(await startOrdinaryCheckout(ctx, checkoutInput(f))).toMatchObject({ ok: true });
    const order = await db.order.findFirstOrThrow({ where: { gameId: f.gameId } });
    await db.order.update({ where: { id: order.id }, data: { paymentStatus: "FAILED", checkoutUrl: null, providerPaymentId: null,
      events: { create: { id: "evt-retention-declined", provider: "payplus", providerEventId: "pp-retention-declined", kind: "FAILED", payloadJson: "{}" } } } });
    await db.game.update({ where: { id: f.gameId }, data: { status: "PAYMENT_FAILED" } });
    expect((await image26EnrollmentOf(db, f.gameId))!.authority).toEqual(authority);
    // A sealed production world that was paid for is never a draft to retention.
    const paid = await draft("prod-retention-paid");
    await seal(paid.gameId);
    await db.order.create({ data: { id: "ord-retention-paid", gameId: paid.gameId, userId: paid.userId, provider: "payplus", packageTier: "ONE_WORLD",
      paymentStatus: "PAID", paidAt: new Date(), providerPaymentId: "pp-sale-retention", amountAgorot: 2900,
      events: { create: { id: "evt-retention-paid", provider: "payplus", providerEventId: "pp-retention-paid", kind: "PAID", payloadJson: "{}" } } } });
    await db.game.update({ where: { id: paid.gameId }, data: { status: "PAID", paidAt: new Date() } });
    const photoKey = (gameId: string) => "private/photo-" + gameId + ".jpg";
    expect(await db.fileBlob.count({ where: { key: photoKey(f.gameId) } })).toBe(1);

    const report = await runRetention({ ...c, email: { id: "console", send: vi.fn() } } as unknown as typeof c,
      new Date(Date.now() + (RETENTION_DAYS.abandonedDraft + 1) * 24 * 60 * 60 * 1000));
    expect(report.draftsPurged).toBeGreaterThanOrEqual(1);

    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).toMatchObject({ status: "CANCELLED" });
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: f.claim.childId } }))
      .toMatchObject({ originalPhotoAssetId: null, identityAssetId: null, avatarAssetId: null, photoCropJson: null });
    expect(await db.asset.findUniqueOrThrow({ where: { id: f.claim.photoAssetId } })).toMatchObject({ status: "DELETED" });
    expect(await db.fileBlob.count({ where: { key: photoKey(f.gameId) } })).toBe(0);
    expect(await db.auditLog.count({ where: { entityType: "Game", entityId: f.gameId, action: "retention:draft-purged" } })).toBe(1);
    // The seal names no child data and stays, as a QA seal does.
    expect((await db.auditLog.findUniqueOrThrow({ where: { id: sealId(f.gameId) } })).metaJson).not.toMatch(/[a-f0-9]{64}/);

    expect(await db.game.findUniqueOrThrow({ where: { id: paid.gameId } })).toMatchObject({ status: "PAID" });
    expect(await db.fileBlob.count({ where: { key: photoKey(paid.gameId) } })).toBe(1);
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: paid.claim.childId } })).toMatchObject({ originalPhotoAssetId: paid.claim.photoAssetId });
  });
});

describe("trial-only gates read a production enrollment as closed", () => {
  it("never finds a trial seat open for an enrollment without a trial", async () => {
    expect(await qaTrialStopped(db, null)).toBe(true);
    expect(await qaTrialStopped(db, null, "any-game")).toBe(true);
    await expect(requireQaTrialSend(db, null, "any-game")).rejects.toThrow("QA_TRIAL_PURCHASE_STOPPED");
  });
});

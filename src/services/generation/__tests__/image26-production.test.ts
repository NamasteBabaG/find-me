import { c, db, draft, photo, state } from "./image26-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHILD_PROVIDER_GRANT } from "../../../domain/generation/child-provider-grant";
import { PRODUCTION_IMAGE26 } from "../../../domain/generation/enrollment-authority";
import { attachPhoto, createDraft } from "../../create-flow.service";
import { wizardRequiresFaceCrop, wizardSourceAllowed } from "../image26-enrollment";
import { beginWorldPurchase } from "../../world-purchase.service";
import { identitySourceAuditId, readIdentityReviewPolicy, readIdentitySourcePin } from "../identity-source-release";
import { LOCAL_PATCH_STYLE } from "../local-patch-world";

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
  it("enrolls a new launched-production draft under the production authority, with its mandatory soft-v1 review", async () => {
    const { gameId } = await createDraft(c, null, "en");
    expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ styleVersion: LOCAL_PATCH_STYLE, status: "DRAFT" });
    expect(await readIdentitySourcePin(db, gameId)).toMatchObject({ trial: null, face: true, authority });
    expect(await readIdentityReviewPolicy(db, gameId)).toBe("soft-v1");
  });

  it.each<[string, () => void]>([
    ["the switch off", () => { state.image26Release = "off"; }],
    ["no grant", () => { vi.stubEnv("CHILD_PROVIDER_GRANT", ""); }],
    ["another grant version", () => { vi.stubEnv("CHILD_PROVIDER_GRANT", "prod-parity-77e5c20c/v0"); }],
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

  it("refuses a real photo for an unpinned draft", async () => {
    const f = await draft("prod-intake-unpinned");
    await db.auditLog.deleteMany({ where: { entityId: f.gameId, action: { in: ["generation:identity-source-release", "generation:identity-review-policy"] } } });
    expect(await wizardSourceAllowed(db, f.gameId, real, face)).toBe(false);
    expect(await wizardRequiresFaceCrop(db, localPatch(f.gameId))).toBe(false);
  });
});

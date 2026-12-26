import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import React from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { JOURNEY_FOOTWEAR_RELEASE } from "../../../../content/detectives/journey-window-release-v1";
import { CHILD_PROVIDER_GRANT } from "../../../domain/generation/child-provider-grant";
import { DETECTIVES_OPERATIONAL_RELEASE } from "../../../domain/generation/detectives-operational-policy";
import { EXPLORERS_OPERATIONAL_RELEASE } from "../../../domain/generation/explorers-operational-policy";
import { PLAYER_ART_FINAL_CHOICE_V3 } from "../../../domain/generation/player-art-faults";
import { LEGAL_VERSION } from "../../../domain/legal";
import { MockPaymentProvider } from "../../../infra/payment/mock";
import { mockPhotoSafety } from "../../../infra/photo-safety/types";
import { DbStorage } from "../../../infra/storage/db";
import { applyTestSchema } from "../../../lib/test-schema";
import type { Container } from "../../container";
import { attachPhoto, createDraft, loadDraft, searchLevelTerms, selectWorlds, worldsForDraft } from "../../create-flow.service";
import CreateScenesPage from "@/app/create/scenes/page";
import CreateNamePage from "@/app/create/page";
import CreatePhotoPage from "@/app/create/photo/page";
import CheckoutPage from "@/app/checkout/page";
import { en } from "@/i18n/dictionaries/en";
import { chooseDraftChild } from "../../family.service";
import { startCheckout } from "../../order.service";
import { beginWorldPurchase } from "../../world-purchase.service";
import { boardSpareSelectionOf } from "../board-spare-release";
import { image26EnrollmentOf } from "../image26-enrollment";
import { LOCAL_PATCH_LEAN_RELEASE } from "../lean-release";
import { LOCAL_PATCH_SUNBURST_PAINTER } from "../painter-release";
import { installReleasedTimeTravel } from "../time-travel-bootstrap";
import { DUAL_VISUAL_REVIEW_V3 } from "../visual-review-release";
import { WORLD_COST_RULE } from "../world-cost-rule";

const e = vi.hoisted(
  () =>
    ({
      APP_ENV: "production",
      ENGINE_RELEASE: "launch-v1",
      ENGINE_IMAGE26_RELEASE: "prod-v1",
      CHILD_PROVIDER_GRANT: "",
      PAYMENT_PROVIDER: "payplus",
      PAYPLUS_ENVIRONMENT: "live",
      PURCHASING_ENABLED: "on",
      GENERATION_PROVIDER: "openai",
      GENERATION_MODEL: "gpt-image-2.6-sunburst",
      GENERATION_QUALITY: "medium",
      GENERATION_ENABLED: "on",
      GENERATION_DAILY_CENTS: 15000,
      OPENAI_API_KEY: "synthetic-never-live",
      STORAGE_PROVIDER: "db",
      SEARCH_LEVEL_CHOICE: "on",
      QA_AUTO_APPROVE: "false",
      QA_DELIVER_WITH_PROBLEMS: "false",
      QA_WIZARD_MOCK: "off",
      LOCAL_PATCH_VISUAL_REVIEW: "dual-high-v3",
      LOCAL_PATCH_LEAN: "lean-v1",
      LOCAL_PATCH_PAINTER: "sunburst-v1",
      LOCAL_PATCH_PROMPT_RELEASE: "v19",
      LOCAL_PATCH_QUALITY_CHANNEL: "sync",
      LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1",
      LOCAL_PATCH_IDENTITY_REVIEW: "soft-v2",
      LOCAL_PATCH_PAINT_WIDTH: "3",
      LOCAL_PATCH_OWNER_ART_CHOICE: "off",
      LOCAL_PATCH_PLAYER_ART_VIEW: "",
      LOCAL_PATCH_SPARE_SPOTS: "v3",
      DETECTIVES_WINDOW_RELEASE: "v3",
      KINGDOM_GENERATION_RELEASE: "v8",
      ALERT_EMAILS: "ops@example.invalid",
      ADMIN_EMAILS: "ops@example.invalid",
      GENERATION_RECOVERY_OWNER_EMAIL: "ops@example.invalid",
      SESSION_SECRET: "synthetic-secret-no-real-access",
    }) as Record<string, unknown>,
);
vi.mock("../../../lib/env", () => ({
  env: () => e,
  spendGuard: () => ({ appEnv: "production", realGeneration: true, testers: [] }),
  flag: () => false,
  adminEmails: () => [],
  purchasingMode: () => "on",
}));
class Till extends MockPaymentProvider {
  override readonly id = "payplus" as never;
}
let directory: string, db: PrismaClient, c: Container, photo: Buffer;
vi.mock("@/services/container", () => ({ getContainer: () => c }));
vi.mock("@/lib/server/session", () => ({ currentUser: async () => null, isAdminEmail: () => false }));
vi.mock("@/lib/server/current-draft", () => ({ currentDraft: (id?: string) => (id ? loadDraft(c, id) : null) }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: en, locale: "en" }), getCurrency: async () => "ILS" }));
const forbidden = vi.fn(async () => {
  throw Error("External action forbidden");
});
beforeAll(async () => {
  photo = await sharp({ create: { width: 480, height: 480, channels: 3, background: "#bf2289" } })
    .png()
    .toBuffer();
  installReleasedTimeTravel();
});
beforeEach(async () => {
  e.CHILD_PROVIDER_GRANT = CHILD_PROVIDER_GRANT.version;
  e.LOCAL_PATCH_PLAYER_ART_VIEW = PLAYER_ART_FINAL_CHOICE_V3;
  vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
  forbidden.mockClear();
  vi.stubGlobal("fetch", forbidden);
  directory = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "fm-draft-parity-")));
  db = new PrismaClient({ datasources: { db: { url: "file:" + path.join(directory, "test.db").replaceAll("\\", "/") } } });
  await applyTestSchema(db);
  const appUrl = "https://wizard.invalid";
  c = {
    db,
    storage: new DbStorage(db),
    payment: new Till(appUrl, randomUUID()),
    appUrl,
    analytics: { track: vi.fn() },
    adminEmails: [],
    photoSafety: { prepare: mockPhotoSafety.prepare, check: mockPhotoSafety.check },
    email: { send: forbidden },
    jobs: { enqueue: forbidden },
    avatars: { createCharacter: forbidden, createAvatar: forbidden },
    visualReview: { request: forbidden },
    backgroundReview: { namespace: "openai:find-me-existing", create: forbidden, retrieve: forbidden, cancel: forbidden },
    pinDualVisualReview: true,
    dualVisualReviewRelease: DUAL_VISUAL_REVIEW_V3,
    leanRelease: LOCAL_PATCH_LEAN_RELEASE,
    localPatchPainter: LOCAL_PATCH_SUNBURST_PAINTER,
    detectivesOperationalRelease: DETECTIVES_OPERATIONAL_RELEASE,
    detectivesWindowRelease: JOURNEY_FOOTWEAR_RELEASE,
    explorersOperationalRelease: EXPLORERS_OPERATIONAL_RELEASE,
    worldCostRule: WORLD_COST_RULE,
  } as unknown as Container;
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await db.$disconnect();
  if (path.dirname(directory) === realpathSync(tmpdir()) && path.basename(directory).startsWith("fm-draft-parity-"))
    rmSync(directory, { recursive: true });
  expect(forbidden).not.toHaveBeenCalled();
});
type Level = "explorers" | "detectives";
async function draft(level: Level) {
  const terms = await searchLevelTerms(c, null);
  const d = await createDraft(c, null, "he", { askSearchLevel: terms.asked, searchLevel: level });
  expect(
    await chooseDraftChild(db, {
      ...d,
      actorId: null,
      familyChildId: null,
      name: "Asterfixture",
      ageYears: 8,
      searchLevel: level,
    }),
  ).toEqual({ ok: true });
  expect(
    await attachPhoto(c, d.gameId, { buffer: photo, mimeType: "image/png", crop: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 } }),
  ).toEqual({ ok: true });
  return d;
}
const pay = (d: { gameId: string; draftToken: string }) =>
  startCheckout(c, {
    gameId: d.gameId,
    currency: "ILS",
    email: "synthetic@example.invalid",
    legalVersion: LEGAL_VERSION,
    access: { draftToken: d.draftToken, userId: null },
  });
const list = async (level: Level, id: string) =>
  (await worldsForDraft(c, "local-patch-world-v1", level, id)).map((w) => w.slug);

for (const offer of [undefined, "v1"])
  for (const level of ["explorers", "detectives"] as const)
    for (const world of ["journey", "kingdom", ...(offer ? ["time-travel"] : [])])
      it(`live settings, offer ${offer ?? "off"}, ${level}, ${world}`, async () => {
        vi.stubEnv("TIME_TRAVEL_OFFER", offer);
        const d = await draft(level);
        expect(await list(level, d.gameId)).toContain(world);
        expect(await selectWorlds(c, d.gameId, [world])).toEqual({ ok: true });
        expect(await pay(d)).toMatchObject({ ok: true });
        expect(await image26EnrollmentOf(db, d.gameId)).toMatchObject({ world, level });
      }, 60_000);

for (const level of ["explorers", "detectives"] as const)
  for (const world of ["journey", "kingdom", "time-travel"])
    it(`another world for the same child, ${level}, ${world}`, async () => {
      vi.stubEnv("TIME_TRAVEL_OFFER", "v1");
      const ownerId = "usr_synthetic",
        familyChildId = "fch_synthetic";
      await db.user.create({ data: { id: ownerId, email: "synthetic@example.invalid" } });
      await db.familyChild.create({ data: { id: familyChildId, ownerId, displayName: "Asterfixture" } });
      const usual = await createDraft(c, null, "he", { askSearchLevel: true, searchLevel: level });
      const started = await beginWorldPurchase(c, {
        ownerId,
        familyChildId,
        worldSlug: world,
        ageYears: 8,
        locale: "he",
        searchLevel: level,
      });
      if (!started.ok) throw Error("refused: " + JSON.stringify(started));
      const actions = async (id: string) =>
        (await db.auditLog.findMany({ where: { entityId: id } })).map((r) => r.action).sort();
      const a = await actions(usual.gameId),
        b = await actions(started.gameId);
      expect(b).toEqual(a);
      expect(b).toContain("generation:paint-width");
      const spares = await boardSpareSelectionOf(db, started.gameId);
      expect(spares.releases).toHaveLength(108);
      expect(spares.releases).toEqual((await boardSpareSelectionOf(db, usual.gameId)).releases);
    }, 60_000);

for (const level of ["explorers", "detectives"] as const) {
  for (const offer of ["off", "on", "pre-switch"] as const) {
    it(`renders the actual wizard pages for ${level}, offer: ${offer}`, async () => {
      vi.stubGlobal("React", React);
      vi.stubEnv("TIME_TRAVEL_OFFER", offer === "on" ? "v1" : undefined);
      expect((await CreateNamePage({ searchParams: Promise.resolve({}) })).props.step).toBe(0);
      const d = await draft(level);
      if (offer === "pre-switch") vi.stubEnv("TIME_TRAVEL_OFFER", "v1");
      const input = { searchParams: Promise.resolve({ draft: d.gameId }) };
      expect((await CreatePhotoPage(input)).props.step).toBe(1);
      const page = await CreateScenesPage(input);
      expect(page.props.step).toBe(2);
      const picker = page.props.children.props;
      const slugs = picker.scenes.map((option: { slug: string }) => option.slug);
      expect(slugs.sort()).toEqual(offer === "on" ? ["journey", "kingdom", "time-travel"] : ["journey", "kingdom"]);
      expect(picker.note).toBeUndefined();
      expect(await selectWorlds(c, d.gameId, [offer === "on" ? "time-travel" : "journey"])).toEqual({ ok: true });
      expect((await CheckoutPage(input)).props.step).toBe(3);
    }, 60_000);
  }
  it(`draft opened before the switch, ${level}`, async () => {
    vi.stubEnv("TIME_TRAVEL_OFFER", undefined);
    const d = await draft(level);
    vi.stubEnv("TIME_TRAVEL_OFFER", "v1");
    expect(await list(level, d.gameId)).toEqual(expect.arrayContaining(["journey", "kingdom"]));
    expect(await list(level, d.gameId)).not.toContain("time-travel");
    expect(await selectWorlds(c, d.gameId, ["time-travel"])).toMatchObject({ ok: false, code: "SCENE_UNAVAILABLE" });
    expect(await selectWorlds(c, d.gameId, ["journey"])).toEqual({ ok: true });
    expect(await pay(d)).toMatchObject({ ok: true });
  }, 60_000);
  it(`switch turned off mid-way, ${level}`, async () => {
    vi.stubEnv("TIME_TRAVEL_OFFER", "v1");
    const d = await draft(level);
    expect(await selectWorlds(c, d.gameId, ["time-travel"])).toEqual({ ok: true });
    vi.stubEnv("TIME_TRAVEL_OFFER", "off");
    expect(await pay(d)).toMatchObject({ ok: false });
    expect(await db.order.count({ where: { gameId: d.gameId } })).toBe(0);
    expect(await selectWorlds(c, d.gameId, ["journey"])).toEqual({ ok: true });
    expect(await pay(d)).toMatchObject({ ok: true });
  }, 60_000);
}

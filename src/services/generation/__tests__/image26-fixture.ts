import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, expect, vi } from "vitest";
import { applyTestSchema } from "../../../lib/test-schema";
import { DbStorage } from "../../../infra/storage/db";
import type { Container } from "../../container";
import { DETECTIVES_OPERATIONAL_RELEASE } from "../../../domain/generation/detectives-operational-policy";
import { EXPLORERS_OPERATIONAL_RELEASE } from "../../../domain/generation/explorers-operational-policy";
import { IDENTITY26 } from "../../../domain/generation/planner/image26";
import { pinExplorersOperationalPolicy } from "../explorers-operational-policy";
import { pinWorldCostRule, WORLD_COST_RULE } from "../world-cost-rule";
import { boardsOfWorlds } from "../../world-catalog.service";
import { pinDetectiveSourceScope, sealDetectiveSourceFamily } from "../source-family-scope";
import { pinLocalPatchSourceFamily } from "../source-placement-release";
import { LOCAL_PATCH_LEAN_RELEASE, pinLeanRelease } from "../lean-release";
import { LOCAL_PATCH_SUNBURST_PAINTER, pinLocalPatchPainter } from "../painter-release";
import { pinIdentitySourceRelease } from "../identity-source-release";
import { pinPaintWidth } from "../paint-width-release";
import { pinBoardSpareRelease } from "../board-spare-release";
import { pinVisualReviewRelease, DUAL_VISUAL_REVIEW_V3 } from "../visual-review-release";
import { reserveBoardWizardIdentity } from "../board-conditioned-wizard";
import { type BoardWizardIdentityClaim } from "../board-wizard-identity-lifecycle";
import { identityProvenanceSchema } from "../board-wizard-identity-gate";
import { seedApprovedGame } from "./local-patch-fixtures";
import { sha256Bytes } from "../fixed-sprite";
import { sealImage26 } from "../image26-enrollment";
import { pinJourneyWindowRelease } from "../journey-window-release";
import { JOURNEY_FOOTWEAR_RELEASE, JOURNEY_WINDOW_RELEASE } from "../../../../content/detectives/journey-window-release-v1";
import { identityDispatch } from "../image26-dispatch";

const state = vi.hoisted(() => ({ testers: [] as string[], trial: "", source: "", app: "qa", dailyLimit: 0, face: false, review: "strict-v5",
  /** image26-production/v1: a launched production under the child grant (no QA trial). Off by default. */
  production: false, image26Release: "prod-v1", productionReview: "soft-v2",
  playerArtView: "off" as "off" | import("../../../domain/generation/player-art-faults").PlayerArtContext,
  paintWidth: "1", spareSpots: "off", ownerChoice: "" as "" | "off" | "v1" | "v2" }));
vi.mock("../../../lib/env", () => ({
  env: () => ({ APP_ENV: state.app, SESSION_SECRET: "isolated-test-worker-lease", GENERATION_ENABLED: "on", GENERATION_DAILY_CENTS: state.dailyLimit, QA_AUTO_APPROVE: "false",
    QA_DELIVER_WITH_PROBLEMS: "false", PAYMENT_PROVIDER: "mock", QA_WIZARD_MOCK: "off", LOCAL_PATCH_PAINTER: "sunburst-v1",
    GENERATION_PROVIDER: "openai", OPENAI_API_KEY: "synthetic-never-live", GENERATION_MODEL: "gpt-image-2.6-sunburst", GENERATION_QUALITY: "medium", LOCAL_PATCH_PROMPT_RELEASE: "v19",
    LOCAL_PATCH_IDENTITY_SOURCE: state.face ? "face-crop-v1" : "full-source-v1", LOCAL_PATCH_IDENTITY_REVIEW: state.review, KINGDOM_GENERATION_RELEASE: "v8", QA_IMAGE26_TRIAL: state.trial || undefined,
    ALERT_EMAILS: "ops@example.invalid", QA_IMAGE26_SYNTHETIC_SHA256: state.source || undefined,
    GENERATION_PARENT_DELAY_EMAIL: process.env.GENERATION_PARENT_DELAY_EMAIL,
    LOCAL_PATCH_OWNER_ART_CHOICE: process.env.LOCAL_PATCH_OWNER_ART_CHOICE,
    LOCAL_PATCH_PLAYER_ART_VIEW: state.playerArtView, LOCAL_PATCH_SPARE_SPOTS: state.spareSpots,
    LOCAL_PATCH_PAINT_WIDTH: state.paintWidth,
    ...(state.ownerChoice ? { LOCAL_PATCH_OWNER_ART_CHOICE: state.ownerChoice, GENERATION_RECOVERY_OWNER_EMAIL: "ops@example.invalid",
      SESSION_SECRET: "synthetic-owner-choice-secret-no-real-access" } : {}),
    ...(state.production ? { APP_ENV: "production", ENGINE_RELEASE: "launch-v1", ENGINE_IMAGE26_RELEASE: state.image26Release,
      PAYMENT_PROVIDER: "payplus", PAYPLUS_ENVIRONMENT: "live", PURCHASING_ENABLED: "on", STORAGE_PROVIDER: "db", LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1",
      LOCAL_PATCH_IDENTITY_REVIEW: state.productionReview, QA_IMAGE26_TRIAL: undefined, QA_IMAGE26_SYNTHETIC_SHA256: undefined } : {}) }),
  spendGuard: () => ({ appEnv: "qa", realGeneration: true, testers: state.testers }), flag: () => false, adminEmails: () => [],
}));

export { state };
export const photo = Buffer.from("synthetic-image26-fixture");
const directory = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "fm-qa-26-")));
// The separate offline runner creates its own local database and isolated Prisma client.
const pg = process.env.FINDME_TIMELINE_PG === "local-v1";
if (pg && (!process.env.FINDME_LOCAL_CLIENT || !process.env.VITEST ||
  !/^postgresql:\/\/postgres:[a-f0-9]{64}@127\.0\.0\.1:\d{1,5}\/fm_offline\?schema=fm_replay&connection_limit=1&connect_timeout=6$/.test(process.env.DATABASE_URL ?? "")))
  throw Error("Expected a disposable local timeline database");
const testUrl = pg ? process.env.DATABASE_URL! : "file:" + path.join(directory, "test.db").replaceAll("\\", "/");
export const db = new PrismaClient({ datasources: { db: { url: testUrl } } });
export const sqliteCheckoutWriter = () => new PrismaClient({ datasources: { db: { url: testUrl + "?connection_limit=1" } } });
export const c = { db, storage: new DbStorage(db), payment: { id: "mock" }, adminEmails: [], analytics: { track: vi.fn() } } as unknown as Container;
let n = 0;
const blockedFetch = vi.fn(async () => { throw Error("Network prohibited"); });
beforeAll(async () => {
  vi.stubGlobal("fetch", blockedFetch);
  if (pg) {
    const [result] = await db.$queryRaw<{ ok: boolean }[]>`SELECT current_database() = 'fm_offline' AND to_regclass('fm_replay."Game"') IS NOT NULL AS ok`;
    expect(result?.ok).toBe(true);
  } else await applyTestSchema(db);
});
beforeEach(() => {
  state.trial = "synthetictrial000" + ++n;
  state.source = sha256Bytes(photo);
  state.app = "qa";
  state.face = false;
  state.review = "strict-v5";
  state.production = false;
  state.image26Release = "prod-v1";
  state.productionReview = "soft-v2";
  state.playerArtView = "off";
  state.spareSpots = "off";
  state.paintWidth = "1";
  state.ownerChoice = "";
  state.dailyLimit = 0;
  state.testers.length = 0;
});
afterAll(async () => {
  await db.$disconnect();
  expect(blockedFetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  if (path.dirname(directory) === realpathSync(tmpdir()) && path.basename(directory).startsWith("fm-qa-26-"))
    // Windows can retain a SQLite handle briefly after disconnect. A
    // persistent cleanup failure must still fail the fixture.
    rmSync(directory, { recursive: true, maxRetries: 6, retryDelay: 100 });
});

export async function draft(gameId: string, world = "journey", detectives = true, journeyWindows = false) {
  const version = detectives ? 13 : 12;
  const level = detectives ? "detectives" : "explorers";
  const f = await seedApprovedGame(c, db, { gameId, approved: false, styleVersion: "local-patch-world-v1", status: "DRAFT",
    withJob: false, scenes: boardsOfWorlds([world]).map(slug => ({ slug, version })) });
  state.testers.push(f.email);
  const childId = "chl-" + gameId, photoAssetId = "ast-photo-" + gameId;
  await db.fileBlob.update({ where: { key: "private/photo-" + gameId + ".jpg" }, data: { data: new Uint8Array(photo) } });
  await db.childProfile.update({ where: { id: childId }, data: { originalPhotoAssetId: null, identityAssetId: null } });
  await db.game.update({ where: { id: gameId }, data: { searchLevel: level } });
  await db.$transaction(async tx => {
    await pinVisualReviewRelease(tx, gameId, DUAL_VISUAL_REVIEW_V3);
    await pinLeanRelease(tx, gameId, LOCAL_PATCH_LEAN_RELEASE);
    await pinIdentitySourceRelease(tx, gameId);
    await pinPaintWidth(tx, gameId);
    await pinBoardSpareRelease(tx, gameId, level);
    if (detectives) {
      await pinDetectiveSourceScope(tx, gameId, DETECTIVES_OPERATIONAL_RELEASE, c.storage.id);
      if (journeyWindows && world === "journey") await pinJourneyWindowRelease(tx, gameId,
        state.spareSpots === "v3" ? JOURNEY_FOOTWEAR_RELEASE : JOURNEY_WINDOW_RELEASE);
    } else {
      await pinLocalPatchSourceFamily(tx, gameId, { sceneVersion: version, searchLevel: level });
      await pinExplorersOperationalPolicy(tx, gameId, EXPLORERS_OPERATIONAL_RELEASE, c.storage.id);
    }
    await pinWorldCostRule(tx, gameId, WORLD_COST_RULE);
    await pinLocalPatchPainter(tx, gameId, LOCAL_PATCH_SUNBURST_PAINTER);
    await tx.game.update({ where: { id: gameId }, data: { status: "PACKAGE_SELECTED" } });
    await tx.childProfile.update({ where: { id: childId }, data: { originalPhotoAssetId: photoAssetId,
      ...(state.face ? { photoCropJson: JSON.stringify({ x: .25, y: .25, w: .5, h: .5 }) } : {}) } });
  });
  const checkout = () => db.$transaction(async tx => {
    await sealDetectiveSourceFamily(tx, gameId);
    await sealImage26(tx, gameId, "mock");
  });
  const claim: BoardWizardIdentityClaim = { gameId, jobId: "job_" + gameId, jobAttempt: 1, styleVersion: "local-patch-world-v1",
    ownerId: f.userId, childId, photoAssetId, identityAssetId: null, avatarAssetId: null, ageYears: 8, childName: "Yuval" };
  return { ...f, checkout, claim };
}

export async function prepare(image: Buffer = photo, world = "journey", detectives = true) {
  state.source = sha256Bytes(image);
  const f = await draft("game_purchase" + n, world, detectives);
  if (image !== photo) {
    await db.fileBlob.update({ where: { key: "private/photo-" + f.gameId + ".jpg" }, data: { data: new Uint8Array(image) } });
    await db.asset.update({ where: { id: f.claim.photoAssetId }, data: { bytes: image.length } });
  }
  await f.checkout();
  const { gameId, claim } = f;
  await db.game.update({ where: { id: gameId }, data: { status: "AVATAR_GENERATING", paidAt: new Date() } });
  await db.order.create({ data: { id: gameId, gameId, userId: f.userId, provider: "mock", packageTier: "ONE_WORLD", paymentStatus: "PAID",
    paidAt: new Date(), amountAgorot: 3900, events: { create: { id: gameId, providerEventId: gameId, provider: "mock", kind: "PAID", payloadJson: "{}" } } } });
  await db.generationJob.create({ data: { id: claim.jobId, gameId, attempts: 1, currentStep: "avatar", status: "RUNNING", stepsJson: "{}" } });
  const provenance = identityProvenanceSchema.parse({ promptVersion: state.face ? "character-face-crop/v1" : "character-v8-full-source-volume-identity", quality: "medium",
    photoAssetId: claim.photoAssetId, photoSha256: sha256Bytes(image), crop: state.face ? { x: .25, y: .25, w: .5, h: .5 } : null, ageYears: 8,
    style: { version: IDENTITY26.style, atlasSha256: "f".repeat(64), catalogSha256: "b".repeat(64) } });
  const dispatch = await identityDispatch(c, claim, provenance, image, 1, { childId: claim.childId, name: claim.childName });
  const reserve = () => reserveBoardWizardIdentity(c, gameId, dispatch.fingerprint, 1);
  return { ...f, dispatch, reserve, provenance };
}

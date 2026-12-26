import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
const config = vi.hoisted(() => ({ APP_ENV: "qa", LOCAL_PATCH_IDENTITY_SOURCE: "full-source-v1", LOCAL_PATCH_IDENTITY_REVIEW: "strict-v5" } as Record<string, string>));
vi.mock("../../../lib/env", () => ({ env: () => config }));
import { IDENTITY_REVIEW_POLICY_ACTION, IDENTITY_SOURCE_ACTION, IDENTITY_SOURCE_RELEASE, identityReviewPolicyAuditId, identityReviewPolicyReceipt,
  identitySourceAuditId, identitySourceReceipt, identitySourceReleaseOf, pinIdentitySourceRelease, playerArtReviewOf,
  readIdentityReviewPolicy, readIdentitySourcePin, readPlayerArtReviewPin } from "../identity-source-release";
import { CHILD_PROVIDER_GRANT } from "../../../domain/generation/child-provider-grant";
import { FINISH_INDEPENDENT_WORK } from "../../../domain/generation/planner/decide";
import { boardSpareSelectionOf, pinBoardSpareRelease } from "../board-spare-release";
import { FACE_IDENTITY26 } from "../../../domain/generation/child-image-policy";
import { PRODUCTION_IMAGE26 } from "../../../domain/generation/enrollment-authority";
import { PLAYER_ART_FINAL_CHOICE, PLAYER_ART_FINAL_CHOICE_V2, PLAYER_ART_FINAL_CHOICE_V3, PLAYER_ART_GAME_VIEW } from "../../../domain/generation/player-art-faults";

function fixture(patch = {}, order: unknown = null, job: unknown = null) {
  const create = vi.fn(), tx = { game: { findUniqueOrThrow: vi.fn(async () => ({ status: "DRAFT", styleVersion: "local-patch-world-v1", ...patch })) },
    order: { findFirst: vi.fn(async () => order) }, generationJob: { findFirst: vi.fn(async () => job) }, auditLog: { create } } as unknown as Prisma.TransactionClient;
  return { tx, create };
}
afterEach(() => Object.assign(config, { APP_ENV: "qa", LOCAL_PATCH_IDENTITY_SOURCE: "full-source-v1", LOCAL_PATCH_IDENTITY_REVIEW: "strict-v5" }));
describe("prospective full-source identity pin", () => {
  it("pins exactly once at a fresh draft boundary and reads only its immutable receipt", async () => {
    const f = fixture(); await pinIdentitySourceRelease(f.tx, "synthetic-draft");
    const data = f.create.mock.calls[0]![0].data;
    expect(data).toEqual({ id: identitySourceAuditId("synthetic-draft"), actorType: "SYSTEM", action: IDENTITY_SOURCE_ACTION,
      entityType: "Game", entityId: "synthetic-draft", metaJson: JSON.stringify(identitySourceReceipt("synthetic-draft")) });
    const db = { auditLog: { findUnique: async () => ({ ...data, actorId: null }) } } as unknown as Prisma.TransactionClient;
    expect(await identitySourceReleaseOf(db, "synthetic-draft")).toBe(IDENTITY_SOURCE_RELEASE);
    data.metaJson = JSON.stringify({ ...identitySourceReceipt("synthetic-draft"), styleVersion: "board-matched-identity/v5" });
    await expect(identitySourceReleaseOf(db, "synthetic-draft")).rejects.toThrow("invalid");
  });
  it.each([{ status: "AVATAR_GENERATING" }, { paidAt: new Date() }, { readyAt: new Date() }, { configJson: "{}" }, { deletedAt: new Date() }, { styleVersion: "collage-v1" }])("cannot repin a started/paid or foreign game: %j", async patch => {
    const f = fixture(patch); await expect(pinIdentitySourceRelease(f.tx, "existing")).rejects.toThrow("unstarted"); expect(f.create).not.toHaveBeenCalled();
  });
  it.each(["order", "job"])("does not retrofit a draft with a retained %s", async kind => {
    const f = fixture({}, kind === "order" ? {} : null, kind === "job" ? {} : null);
    await expect(pinIdentitySourceRelease(f.tx, "existing")).rejects.toThrow("unstarted"); expect(f.create).not.toHaveBeenCalled();
  });
  it("is off by default and refuses production rather than silently activating it", async () => {
    config.LOCAL_PATCH_IDENTITY_SOURCE = "legacy";
    const f = fixture(); await pinIdentitySourceRelease(f.tx, "existing"); expect(f.tx.game.findUniqueOrThrow).not.toHaveBeenCalled();
    config.LOCAL_PATCH_IDENTITY_SOURCE = "full-source-v1"; config.APP_ENV = "production";
    await expect(pinIdentitySourceRelease(f.tx, "existing")).rejects.toThrow("QA only"); expect(f.create).not.toHaveBeenCalled();
  });
  it("an unpinned world remains legacy even while the flag is enabled", async () => {
    const db = { auditLog: { findUnique: async () => null } } as unknown as Prisma.TransactionClient;
    expect(await identitySourceReleaseOf(db, "existing")).toBeNull();
  });
  it("pins the soft identity review only on a fresh real-photo draft when selected, and never by default", async () => {
    const strict = fixture(); await pinIdentitySourceRelease(strict.tx, "strict-draft");
    expect(strict.create).toHaveBeenCalledOnce();
    config.LOCAL_PATCH_IDENTITY_REVIEW = "soft-v1";
    const soft = fixture(); await pinIdentitySourceRelease(soft.tx, "soft-draft");
    expect(soft.create).toHaveBeenCalledTimes(2);
    const row = soft.create.mock.calls[1]![0].data;
    expect(row).toEqual({ id: identityReviewPolicyAuditId("soft-draft"), actorType: "SYSTEM", action: IDENTITY_REVIEW_POLICY_ACTION,
      entityType: "Game", entityId: "soft-draft", metaJson: JSON.stringify(identityReviewPolicyReceipt("soft-draft")) });
    const db = { auditLog: { findUnique: async ({ where }: { where: { id: string } }) => where.id === row.id ? { ...row, actorId: null } : null } } as unknown as Prisma.TransactionClient;
    expect(await readIdentityReviewPolicy(db, "soft-draft")).toBe("soft-v1");
    expect(await readIdentityReviewPolicy(db, "strict-draft")).toBeNull();
    row.metaJson = JSON.stringify({ ...identityReviewPolicyReceipt("soft-draft"), maxRepaints: 9 });
    await expect(readIdentityReviewPolicy(db, "soft-draft")).rejects.toThrow("invalid");
  });
  it("pins the soft review on a QA synthetic face trial draft only when selected, so QA runs the production question", async () => {
    Object.assign(config, { LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", QA_IMAGE26_TRIAL: "synthetictrial00001", QA_IMAGE26_SYNTHETIC_SHA256: "1".repeat(64),
      GENERATION_MODEL: "gpt-image-2.6-sunburst", LOCAL_PATCH_PAINTER: "sunburst-v1", PAYMENT_PROVIDER: "mock", GENERATION_PROVIDER: "openai",
      GENERATION_QUALITY: "medium", QA_AUTO_APPROVE: "false", QA_DELIVER_WITH_PROBLEMS: "false", QA_WIZARD_MOCK: "off" });
    try {
      const strict = fixture(); await pinIdentitySourceRelease(strict.tx, "trial-strict");
      expect(strict.create).toHaveBeenCalledOnce();
      expect(JSON.parse(strict.create.mock.calls[0]![0].data.metaJson)).toMatchObject({ source: "face-crop-v1", trial: "synthetictrial00001" });
      config.LOCAL_PATCH_IDENTITY_REVIEW = "soft-v2";
      const second = fixture(); await pinIdentitySourceRelease(second.tx, "trial-soft-v2");
      expect(await readIdentityReviewPolicy(rowsOf(second.create), "trial-soft-v2")).toBe("soft-v2");
      config.LOCAL_PATCH_IDENTITY_REVIEW = "soft-v1";
      const soft = fixture(); await pinIdentitySourceRelease(soft.tx, "trial-soft");
      expect(soft.create).toHaveBeenCalledTimes(2);
      expect(soft.create.mock.calls[1]![0].data).toEqual({ id: identityReviewPolicyAuditId("trial-soft"), actorType: "SYSTEM",
        action: IDENTITY_REVIEW_POLICY_ACTION, entityType: "Game", entityId: "trial-soft", metaJson: JSON.stringify(identityReviewPolicyReceipt("trial-soft")) });
    } finally {
      for (const key of ["QA_IMAGE26_TRIAL", "QA_IMAGE26_SYNTHETIC_SHA256", "GENERATION_MODEL", "LOCAL_PATCH_PAINTER", "PAYMENT_PROVIDER", "GENERATION_PROVIDER",
        "GENERATION_QUALITY", "QA_AUTO_APPROVE", "QA_DELIVER_WITH_PROBLEMS", "QA_WIZARD_MOCK"]) delete config[key];
    }
  });
  it("never pins the soft review on a legacy (unpinned) draft", async () => {
    config.LOCAL_PATCH_IDENTITY_SOURCE = "legacy"; config.LOCAL_PATCH_IDENTITY_REVIEW = "soft-v1";
    const f = fixture(); await pinIdentitySourceRelease(f.tx, "legacy-draft"); expect(f.create).not.toHaveBeenCalled();
  });
});

const QA_TRIAL = { LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", QA_IMAGE26_TRIAL: "synthetictrial00001", QA_IMAGE26_SYNTHETIC_SHA256: "1".repeat(64),
  GENERATION_MODEL: "gpt-image-2.6-sunburst", LOCAL_PATCH_PAINTER: "sunburst-v1", PAYMENT_PROVIDER: "mock", GENERATION_PROVIDER: "openai",
  GENERATION_QUALITY: "medium", QA_AUTO_APPROVE: "false", QA_DELIVER_WITH_PROBLEMS: "false", QA_WIZARD_MOCK: "off" };
/** image26-production/v1 under the approved child grant: every launchImage26Gaps requirement, synthetic values only. */
const PRODUCTION = { APP_ENV: "production", ENGINE_RELEASE: "launch-v1", ENGINE_IMAGE26_RELEASE: "prod-v1", PAYMENT_PROVIDER: "payplus",
  PAYPLUS_ENVIRONMENT: "live", LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", LOCAL_PATCH_IDENTITY_REVIEW: "soft-v2", GENERATION_PROVIDER: "openai",
  GENERATION_MODEL: "gpt-image-2.6-sunburst", GENERATION_ENABLED: "on", STORAGE_PROVIDER: "db" };
const reset = () => { for (const key of Object.keys(config)) delete config[key];
  Object.assign(config, { APP_ENV: "qa", LOCAL_PATCH_IDENTITY_SOURCE: "full-source-v1", LOCAL_PATCH_IDENTITY_REVIEW: "strict-v5" }); vi.unstubAllEnvs(); };
/** Reads back exactly the rows a fixture wrote. */
const rowsOf = (create: ReturnType<typeof vi.fn>) => ({ auditLog: { findUnique: async ({ where }: { where: { id: string } }) => {
  const row = create.mock.calls.map(call => call[0].data).find(data => data.id === where.id);
  return row ? { ...row, actorId: null } : null;
} } }) as unknown as Prisma.TransactionClient;

describe("QA trial receipts stay byte-identical (image26-production/v1)", () => {
  afterEach(reset);
  it("reads the completion rule only from the exact saved catalog, preserving historical drafts", async () => {
    Object.assign(config, QA_TRIAL, { LOCAL_PATCH_IDENTITY_REVIEW: "soft-v2", LOCAL_PATCH_PLAYER_ART_VIEW: PLAYER_ART_FINAL_CHOICE_V3 });
    for (const completion of [undefined, FINISH_INDEPENDENT_WORK] as const) {
      const gameId = completion ? "new-draft" : "sealed-draft";
      const f = fixture();
      await pinIdentitySourceRelease(f.tx, gameId);
      const db = rowsOf(f.create);
      db.auditLog.create = f.create;
      config.LOCAL_PATCH_SPARE_SPOTS = completion ? "v3" : "v1";
      await pinBoardSpareRelease(db, gameId, "detectives");
      config.LOCAL_PATCH_SPARE_SPOTS = completion ? "v1" : "v3";
      const row = f.create.mock.calls.at(-1)![0].data;
      expect(Object.hasOwn(JSON.parse(row.metaJson), "completion")).toBe(!!completion);
      expect((await boardSpareSelectionOf(db, gameId)).completion).toBe(completion);
      const saved = row.metaJson;
      if (!completion) {
        const explorer = fixture();
        await pinIdentitySourceRelease(explorer.tx, gameId);
        const explorerDb = rowsOf(explorer.create);
        explorerDb.auditLog.create = explorer.create;
        await pinBoardSpareRelease(explorerDb, gameId, "explorers");
        expect(explorer.create.mock.calls.at(-1)![0].data.metaJson).toBe(saved);
      }
      row.metaJson = saved.replace(gameId, "other");
      await expect(boardSpareSelectionOf(db, gameId)).rejects.toThrow("invalid authored record list");
      if (completion) {
        row.metaJson = saved.replace(FINISH_INDEPENDENT_WORK, "invented");
        await expect(boardSpareSelectionOf(db, gameId)).rejects.toThrow("invalid authored record list");
        const partial = JSON.parse(saved);
        partial.records.pop();
        row.metaJson = JSON.stringify(partial);
        await expect(boardSpareSelectionOf(db, gameId)).rejects.toThrow("incomplete independent-work receipt");
        const missingPrimary = JSON.parse(saved);
        delete missingPrimary.parisPrimarySha256;
        row.metaJson = JSON.stringify(missingPrimary);
        await expect(boardSpareSelectionOf(db, gameId)).rejects.toThrow("incomplete independent-work receipt");
      }
    }
  });
  it("pins player-art decisions for a fresh synthetic soft v2 draft", async () => {
    Object.assign(config, QA_TRIAL, { LOCAL_PATCH_IDENTITY_REVIEW: "soft-v2" });
    const game = fixture();
    await pinIdentitySourceRelease(game.tx, "new-soft-draft");
    const db = rowsOf(game.create);
    expect(game.create).toHaveBeenCalledTimes(3);
    expect(await playerArtReviewOf(db, "new-soft-draft")).toBe("player-art-review/v1");
    expect(await playerArtReviewOf(db, "older-draft")).toBeUndefined();
    game.create.mock.calls[2]![0].data.metaJson = JSON.stringify({ gameId: "another-draft", policy: "player-art-review/v1" });
    await expect(playerArtReviewOf(db, "new-soft-draft")).rejects.toThrow("invalid");
  });

  it("pins game-view review only to fresh opted-in synthetic drafts and preserves it across flag changes", async () => {
    Object.assign(config, QA_TRIAL, { LOCAL_PATCH_IDENTITY_REVIEW: "soft-v2" });
    const old = fixture();
    await pinIdentitySourceRelease(old.tx, "unchanged-draft");
    config.LOCAL_PATCH_PLAYER_ART_VIEW = PLAYER_ART_GAME_VIEW;
    const game = fixture();
    await pinIdentitySourceRelease(game.tx, "game-view-draft");
    expect((await readPlayerArtReviewPin(rowsOf(old.create), "unchanged-draft"))?.context).toBeUndefined();
    config.LOCAL_PATCH_PLAYER_ART_VIEW = "off";
    expect(await readPlayerArtReviewPin(rowsOf(game.create), "game-view-draft"))
      .toEqual({ policy: "player-art-review/v1", context: PLAYER_ART_GAME_VIEW });
  });

  it("writes the exact QA face-trial and full-source receipts it always wrote", async () => {
    Object.assign(config, QA_TRIAL);
    const face = fixture(); await pinIdentitySourceRelease(face.tx, "trial-pinned");
    expect(face.create.mock.calls[0]![0].data.metaJson).toMatchInlineSnapshot(`"{"version":"full-source-identity/v1","gameId":"trial-pinned","styleVersion":"board-matched-identity/v6","promptVersion":"character-face-crop/v1","reviewVersion":"board-wizard-identity-source-sol-high/v5","source":"face-crop-v1","mandatoryChecks":["identity","age","paintedStyle","sheetLayout","sourceFaceVisible","facialVolume","viewConsistency"],"identityContract":{"version":"identity-sheet/sunburst-2.6/face-v1","model":"gpt-image-2.6-sunburst","quality":"medium","complexity":"high","size":"1024x1024","style":"board-matched-identity/v6","endpoint":"/v1/images/edits","rateCard":"sunburst-2.6-standard-5-8-30-20261109-v1","holdMicroUsd":500000,"source":"face-crop-v1","sources":2,"prompt":"character-face-crop/v1","review":"identity-face-crop-seven/v1"},"trial":"synthetictrial00001"}"`);
    reset();
    const plain = fixture(); await pinIdentitySourceRelease(plain.tx, "plain-pinned");
    expect(plain.create.mock.calls[0]![0].data.metaJson).toMatchInlineSnapshot(`"{"version":"full-source-identity/v1","gameId":"plain-pinned","styleVersion":"board-matched-identity/v6","promptVersion":"character-v8-full-source-volume-identity","reviewVersion":"board-wizard-identity-source-sol-high/v5","source":"selection-and-full-photo","mandatoryChecks":["identity","age","paintedStyle","sheetLayout","sourceFaceVisible","facialVolume","viewConsistency"]}"`);
    expect(await readIdentitySourcePin(rowsOf(plain.create), "plain-pinned")).toEqual({ source: IDENTITY_SOURCE_RELEASE, trial: null, face: false, authority: null });
    Object.assign(config, QA_TRIAL);
    expect(await readIdentitySourcePin(rowsOf(face.create), "trial-pinned")).toEqual({ source: IDENTITY_SOURCE_RELEASE, trial: "synthetictrial00001",
      face: true, authority: { kind: "qa-trial", trial: "synthetictrial00001" } });
  });
});

describe("the production pin (image26-production/v1)", () => {
  beforeEach(() => { Object.assign(config, PRODUCTION); vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version); });
  afterEach(reset);
  const authority = { kind: "production", release: PRODUCTION_IMAGE26, grant: CHILD_PROVIDER_GRANT.version, payment: "payplus" };
  const receipt = (gameId: string) => ({ ...identitySourceReceipt(gameId), source: "face-crop-v1", promptVersion: FACE_IDENTITY26.prompt,
    identityContract: FACE_IDENTITY26, trial: null, authority: "production", release: PRODUCTION_IMAGE26, grant: CHILD_PROVIDER_GRANT.version });

  it("pins the same player-art policy alongside the mandatory soft-v2 review on a fresh production draft", async () => {
    config.LOCAL_PATCH_PLAYER_ART_VIEW = PLAYER_ART_GAME_VIEW;
    const f = fixture(); await pinIdentitySourceRelease(f.tx, "prod-draft");
    expect(f.create).toHaveBeenCalledTimes(3);
    expect(await playerArtReviewOf(rowsOf(f.create), "prod-draft")).toBe("player-art-review/v1");
    expect((await readPlayerArtReviewPin(rowsOf(f.create), "prod-draft"))?.context).toBeUndefined();
    expect(f.create.mock.calls[0]![0].data).toEqual({ id: identitySourceAuditId("prod-draft"), actorType: "SYSTEM", action: IDENTITY_SOURCE_ACTION,
      entityType: "Game", entityId: "prod-draft", metaJson: JSON.stringify(receipt("prod-draft")) });
    expect(f.create.mock.calls[1]![0].data).toEqual({ id: identityReviewPolicyAuditId("prod-draft"), actorType: "SYSTEM",
      action: IDENTITY_REVIEW_POLICY_ACTION, entityType: "Game", entityId: "prod-draft", metaJson: JSON.stringify(identityReviewPolicyReceipt("prod-draft", "soft-v2")) });
    expect(await readIdentityReviewPolicy(rowsOf(f.create), "prod-draft")).toBe("soft-v2");
    expect(await readIdentitySourcePin(rowsOf(f.create), "prod-draft")).toEqual({ source: IDENTITY_SOURCE_RELEASE, trial: null, face: true, authority });
    expect(await identitySourceReleaseOf(rowsOf(f.create), "prod-draft")).toBe(IDENTITY_SOURCE_RELEASE);
  });

  it.each([PLAYER_ART_FINAL_CHOICE, PLAYER_ART_FINAL_CHOICE_V2, PLAYER_ART_FINAL_CHOICE_V3])("pins %s identically for opted-in production and QA drafts", async context => {
    config.LOCAL_PATCH_PLAYER_ART_VIEW = context;
    const prod = fixture();
    await pinIdentitySourceRelease(prod.tx, "draft-final-choice");
    reset();
    Object.assign(config, QA_TRIAL, { LOCAL_PATCH_IDENTITY_REVIEW: "soft-v2", LOCAL_PATCH_PLAYER_ART_VIEW: context });
    const qa = fixture();
    await pinIdentitySourceRelease(qa.tx, "draft-final-choice");
    expect(prod.create.mock.calls[2]![0].data.metaJson).toEqual(qa.create.mock.calls[2]![0].data.metaJson);
    config.LOCAL_PATCH_PLAYER_ART_VIEW = context === PLAYER_ART_FINAL_CHOICE ? PLAYER_ART_FINAL_CHOICE_V2 : PLAYER_ART_FINAL_CHOICE;
    for (const draft of [prod, qa]) expect(await readPlayerArtReviewPin(rowsOf(draft.create), "draft-final-choice"))
      .toEqual({ policy: "player-art-review/v1", context });
  });

  it("is refused on read without its soft review row", async () => {
    const f = fixture(); await pinIdentitySourceRelease(f.tx, "prod-draft");
    f.create.mock.calls.splice(1, 1);
    await expect(readIdentitySourcePin(rowsOf(f.create), "prod-draft")).rejects.toThrow("soft identity review");
  });

  it("still reads a production game that was already pinned to soft-v1", async () => {
    const f = fixture(); await pinIdentitySourceRelease(f.tx, "prod-draft");
    f.create.mock.calls[1]![0].data.metaJson = JSON.stringify(identityReviewPolicyReceipt("prod-draft", "soft-v1"));
    expect(await readIdentityReviewPolicy(rowsOf(f.create), "prod-draft")).toBe("soft-v1");
    expect(await readIdentitySourcePin(rowsOf(f.create), "prod-draft")).toEqual({ source: IDENTITY_SOURCE_RELEASE, trial: null, face: true, authority });
  });

  it.each<[string, Record<string, unknown>]>([
    ["a trial", { trial: "synthetictrial00001" }], ["another authority", { authority: "qa-trial" }], ["another release", { release: "image26-production/v2" }],
    ["an empty grant", { grant: "" }], ["the full photo", { source: "selection-and-full-photo" }], ["an extra key", { payment: "payplus" }],
  ])("refuses a production receipt with %s", async (_, patch) => {
    const f = fixture(); await pinIdentitySourceRelease(f.tx, "prod-draft");
    const data = f.create.mock.calls[0]![0].data;
    data.metaJson = JSON.stringify({ ...receipt("prod-draft"), ...patch });
    await expect(readIdentitySourcePin(rowsOf(f.create), "prod-draft")).rejects.toThrow("invalid");
  });

  it.each<[string, () => void]>([
    ["the switch off", () => { config.ENGINE_IMAGE26_RELEASE = "off"; }],
    ["no grant", () => { vi.stubEnv("CHILD_PROVIDER_GRANT", ""); }],
    ["a PayPlus sandbox", () => { config.PAYPLUS_ENVIRONMENT = "sandbox"; }],
    ["the strict review", () => { config.LOCAL_PATCH_IDENTITY_REVIEW = "strict-v5"; }],
    ["the soft-v1 review", () => { config.LOCAL_PATCH_IDENTITY_REVIEW = "soft-v1"; }],
  ])("never writes a production pin with %s", async (_, change) => {
    change();
    const f = fixture();
    await expect(pinIdentitySourceRelease(f.tx, "prod-draft")).rejects.toThrow("no approved provider authority");
    expect(f.create).not.toHaveBeenCalled();
  });
});

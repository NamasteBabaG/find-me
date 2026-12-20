import { describe, expect, it } from "vitest";
import { ENGINE_LAUNCH_RELEASE, engineReleaseQualified, launchEngineGaps, launchEngineQualified, type EngineLaunchSettings } from "../engine-release";

/**
 * engine-launch/v1. Synthetic settings only: no key, address or URL here is real. The launch opens the engine for a
 * production only in the exact configuration QA was qualified in, and each single deviation is named.
 */
const qualified: EngineLaunchSettings = {
  appEnv: "production", engineRelease: ENGINE_LAUNCH_RELEASE,
  promptRelease: "v19", identitySource: "face-crop-v1", visualReview: "dual-high-v3", lean: "lean-v1",
  painter: "sunburst-v1", qualityChannel: "sync", kingdomRelease: "v7", kingdomFourDollarGameId: undefined,
  searchLevelChoice: "on", generationProvider: "openai", generationModel: "gpt-image-2.6-sunburst", generationQuality: "medium",
  generationEnabled: "on", openAiKey: true, anthropicKey: true, paymentProvider: "synthetic-hosted", emailProvider: "resend",
  resendKey: true, storageProvider: "db", databaseUrl: "postgresql://synthetic@db.example.invalid/findme",
  cronSecret: true, dailyCents: 2_000, adminEmails: "ops@example.invalid", qaWizardMock: "off",
  qaDeliverWithProblems: "false", qaBoardConditionedWizard: false,
};

describe("the engine's own environment", () => {
  it("is QA exactly as before, with or without the launch", () => {
    expect(engineReleaseQualified({ appEnv: "qa" })).toBe(true);
    expect(engineReleaseQualified({ appEnv: "qa", launch: true })).toBe(true);
    expect(engineReleaseQualified({ appEnv: "qa", launch: false })).toBe(true);
  });

  it("is a production only when it launched, and never development", () => {
    expect(engineReleaseQualified({ appEnv: "production" })).toBe(false);
    expect(engineReleaseQualified({ appEnv: "production", launch: false })).toBe(false);
    expect(engineReleaseQualified({ appEnv: "production", launch: true })).toBe(true);
    expect(engineReleaseQualified({ appEnv: "development", launch: true })).toBe(false);
    expect(engineReleaseQualified({ launch: true })).toBe(false);
  });
});

describe("a production launch", () => {
  it("is qualified in QA's configuration, for both $6 stop-and-hold Kingdom releases", () => {
    expect(launchEngineGaps(qualified)).toEqual([]);
    expect(launchEngineQualified(qualified)).toBe(true);
    expect(launchEngineGaps({ ...qualified, kingdomRelease: "v8" })).toEqual([]);
  });

  it("needs the switch itself, and a production", () => {
    expect(launchEngineQualified({ ...qualified, engineRelease: "off" })).toBe(false);
    expect(launchEngineQualified({ ...qualified, appEnv: "qa" })).toBe(false);
    expect(launchEngineGaps({ ...qualified, appEnv: "development" })).toEqual(["APP_ENV=production"]);
  });

  it.each<[Partial<EngineLaunchSettings>, string]>([
    [{ promptRelease: "v18" }, "LOCAL_PATCH_PROMPT_RELEASE=v19"],
    [{ identitySource: "legacy" }, "LOCAL_PATCH_IDENTITY_SOURCE=face-crop-v1"],
    [{ visualReview: "dual-high-v2" }, "LOCAL_PATCH_VISUAL_REVIEW=dual-high-v3"],
    [{ lean: "off" }, "LOCAL_PATCH_LEAN=lean-v1"],
    [{ painter: "low-v1" }, "LOCAL_PATCH_PAINTER=sunburst-v1"],
    [{ qualityChannel: "anthropic-batch-v1" }, "LOCAL_PATCH_QUALITY_CHANNEL=sync"],
    [{ kingdomRelease: "v6" }, "KINGDOM_GENERATION_RELEASE=v7|v8"],
    [{ kingdomRelease: "v1" }, "KINGDOM_GENERATION_RELEASE=v7|v8"],
    [{ kingdomFourDollarGameId: "game_aaaaaaaaaaaaaaaaaaaa" }, "KINGDOM_QA_FOUR_DOLLAR_GAME_ID unset"],
    [{ searchLevelChoice: "off" }, "SEARCH_LEVEL_CHOICE=on"],
    [{ generationProvider: "mock" }, "GENERATION_PROVIDER=openai"],
    [{ generationModel: "gpt-image-1" }, "GENERATION_MODEL=gpt-image-2.6-sunburst"],
    [{ generationModel: "gpt-image-2" }, "GENERATION_MODEL=gpt-image-2.6-sunburst"],
    [{ identitySource: "full-source-v1" }, "LOCAL_PATCH_IDENTITY_SOURCE=face-crop-v1"],
    [{ generationQuality: "high" }, "GENERATION_QUALITY=medium"],
    [{ generationEnabled: "off" }, "GENERATION_ENABLED=on"],
    [{ openAiKey: false }, "OPENAI_API_KEY"],
    [{ anthropicKey: false }, "ANTHROPIC_API_KEY"],
    [{ paymentProvider: "mock" }, "PAYMENT_PROVIDER (a real provider)"],
    [{ emailProvider: "console" }, "EMAIL_PROVIDER=resend"],
    [{ resendKey: false }, "RESEND_API_KEY"],
    [{ storageProvider: "local" }, "STORAGE_PROVIDER=db"],
    [{ databaseUrl: "file:./dev.db" }, "DATABASE_URL (PostgreSQL)"],
    [{ cronSecret: false }, "CRON_SECRET"],
    [{ dailyCents: 0 }, "GENERATION_DAILY_CENTS>0"],
    [{ adminEmails: " , " }, "ADMIN_EMAILS"],
    [{ qaWizardMock: "on" }, "QA_WIZARD_MOCK off"],
    [{ qaDeliverWithProblems: "true" }, "QA_DELIVER_WITH_PROBLEMS off"],
    [{ qaBoardConditionedWizard: true }, "QA_BOARD_CONDITIONED_WIZARD off"],
  ])("names one deviation %j as %s and refuses it", (change, gap) => {
    const settings = { ...qualified, ...change };
    expect(launchEngineGaps(settings)).toEqual([gap]);
    expect(launchEngineQualified(settings)).toBe(false);
  });

  it("names gaps, never values", () => {
    const gaps = launchEngineGaps({ ...qualified, databaseUrl: "mysql://secret-host/db", adminEmails: "" }).join(" ");
    expect(gaps).not.toContain("secret-host");
  });
});

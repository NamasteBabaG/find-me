import { describe, expect, it } from "vitest";
import {
  authorityLive, PRODUCTION_IMAGE26, prospectiveAuthority, syntheticPromptsAllowed, syntheticSourceRequired,
  type AuthoritySettings, type EnrollmentAuthority,
} from "../enrollment-authority";
import { syntheticProviderScope } from "../child-image-policy";
import { CHILD_PROVIDER_GRANT } from "../child-provider-grant";
import { launchImage26Gaps } from "../engine-release";

const prod: AuthoritySettings = Object.freeze({
  APP_ENV: "production", ENGINE_RELEASE: "launch-v1", ENGINE_IMAGE26_RELEASE: "prod-v1",
  CHILD_PROVIDER_GRANT: CHILD_PROVIDER_GRANT.version, PAYMENT_PROVIDER: "payplus", PAYPLUS_ENVIRONMENT: "live",
  GENERATION_PROVIDER: "openai", GENERATION_MODEL: "gpt-image-2.6-sunburst", GENERATION_ENABLED: "on",
  LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", LOCAL_PATCH_IDENTITY_REVIEW: "soft-v2", STORAGE_PROVIDER: "db",
});
const qa: AuthoritySettings = Object.freeze({
  APP_ENV: "qa", PAYMENT_PROVIDER: "mock", GENERATION_PROVIDER: "openai", GENERATION_MODEL: "gpt-image-2.6-sunburst",
  GENERATION_ENABLED: "on", LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", STORAGE_PROVIDER: "db",
  QA_IMAGE26_TRIAL: "trialsynthetic0001", QA_IMAGE26_SYNTHETIC_SHA256: "a".repeat(64),
});
const rt: Readonly<{ paymentId: string; storageId: string }> = Object.freeze({ paymentId: "payplus", storageId: "db" });
const production: EnrollmentAuthority = Object.freeze({ kind: "production", release: PRODUCTION_IMAGE26,
  grant: CHILD_PROVIDER_GRANT.version, payment: "payplus" });

describe("prospectiveAuthority (draft creation)", () => {
  it("enrolls production under the grant when every requirement holds", () => {
    expect(prospectiveAuthority(prod)).toEqual(production);
    expect(launchImage26Gaps(prod)).toEqual([]);
  });

  it.each<[string, Partial<Record<string, string | undefined>>]>([
    ["APP_ENV=production", { APP_ENV: "development" }],
    ["ENGINE_RELEASE=launch-v1", { ENGINE_RELEASE: "off" }],
    ["ENGINE_RELEASE=launch-v1", { ENGINE_RELEASE: undefined }],
    ["ENGINE_IMAGE26_RELEASE=prod-v1", { ENGINE_IMAGE26_RELEASE: undefined }],
    ["ENGINE_IMAGE26_RELEASE=prod-v1", { ENGINE_IMAGE26_RELEASE: "prod-v2" }],
    [`CHILD_PROVIDER_GRANT=${CHILD_PROVIDER_GRANT.version}`, { CHILD_PROVIDER_GRANT: undefined }],
    [`CHILD_PROVIDER_GRANT=${CHILD_PROVIDER_GRANT.version}`, { CHILD_PROVIDER_GRANT: "prod-parity-77e5c20c/v0" }],
    ["PAYMENT_PROVIDER=payplus", { PAYMENT_PROVIDER: "mock" }],
    ["PAYPLUS_ENVIRONMENT=live", { PAYPLUS_ENVIRONMENT: "sandbox" }],
    ["PAYPLUS_ENVIRONMENT=live", { PAYPLUS_ENVIRONMENT: undefined }],
    ["LOCAL_PATCH_IDENTITY_SOURCE=face-crop-v1", { LOCAL_PATCH_IDENTITY_SOURCE: "full-source" }],
    ["LOCAL_PATCH_IDENTITY_REVIEW=soft-v2", { LOCAL_PATCH_IDENTITY_REVIEW: "strict-v5" }],
    ["LOCAL_PATCH_IDENTITY_REVIEW=soft-v2", { LOCAL_PATCH_IDENTITY_REVIEW: "soft-v1" }],
    ["GENERATION_MODEL=gpt-image-2.6-sunburst", { GENERATION_MODEL: "gpt-image-2" }],
    ["GENERATION_PROVIDER=openai", { GENERATION_PROVIDER: "mock" }],
    ["GENERATION_ENABLED=on", { GENERATION_ENABLED: "off" }],
    ["STORAGE_PROVIDER=db", { STORAGE_PROVIDER: "supabase" }],
    ["QA_IMAGE26_* unset", { QA_IMAGE26_TRIAL: "trialsynthetic0001" }],
    ["QA_IMAGE26_* unset", { QA_IMAGE26_SYNTHETIC_SHA256: "a".repeat(64) }],
    ["QA_IMAGE26_* unset", { QA_IMAGE26_ANYTHING_NEW: "1" }],
  ])("refuses production without %s", (gap, patch) => {
    const s = { ...prod, ...patch } as AuthoritySettings;
    expect(prospectiveAuthority(s)).toBeNull();
    expect(launchImage26Gaps(s)).toContain(gap);
  });

  it("does not change the existing launch checks", () => {
    // A launched production without the image26 switch is not enrolled, whatever else holds.
    expect(prospectiveAuthority({ ...prod, ENGINE_IMAGE26_RELEASE: "off" })).toBeNull();
  });
});

describe("QA trial and production are mutually exclusive", () => {
  it("never enrolls production on QA, even with every production switch set", () => {
    const both = { ...qa, ENGINE_IMAGE26_RELEASE: "prod-v1", CHILD_PROVIDER_GRANT: CHILD_PROVIDER_GRANT.version,
      LOCAL_PATCH_IDENTITY_REVIEW: "soft-v1" };
    expect(prospectiveAuthority(both)).toEqual({ kind: "qa-trial", trial: qa.QA_IMAGE26_TRIAL });
  });

  it("never enrolls the trial in production", () => {
    expect(prospectiveAuthority({ ...prod, QA_IMAGE26_TRIAL: qa.QA_IMAGE26_TRIAL,
      QA_IMAGE26_SYNTHETIC_SHA256: qa.QA_IMAGE26_SYNTHETIC_SHA256 })).toBeNull();
  });

  it("keeps each authority closed on the other deployment", () => {
    expect(authorityLive(production, qa, rt)).toBe(false);
    expect(authorityLive({ kind: "qa-trial", trial: qa.QA_IMAGE26_TRIAL! }, prod, rt)).toBe(false);
  });

  it("allows synthetic sources and prompts only to the trial", () => {
    const trial: EnrollmentAuthority = { kind: "qa-trial", trial: "x" };
    expect([syntheticSourceRequired(trial), syntheticPromptsAllowed(trial)]).toEqual([true, true]);
    expect([syntheticSourceRequired(production), syntheticPromptsAllowed(production)]).toEqual([false, false]);
  });
});

describe("authorityLive (every gate)", () => {
  it("keeps a production game live under the grant", () => {
    expect(authorityLive(production, prod, rt)).toBe(true);
  });

  it("ignores the release switch: turning it off never strands a paid game", () => {
    for (const ENGINE_IMAGE26_RELEASE of [undefined, "off", "prod-v1", "anything"])
      expect(authorityLive(production, { ...prod, ENGINE_IMAGE26_RELEASE }, rt)).toBe(true);
    expect(prospectiveAuthority({ ...prod, ENGINE_IMAGE26_RELEASE: "off" })).toBeNull();
  });

  it("closes when the grant variable is removed (the privacy kill switch)", () => {
    expect(authorityLive(production, { ...prod, CHILD_PROVIDER_GRANT: undefined }, rt)).toBe(false);
    expect(authorityLive(production, { ...prod, CHILD_PROVIDER_GRANT: "" }, rt)).toBe(false);
  });

  it("refuses a wrong grant version, on the deployment or pinned on the game", () => {
    expect(authorityLive(production, { ...prod, CHILD_PROVIDER_GRANT: "prod-parity-77e5c20c/v2" }, rt)).toBe(false);
    expect(authorityLive({ ...production, grant: "prod-parity-77e5c20c/v0" } as EnrollmentAuthority, prod, rt)).toBe(false);
  });

  it.each<[string, Partial<Record<string, string | undefined>>, Partial<typeof rt>]>([
    ["APP_ENV", { APP_ENV: "qa" }, {}],
    ["GENERATION_ENABLED", { GENERATION_ENABLED: "off" }, {}],
    ["payment id", {}, { paymentId: "mock" }],
    ["storage id", {}, { storageId: "supabase" }],
    ["storage id", {}, { storageId: "local" }],
  ])("closes production without %s", (_name, patch, runtime) => {
    expect(authorityLive(production, { ...prod, ...patch } as AuthoritySettings, { ...rt, ...runtime })).toBe(false);
  });

  it("refuses a malformed production record", () => {
    for (const bad of [{ ...production, release: "image26-production/v0" }, { ...production, payment: "mock" },
      { kind: "other" }, null, undefined])
      expect(authorityLive(bad as unknown as EnrollmentAuthority, prod, rt)).toBe(false);
  });
});

describe("the QA trial is unchanged", () => {
  const variants: AuthoritySettings[] = [qa, { ...qa, APP_ENV: "production" }, { ...qa, PAYMENT_PROVIDER: "payplus" },
    { ...qa, GENERATION_PROVIDER: "mock" }, { ...qa, GENERATION_MODEL: "gpt-image-2" }, { ...qa, GENERATION_ENABLED: "off" },
    { ...qa, LOCAL_PATCH_IDENTITY_SOURCE: "full" }, { ...qa, QA_IMAGE26_TRIAL: undefined }, { ...qa, QA_IMAGE26_TRIAL: "SHORT" },
    { ...qa, QA_IMAGE26_SYNTHETIC_SHA256: "z" }, { ...qa, QA_IMAGE26_SYNTHETIC_SHA256: `${"a".repeat(64)},${"b".repeat(64)}` },
    { ...qa, ENGINE_IMAGE26_RELEASE: "prod-v1" }, prod];

  it("enrolls the trial exactly when syntheticProviderScope holds", () => {
    for (const s of variants) {
      const a = prospectiveAuthority(s);
      expect(a?.kind === "qa-trial").toBe(syntheticProviderScope(s));
      if (a?.kind === "qa-trial") expect(a.trial).toBe(s.QA_IMAGE26_TRIAL);
    }
  });

  it("keeps the trial live exactly as today: scope plus the same trial id, whatever the runtime ids", () => {
    for (const s of variants) for (const runtime of [rt, { paymentId: "mock", storageId: "db" }]) {
      expect(authorityLive({ kind: "qa-trial", trial: qa.QA_IMAGE26_TRIAL! }, s, runtime))
        .toBe(syntheticProviderScope(s) && s.QA_IMAGE26_TRIAL === qa.QA_IMAGE26_TRIAL);
      expect(authorityLive({ kind: "qa-trial", trial: "othertrial000000001" }, s, runtime)).toBe(false);
    }
  });
});

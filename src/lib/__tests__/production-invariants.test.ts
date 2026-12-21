import { afterEach, describe, expect, it, vi } from "vitest";
import { CHILD_PROVIDER_GRANT } from "@/domain/generation/child-provider-grant";

/**
 * What a real shop refuses to boot with, and what a QA box is allowed.
 *
 * A QA audit found the live site reporting generation=openai, payment=mock and
 * email=console at once. In that state /api/dev/mock-pay marked any order PAID
 * from its id alone — and the id is in the checkout URL — so any visitor could
 * spend OpenAI budget, and nothing would ever be charged or delivered.
 *
 * These are boot-time errors rather than warnings on purpose: the previous
 * guard was a console.warn, which is exactly the kind of thing that stays true
 * for weeks before anyone reads it. They key on APP_ENV rather than NODE_ENV,
 * because a staging box runs a production build and is not a shop — there, mock
 * payment with real generation is the point, and the only money at risk is ours.
 */
const BASE = {
  NODE_ENV: "production",
  APP_URL: "https://example.com",
  SESSION_SECRET: "a-real-secret-that-is-not-the-dev-default-000000",
  DATABASE_URL: "file:./dev.db",
};

async function envWith(overrides: Record<string, string>) {
  vi.resetModules();
  vi.stubEnv("APP_ENV", undefined); // The synthetic production baseline does not inherit a caller's dev/QA setting.
  for (const [k, v] of Object.entries({ ...BASE, ...overrides })) vi.stubEnv(k, v);
  const { env } = await import("../env");
  return () => env();
}

afterEach(() => vi.unstubAllEnvs());

describe("the synthetic Image 2.6 release", () => {
  const trial = {
    APP_ENV: "qa", APP_URL: "https://qa.findmeworlds.com", DATABASE_URL: "postgresql://localhost/synthetic?schema=qa",
    QA_IMAGE26_TRIAL: "synthetic000000001", QA_IMAGE26_SYNTHETIC_SHA256: "1".repeat(64),
    GENERATION_MODEL: "gpt-image-2.6-sunburst", GENERATION_QUALITY: "medium", GENERATION_PROVIDER: "openai",
    PAYMENT_PROVIDER: "mock", STORAGE_PROVIDER: "db", GENERATION_DAILY_CENTS: "1800", QA_TESTER_EMAILS: "fixture@example.test",
    QA_AUTO_APPROVE: "false", QA_DELIVER_WITH_PROBLEMS: "false", QA_WIZARD_MOCK: "off",
    LOCAL_PATCH_PROMPT_RELEASE: "v19", LOCAL_PATCH_LEAN: "lean-v1", LOCAL_PATCH_VISUAL_REVIEW: "dual-high-v3",
    LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", LOCAL_PATCH_PAINTER: "sunburst-v1", KINGDOM_GENERATION_RELEASE: "v8",
    SEARCH_LEVEL_CHOICE: "on", DETECTIVES_WINDOW_RELEASE: "v1",
  };
  it("requires a complete set of QA-only settings and accepts a disabled preflight", async () => {
    expect((await envWith({ ...trial, GENERATION_ENABLED: "off" }))().GENERATION_MODEL).toBe(trial.GENERATION_MODEL);
  });
  it.each([
    ["APP_ENV", "production"], ["APP_URL", "https://example.test"], ["GENERATION_MODEL", "gpt-image-2"],
    ["PAYMENT_PROVIDER", "payplus"], ["DATABASE_URL", "postgresql://localhost/synthetic?schema=qa&schema=public"],
    ["LOCAL_PATCH_IDENTITY_SOURCE", "legacy"], ["LOCAL_PATCH_IDENTITY_SOURCE", "full-source-v1"],
    ["LOCAL_PATCH_PAINTER", "by-version"], ["GENERATION_DAILY_CENTS", "1801"],
    ["GENERATION_DAILY_CENTS", "0"], ["QA_DELIVER_WITH_PROBLEMS", "true"], ["QA_WIZARD_MOCK", "on"],
    ["KINGDOM_GENERATION_RELEASE", "v7"], ["PHOTO_SAFETY_MOCK_VERDICT", "clear"], ["QA_AUTO_APPROVE", "true"],
  ])("refuses an inconsistent %s", async (key, value) => {
    expect(await envWith({ ...trial, [key]: value })).toThrow("IMAGE26");
  });
});

describe("the zero-cost QA wizard", () => {
  const mockWizard = {
    APP_ENV: "qa", QA_WIZARD_MOCK: "on", STORAGE_PROVIDER: "db", ANALYTICS_PROVIDER: "none",
    GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", EMAIL_PROVIDER: "console",
    SEARCH_LEVEL_CHOICE: "on", LOCAL_PATCH_VISUAL_REVIEW: "legacy", QA_AUTO_APPROVE: "true",
    QA_DELIVER_WITH_PROBLEMS: "false",
    DATABASE_URL: "postgresql://qa@db.example.invalid/findme?schema=qa",
  };

  it("redirects only the mock deployment to its private database schema", async () => {
    expect(new URL((await envWith(mockWizard))().DATABASE_URL).searchParams.get("schema")).toBe("qa_wizard_mock");
    expect(new URL((await envWith({ ...mockWizard, QA_WIZARD_MOCK: "off" }))().DATABASE_URL).searchParams.get("schema")).toBe("qa");
  });

  it.each([
    { APP_ENV: "production" }, { GENERATION_PROVIDER: "openai" },
    { EMAIL_PROVIDER: "resend" }, { STORAGE_PROVIDER: "local" }, { QA_DELIVER_WITH_PROBLEMS: "true" },
    { DATABASE_URL: "postgresql://qa@db.example.invalid/findme?schema=public" },
    { DATABASE_URL: "file:./qa.db" },
  ])("refuses unsafe fixture settings %j", async override => {
    const read = await envWith({ ...mockWizard, ...override } as Record<string, string>);
    expect(read).toThrow(/mock Wizard requires isolated QA storage/);
  });
});

describe("the live shop", () => {
  it("refuses to boot when it would pay for renders and collect nothing", async () => {
    const read = await envWith({ GENERATION_PROVIDER: "openai", PAYMENT_PROVIDER: "mock", EMAIL_PROVIDER: "resend", RESEND_API_KEY: "x" });
    expect(read).toThrow(/collect none/);
  });

  it("names the way out, so nobody has to guess which variable to set", async () => {
    const read = await envWith({ GENERATION_PROVIDER: "openai", PAYMENT_PROVIDER: "mock", EMAIL_PROVIDER: "resend", RESEND_API_KEY: "x" });
    expect(read).toThrow(/APP_ENV=qa/);
  });

  it("allows the honest demo: mock generation, mock payment, no money either way", async () => {
    const read = await envWith({ GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", EMAIL_PROVIDER: "console" });
    expect(read).not.toThrow();
  });
});

describe("a QA deployment", () => {
  it("may generate for real while paying with the mock provider, once it knows who may spend", async () => {
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "openai", PAYMENT_PROVIDER: "mock", EMAIL_PROVIDER: "console", QA_TESTER_EMAILS: "tester@example.com" });
    expect(read).not.toThrow();
    expect(read().APP_ENV).toBe("qa");
  });

  it("refuses a real painter with nobody listed: that is a public URL spending the project's money", async () => {
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "openai", PAYMENT_PROVIDER: "mock", EMAIL_PROVIDER: "console", QA_TESTER_EMAILS: "" });
    expect(read).toThrow(/QA_TESTER_EMAILS/);
  });

  it("does not need a tester list while the painter is a mock", async () => {
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", QA_TESTER_EMAILS: "" });
    expect(read).not.toThrow();
  });

  it("is not the live shop, so the app can say so out loud", async () => {
    const qa = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock" });
    qa();
    const { isLiveShop } = await import("../env");
    expect(isLiveShop()).toBe(false);
  });

  it("is what production defaults to when nothing says otherwise", async () => {
    const read = await envWith({ GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock" });
    expect(read().APP_ENV).toBe("production");
  });
});

describe("production prelaunch purchasing", () => {
  it("keeps production closed unless explicitly enabled", async () => {
    const read = await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock" });
    expect(read().PURCHASING_ENABLED).toBe("off");
    const { purchasingEnabled } = await import("../purchasing");
    expect(purchasingEnabled()).toBe(false);
  });

  it("refuses to enable simulated purchases in production", async () => {
    const read = await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", PURCHASING_ENABLED: "on" });
    expect(read).toThrow(/PURCHASING_ENABLED=on requires a qualified real payment provider/);
  });

  it.each(["qa", "development"])("preserves the %s creation flow with the production gate off", async appEnv => {
    const read = await envWith({ APP_ENV: appEnv, GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", PURCHASING_ENABLED: "off" });
    read();
    const { purchasingEnabled } = await import("../purchasing");
    expect(purchasingEnabled()).toBe(true);
  });
});

/** QA's qualified engine on a real shop, with synthetic credentials and a synthetic database. */
const launch = {
    APP_ENV: "production", ENGINE_RELEASE: "launch-v1",
    LOCAL_PATCH_PROMPT_RELEASE: "v19", LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", LOCAL_PATCH_VISUAL_REVIEW: "dual-high-v3",
    LOCAL_PATCH_LEAN: "lean-v1", LOCAL_PATCH_PAINTER: "sunburst-v1", LOCAL_PATCH_QUALITY_CHANNEL: "sync",
    KINGDOM_GENERATION_RELEASE: "v7", SEARCH_LEVEL_CHOICE: "on",
    GENERATION_PROVIDER: "openai", GENERATION_MODEL: "gpt-image-2.6-sunburst", GENERATION_QUALITY: "medium", GENERATION_ENABLED: "on",
    OPENAI_API_KEY: "synthetic-not-a-key", ANTHROPIC_API_KEY: "synthetic-not-a-key",
    PAYMENT_PROVIDER: "mock", EMAIL_PROVIDER: "resend", RESEND_API_KEY: "synthetic-not-a-key",
    STORAGE_PROVIDER: "db", DATABASE_URL: "postgresql://synthetic@db.example.invalid/findme", CRON_SECRET: "synthetic-cron",
    GENERATION_DAILY_CENTS: "2000", ADMIN_EMAILS: "ops@example.invalid",
  };

describe("the engine launch (engine-launch/v1)", () => {
  it.each(["qa", "development"])("is refused on %s, where it would mean nothing", async appEnv => {
    const read = await envWith({ APP_ENV: appEnv, GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", ENGINE_RELEASE: "launch-v1" });
    expect(read).toThrow(/ENGINE_RELEASE=launch-v1 is for production only/);
  });

  it("names every gap of a production that is not in QA's configuration, and never a value", async () => {
    const read = await envWith({ APP_ENV: "production", ENGINE_RELEASE: "launch-v1", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock",
      DATABASE_URL: "file:./synthetic-secret-path.db" });
    expect(read).toThrow(/ENGINE_RELEASE=launch-v1 is missing: .*LOCAL_PATCH_PROMPT_RELEASE=v19.*PAYMENT_PROVIDER \(a real provider\).*GENERATION_DAILY_CENTS>0/);
    expect(read).not.toThrow(/synthetic-secret-path/);
  });

  it("names a missing cron secret alongside the unavailable payment provider", async () => {
    const read = await envWith({ ...launch, CRON_SECRET: "" });
    expect(read).toThrow(/is missing: PAYMENT_PROVIDER \(a real provider\), CRON_SECRET\. /);
  });

  it("refuses a Kingdom release that is not a $6 stop-and-hold one", async () => {
    expect(await envWith({ ...launch, KINGDOM_GENERATION_RELEASE: "v6" })).toThrow(/KINGDOM_GENERATION_RELEASE=v7\|v8/);
  });

  it("still cannot boot until the payment provider itself is qualified", async () => {
    expect(await envWith(launch)).toThrow(/is missing: PAYMENT_PROVIDER \(a real provider\)\. /);
  });

  it("keeps a production without the switch exactly as before: Kingdom v7 still needs QA", async () => {
    const read = await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", KINGDOM_GENERATION_RELEASE: "v7" });
    expect(read).toThrow(/requires the regular QA Wizard/);
  });

  it("is off by default", async () => {
    expect((await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock" }))().ENGINE_RELEASE).toBe("off");
  });

  it("does not count a PayPlus sandbox as the real provider a launch needs", async () => {
    const sandbox = { PAYMENT_PROVIDER: "payplus", PAYPLUS_API_KEY: "synthetic-key", PAYPLUS_SECRET_KEY: "synthetic-secret",
      PAYPLUS_PAYMENT_PAGE_UID: "synthetic-page", PAYPLUS_ENVIRONMENT: "sandbox" };
    expect(await envWith({ ...launch, ...sandbox })).toThrow(/is missing: PAYMENT_PROVIDER \(a real provider\)\. /);
  });
});

describe("the production image26 switch (image26-production/v1)", () => {
  /** Synthetic keys: never real ones. The grant version is the shipped record's public name, not a secret. */
  const live = { PAYMENT_PROVIDER: "payplus", PAYPLUS_API_KEY: "synthetic-key", PAYPLUS_SECRET_KEY: "synthetic-secret",
    PAYPLUS_PAYMENT_PAGE_UID: "synthetic-page", PAYPLUS_ENVIRONMENT: "live" };
  const enrolled = { ...launch, ...live, LOCAL_PATCH_IDENTITY_REVIEW: "soft-v1", CHILD_PROVIDER_GRANT: CHILD_PROVIDER_GRANT.version };

  it("is off by default, and a launched production boots without it exactly as before", async () => {
    const read = await envWith({ ...launch, ...live });
    expect(read).not.toThrow();
    expect(read().ENGINE_IMAGE26_RELEASE).toBe("off");
  });

  it.each(["qa", "development"])("is refused on %s", async appEnv => {
    expect(await envWith({ APP_ENV: appEnv, GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", ENGINE_IMAGE26_RELEASE: "prod-v1" }))
      .toThrow(/ENGINE_IMAGE26_RELEASE=prod-v1 is for production only/);
  });

  it("boots a production that meets every requirement", async () => {
    const read = await envWith({ ...enrolled, ENGINE_IMAGE26_RELEASE: "prod-v1" });
    expect(read).not.toThrow();
    expect(read().ENGINE_IMAGE26_RELEASE).toBe("prod-v1");
  });

  it("names every gap of a launched production, never a value", async () => {
    const read = await envWith({ ...launch, ...live, ENGINE_IMAGE26_RELEASE: "prod-v1", CHILD_PROVIDER_GRANT: "synthetic-wrong-grant" });
    expect(read).toThrow(/ENGINE_IMAGE26_RELEASE=prod-v1 is missing: CHILD_PROVIDER_GRANT=prod-parity-77e5c20c\/v1, LOCAL_PATCH_IDENTITY_REVIEW=soft-v1\. /);
    expect(read).not.toThrow(/synthetic-wrong-grant/);
  });

  it("refuses a production that did not launch the engine, and an unknown value", async () => {
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", ENGINE_IMAGE26_RELEASE: "prod-v1" }))
      .toThrow(/ENGINE_IMAGE26_RELEASE=prod-v1 is missing: ENGINE_RELEASE=launch-v1, /);
    expect(await envWith({ ...enrolled, ENGINE_IMAGE26_RELEASE: "prod-v2" })).toThrow(/Invalid environment: ENGINE_IMAGE26_RELEASE/);
  });
});

describe("PayPlus (2026-11-30)", () => {
  /** Synthetic keys: never real ones. */
  const payplus = { PAYMENT_PROVIDER: "payplus", PAYPLUS_API_KEY: "synthetic-key", PAYPLUS_SECRET_KEY: "synthetic-secret",
    PAYPLUS_PAYMENT_PAGE_UID: "synthetic-page", PAYPLUS_ENVIRONMENT: "sandbox" };

  it("needs every key, the page and an explicit environment", async () => {
    expect(await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", ...payplus, PAYPLUS_SECRET_KEY: "" })).toThrow(/PAYMENT_PROVIDER=payplus requires/);
    expect(await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", ...payplus, PAYPLUS_ENVIRONMENT: "" })).toThrow(/PAYPLUS_ENVIRONMENT/);
  });

  it("runs the sandbox on QA, so the whole purchase can be proven without real money", async () => {
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", ...payplus, PURCHASING_ENABLED: "on" });
    expect(read).not.toThrow();
    expect(read().PAYMENT_PROVIDER).toBe("payplus");
  });

  it("never opens a production shop on the sandbox", async () => {
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...payplus, PURCHASING_ENABLED: "on" }))
      .toThrow(/requires a qualified real payment provider/);
  });

  it("refuses to charge in production without the qualified delivery engine", async () => {
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...payplus, PAYPLUS_ENVIRONMENT: "live", PURCHASING_ENABLED: "on" }))
      .toThrow(/PURCHASING_ENABLED=on requires ENGINE_RELEASE=launch-v1/);
  });

  it("boots with live keys while purchases stay closed, so the site can carry them before the launch", async () => {
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...payplus, PAYPLUS_ENVIRONMENT: "live" })).not.toThrow();
  });
});

describe("the real-card qualification run (PURCHASING_ENABLED=testers, Guy 2026-12-02)", () => {
  const live = { PAYMENT_PROVIDER: "payplus", PAYPLUS_API_KEY: "synthetic-key", PAYPLUS_SECRET_KEY: "synthetic-secret",
    PAYPLUS_PAYMENT_PAGE_UID: "synthetic-page", PAYPLUS_ENVIRONMENT: "live" };

  it("opens production on the live terminal and the qualified engine to the named buyers only", async () => {
    const read = await envWith({ ...launch, ...live, PURCHASING_ENABLED: "testers", PURCHASE_TESTER_EMAILS: " Buyer@Example.invalid , second@example.invalid" });
    expect(read).not.toThrow();
    const { purchasingEnabled, purchaseAllowedFor, purchaseLimitedToTesters } = await import("../purchasing");
    expect(purchasingEnabled()).toBe(true); expect(purchaseLimitedToTesters()).toBe(true);
    expect(purchaseAllowedFor("buyer@example.invalid")).toBe(true);
    expect(purchaseAllowedFor(" SECOND@example.invalid ")).toBe(true);
    expect(purchaseAllowedFor("stranger@example.invalid")).toBe(false);
    expect(purchaseAllowedFor(null)).toBe(false); expect(purchaseAllowedFor("")).toBe(false);
  });

  it("refuses a run with nobody named", async () => {
    expect(await envWith({ ...launch, ...live, PURCHASING_ENABLED: "testers", PURCHASE_TESTER_EMAILS: " , " }))
      .toThrow(/PURCHASE_TESTER_EMAILS/);
  });

  it("refuses a run that could charge without painting: no qualified engine, or generation paused", async () => {
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...live, PURCHASING_ENABLED: "testers", PURCHASE_TESTER_EMAILS: "buyer@example.invalid" }))
      .toThrow(/PURCHASING_ENABLED=testers requires ENGINE_RELEASE=launch-v1/);
    expect(await envWith({ ...launch, ...live, GENERATION_ENABLED: "off", PURCHASING_ENABLED: "testers", PURCHASE_TESTER_EMAILS: "buyer@example.invalid" }))
      .toThrow(/GENERATION_ENABLED=on/);
  });

  it("lets the run be switched off while paid orders are still painted, refunded and called back", async () => {
    // Codex review, 2026-12-02: off must stop new sales without failing readiness for the payments already taken.
    expect(await envWith({ ...launch, ...live, PURCHASING_ENABLED: "off" })).not.toThrow();
    // Public checkout is permitted on the qualified live terminal and launch engine.
    expect(await envWith({ ...launch, ...live, PURCHASING_ENABLED: "on" })).not.toThrow();
    expect(await envWith({ ...launch, ...live, GENERATION_ENABLED: "off", PURCHASING_ENABLED: "on" })).toThrow(/GENERATION_ENABLED=on/);
  });

  it("binds the live terminal to an explicit production on Vercel's production deployment", async () => {
    // NODE_ENV=production alone falls back to production: not enough for real money.
    expect(await envWith({ GENERATION_PROVIDER: "mock", ...live })).toThrow(/needs an explicit APP_ENV=production \(APP_ENV=unset\)/);
    for (const target of ["preview", "development", ""]) {
      expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...live, VERCEL: "1", VERCEL_ENV: target }))
        .toThrow(/for Vercel's production deployment only/);
    }
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...live, VERCEL: "1", VERCEL_ENV: "production" })).not.toThrow();
  });

  it.each(["qa", "development"])("refuses the live terminal on %s, where PURCHASING_ENABLED gates nothing", async appEnv => {
    for (const purchasing of ["off", "testers", "on"])
      expect(await envWith({ APP_ENV: appEnv, GENERATION_PROVIDER: "mock", ...live, PURCHASING_ENABLED: purchasing, PURCHASE_TESTER_EMAILS: "buyer@example.invalid" }))
        .toThrow(/PAYPLUS_ENVIRONMENT=live is for production only/);
  });

  it("refuses it on the mock or a sandbox: the run is for real money", async () => {
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", PURCHASING_ENABLED: "testers", PURCHASE_TESTER_EMAILS: "buyer@example.invalid" }))
      .toThrow(/PURCHASING_ENABLED=testers requires a qualified real payment provider/);
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...live, PAYPLUS_ENVIRONMENT: "sandbox", PURCHASING_ENABLED: "testers", PURCHASE_TESTER_EMAILS: "buyer@example.invalid" }))
      .toThrow(/requires a qualified real payment provider/);
  });

  it("keeps off closed and QA checkout simulated", async () => {
    await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...live, PURCHASING_ENABLED: "off", PURCHASE_TESTER_EMAILS: "buyer@example.invalid" }).then(read => read());
    let gate = await import("../purchasing");
    expect(gate.purchasingEnabled()).toBe(false); expect(gate.purchaseAllowedFor("buyer@example.invalid")).toBe(true);
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...live, PURCHASING_ENABLED: "on" })).toThrow(/PURCHASING_ENABLED=on requires ENGINE_RELEASE=launch-v1/);
    await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", PURCHASING_ENABLED: "testers", PURCHASE_TESTER_EMAILS: "buyer@example.invalid" }).then(read => read());
    gate = await import("../purchasing");
    expect(gate.purchaseAllowedFor("stranger@example.invalid")).toBe(true);
  });

  it("charges as a VAT-exempt dealer unless told otherwise", async () => {
    expect((await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...live }))().PAYPLUS_VAT).toBe("exempt");
    expect((await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...live, PAYPLUS_VAT: "included" }))().PAYPLUS_VAT).toBe("included");
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", ...live, PAYPLUS_VAT: "zero" })).toThrow(/PAYPLUS_VAT/);
  });
});

describe("the launch price (2026-11-30)", () => {
  it("accepts an ISO end time and refuses anything else", async () => {
    expect((await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", LAUNCH_PRICE_UNTIL: "2027-01-01T00:00:00+02:00" }))().LAUNCH_PRICE_UNTIL)
      .toBe("2027-01-01T00:00:00+02:00");
    expect(await envWith({ APP_ENV: "production", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", LAUNCH_PRICE_UNTIL: "next month" })).toThrow(/LAUNCH_PRICE_UNTIL/);
  });
});

describe("development", () => {
  it("is left alone, where every provider is a mock by design", async () => {
    const read = await envWith({ NODE_ENV: "development", GENERATION_PROVIDER: "openai", PAYMENT_PROVIDER: "mock", EMAIL_PROVIDER: "console" });
    expect(read).not.toThrow();
    expect(read().APP_ENV).toBe("development");
  });
});

describe("a setting with an invisible character in it", () => {
  /**
   * QA returned 500 on every page for twenty hours because GENERATION_ENABLED
   * held a byte order mark in front of the word: the enum refused it, env()
   * threw, and every route reads the environment. One character nobody could
   * see took down the whole site.
   */
  it.each(["GENERATION_ENABLED", "LOCAL_PATCH_PLAYER_REVIEW", "PURCHASING_ENABLED"])("reads %s as meant, and says it had to", async key => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", [key]: "\uFEFFoff" });
    expect(read).not.toThrow();
    expect(read()[key as "GENERATION_ENABLED" | "LOCAL_PATCH_PLAYER_REVIEW" | "PURCHASING_ENABLED"]).toBe("off");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(key));
    warn.mockRestore();
  });

  it.each(["\uFEFFfull-source-v1", " full-source-v1 ", "full-source-v1\r\n"])("reads the full-source reference switch as a typed label: %j", async value => {
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", LOCAL_PATCH_IDENTITY_SOURCE: value });
    expect(read().LOCAL_PATCH_IDENTITY_SOURCE).toBe("full-source-v1");
  });

  it("still refuses an unrecognized full-source reference release", async () => {
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", LOCAL_PATCH_IDENTITY_SOURCE: " full-source-v9 " });
    expect(read).toThrow(/LOCAL_PATCH_IDENTITY_SOURCE/);
  });

  it("does not let the trimming decide anything the value did not say", async () => {
    // Leniency about invisible characters is not leniency about values: a
    // setting nobody recognises is still refused, loudly.
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", GENERATION_ENABLED: " paused " });
    expect(read).toThrow(/GENERATION_ENABLED/);
  });

  it("trims a pasted newline out of a URL", async () => {
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", APP_URL: "https://qa.findmeworlds.com\n" });
    expect(read).not.toThrow();
    expect(read().APP_URL).toBe("https://qa.findmeworlds.com");
  });

  it("does not touch a credential, because its bytes ARE the credential", async () => {
    // The first version of this fix trimmed secrets too. Whitespace inside a
    // secret is somebody password, not a typo to repair, and repairing it
    // silently invalidates every signature already made with it.
    const padded = "  a-real-secret-that-is-not-the-dev-default-000000  ";
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", SESSION_SECRET: padded, CRON_SECRET: " cron-token " });
    expect(read().SESSION_SECRET).toBe(padded);
    expect(read().CRON_SECRET).toBe(" cron-token ");

    const { hmacSign, hmacVerify } = await import("../ids");
    // A signature made before this change still verifies after it.
    expect(hmacVerify("payload", hmacSign("payload", padded), read().SESSION_SECRET)).toBe(true);
  });

  it("has decided, for every setting the schema knows, which kind it is", async () => {
    // A credential added later must not be trimmed by nobody having thought
    // about it, and a setting added later must not silently stop being read
    // the way the QA gate reads it.
    const { OPAQUE_ENV_KEYS, TYPED_ENV_KEYS } = await import("../env-value");
    const { ENV_SCHEMA_KEYS } = await import("../env");
    const classified = new Set([...OPAQUE_ENV_KEYS, ...TYPED_ENV_KEYS]);
    expect([...ENV_SCHEMA_KEYS].filter(key => !classified.has(key))).toEqual([]);
    expect(TYPED_ENV_KEYS.filter(key => OPAQUE_ENV_KEYS.has(key))).toEqual([]);
  });
});

describe("the QA password gate and the application it guards", () => {
  /**
   * The gate runs at the edge and reads `process.env` directly, so it cannot go
   * through the server env cache. When the two disagreed about what `APP_ENV`
   * says - a byte order mark in front of `qa` - the app booted as QA and the
   * front door switched itself off. An outage became an open door.
   */
  async function both(overrides: Record<string, string>) {
    vi.resetModules();
    for (const [k, v] of Object.entries({ ...BASE, ...overrides })) vi.stubEnv(k, v);
    const { env } = await import("../env");
    const { qaAccessConfig } = await import("../qa-access");
    return { env, qaAccessConfig };
  }

  for (const [name, value] of [["a byte order mark", "\uFEFFqa"], ["padding", "  qa  "], ["a trailing newline", "qa\n"]] as const) {
    it(`still demands the password when APP_ENV carries ${name}`, async () => {
      const { env, qaAccessConfig } = await both({ APP_ENV: value, GENERATION_PROVIDER: "mock", QA_ACCESS_PASSWORD: "a-qa-password-long-enough" });
      expect(env().APP_ENV).toBe("qa");
      expect(qaAccessConfig().enabled, "the app is QA and its front door is not").toBe(true);
    });
  }

  it("holds the same secret on both sides, so a session signed by one verifies for the other", async () => {
    const padded = "  a-real-secret-that-is-not-the-dev-default-000000  ";
    const { env, qaAccessConfig } = await both({ APP_ENV: "qa", GENERATION_PROVIDER: "mock",
      SESSION_SECRET: padded, CRON_SECRET: " cron-token ", QA_ACCESS_PASSWORD: "a-qa-password-long-enough" });
    expect(qaAccessConfig().sessionSecret).toBe(env().SESSION_SECRET);
    expect(qaAccessConfig().cronSecret).toBe(env().CRON_SECRET);
  });

  it("marks its session cookie secure on the same reading of NODE_ENV the app uses", async () => {
    // The cookie flag and the app must not disagree either: a padded NODE_ENV
    // meant the app was production and the QA session cookie was not secure.
    const { env, qaAccessConfig } = await both({ NODE_ENV: "﻿production", APP_ENV: "qa",
      GENERATION_PROVIDER: "mock", QA_ACCESS_PASSWORD: "a-qa-password-long-enough" });
    expect(env().NODE_ENV).toBe("production");
    expect(qaAccessConfig().secure).toBe(true);
  });

  it("is still off when APP_ENV is genuinely something else", async () => {
    const { qaAccessConfig } = await both({ APP_ENV: "production", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock" });
    expect(qaAccessConfig().enabled).toBe(false);
  });

  it("leaves a clean environment completely alone", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const read = await envWith({ APP_ENV: "qa", GENERATION_PROVIDER: "mock", GENERATION_ENABLED: "off" });
    expect(read().GENERATION_ENABLED).toBe("off");
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("[env] trimmed"));
    warn.mockRestore();
  });
});

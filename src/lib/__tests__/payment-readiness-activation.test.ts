import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  const settings = { NODE_ENV: "production", APP_ENV: "production", APP_URL: "https://payment-test.invalid",
    SESSION_SECRET: "synthetic-payment-readiness-session-secret-not-a-credential", DATABASE_URL: "file:./payment-readiness-test.db",
    PAYMENT_PROVIDER: "mock", PURCHASING_ENABLED: "on", GENERATION_PROVIDER: "mock", EMAIL_PROVIDER: "console",
    QA_TESTER_EMAILS: "tester@example.invalid" };
  for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("payment activation qualification", () => {
  it("refuses production purchases with the mock adapter", async () => {
    const { env } = await import("../env");
    expect(() => env()).toThrow(/requires a qualified real payment provider/);
  });
  it("refuses paid generation even while new purchasing is closed", async () => {
    vi.stubEnv("PURCHASING_ENABLED", "off"); vi.stubEnv("GENERATION_PROVIDER", "openai"); vi.stubEnv("EMAIL_PROVIDER", "resend");
    const { env } = await import("../env");
    expect(() => env()).toThrow(/collect none/);
  });
  it("keeps the explicitly protected QA mock flow available", async () => {
    vi.stubEnv("APP_ENV", "qa");
    const { env } = await import("../env");
    expect(env()).toMatchObject({ APP_ENV: "qa", PAYMENT_PROVIDER: "mock", PURCHASING_ENABLED: "on" });
  });
  it.each(["qa", "production"])("rejects the retired provider selection in %s rather than falling back to mock", async appEnv => {
    vi.stubEnv("APP_ENV", appEnv);
    vi.stubEnv("PAYMENT_PROVIDER", "payme");
    const { env } = await import("../env");
    expect(() => env()).toThrow(/Invalid environment: PAYMENT_PROVIDER/);
  });
  it("keeps a closed mock-only production foundation available without representing it as a shop", async () => {
    vi.stubEnv("PURCHASING_ENABLED", "off");
    const { env } = await import("../env");
    expect(env()).toMatchObject({ APP_ENV: "production", PAYMENT_PROVIDER: "mock", GENERATION_PROVIDER: "mock", PURCHASING_ENABLED: "off" });
  });
});

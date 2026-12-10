import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * FM-PM-13 S5/A3. The production health answer was public in full: the database pooler host, providers, models,
 * quality gates and budget caps, with a database query and two DNS lookups for every request. The public now gets
 * only what a release is checked against; the rest needs the cron's bearer or a signed-in admin.
 */
const f = vi.hoisted(() => ({ environment: {} as Record<string, string>, query: vi.fn(async () => [{ value: 1 }]), admin: null as { id: string } | null,
  resolve4: vi.fn(async () => ["192.0.2.1"]), resolve6: vi.fn(async () => []) }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/env", () => ({ env: () => f.environment }));
vi.mock("@/lib/server/session", () => ({ currentAdmin: async () => f.admin }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ db: { $queryRaw: f.query } }), deliverWithProblemsOf: () => false }));
vi.mock("node:dns", () => ({ promises: { resolve4: f.resolve4, resolve6: f.resolve6 } }));
import { GET } from "../route";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
let ip = 0;
beforeEach(() => {
  vi.clearAllMocks(); f.admin = null;
  f.environment = { APP_ENV: "production", PAYMENT_PROVIDER: "payplus", PURCHASING_ENABLED: "testers", CRON_SECRET: "synthetic-cron-secret",
    PAYPLUS_ENVIRONMENT: "live", APP_URL: "https://example.invalid", STORAGE_PROVIDER: "db", GENERATION_PROVIDER: "openai", EMAIL_PROVIDER: "resend" };
  vi.stubEnv("APP_COMMIT", COMMIT); vi.stubEnv("DATABASE_URL", "postgresql://synthetic@aws-0-eu.pooler.supabase.com:6543/postgres");
});
afterEach(() => { vi.unstubAllEnvs(); });
const from = (address: string, headers: Record<string, string> = {}) => new Request("https://example.invalid/api/health", { headers: { "x-forwarded-for": address, ...headers } });
const fresh = () => `198.51.100.${++ip}`;

describe("production health in public", () => {
  it.each(["testers", "on"])("answers only ok, the commit and purchasing=%s, without a DNS lookup", async purchasing => {
    f.environment.PURCHASING_ENABLED = purchasing;
    const response = await GET(from(fresh()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, commit: COMMIT.slice(0, 7), paymentQualification: { purchasing } });
    expect(response.headers.get("x-findme-commit")).toBe(COMMIT);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(f.resolve4).not.toHaveBeenCalled(); expect(f.resolve6).not.toHaveBeenCalled();
  });

  it("still says when the database is down, and nothing about why", async () => {
    f.query.mockRejectedValueOnce(Object.assign(new Error("authentication failed for user synthetic at db.synthetic.supabase.co"), { code: "P1000" }));
    const response = await GET(from(fresh()));
    expect(response.status).toBe(503);
    expect(await response.text()).toBe(JSON.stringify({ ok: false, commit: COMMIT.slice(0, 7), paymentQualification: { purchasing: "testers" } }));
  });

  it("names no payment qualification where there is none", async () => {
    f.environment.PAYMENT_PROVIDER = "mock";
    expect(await (await GET(from(fresh()))).json()).toEqual({ ok: true, commit: COMMIT.slice(0, 7) });
  });

  it.each(["Bearer wrong-secret", "synthetic-cron-secret", "bearer synthetic-cron-secret", "Bearer synthetic-cron-secret-and-more"])("a wrong bearer gets the public answer: %s", async authorization => {
    expect(Object.keys(await (await GET(from(fresh(), { authorization }))).json()).sort()).toEqual(["commit", "ok", "paymentQualification"]);
  });

  it("an empty CRON_SECRET opens nothing", async () => {
    f.environment.CRON_SECRET = "";
    expect(Object.keys(await (await GET(from(fresh(), { authorization: "Bearer " }))).json()).sort()).toEqual(["commit", "ok", "paymentQualification"]);
  });
});

describe("the full report", () => {
  it("is the cron's, by its bearer", async () => {
    const body = await (await GET(from(fresh(), { authorization: "Bearer synthetic-cron-secret" }))).json();
    expect(body).toMatchObject({ ok: true, db: { ok: true }, appEnv: "production", host: { host: "aws-0-eu.pooler.supabase.com" },
      providers: { payment: "payplus" }, paymentQualification: { environment: "live", purchasing: "testers" } });
  });

  it("is a signed-in admin's", async () => {
    f.admin = { id: "synthetic-admin" };
    expect(await (await GET(from(fresh()))).json()).toHaveProperty("providers");
  });

  it("is anyone's who passed the QA password gate", async () => {
    f.environment.APP_ENV = "qa";
    expect(await (await GET(from(fresh()))).json()).toHaveProperty("providers");
  });
});

describe("rate limit", () => {
  it("stops a burst from one address before the database, and never stops the cron", async () => {
    const address = fresh();
    for (let i = 0; i < 30; i++) expect((await GET(from(address))).status).toBe(200);
    const queries = f.query.mock.calls.length;
    const limited = await GET(from(address));
    expect(limited.status).toBe(429); expect(limited.headers.get("retry-after")).toBeTruthy();
    expect(f.query.mock.calls.length).toBe(queries);
    expect((await GET(from(address, { authorization: "Bearer synthetic-cron-secret" }))).status).toBe(200);
  });
});

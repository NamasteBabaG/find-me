import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GA4_OPT_OUT_COOKIE } from "@/infra/analytics/ga4";

const f = vi.hoisted(() => ({ headers: new Headers(), cookies: new Map<string, unknown>(), user: null as { email: string } | null, create: vi.fn(), later: [] as Array<() => Promise<void>> }));
vi.mock("next/headers", () => ({ headers: async () => f.headers, cookies: async () => f.cookies }));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: (work: () => Promise<void>) => { f.later.push(work); } }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/server/session", () => ({ currentUser: async () => f.user }));
vi.mock("@/lib/server/internal-emails", () => ({ internalEmails: () => ["Owner@example.invalid"] }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ db: { auditLog: { create: f.create } } }) }));
import { POST } from "./route";

let caller = 0;
async function seen(body: string, site: string | null = "same-origin", ip = `192.0.2.${++caller}`) {
  const response = await POST(new Request("https://findmeworlds.com/api/checkout/seen", { method: "POST", body, headers: { ...(site ? { "sec-fetch-site": site } : {}), "x-forwarded-for": ip } }));
  for (const work of f.later.splice(0)) await work();
  return response.status;
}
beforeEach(() => {
  vi.stubEnv("APP_ENV", "production"); vi.stubEnv("VERCEL_ENV", "production");
  f.headers = new Headers({ host: "findmeworlds.com", "x-vercel-ip-country": "IL" }); f.cookies = new Map(); f.user = null; f.create.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

it("records one word and nothing about who sent it", async () => {
  expect(await seen("opened")).toBe(204);
  expect(await seen("declined", null)).toBe(204); // an older browser, without the header
  expect(f.create.mock.calls.map(([row]) => [row.data.action, row.data.entityId, row.data.metaJson]))
    .toEqual([["checkout:opened", "anonymous", "{}"], ["checkout:returned", "anonymous", '{"outcome":"declined"}']]);
});
it.each([
  ["the opt-out button", () => { f.cookies.set(GA4_OPT_OUT_COOKIE, { value: "1" }); }],
  ["Global Privacy Control", () => { f.headers.set("sec-gpc", "1"); }],
  ["Do Not Track", () => { f.headers.set("dnt", "1"); }],
  ["a visit from abroad", () => { f.headers.set("x-vercel-ip-country", "FR"); }],
  ["the QA site", () => { f.headers.set("host", "qa.findmeworlds.com"); }],
  ["our own signed-in people", () => { f.user = { email: "owner@example.invalid" }; }],
])("records nothing for %s", async (_name, arrange) => {
  arrange();
  expect(await seen("opened")).toBe(204);
  expect(f.create).not.toHaveBeenCalled();
});
it("refuses other sites, other words and a flood", async () => {
  expect(await seen("opened", "cross-site")).toBe(403);
  expect(await seen("parent@example.invalid")).toBe(400);
  let last = 0;
  for (let i = 0; i < 21; i++) last = await seen("opened", "same-origin", "198.51.100.1");
  expect(last).toBe(429);
  expect(f.create).toHaveBeenCalledTimes(20);
});
it("answers normally when the database refuses the row", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.create.mockRejectedValue(new Error("synthetic"));
  expect(await seen("opened")).toBe(204);
  expect(warn).toHaveBeenCalledOnce();
  warn.mockRestore();
});

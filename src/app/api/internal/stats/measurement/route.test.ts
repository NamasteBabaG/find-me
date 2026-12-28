import { beforeEach, describe, expect, it, vi } from "vitest";

/** GET /api/internal/stats/measurement: the same token gate as the other stats, and the internal addresses go in, never out. */
const TOKEN = "synthetic-stats-token-0123456789abcdef";
const f = vi.hoisted(() => ({ environment: {} as Record<string, string | undefined>, report: vi.fn(async () => ({ periods: {} })) }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/env", () => ({ env: () => f.environment, adminEmails: () => ["a@example.invalid"], spendGuard: () => ({ testers: ["b@example.invalid"] }) }));
vi.mock("@/lib/purchasing", () => ({ purchaseTesters: () => ["c@example.invalid"] }));
vi.mock("@/services/container", () => ({ getContainer: () => ({}) }));
vi.mock("@/services/measurement.service", () => ({ measurementReport: f.report }));
import { GET } from "./route";

const get = (authorization?: string) => GET(new Request("https://example.invalid/api/internal/stats/measurement", { headers: authorization ? { authorization } : {} }));
beforeEach(() => { vi.clearAllMocks(); f.environment = { GUY_SYSTEMS_STATS_TOKEN: TOKEN }; });

describe("the measurement endpoint", () => {
  it("is off without a usable token", async () => {
    f.environment = {};
    expect((await get(`Bearer ${TOKEN}`)).status).toBe(404);
    expect(f.report).not.toHaveBeenCalled();
  });
  it.each([undefined, TOKEN, `Bearer ${TOKEN}x`])("refuses %s before reading anything", async authorization => {
    expect((await get(authorization)).status).toBe(401);
    expect(f.report).not.toHaveBeenCalled();
  });
  it("answers the right token, uncached, leaving out every internal address", async () => {
    const response = await get(`Bearer ${TOKEN}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(f.report).toHaveBeenCalledWith({}, { internalEmails: ["a@example.invalid", "c@example.invalid", "b@example.invalid"] });
    expect(await response.text()).not.toContain("example.invalid");
  });
});

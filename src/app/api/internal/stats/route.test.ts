import { beforeEach, describe, expect, it, vi } from "vitest";

/** GET /api/internal/stats: off without a long token, a bare 401 for a wrong one, aggregates only for the right one. */
const TOKEN = "synthetic-stats-token-0123456789abcdef";
const f = vi.hoisted(() => ({
  environment: {} as Record<string, string | undefined>,
  count: vi.fn(async () => 2),
  groupBy: vi.fn(async () => [
    { currency: "ILS", paymentStatus: "PAID", _count: { _all: 3 }, _sum: { amountAgorot: 30_000 } },
    { currency: "ILS", paymentStatus: "REFUNDED", _count: { _all: 1 }, _sum: { amountAgorot: 10_000 } },
    { currency: "USD", paymentStatus: "PAID", _count: { _all: 1 }, _sum: { amountAgorot: 2_900 } },
  ]),
}));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/env", () => ({ env: () => f.environment }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ db: {
  order: { count: f.count, groupBy: f.groupBy }, game: { count: f.count }, generationJob: { count: f.count }, playSession: { count: f.count },
} }) }));
import { GET } from "./route";

const request = (headers: Record<string, string> = {}) => new Request("https://example.invalid/api/internal/stats", { headers });
const bearer = (token: string) => request({ authorization: `Bearer ${token}` });

beforeEach(() => {
  vi.clearAllMocks();
  f.environment = { GUY_SYSTEMS_STATS_TOKEN: TOKEN };
});

describe("the endpoint is off without a usable token", () => {
  it.each([undefined, "", "a".repeat(31)])("answers 404 when GUY_SYSTEMS_STATS_TOKEN is %s", async configured => {
    f.environment.GUY_SYSTEMS_STATS_TOKEN = configured;
    const response = await GET(bearer(configured ?? ""));
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(f.count).not.toHaveBeenCalled();
  });
});

describe("a wrong or missing token", () => {
  it.each([
    ["no header", request()],
    ["a wrong token", bearer("synthetic-wrong-token-0123456789abcdef")],
    ["the token without Bearer", request({ authorization: TOKEN })],
    ["a lowercase scheme", request({ authorization: `bearer ${TOKEN}` })],
    ["the token with more after it", bearer(`${TOKEN}x`)],
    ["a prefix of the token", bearer(TOKEN.slice(0, -1))],
  ])("gets a bare 401 and reads nothing: %s", async (_label, req) => {
    const response = await GET(req);
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(f.count).not.toHaveBeenCalled();
    expect(f.groupBy).not.toHaveBeenCalled();
  });
});

describe("the right token", () => {
  it("gets 200, no-store and exactly the aggregate keys", async () => {
    const response = await GET(bearer(TOKEN));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(["currencyTotals", "dayStartedAt", "games", "generatedAt", "jobs", "orders", "plays"]);
    expect(Object.keys(body.currencyTotals).sort()).toEqual(["ILS", "USD"]);
    for (const currency of ["ILS", "USD"]) expect(Object.keys(body.currencyTotals[currency]).sort()).toEqual(["paidOrders", "refundedAgorot", "revenueAgorot"]);
    expect(Object.keys(body.orders).sort()).toEqual(["paidLast7Days", "paidToday", "paidTotal", "pendingPayment", "refunded"]);
    expect(Object.keys(body.games).sort()).toEqual(["created", "failed", "generatingNow", "inQa", "needsPhoto", "ready"]);
    expect(Object.keys(body.jobs).sort()).toEqual(["failedLast24h", "queued", "running"]);
    expect(Object.keys(body.plays).sort()).toEqual(["sessionsLast7Days", "sessionsToday"]);
    expect(body.currencyTotals).toEqual({ ILS: { paidOrders: 3, revenueAgorot: 30_000, refundedAgorot: 10_000 }, USD: { paidOrders: 1, revenueAgorot: 2_900, refundedAgorot: 0 } });
  });

  it("returns only numbers and the two timestamps, with no personal field anywhere", async () => {
    const body = await (await GET(bearer(TOKEN))).json();
    const leaves: Array<[string, unknown]> = [];
    const walk = (value: unknown, at: string) => {
      if (value && typeof value === "object") for (const [key, inner] of Object.entries(value)) walk(inner, at ? `${at}.${key}` : key);
      else leaves.push([at, value]);
    };
    walk(body, "");
    for (const [at, value] of leaves) {
      if (at === "generatedAt" || at === "dayStartedAt") expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      else expect(typeof value, at).toBe("number");
    }
    const keys = leaves.flatMap(([at]) => at.toLowerCase().split("."));
    // Every leaf is a number, so no value can carry a photo; `games.needsPhoto` is a count, so "photo" is not listed.
    for (const personal of ["name", "email", "birth", "url", "token", "phone", "address", "child", "owner", "user"]) {
      expect(keys.filter(key => key.includes(personal)), personal).toEqual([]);
    }
    expect(keys.filter(key => /ids?$/.test(key)), "ids").toEqual([]);
  });
});

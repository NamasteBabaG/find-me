import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** GET /api/internal/stats: off without a long token, a bare 401 for a wrong one, aggregates only for the right one. */
const TOKEN = "synthetic-stats-token-0123456789abcdef";
const f = vi.hoisted(() => ({
  environment: {} as Record<string, string | undefined>,
  count: vi.fn(async () => 2),
  groupBy: vi.fn(async (args: { by: string[] }) => args.by.includes("paymentStatus") ? [
    { currency: "ILS", paymentStatus: "PAID", _count: { _all: 3 }, _sum: { amountAgorot: 30_000 } },
    { currency: "ILS", paymentStatus: "REFUNDED", _count: { _all: 1 }, _sum: { amountAgorot: 10_000 } },
    { currency: "USD", paymentStatus: "PAID", _count: { _all: 1 }, _sum: { amountAgorot: 2_900 } },
  ] : [{ currency: "ILS", _sum: { amountAgorot: 10_000 } }]),
  // Paid an hour before the frozen clock below: in every period and on today's date.
  findMany: vi.fn(async () => [{ paidAt: new Date("2026-12-16T09:00:00.000Z"), amountAgorot: 14_900, currency: "ILS" }]),
}));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/env", () => ({ env: () => f.environment }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ db: {
  order: { count: f.count, groupBy: f.groupBy, findMany: f.findMany }, game: { count: f.count }, generationJob: { count: f.count }, playSession: { count: f.count },
} }) }));
import { GET } from "./route";

const request = (headers: Record<string, string> = {}) => new Request("https://example.invalid/api/internal/stats", { headers });
const bearer = (token: string) => request({ authorization: `Bearer ${token}` });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-16T10:00:00.000Z") });
  f.environment = { GUY_SYSTEMS_STATS_TOKEN: TOKEN };
});
afterEach(() => vi.useRealTimers());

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
    expect(f.findMany).not.toHaveBeenCalled();
  });
});

describe("the right token", () => {
  it("gets 200, no-store and exactly the aggregate keys", async () => {
    const response = await GET(bearer(TOKEN));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(["currencyTotals", "daily", "dayStartedAt", "games", "generatedAt", "jobs", "orders", "periods", "plays"]);
    expect(Object.keys(body.currencyTotals).sort()).toEqual(["ILS", "USD"]);
    for (const currency of ["ILS", "USD"]) expect(Object.keys(body.currencyTotals[currency]).sort()).toEqual(["paidOrders", "refundedAgorot", "revenueAgorot"]);
    expect(Object.keys(body.orders).sort()).toEqual(["paidLast7Days", "paidToday", "paidTotal", "pendingPayment", "refunded"]);
    expect(Object.keys(body.games).sort()).toEqual(["created", "failed", "generatingNow", "inQa", "needsPhoto", "ready"]);
    expect(Object.keys(body.jobs).sort()).toEqual(["failedLast24h", "queued", "running"]);
    expect(Object.keys(body.plays).sort()).toEqual(["sessionsLast7Days", "sessionsToday"]);
    expect(body.currencyTotals).toEqual({ ILS: { paidOrders: 3, revenueAgorot: 30_000, refundedAgorot: 10_000 }, USD: { paidOrders: 1, revenueAgorot: 2_900, refundedAgorot: 0 } });

    expect(Object.keys(body.periods).sort()).toEqual(["last30Days", "last7Days", "today"]);
    for (const period of ["today", "last7Days", "last30Days"]) {
      expect(Object.keys(body.periods[period]).sort(), period).toEqual(["gamesCreated", "paidOrders", "playSessions", "refunded", "revenue"]);
      expect(Object.keys(body.periods[period].revenue).sort()).toEqual(["ILS", "USD"]);
      expect(Object.keys(body.periods[period].refunded).sort()).toEqual(["ILS", "USD"]);
      expect(body.periods[period]).toEqual({ paidOrders: 1, revenue: { ILS: 14_900, USD: 0 }, refunded: { ILS: 10_000, USD: 0 }, gamesCreated: 2, playSessions: 2 });
    }
    expect(body.daily).toHaveLength(30);
    for (const day of body.daily) {
      expect(Object.keys(day).sort()).toEqual(["date", "paidOrders", "revenue"]);
      expect(Object.keys(day.revenue).sort()).toEqual(["ILS", "USD"]);
    }
    expect(body.daily[0].date).toBe("2026-11-17");
    expect(body.daily.at(-1)).toEqual({ date: "2026-12-16", paidOrders: 1, revenue: { ILS: 14_900, USD: 0 } });
  });

  it("reads only the payment time, amount and currency of paid orders for the daily series", async () => {
    await GET(bearer(TOKEN));
    expect(f.findMany).toHaveBeenCalledTimes(1);
    const [args] = f.findMany.mock.calls[0] as unknown as [{ select: Record<string, boolean>; where: Record<string, unknown> }];
    expect(args.select).toEqual({ paidAt: true, amountAgorot: true, currency: true });
    expect(args.where.paymentStatus).toBe("PAID");
  });

  it("returns only numbers, the two timestamps and the daily dates, with no personal field anywhere", async () => {
    const body = await (await GET(bearer(TOKEN))).json();
    const leaves: Array<[string, unknown]> = [];
    const walk = (value: unknown, at: string) => {
      if (value && typeof value === "object") for (const [key, inner] of Object.entries(value)) walk(inner, at ? `${at}.${key}` : key);
      else leaves.push([at, value]);
    };
    walk(body, "");
    for (const [at, value] of leaves) {
      if (at === "generatedAt" || at === "dayStartedAt") expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      else if (/^daily\.\d+\.date$/.test(at)) expect(value, at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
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

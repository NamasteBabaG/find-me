import { beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  user: vi.fn(),
  list: vi.fn(),
  qa: vi.fn(),
  limit: vi.fn(),
  container: { kind: "test" },
}));
vi.mock("@/lib/server/session", () => ({ currentUser: mock.user }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: mock.qa }));
vi.mock("@/lib/server/rate-limit", () => ({
  callerKey: () => "example",
  rateLimit: mock.limit,
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/services/container", () => ({ getContainer: () => mock.container }));
vi.mock("@/services/afterplay.service", () => ({ otherAfterplayWorlds: mock.list }));
import { GET } from "./route";
const call = (query = "gameId=test-game") => GET(new Request("https://example.test/api/family/afterplay?" + query));

describe("owner-only afterplay data", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.qa.mockResolvedValue(null);
    mock.limit.mockReturnValue({ ok: true });
    mock.user.mockResolvedValue({ id: "verified-owner" });
  });
  it("enforces the QA gate and the request limit before looking up an account", async () => {
    mock.qa.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await call()).status).toBe(403);
    mock.limit.mockReturnValueOnce({ ok: false });
    expect((await call()).status).toBe(429);
    expect(mock.user).not.toHaveBeenCalled();
    expect(mock.list).not.toHaveBeenCalled();
  });
  it("anonymous players do not receive family data", async () => {
    mock.user.mockResolvedValue(null);
    const r = await call();
    expect(r.status).toBe(401);
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(mock.list).not.toHaveBeenCalled();
  });
  it("does not look up missing, invalid or unbounded IDs", async () => {
    for (const query of ["", "gameId=bad%20id", "gameId=" + "a".repeat(165)])
      expect((await call(query)).status).toBe(400);
    expect(mock.list).not.toHaveBeenCalled();
  });
  it("resolves the owner from the session and never accepts a caller-supplied child", async () => {
    mock.list.mockResolvedValueOnce(null).mockResolvedValueOnce([]);
    const denied = await call("gameId=test-game&childId=unused&ownerId=unused");
    expect(denied.status).toBe(404);
    expect(mock.list).toHaveBeenCalledWith(mock.container, "verified-owner", "test-game");
    expect(await denied.json()).toEqual({ ok: false });
    const ok = await call();
    expect(await ok.json()).toEqual({ shelves: [] });
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
  });
});

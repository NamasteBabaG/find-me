import { beforeEach, expect, it, vi } from "vitest";
import { GET } from "./route";

const f = vi.hoisted(() => ({ gate: vi.fn(), admin: vi.fn(), read: vi.fn(), container: {} }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: f.gate }));
vi.mock("@/lib/server/session", () => ({ currentAdmin: f.admin }));
vi.mock("@/services/container", () => ({ getContainer: () => f.container }));
vi.mock("@/services/generation/one-hide-owner-recovery", () => ({ readOneHideOwnerCandidate: f.read }));

const params = { gameId: "synthetic-game", hideId: "synthetic-hide", assetId: "synthetic-asset" };
const image = () => GET(new Request("https://example.test"), { params: Promise.resolve(params) });
beforeEach(() => { vi.resetAllMocks(); f.gate.mockResolvedValue(null); });

it("requires the QA gate and a current admin session before attempting the owner read", async () => {
  f.gate.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await image()).status).toBe(403);
  expect(f.admin).not.toHaveBeenCalled();
  expect((await image()).status).toBe(404);
  expect(f.read).not.toHaveBeenCalled();
});

it("returns a private noncacheable image only when the exact binding is authorized", async () => {
  const bytes = Buffer.from("synthetic candidate image");
  f.admin.mockResolvedValue({ id: "synthetic-operator" });
  f.read.mockResolvedValueOnce({ bytes, mimeType: "image/png" });
  const response = await image();
  expect(f.read).toHaveBeenCalledWith(f.container, { ...params, operatorId: "synthetic-operator" });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  expect((await image()).status).toBe(404);
});

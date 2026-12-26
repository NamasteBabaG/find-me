import { beforeEach, expect, it, vi } from "vitest";
import { openPilot } from "../actions";

const f = vi.hoisted(() => ({ appEnv: "qa", gate: vi.fn(), resolve: vi.fn(), db: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: f.appEnv }) }));
vi.mock("@/lib/server/qa-access", () => ({ requireQaAccess: f.gate }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ locale: "he" }) }));
vi.mock("@/services/container", () => ({ getContainer: f.db }));
vi.mock("@/services/qa-afterplay-pilot", () => ({ pilotShelf: f.resolve }));

beforeEach(() => { vi.clearAllMocks(); f.appEnv = "qa"; });
it("does not open a database outside QA", async () => {
  f.appEnv = "production";
  expect(await openPilot("test")).toBeNull();
  expect(f.db).not.toHaveBeenCalled();
});
it("requires the outer QA gate again on submission", async () => {
  f.gate.mockRejectedValueOnce(new Error("denied"));
  await expect(openPilot("test")).rejects.toThrow("denied");
  expect(f.db).not.toHaveBeenCalled();
});
it("sends no exception details to the browser", async () => {
  f.resolve.mockRejectedValueOnce(new Error("internal"));
  expect(await openPilot("test")).toBeNull();
  expect(f.resolve).toHaveBeenCalledOnce();
});

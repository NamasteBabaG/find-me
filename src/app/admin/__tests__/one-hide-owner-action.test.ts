import { beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({ headers: new Headers(), requireAdmin: vi.fn(), stage: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => f.headers }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw Error(url); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/server/require-admin", () => ({ requireAdmin: f.requireAdmin }));
vi.mock("@/lib/server/qa-access", () => ({ requireQaAccess: vi.fn() }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ synthetic: true }) }));
vi.mock("@/services/generation/one-hide-owner-recovery", () => ({ stageOneHideOwnerRecovery: f.stage }));

import { authorizeOneHideOwnerRecovery } from "../one-hide-owner-action";

const gameId = "synthetic-game";
const destination = "/admin/orders/" + gameId;
function form(mode: string) {
  const data = new FormData();
  data.set("gameId", gameId);
  data.set("mode", mode);
  data.set("confirm", "yes");
  return data;
}
beforeEach(() => {
  f.headers = new Headers({ origin: "https://example.invalid", host: "example.invalid", "sec-fetch-site": "same-origin" });
  f.requireAdmin.mockReset().mockResolvedValue({ id: "session-operator" });
  f.stage.mockReset().mockResolvedValue(undefined);
});

describe("owner one-hide authorization form", () => {
  it("uses the session operator and exact typed cap", async () => {
    const data = form("repair");
    data.set("operatorId", "form-untrusted");
    data.set("cap", "0.65");
    await expect(authorizeOneHideOwnerRecovery(data)).rejects.toThrow(destination + "?oneHide=queued");
    expect(f.stage).toHaveBeenCalledExactlyOnceWith({ synthetic: true }, gameId, "session-operator", { mode: "repair", capMicroUsd: 650_000 });
  });

  it("records the exact selected drawing and visual reason without a budget", async () => {
    const data = form("saved");
    const assetId = "ast_lp_" + "a".repeat(24), reason = "The full hand and the join are visible in the stored drawing.";
    data.set("assetId", assetId);
    data.set("reason", reason);
    await expect(authorizeOneHideOwnerRecovery(data)).rejects.toThrow(destination + "?oneHide=queued");
    expect(f.stage).toHaveBeenCalledExactlyOnceWith({ synthetic: true }, gameId, "session-operator", { mode: "saved", assetId, reason });
  });

  it.each(["http", "cross-site", "unconfirmed", "duplicate", "untyped", "non-admin"])("refuses %s without staging", async rule => {
    const data = form("repair");
    data.set("cap", "1.00");
    if (rule === "http") f.headers.set("origin", "http://example.invalid");
    if (rule === "cross-site") f.headers.set("sec-fetch-site", "cross-site");
    if (rule === "unconfirmed") data.delete("confirm");
    if (rule === "duplicate") data.append("cap", "5.00");
    if (rule === "untyped") data.delete("cap");
    if (rule === "non-admin") f.requireAdmin.mockRejectedValue(Error("authentication"));
    await expect(authorizeOneHideOwnerRecovery(data)).rejects.toThrow(rule === "non-admin" ? "authentication" : destination + "?oneHide=blocked");
    expect(f.stage).not.toHaveBeenCalled();
  });
});

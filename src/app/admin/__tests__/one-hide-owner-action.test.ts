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
const assetId = "ast_lp_" + "a".repeat(24);
const reason = "The full hand and the join are visible in the stored drawing.";
function form(mode: string) {
  const data = new FormData();
  data.set("gameId", gameId);
  data.set("mode", mode);
  data.set("confirm", "yes");
  return data;
}
function batch() {
  const data = form("saved");
  data.delete("mode");
  data.append("hideId", "first-hide");
  data.append("hideId", "second-hide");
  data.set("mode.0", "saved");
  data.set("assetId.0", assetId);
  data.set("reason.0", reason);
  data.set("mode.1", "repair");
  data.set("cap.1", "0.65");
  return data;
}
beforeEach(() => {
  f.headers = new Headers({ origin: "https://example.invalid", host: "example.invalid", "sec-fetch-site": "same-origin" });
  f.requireAdmin.mockReset().mockResolvedValue({ id: "session-operator" });
  f.stage.mockReset().mockResolvedValue(undefined);
});

describe("owner hide recovery authorization form", () => {
  it("uses the session operator and exact typed cap", async () => {
    const data = form("repair");
    data.set("operatorId", "form-untrusted");
    data.set("cap", "0.65");
    await expect(authorizeOneHideOwnerRecovery(data)).rejects.toThrow(destination + "?oneHide=queued");
    expect(f.stage).toHaveBeenCalledExactlyOnceWith({ synthetic: true }, gameId, "session-operator", { mode: "repair", capMicroUsd: 650_000 }, undefined);
  });

  it("records the exact selected drawing and visual reason without a budget", async () => {
    const data = form("saved");
    data.set("assetId", assetId);
    data.set("reason", reason);
    await expect(authorizeOneHideOwnerRecovery(data)).rejects.toThrow(destination + "?oneHide=queued");
    expect(f.stage).toHaveBeenCalledExactlyOnceWith({ synthetic: true }, gameId, "session-operator", { mode: "saved", assetId, reason }, undefined);
  });

  it("stages both decisions in one call", async () => {
    await expect(authorizeOneHideOwnerRecovery(batch())).rejects.toThrow(destination + "?oneHide=queued");
    expect(f.stage).toHaveBeenCalledExactlyOnceWith({ synthetic: true }, gameId, "session-operator", [
      { hideId: "first-hide", mode: "saved", assetId, reason },
      { hideId: "second-hide", mode: "repair", capMicroUsd: 650_000 },
    ], undefined);
  });

  it.each([["5", 5_000_000], ["6", 6_000_000]])("includes the $%s world ceiling in the same call", async (ceiling, microUsd) => {
    const data = batch();
    data.set("worldCeiling", ceiling);
    await expect(authorizeOneHideOwnerRecovery(data)).rejects.toThrow(destination + "?oneHide=queued");
    expect(f.stage).toHaveBeenCalledExactlyOnceWith({ synthetic: true }, gameId, "session-operator", [
      { hideId: "first-hide", mode: "saved", assetId, reason },
      { hideId: "second-hide", mode: "repair", capMicroUsd: 650_000 },
    ], microUsd);
  });

  it.each([
    { kind: "$4", ceilings: ["4"] },
    { kind: "$7", ceilings: ["7"] },
    { kind: "blank", ceilings: [""] },
    { kind: "duplicate", ceilings: ["5", "6"] },
  ])("refuses a $kind ceiling field", async ({ ceilings }) => {
    const data = batch();
    for (const ceiling of ceilings) data.append("worldCeiling", ceiling);
    await expect(authorizeOneHideOwnerRecovery(data)).rejects.toThrow(destination + "?oneHide=blocked");
    expect(f.stage).not.toHaveBeenCalled();
  });

  it.each(["partial", "duplicate hide", "duplicate field", "mixed with legacy fields"])("refuses a batch that is %s", async rule => {
    const data = batch();
    if (rule === "partial") data.delete("cap.1");
    if (rule === "duplicate hide") {
      data.set("hideId", "first-hide");
      data.append("hideId", "first-hide");
    }
    if (rule === "duplicate field") data.append("assetId.0", "ast_lp_" + "b".repeat(24));
    if (rule === "mixed with legacy fields") data.set("mode", "repair");
    await expect(authorizeOneHideOwnerRecovery(data)).rejects.toThrow(destination + "?oneHide=blocked");
    expect(f.stage).not.toHaveBeenCalled();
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

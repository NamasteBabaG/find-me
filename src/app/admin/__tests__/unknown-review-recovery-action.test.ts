import { beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  requestHeaders: new Headers(), requireAdmin: vi.fn(), apply: vi.fn(), revalidate: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => f.requestHeaders }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: f.revalidate }));
vi.mock("@/lib/server/require-admin", () => ({ requireAdmin: f.requireAdmin }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ synthetic: true }) }));
vi.mock("@/services/generation/unknown-review-recovery", () => ({ applyUnknownReviewRecovery: f.apply }));

import { applyUnknownReviewRecoveryAction } from "../unknown-review-recovery-action";

const destination = "/admin/orders/game-synthetic";
const planSha256 = "a".repeat(64);
function submission() {
  const form = new FormData();
  form.set("gameId", "game-synthetic");
  form.set("planSha256", planSha256);
  form.set("confirm", "on");
  return form;
}

beforeEach(() => {
  f.requestHeaders = new Headers({ origin: "https://example.invalid", host: "example.invalid", "sec-fetch-site": "same-origin" });
  f.requireAdmin.mockReset().mockResolvedValue({ id: "synthetic-session-admin" });
  f.apply.mockReset().mockResolvedValue(undefined);
  f.revalidate.mockReset();
});

describe("authorize a fresh review under the full existing reserve", () => {
  it("binds the exact plan to the authenticated administrator", async () => {
    const form = submission();
    form.set("operatorId", "ignored-client-operator");
    await expect(applyUnknownReviewRecoveryAction(form)).rejects.toThrow(`redirect:${destination}?unknownReviewRecovery=authorized`);
    expect(f.apply).toHaveBeenCalledExactlyOnceWith({ synthetic: true }, {
      gameId: "game-synthetic", operatorId: "synthetic-session-admin", expectedPlanSha256: planSha256,
    });
    expect(f.revalidate).toHaveBeenCalledWith(destination);
  });

  it("requires the administrator session before inspecting the request", async () => {
    f.requireAdmin.mockRejectedValue(new Error("admin required"));
    await expect(applyUnknownReviewRecoveryAction(submission())).rejects.toThrow("admin required");
    expect(f.apply).not.toHaveBeenCalled();
  });

  it.each(["cross-origin", "cross-site", "no-origin", "http-origin", "forwarded-host", "unchecked", "duplicate-game", "duplicate-plan", "malformed-plan", "duplicate-confirm"])(
    "rejects %s before writing",
    async (mode) => {
      const form = submission();
      if (mode === "cross-origin") f.requestHeaders.set("origin", "https://untrusted.invalid");
      if (mode === "cross-site") f.requestHeaders.set("sec-fetch-site", "cross-site");
      if (mode === "no-origin") f.requestHeaders.delete("origin");
      if (mode === "http-origin") f.requestHeaders.set("origin", "http://example.invalid");
      if (mode === "forwarded-host") f.requestHeaders.set("x-forwarded-host", "different.invalid");
      if (mode === "unchecked") form.delete("confirm");
      if (mode === "duplicate-game") form.append("gameId", "different-synthetic-game");
      if (mode === "duplicate-plan") form.append("planSha256", "b".repeat(64));
      if (mode === "malformed-plan") form.set("planSha256", "invalid");
      if (mode === "duplicate-confirm") form.append("confirm", "on");
      await expect(applyUnknownReviewRecoveryAction(form)).rejects.toThrow(`redirect:${destination}?unknownReviewRecovery=blocked`);
      expect(f.apply).not.toHaveBeenCalled();
      expect(f.revalidate).not.toHaveBeenCalled();
    },
  );

  it("reports a plan that changed or failed without surfacing the underlying details", async () => {
    f.apply.mockRejectedValue(new Error("diagnostic details"));
    await expect(applyUnknownReviewRecoveryAction(submission())).rejects.toThrow(`redirect:${destination}?unknownReviewRecovery=blocked`);
  });
});

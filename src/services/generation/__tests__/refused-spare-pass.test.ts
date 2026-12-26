import { afterEach, describe, expect, it, vi } from "vitest";
import { decide, FINISH_INDEPENDENT_WORK, type VerifiedWorld } from "../../../domain/generation/planner/decide";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";
import { closedUnusableArtSpare } from "../player-art-final-choice";
import { refusedSparePass } from "../refused-spare-pass";

const choice = { choiceSha256: "a".repeat(64), requestKey: "mock-image-3", second: { hideId: "spent", rowId: "third" } };
const row = { id: "third", attempts: 3, status: "FAILED", judgeJson: JSON.stringify({
  hide: "spent", spareChoiceSha256: choice.choiceSha256, renderFault: "unusable image",
}) } as const;
const world: VerifiedWorld = {
  mode: "VERIFIED_WORLD", active: true, now: 42, completion: FINISH_INDEPENDENT_WORK, remaining: [], pendingReviews: 0,
  ledger: { pendingRequestKeys: [], conflictRequestKeys: [], overrunRequestKeys: [], held: false, overCapMicroUsd: 0 },
};
afterEach(() => vi.restoreAllMocks());

describe("refused spare pass", () => {
  it.each(["settled", "unknown", "conflict", "missing"] as const)("carries only a proved paid render fault (%s)", async state => {
    const charge = { scope: "image", operationFingerprint: "b".repeat(64), evidence: { amountMicroUsd: 110_000 } };
    const paid = { ...charge, requestKey: choice.requestKey, state: state === "unknown" ? "unknown" : "settled",
      conflicts: state === "conflict" ? ["receipt"] : [] };
    vi.spyOn(PrismaWorldBudgetStore, "forReadOnlyTransaction").mockReturnValue({
      read: async () => ({ snapshot: { requests: [paid] } }),
    } as unknown as PrismaWorldBudgetStore);
    vi.spyOn(PrismaRetainedPurchaseStore.prototype, "get").mockResolvedValue((state === "missing" ? null : charge) as never);
    const closed = await closedUnusableArtSpare({} as never, "synthetic", row as never, choice as never);
    expect(closed).toBe(state === "settled");
    const pass = refusedSparePass(world.completion);
    expect(pass.defer(row, closed)).toBe(true);
    const spare = { hideId: "spent", rest: "spent", routeProof: { version: 13, attempts: 3, historical: false,
      qualityRejected: pass.proved(row), noReviewOwed: true, noRepairLeft: true, spare: "USED", twoPaint: true } } as const;
    if (closed) {
      expect(decide({ ...world, remaining: [spare, { hideId: "sibling", rest: null }] })).toMatchObject({
        kind: "RUN", runnable: ["sibling"],
      });
      expect(decide({ ...world, remaining: [spare] })).toMatchObject({
        kind: "NO_PATH", reason: "NO_PATH SPARE_ALREADY_REJECTED spent",
      });
    } else {
      expect(decide({ ...world, remaining: [spare] }).kind).toBe("FAULT");
    }
    expect(pass.proved({ ...row, judgeJson: "{}" })).toBe(false);
    expect(pass.proved({ ...row, id: "other" })).toBe(false);
    pass.reset();
    expect(pass.proved(row)).toBe(false);
  });
  it("keeps the immediate decision for older drafts", () => {
    const old = refusedSparePass(undefined);
    expect(old.defer(row, true)).toBe(false);
    expect(old.proved(row)).toBe(false);
  });
});

import { describe, expect, it, vi } from "vitest";
import type { Container } from "../../container";
import { hideDecision, recordHideDecision, reviewKind } from "../hide-decision";

const input = {
  gameId: "synthetic-world", hideId: "paris-detectives-hide-1", sceneVersion: 13,
  placementId: "primary", geometry: { left: 52 }, attempt: 1, imageId: "ast_test",
  phase: "review", kind: "new-paint", decision: "retry", reasons: ["pictureWhole", "untrusted text"],
  requestKey: "self-repair:board:paris:123", charges: [{ requestKey: "self-repair:board:paris:123", costMicroUsd: 23101 }],
} as const;

describe("hide decision receipts", () => {
  it("whitelists fields and codes, deduplicates a shared judge key and separates geometry", () => {
    const unsafe = { ...input, raw: "untrusted text", feedback: "untrusted text", charges: [...input.charges, ...input.charges] };
    const receipt = hideDecision(unsafe);
    expect(receipt).toMatchObject({ hideId: input.hideId, placementId: "primary", attempt: 1, imageId: input.imageId,
      requestKey: input.requestKey, decision: "retry", reasons: ["pictureWhole"], settledMicroUsd: 23101 });
    expect(receipt.charges).toHaveLength(1);
    expect(JSON.stringify(receipt)).not.toContain("untrusted");
    expect(hideDecision({ ...input, geometry: {left: 53} }).geometryVersion).not.toBe(receipt.geometryVersion);
    expect(hideDecision({ ...input, charges: null }).settledMicroUsd).toBeNull();
  });
  it("keeps a re-read, a repaired image and transport failure separate", () => {
    expect(reviewKind({}, false)).toBe("new-paint");
    expect(reviewKind({ propJoinCorrection: {} }, false)).toBe("composite-repair");
    for (const key of ["sourceBodyGapFill","crownTab","retainedNormalHead"])
      expect(reviewKind({[key]:{}},false),key).toBe("composite-repair");
    expect(reviewKind({ recoveryComposition:{}, selfRepair:{decision:{action:"redraw-with-new-placement"}} },false)).toBe("new-paint");
    expect(reviewKind({ boardReview: {} }, false)).toBe("re-review");
    expect(reviewKind({ boardReview: {} }, true)).toBe("technical-fault");
  });
  it("uses the same event id after replay, a different id for another decision, attempt or world", async () => {
    const upsert = vi.fn(async () => ({}));
    const tx = { game: { findFirst: vi.fn(async (): Promise<{id:string}|null> => ({id:input.gameId})) },
      auditLog: { upsert } };
    const c = { db: { $transaction: (fn: (client:typeof tx) => unknown) => fn(tx) } } as unknown as Container;
    for (const row of [input, input, { ...input, attempt: 2 }, { ...input, gameId: "other" },
      { ...input, decision: "acceptable" as const }]) await recordHideDecision(c, () => row);
    const ids = (upsert.mock.calls as unknown as [{where:{id:string}}][]).map(([arg]) => arg.where.id);
    expect(ids[0]).toBe(ids[1]);
    expect(new Set(ids).size).toBe(4);
    tx.game.findFirst.mockResolvedValueOnce(null);
    await recordHideDecision(c, () => input);
    expect(upsert).toHaveBeenCalledTimes(5);
  });
});

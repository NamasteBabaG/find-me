import { describe, expect, it } from "vitest";
import { localPatchRestDecision, type LocalPatchRest } from "@/domain/scene/local-patch-progress";
import { SELF_REPAIR_VERSION } from "@/domain/scene/local-patch-self-repair";
import { LOCAL_PATCH_STALL_MIN_MS, localPatchMilestones, localPatchStallAfterClaim, NO_LOCAL_PATCH_STALL } from "../local-patch-stall";

describe("bounded local-patch scheduling when work does not advance", () => {
  it("backs off and exhausts an unchanged mixture of three spent hides and a pending hide", () => {
    const rests: LocalPatchRest[] = [1, 2, 3].map(i => ({ hideId: `spent-${i}`, rest: "spent" }));
    rests.push({ hideId: "pending", rest: null });
    expect(localPatchRestDecision(rests)).toBeNull();
    const start = 1_000_000;
    let turn = localPatchStallAfterClaim(NO_LOCAL_PATCH_STALL, start, false);
    for (const i of [1, 2, 3, 4]) turn = localPatchStallAfterClaim(turn, start + i * 60_000, false);
    expect(turn).toMatchObject({ noProgressClaims: 5, exhausted: false, nextEligibleAt: new Date(start + 7 * 60_000) });
    expect(localPatchStallAfterClaim(turn, start + LOCAL_PATCH_STALL_MIN_MS, false))
      .toMatchObject({ noProgressClaims: 6, exhausted: true, nextEligibleAt: null });
    expect(localPatchStallAfterClaim(NO_LOCAL_PATCH_STALL, start + LOCAL_PATCH_STALL_MIN_MS, false).exhausted).toBe(false);
  });

  it("leaves early normal yields runnable but backs off after an exception", () => {
    const start = 1_000_000;
    const first = localPatchStallAfterClaim(NO_LOCAL_PATCH_STALL, start, false);
    expect(first).toMatchObject({ noProgressClaims: 1, nextEligibleAt: null });
    expect(localPatchStallAfterClaim(first, start, false)).toMatchObject({ noProgressClaims: 2, nextEligibleAt: null });
    expect(localPatchStallAfterClaim(NO_LOCAL_PATCH_STALL, start, false, true))
      .toMatchObject({ noProgressClaims: 1, nextEligibleAt: new Date(start + 60_000) });
  });

  it("resets on committed progress or an explicit bounded provider wait", () => {
    const start = 1_000_000;
    const previous = { noProgressSince: new Date(start), noProgressClaims: 5 };
    expect(localPatchStallAfterClaim(previous, start + LOCAL_PATCH_STALL_MIN_MS, true))
      .toEqual({ ...NO_LOCAL_PATCH_STALL, exhausted: false, nextEligibleAt: null });
  });

  it("ignores pending or failed churn and records current pixels plus their completed review", () => {
    const failed = { id: "failed", status: "FAILED", assetId: "unusable", judgeJson: "{}" };
    const pending = { id: "pending", status: "PENDING", assetId: null, judgeJson: "{}" };
    expect(localPatchMilestones([pending, failed])).toEqual(new Map());
    const imaged = { ...pending, status: "GENERATED", assetId: "image" };
    const decision = { reviewState: "board-review-complete", judgedSha256: "image-proof", boardReview: { requestKey: "review-1" } };
    const rejected = { ...imaged, status: "FAILED", judgeJson: JSON.stringify(decision) };
    expect(localPatchMilestones([imaged])).not.toEqual(localPatchMilestones([rejected]));
    expect(localPatchMilestones([rejected])).toEqual(localPatchMilestones([{ ...rejected, judgeJson: JSON.stringify({ ...decision, unrelated: "heartbeat" }) }]));
    const revised = { ...rejected, judgeJson: JSON.stringify({ ...decision, boardReview: { requestKey: "review-2" } }) };
    expect(localPatchMilestones([rejected])).not.toEqual(localPatchMilestones([revised]));
  });

  it("records a settled partial review only for the current appearance binding", () => {
    const row = { id: "hide", status: "GENERATED", assetId: "image", judgeJson: null };
    const binding = { hide: "hide", judgedSha256: "image-proof", geometrySha256: "current-geometry" };
    const partial = { hideId: binding.hide, imageSha256: binding.judgedSha256,
      geometrySha256: binding.geometrySha256, quality: { requestKey: "settled-quality" } };
    const checked = { ...row, judgeJson: JSON.stringify({ ...binding, dualQualityCheckpoint: partial }) };
    const stale = { ...row, judgeJson: JSON.stringify({ ...binding,
      dualQualityCheckpoint: { ...partial, geometrySha256: "prior-geometry" } }) };
    expect(localPatchMilestones([checked])).not.toEqual(localPatchMilestones([row]));
    expect(localPatchMilestones([stale])).toEqual(localPatchMilestones([row]));
  });

  it("counts a committed repair phase without counting activity on the same phase", () => {
    const row = { id: "hide", status: "FAILED", assetId: "image", judgeJson: null };
    const pinned = { version: SELF_REPAIR_VERSION, contextSha256: "a".repeat(64), cycle: 1, phase: "diagnosing" };
    const at = (state: unknown) => localPatchMilestones([{ ...row, judgeJson: JSON.stringify({ selfRepair: state }) }]);
    expect(at(pinned)).not.toEqual(at(null));
    expect(at({ ...pinned, phase: "applying" })).not.toEqual(at(pinned));
    expect(at({ ...pinned, feedback: "another read of this phase" })).toEqual(at(pinned));
    expect(at({ ...pinned, contextSha256: "missing" })).toEqual(at(null));
  });
});

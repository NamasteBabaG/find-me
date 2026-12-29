import { describe, expect, it } from "vitest";
import { isPaintingKey, laterPaintingKey, OWNER_IMAGE_INTERRUPTION_LIMIT, OWNER_IMAGE_INTERRUPTION_POLICY } from "../generation/owner-image-interruption";
import { auditWorldBudget, type WorldBudgetSnapshot } from "../generation/world-budget";
import { localPatchHideForVersion } from "../scene/local-patch-family-hide";

const HIDES = ["castlegate", "cloudcity", "nightcarnival"].flatMap(board => [1, 2].map(n => `${board}-detectives-hide-${n}`));
const keyOf = (hideId: string, attempt: number) => `${hideId}:${localPatchHideForVersion(hideId, 13)!.hide.pose}:render:${attempt}`;
function snapshot(keys: string[], policyId: string = OWNER_IMAGE_INTERRUPTION_POLICY) {
  const worldId = "owner-interruption-synthetic:board-wizard", reason = "synthetic painting returned no image";
  return { worldId,
    requests: [...new Set(keys)].map(requestKey => ({ requestKey, scope: "image", operationFingerprint: "a".repeat(64), reserveMicroUsd: 150_000,
      origin: "reserved", state: "unknown", unknownReasons: [reason], conflicts: [] })),
    unknownContinuationApprovals: keys.map((requestKey, i) => ({ version: "world-automatic-image-recovery/v1", worldId, approvalId: `auto-image-${i}`,
      requestKey, scope: "image", operationFingerprint: "a".repeat(64), reserveMicroUsd: 150_000, unknownReasons: [reason], policyId,
      authorizationSha256: String(i).repeat(64), authorizedAt: "2026-12-29T00:00:00.000Z" })),
  } as unknown as WorldBudgetSnapshot;
}

describe("owner-image-interruption/v1", () => {
  it("keeps every lost later painting reserved and counted in full, without holding the world", () => {
    const audit = auditWorldBudget(snapshot([keyOf(HIDES[0]!, 2), keyOf(HIDES[0]!, 4), keyOf(HIDES[1]!, 3)]), 6_000_000);
    expect(audit).toMatchObject({ held: false, reservedMicroUsd: 450_000, committedMicroUsd: 450_000, settledMicroUsd: 0 });
    expect(audit.unknownRequestKeys).toHaveLength(3);
  });

  it("never covers a first painting, and the older policy never covers a later one than the second", () => {
    expect(() => auditWorldBudget(snapshot([keyOf(HIDES[0]!, 1)]), 6_000_000)).toThrow("bounded collection image interruption");
    expect(() => auditWorldBudget(snapshot([keyOf(HIDES[0]!, 3)], "local-patch-image-interruption/v1"), 6_000_000)).toThrow("bounded collection image interruption");
  });

  it("closes one painting once, within the world bound", () => {
    const key = keyOf(HIDES[0]!, 2);
    expect(() => auditWorldBudget(snapshot([key, key]), 6_000_000)).toThrow("closed at most once");
    const many = HIDES.slice(0, OWNER_IMAGE_INTERRUPTION_LIMIT + 1).map(id => keyOf(id, 2));
    expect(many).toHaveLength(OWNER_IMAGE_INTERRUPTION_LIMIT + 1);
    expect(() => auditWorldBudget(snapshot(many), 6_000_000)).toThrow("closed at most once");
  });

  it("reads only catalog hides and the paintings after the first", () => {
    expect(laterPaintingKey(keyOf(HIDES[0]!, 5))).toMatchObject({ hideId: HIDES[0], attempt: 5, sceneVersion: 13 });
    for (const key of [keyOf(HIDES[0]!, 1), keyOf(HIDES[0]!, 6), "nowhere-detectives-hide-1:standing:render:2", "castlegate-detectives-hide-1:render:2", ""])
      expect(laterPaintingKey(key)).toBeNull();
    expect([isPaintingKey(keyOf(HIDES[0]!, 1)), isPaintingKey(keyOf(HIDES[0]!, 5)), isPaintingKey("self-repair:board:x")]).toEqual([true, true, false]);
  });
});

import { describe, expect, it } from "vitest";
import { createMissionState, currentTargetId, missionReducer, visibleTargetId, type MissionCopy } from "../mission";
import type { ScenePlayPlan } from "../replay";

const copy: MissionCopy = { successByTarget: {}, itemByTarget: {}, wrongTarget: "", wrongTargetNoItem: "", bonus: "", fallbackSuccess: "found" };
const plan = { playIndex: 0, order: ["hide-1", "hide-2", "hide-3"], variants: {}, successIndex: {} } as unknown as ScenePlayPlan;
const record = { hintsUsed: 0, misses: 0, elapsedMs: 0 };

describe("finds the account brings while a painting is still opening", () => {
  it("starts on the next hidden child, never on one already found", () => {
    let state = createMissionState("board", plan, { playMode: "find-any", findsRequiredToAdvance: 3 });
    state = missionReducer(state, { type: "ADOPT_FOUND", found: { "hide-1": record }, now: 1 }, copy);
    expect(state.phase).toBe("intro");
    state = missionReducer(state, { type: "START", now: 2 }, copy);
    expect(state.phase).toBe("searching");
    expect(currentTargetId(state)).toBe("hide-2");
    expect(visibleTargetId(state)).toBe("hide-2");
    state = missionReducer(state, { type: "TAP_TARGET", targetId: "hide-2", now: 3 }, copy);
    expect(Object.keys(state.found)).toEqual(["hide-1", "hide-2"]);
  });
});
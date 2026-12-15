import { describe, expect, it } from "vitest";
import { parseOneHideCap, selectFailedHides, oneHideRoom, ownerRepairableHide } from "../one-hide-owner-recovery";

describe("owner recovery for a complete world", () => {
  const reviewed = { status: "GENERATED", assetId: "synthetic-approved", judgeJson: '{"reviewState":"board-review-complete","qualityDisposition":{"state":"acceptable"}}' };
  const failed = { status: "FAILED", assetId: "synthetic-refused", judgeJson: '{"reviewState":"board-review-complete","qualityDisposition":{"state":"retry"}}' };
  const full = [...Array.from({ length: 26 }, () => reviewed), failed];

  it("admits one or two failures only when every other appearance has an approved review", () => {
    const unreadable = { ...failed, assetId: "synthetic-unreadable", judgeJson: '{"reviewState":"board-review-complete","qualityDisposition":{"state":"unresolved"}}' };
    expect(selectFailedHides(full)).toEqual([failed]);
    expect(selectFailedHides([...full.slice(1), unreadable])).toEqual([failed, unreadable]);
    expect(selectFailedHides(full.slice(1))).toBeNull();
    expect(selectFailedHides([...full.slice(2), failed, unreadable])).toBeNull();
    expect(selectFailedHides([...full.slice(0, -1), reviewed])).toBeNull();
    expect(selectFailedHides([{ ...reviewed, judgeJson: "{}" }, ...full.slice(1)])).toBeNull();
    expect(selectFailedHides([{ ...reviewed, assetId: null }, ...full.slice(1)])).toBeNull();
  });

  it("permits an early repair when its evidence or self-repair cycles ran out, excluding a fourth-attempt failure", () => {
    const early = { ...failed, attempts: 1 };
    expect(ownerRepairableHide(early, true)).toBe(true);
    expect(ownerRepairableHide(early, false)).toBe(false);
    const spent = { ...early, judgeJson: '{"selfRepair":{"phase":"rejected","subjectV2Cycles":3}}' };
    expect(ownerRepairableHide(spent, false)).toBe(true);
    expect(ownerRepairableHide({ ...spent, judgeJson: '{"selfRepair":{"phase":"applying","subjectV2Cycles":3}}' }, false)).toBe(false);
    expect(ownerRepairableHide({ ...spent, attempts: 4 }, true)).toBe(false);
  });

  it("accepts an explicit positive USD amount in cents without rounding", () => {
    expect(parseOneHideCap("1.00")).toBe(1_000_000);
    expect(parseOneHideCap("0.40")).toBe(400_000);
    for (const input of ["", "0", "1.001", "1e2", "NaN", "Infinity", "-1", "0x10", "1,00", "1."]) {
      expect(parseOneHideCap(input)).toBeNull();
    }
  });

  it("fits reserves inside both the operator's ceiling and the world's existing ceiling", () => {
    const audit = { held: false, committedMicroUsd: 3_380_206, capMicroUsd: 4_000_000 };
    expect(oneHideRoom(audit, 3_380_206, 1_000_000, 400_000)).toBe(true);
    expect(oneHideRoom(audit, 3_380_206, 300_000, 400_000)).toBe(false);
    expect(oneHideRoom(audit, 3_380_206, 1_000_000, 620_000)).toBe(false);
    expect(oneHideRoom({ ...audit, held: true }, 3_380_206, 1_000_000, 150_000)).toBe(false);
    expect(oneHideRoom({ ...audit, committedMicroUsd: 3_440_206 }, 3_380_206, 400_000, 340_000)).toBe(true);
    expect(oneHideRoom({ ...audit, committedMicroUsd: 3_440_206 }, 3_380_206, 400_000, 340_001)).toBe(false);
    expect(oneHideRoom({ ...audit, committedMicroUsd: 3_380_205 }, 3_380_206, 400_000, 150_000)).toBe(false);
  });
});

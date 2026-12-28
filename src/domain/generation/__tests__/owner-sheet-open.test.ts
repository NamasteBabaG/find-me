import { describe, expect, it } from "vitest";
import { IDENTITY_FEATURES, SHEET_CHECKS, decideIdentitySheetFromRaw, SOFT_IDENTITY_POLICY_V2 } from "../identity-sheet-decision";
import { assessOwnerSheet, ownerSheetFixes } from "../owner-sheet-open";
import { TIME_RENDER_STORYBOOK_V2 } from "../time-render";

type Change = { features?: Record<string, string>; checks?: Record<string, string>; visibility?: string };
const answer = (change: Change = {}) => JSON.stringify({
  sourcePhoto: { visibility: change.visibility ?? "clear", note: "synthetic" },
  features: Object.fromEntries(IDENTITY_FEATURES.map(f => [f, { source: "photo " + f, sheet: "sheet " + f, match: change.features?.[f] ?? "same" }])),
  checks: Object.fromEntries(SHEET_CHECKS.map(k => [k, { severity: change.checks?.[k] ?? "none", note: "synthetic " + k }])),
  fixes: [], reason: "Synthetic.",
});
const assess = (change: Change, attempt = 4) => assessOwnerSheet(decideIdentitySheetFromRaw(answer(change), attempt, SOFT_IDENTITY_POLICY_V2));

describe("a base character the engine will not approve by itself", () => {
  it.each<[string, Change, string]>([
    ["other hair colour", { features: { hairColour: "different" } }, "likeness"],
    ["missing glasses", { features: { glasses: "different" } }, "likeness"],
    ["an unsure face shape", { features: { faceShape: "unsure" } }, "likeness"],
    ["an age that reads wrong", { checks: { age: "major" } }, "age"],
    ["an unsure age", { checks: { age: "unsure" } }, "age"],
    ["another haircut and missing glasses", { features: { hairColour: "different", hairLength: "different", hairstyle: "different", glasses: "different" } }, "likeness"],
    ["one different eye colour among doubts", { features: { eyeColour: "different", skinTone: "unsure", hairColour: "unsure" } }, "likeness"],
  ])("offers %s to the owner", (_name, change, concern) => {
    expect(assess(change)).toEqual({ approvable: true, concern });
  });

  it.each<[string, Change]>([
    ["another face", { features: { faceShape: "different" } }],
    ["another child with the same face shape", { features: { skinTone: "different", hairColour: "different", eyeColour: "different", ageBand: "different" } }],
    ["other skin and other hair", { features: { skinTone: "different", hairColour: "different" } }],
    ["other eyes and another age", { features: { eyeColour: "different", ageBand: "different" } }],
    ["a photographic or 3D face", { checks: { paintedStyle: "major" } }],
    ["four views of different children", { checks: { viewConsistency: "major" } }],
    ["a broken sheet", { checks: { sheetLayout: "major" } }],
    ["a photo nobody can compare with", { visibility: "unusable" }],
  ])("never offers %s", (_name, change) => {
    expect(assess({ ...change, features: { glasses: "different", ...change.features } }).approvable).toBe(false);
  });

  it("never offers a sheet without a readable answer", () => {
    expect(assessOwnerSheet(decideIdentitySheetFromRaw(null, 2, SOFT_IDENTITY_POLICY_V2)).approvable).toBe(false);
  });

  it("turns the last answer into instructions for one more sheet", () => {
    expect(ownerSheetFixes(answer({ features: { glasses: "different" } }), SOFT_IDENTITY_POLICY_V2)[0]).toContain("glasses");
    expect(ownerSheetFixes(null, SOFT_IDENTITY_POLICY_V2)).toEqual([]);
  });

  it("reads a storybook answer by the rules of its own world", () => {
    const raw = JSON.stringify({ ...JSON.parse(answer({ features: { glasses: "different" } })), faceRendering: "illustrated", styleDistance: 1 });
    expect(ownerSheetFixes(raw, SOFT_IDENTITY_POLICY_V2, TIME_RENDER_STORYBOOK_V2)[0]).toContain("glasses");
  });
});

import { TIME_RENDER_STORYBOOK_V2 as story } from "../time-render";
import { chooseStorybookSheet, storybookGap, STORYBOOK_RESPONSE_FORMAT, STORYBOOK_REPAIR_RESPONSE_FORMAT, storybookRepairFeedback, storybookRepairDirection } from "../identity-sheet-decision";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FEATURE_SALIENCE, IDENTITY_FEATURES, REQUIRED_IDENTITY_FEATURES, SHEET_CHECKS, SOFT_IDENTITY_MAX_REPAINTS, SOFT_IDENTITY_MAX_SHEETS,
  SOFT_IDENTITY_POLICY, SOFT_IDENTITY_POLICY_V2, SOFT_IDENTITY_RESPONSE_FORMAT, decideIdentitySheet, decideIdentitySheetFromRaw, decisionChecks,
  softIdentityAnswerSchema, softIdentityPrompt, type SoftIdentityAnswer,
} from "../identity-sheet-decision";

type Patch = { visibility?: "clear" | "partial" | "unusable"; features?: Partial<Record<string, string>>; checks?: Partial<Record<string, string>>; fixes?: string[] };
function answer(patch: Patch = {}): SoftIdentityAnswer {
  return softIdentityAnswerSchema.parse({
    sourcePhoto: { visibility: patch.visibility ?? "clear", note: "Synthetic: whole face visible." },
    features: Object.fromEntries(IDENTITY_FEATURES.map(f => [f, { source: "synthetic source " + f, sheet: "synthetic sheet " + f,
      match: patch.features?.[f] ?? "same" }])),
    checks: Object.fromEntries(SHEET_CHECKS.map(k => [k, { severity: patch.checks?.[k] ?? "none", note: "synthetic " + k }])),
    fixes: patch.fixes ?? [],
    reason: "Synthetic correspondence summary; no visual quality claim.",
  });
}
const majorFeatures = IDENTITY_FEATURES.filter(f => FEATURE_SALIENCE[f] === "major");
const minorFeatures = IDENTITY_FEATURES.filter(f => FEATURE_SALIENCE[f] === "minor");

describe("soft v2 visible hair and age", () => {
  it("accepts uncertainty about the exact length with matching visible hair and facial evidence", () => {
    const cropped = answer({ features: { hairLength: "unsure", hairColour: "close", hairstyle: "close", skinTone: "close", ageBand: "close" },
      checks: { paintedStyle: "minor" } });
    expect(decideIdentitySheet(cropped, 1, SOFT_IDENTITY_POLICY_V2)).toMatchObject({ kind: "approve", policy: SOFT_IDENTITY_POLICY_V2,
      severity: { identity: "minor", age: "none" }, findings: expect.arrayContaining(["identity:hairLength:uncertainty-tolerated"]) });
    expect(decideIdentitySheet(cropped, 1)).toMatchObject({ kind: "repaint", policy: SOFT_IDENTITY_POLICY });
  });
  it.each(["hairLength", "hairstyle", "faceShape"])("still rejects clear differences in %s", feature => {
    const mismatch = answer({ features: { hairColour: "close", skinTone: "close", faceShape: "close", [feature]: "different" } });
    expect(decideIdentitySheet(mismatch, 1, SOFT_IDENTITY_POLICY_V2)).toMatchObject({ kind: "repaint", severity: { identity: "major" } });
  });
  it("keeps the photo visibility, other required features and developmental age gates", () => {
    const judge = (patch: Patch) => decideIdentitySheet(answer(patch), 1, SOFT_IDENTITY_POLICY_V2);
    expect(judge({ features: { hairLength: "unsure", faceShape: "unsure" } })).toMatchObject({ kind: "repaint", severity: { identity: "unresolved" } });
    expect(judge({ features: { hairLength: "unsure", hairstyle: "unsure" } })).toMatchObject({ kind: "repaint", severity: { identity: "unresolved" } });
    expect(judge({ visibility: "partial", features: { hairLength: "unsure" } }).kind).toBe("needs-new-photo");
    expect(judge({ features: { hairLength: "unsure" }, checks: { age: "major" } })).toMatchObject({ kind: "repaint", severity: { age: "major" } });
    expect(decideIdentitySheet(null, 1, SOFT_IDENTITY_POLICY_V2).kind).toBe("hold");
  });
  it("asks for broad hair length and the stated age while preserving the v1 question", () => {
    const revised = softIdentityPrompt(8, "face-crop", SOFT_IDENTITY_POLICY_V2);
    expect(revised).toContain("overall hair silhouette and broad length category");
    expect(revised).toContain("Parent-stated target age: 8");
    expect(softIdentityPrompt(8, "face-crop")).toContain("IDENTITY_SHEET_SOFT_V1");
  });
});

describe("identity sheet decision (pure, no provider)", () => {
  it("approves a sheet with no problems and maps every check to pass", () => {
    const d = decideIdentitySheet(answer(), 1);
    expect(d).toMatchObject({ policy: SOFT_IDENTITY_POLICY, attempt: 1, kind: "approve", cause: "approvable", fixes: [] });
    expect(Object.values(decisionChecks(d)!)).toEqual(Array(7).fill("pass"));
  });

  it("approves with minor problems and non-critical doubt; records them as findings", () => {
    const d = decideIdentitySheet(answer({
      features: { hairColour: "close", faceShape: "close", hairstyle: "different", marks: "different", eyeColour: "unsure" },
      checks: { facialVolume: "major", paintedStyle: "minor", sheetLayout: "unsure", viewConsistency: "unsure" },
    }), 1);
    expect(d.kind).toBe("approve");
    expect(d.severity).toMatchObject({ identity: "minor", facialVolume: "minor", paintedStyle: "minor", sheetLayout: "none", viewConsistency: "none" });
    expect(d.findings).toEqual(expect.arrayContaining(["identity:hairColour:close", "identity:hairstyle:different", "facialVolume:major-capped-minor", "sheetLayout:unsure"]));
  });

  it("treats softening/beautifying (close on every feature) as minor, never as a mismatch", () => {
    const close = Object.fromEntries(IDENTITY_FEATURES.map(f => [f, "close"]));
    expect(decideIdentitySheet(answer({ features: close }), 1)).toMatchObject({ kind: "approve", severity: { identity: "minor" } });
  });

  it.each(majorFeatures)("a clear %s mismatch is major and never approves at any attempt", feature => {
    for (let attempt = 1; attempt <= SOFT_IDENTITY_MAX_SHEETS; attempt++) {
      const d = decideIdentitySheet(answer({ features: { [feature]: "different" } }), attempt);
      expect(d.kind).not.toBe("approve");
      expect(d.severity!.identity).toBe("major");
      expect(decisionChecks(d)!.identity).toBe("fail");
      expect(d.kind).toBe(attempt <= SOFT_IDENTITY_MAX_REPAINTS ? "repaint" : "hold");
    }
  });

  // Representative negatives, as the judge would read them under this prompt.
  it.each([
    ["a different child (face outline, hair and age read differently)", { faceShape: "different", hairColour: "different", hairLength: "different", ageBand: "different" }],
    ["a different child with only the face outline clearly different", { faceShape: "different", hairstyle: "close", eyeColour: "close" }],
    ["a different hair colour (black drawn blond)", { hairColour: "different" }],
    ["glasses added or removed", { glasses: "different" }],
    ["a clearly different age band", { ageBand: "different" }],
    ["a different skin tone", { skinTone: "different" }],
    ["long hair drawn short", { hairLength: "different" }],
  ] as const)("negative: %s never approves, even on the last allowed sheet", (_name, features) => {
    for (let attempt = 1; attempt <= SOFT_IDENTITY_MAX_SHEETS; attempt++) {
      const d = decideIdentitySheet(answer({ features: { ...features } }), attempt);
      expect(d.kind).not.toBe("approve");
      expect(decisionChecks(d)!.identity).toBe("fail");
    }
  });

  it("negative: a clearly different body age blocks independently of the face", () => {
    const d = decideIdentitySheet(answer({ checks: { age: "major" } }), 1);
    expect(d.kind).toBe("repaint");
    expect(decisionChecks(d)!.age).toBe("fail");
  });

  it.each(minorFeatures)("a %s difference alone is minor", feature => {
    expect(decideIdentitySheet(answer({ features: { [feature]: "different" } }), 1).kind).toBe("approve");
  });

  it.each(["age", "paintedStyle", "sheetLayout", "viewConsistency"] as const)("a major %s blocks and asks for a repaint", check => {
    const d = decideIdentitySheet(answer({ checks: { [check]: "major" } }), 2);
    expect(d).toMatchObject({ kind: "repaint", cause: "blocking-findings" });
    expect(d.severity![check]).toBe("major");
    expect(d.fixes.length).toBeGreaterThan(0);
  });

  it("age doubt is critical: unresolved, not approved", () => {
    const d = decideIdentitySheet(answer({ checks: { age: "unsure" } }), 1);
    expect(d).toMatchObject({ kind: "repaint", severity: { age: "unresolved" } });
    expect(decisionChecks(d)!.age).toBe("uncertain");
  });

  it("a doubtful required feature on a clear photo blocks; doubt on every required feature is a declined judgement, not a repaint", () => {
    expect(decideIdentitySheet(answer({ features: { hairLength: "unsure" } }), 1)).toMatchObject({ kind: "repaint", severity: { identity: "unresolved" } });
    const all = Object.fromEntries(REQUIRED_IDENTITY_FEATURES.map(f => [f, "unsure"]));
    expect(decideIdentitySheet(answer({ features: all }), 1)).toMatchObject({ kind: "hold", cause: "judge-declined" });
  });

  it("an unusable source photo asks for a new photo, never another paint", () => {
    for (const attempt of [1, 2, 4]) expect(decideIdentitySheet(answer({ visibility: "unusable" }), attempt)).toMatchObject({ kind: "needs-new-photo", cause: "source-photo-unclear" });
    expect(decideIdentitySheet(answer({ visibility: "partial", features: { faceShape: "unsure" } }), 1)).toMatchObject({ kind: "needs-new-photo" });
    expect(decideIdentitySheet(answer({ visibility: "partial" }), 1)).toMatchObject({ kind: "approve", severity: { sourceFaceVisible: "minor" } });
  });

  it("stops after three repaints: the fourth sheet with a blocking problem holds and is never approved", () => {
    const bad = answer({ features: { hairColour: "different" } });
    expect([1, 2, 3, 4].map(n => decideIdentitySheet(bad, n).kind)).toEqual(["repaint", "repaint", "repaint", "hold"]);
    expect(decideIdentitySheet(bad, 4)).toMatchObject({ cause: "attempt-limit", fixes: [] });
    expect(decideIdentitySheet(answer(), 4).kind).toBe("approve");
    // Sheets five and six exist only when the owner bought them; the gate checks that grant before any review is sent.
    for (const attempt of [5, 6]) {
      expect(decideIdentitySheet(answer(), attempt).kind).toBe("approve");
      expect(decideIdentitySheet(bad, attempt)).toMatchObject({ kind: "hold", cause: "attempt-limit" });
    }
    for (const attempt of [0, 7, 1.5, -1, Number.NaN]) expect(decideIdentitySheet(answer(), attempt)).toMatchObject({ kind: "hold", cause: "attempt-out-of-range" });
  });

  it.each([null, undefined, "", "   ", "not json", "null", "[]", '{"refusal":"I cannot help with identifying people."}',
    JSON.stringify({ checks: { identity: "pass" }, reason: "old seven-check format" }),
    JSON.stringify({ ...answer(), features: { ...answer().features, hairColour: { source: "a", sheet: "b", match: "maybe" } } })])(
    "a refusal, empty or malformed answer never approves: %s", raw => {
      const d = decideIdentitySheetFromRaw(raw as string | null, 1);
      expect(d).toMatchObject({ kind: "hold", cause: "no-usable-answer" });
      expect(decisionChecks(d)).toBeNull();
    });

  it("refuses an answer with duplicated keys instead of guessing which one counts", () => {
    const raw = JSON.stringify(answer()).replace('"reason":', '"reason":"first","reason":');
    expect(decideIdentitySheetFromRaw(raw, 1).cause).toBe("no-usable-answer");
  });

  it("is derived again, byte for byte, from the saved raw judge text", () => {
    const a = answer({ features: { hairColour: "different", eyeColour: "close" }, checks: { paintedStyle: "minor" }, fixes: ["Paint the hair dark brown as in the photo."] });
    const raw = JSON.stringify(a);
    for (const attempt of [1, 2, 3, 4]) {
      expect(JSON.stringify(decideIdentitySheetFromRaw(raw, attempt))).toBe(JSON.stringify(decideIdentitySheet(a, attempt)));
      expect(JSON.stringify(decideIdentitySheetFromRaw(raw, attempt))).toBe(JSON.stringify(decideIdentitySheetFromRaw(raw, attempt)));
    }
  });

  it("asks for concrete, bounded fixes: blocking problems first, then the judge's own", () => {
    const d = decideIdentitySheet(answer({ features: { hairColour: "different", hairstyle: "close" }, checks: { age: "major" },
      fixes: Array.from({ length: 12 }, (_, i) => `Judge fix ${i} ` + "x".repeat(400)) }), 1);
    expect(d.kind).toBe("repaint");
    expect(d.fixes[0]).toContain("hair colour");
    expect(d.fixes.some(f => f.startsWith("age"))).toBe(true);
    expect(d.fixes.length).toBeLessThanOrEqual(8);
    expect(d.fixes.every(f => f.length <= 240)).toBe(true);
  });

  it("keeps explanatory text unbounded locally, so no local limit can reject what the provider schema allows", () => {
    const long = { ...answer(), reason: "x".repeat(25_000) };
    long.features.hairColour.source = "y".repeat(5000);
    expect(softIdentityAnswerSchema.safeParse(long).success).toBe(true);
  });

  it("sends a strict provider schema with exactly the local keys and enums", () => {
    const f = SOFT_IDENTITY_RESPONSE_FORMAT.json_schema;
    expect(f.strict).toBe(true);
    const root = f.schema;
    expect(root.required).toEqual(["sourcePhoto", "features", "checks", "fixes", "reason"]);
    expect(root.properties.features.required).toEqual([...IDENTITY_FEATURES]);
    expect(root.properties.checks.required).toEqual([...SHEET_CHECKS]);
    expect(root.properties.features.properties.hairColour.properties.match.enum).toEqual(["same", "close", "different", "unsure"]);
    expect(root.properties.checks.properties.age.properties.severity.enum).toEqual(["none", "minor", "major", "unsure"]);
    expect(root.properties.sourcePhoto.properties.visibility.enum).toEqual(["clear", "partial", "unusable"]);
    const walk = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      const o = node as Record<string, unknown>;
      if (o.type === "object") expect(o.additionalProperties).toBe(false);
      for (const key of ["minLength", "maxLength", "maxItems", "minItems", "pattern"]) expect(o).not.toHaveProperty(key);
      Object.values(o).forEach(walk);
    };
    walk(root);
  });

  it("asks for observable correspondences, never whether the photo and drawing are the same person, and never calls a real photo fictional", () => {
    const p = softIdentityPrompt(8);
    for (const f of IDENTITY_FEATURES) expect(p).toContain(f);
    expect(p).toContain("Do not decide or state whether the photograph and the drawing show the same person");
    expect(p).not.toMatch(/fictional|synthetic|character design|design reference/i);
    expect(p).not.toContain("All seven checks require explicit pass");
    expect(p).toContain("Parent-stated target age: 8");
  });

  it("stays pure TypeScript: no React, Prisma or Next", () => {
    const source = readFileSync(path.join(__dirname, "..", "identity-sheet-decision.ts"), "utf8");
    expect(source).not.toMatch(/from ["'](react|next|@prisma\/client)|from ["'][^"']*(services|infra|app)\//);
  });
});

describe("Detective storybook evidence", () => {
  const raw = (paintedStyle: string, styleDistance: number, faceRendering = "illustrated", features = {}) =>
    JSON.stringify({ ...answer({ checks: { paintedStyle }, features }), faceRendering, styleDistance });
  const decide = (text: string, n = 1) => decideIdentitySheetFromRaw(text, n, SOFT_IDENTITY_POLICY_V2, story);
  it("limits the direction to a closed enum and does not infer a direction from distance or free text", () => {
    const schema = STORYBOOK_REPAIR_RESPONSE_FORMAT.json_schema.schema;
    expect(schema.required).toContain("styleCorrection");
    expect(schema.properties.styleCorrection.enum).toEqual(["none", "style-too-detailed", "style-too-flat"]);
    expect(STORYBOOK_RESPONSE_FORMAT.json_schema.schema.properties).not.toHaveProperty("styleCorrection");
    const prior = raw("major", 4);
    const report = JSON.parse(storybookRepairFeedback(prior, 2, true));
    expect(report).toMatchObject({ style: "match-plate", features: [] });
    expect(storybookRepairDirection(report)).toContain("Match the plate's level of detail");
    expect(storybookRepairDirection({ ...report, style: "style-too-flat PRIVATE" })).toBeNull();
    expect(storybookRepairDirection({ ...report, features: ["skinTone", "PRIVATE"] })).toBeNull();
  });
  it.each([
    ["age", "Correct the apparent age"], ["sheetLayout", "one complete, uncropped view"],
    ["viewConsistency", "Make all four views agree"],
  ])("names the blocking %s check even with a minor finish issue", (key, direction) => {
    const prior = JSON.stringify({ ...answer({ checks: { paintedStyle: "minor", [key]: "major" } }),
      faceRendering: "illustrated", styleDistance: 1 });
    const report = JSON.parse(storybookRepairFeedback(prior, 2, false));
    expect(report.checks).toEqual([key]);
    expect(storybookRepairDirection(report)).toContain(direction);
    expect(storybookRepairDirection(report)).not.toMatch(/Preserve the child's likeness and age|synthetic/i);
    expect(storybookRepairDirection({ ...report, checks: ["PRIVATE"] })).toBeNull();
    expect(JSON.parse(storybookRepairFeedback(prior, 2, true))).not.toHaveProperty("checks");
  });
  it("includes only blocking checks and retains the exact legacy direction", () => {
    const prior = JSON.stringify({ ...answer({checks:{age:"unsure",sheetLayout:"unsure",viewConsistency:"minor"}}),
      faceRendering:"illustrated",styleDistance:0 });
    expect(JSON.parse(storybookRepairFeedback(prior, 2, false)).checks).toEqual(["age"]);
    expect(storybookRepairDirection({order:"storybook-repair/v1",attempt:2,style:"none",features:[]}))
      .toBe("\nCorrect the likeness and age using Image 1. Keep all four complete views of the same child in the 2x2 layout.");
  });
  it("combines only the reported names and style, never the observations, fixes or reason", () => {
    const data = { ...JSON.parse(raw("major", 3, "illustrated", { skinTone: "different", faceShape: "close" })),
      fixes: ["PRIVATE", "style-too-flat"], reason: "PRIVATE", styleCorrection: "style-too-detailed" };
    const wire = storybookRepairFeedback(JSON.stringify(data), 2, false);
    expect(JSON.parse(wire)).toEqual({ order: "storybook-repair/v1", attempt: 2,
      style: "style-too-detailed", features: ["skinTone", "faceShape"] });
    const text = storybookRepairDirection(JSON.parse(wire));
    expect(text).toContain("Simplify the face");
    expect(text).toContain("skin tone, face shape");
    expect(text).not.toMatch(/PRIVATE|synthetic|Restore the rounded/);
    expect(JSON.parse(storybookRepairFeedback(JSON.stringify(data), 2, true)).features).toEqual([]);
    expect(decide(JSON.stringify({ ...data, styleCorrection: "PRIVATE" }))).toEqual(decide(JSON.stringify(data)));
    expect(decide(JSON.stringify({ ...data, styleCorrection: "style-too-flat", faceRendering: "photographic" })).kind).toBe("repaint");
  });
  it("never buys a repaint on the strength of a direction alone", () => {
    for (const styleCorrection of ["style-too-flat", "style-too-detailed", "PRIVATE"]) {
      const minor = JSON.stringify({ ...JSON.parse(raw("minor", 1)), styleCorrection });
      expect(decide(minor).kind).toBe("approve");
      expect(chooseStorybookSheet(storybookGap(minor), null, 1)).toBe("current");
    }
  });
  it("keeps the strict schemas separate and fails closed on missing, duplicate or invalid face evidence", () => {
    expect(STORYBOOK_RESPONSE_FORMAT.json_schema.schema.required).toContain("faceRendering");
    expect(SOFT_IDENTITY_RESPONSE_FORMAT.json_schema.schema.required).not.toContain("faceRendering");
    expect(decide(JSON.stringify(answer())).kind).toBe("hold");
    expect(decideIdentitySheetFromRaw(raw("none", 0), 1, SOFT_IDENTITY_POLICY_V2).kind).toBe("hold");
    expect(decide(raw("minor", 1).replace("{", '{"faceRendering":"photographic",')).kind).toBe("hold");
    expect(decide(raw("major", 5)).kind).toBe("hold");
  });
  it.each(["photographic", "glossy-3d", "unsure"])("does not waive %s as style", face => {
    expect(decide(raw("none", 0, face)).kind).toBe("repaint");
    expect(decide(raw("minor", 1, face), 4).kind).toBe("hold");
    expect(storybookGap(raw("major", 3, face))).toBeNull();
  });
  it("does not grade a different child's features as a finish gap", () => {
    expect(decide(raw("major", 4, "illustrated", { faceShape: "different" })).severity?.identity).toBe("major");
  });
  it("never exhausts a world on style, and takes the better of two eligible illustrations", () => {
    const mild = storybookGap(raw("minor", 1)), strong = storybookGap(raw("major", 3)), worse = storybookGap(raw("major", 4));
    expect(chooseStorybookSheet(mild, null, 1)).toBe("current");
    expect(chooseStorybookSheet(strong, null, 1)).toBe("repaint");
    expect(chooseStorybookSheet(worse, strong, 2)).toBe("previous");
    expect(chooseStorybookSheet(strong, worse, 2)).toBe("current");
    expect(chooseStorybookSheet(mild, strong, 2)).toBe("current");
    expect(chooseStorybookSheet(null, strong, 2)).toBe("previous");
    expect(chooseStorybookSheet(strong, null, 2)).toBe("current");
    expect(chooseStorybookSheet(strong, null, 3)).toBe("current");
    expect(chooseStorybookSheet(strong, null, 4)).toBe("current");
    expect(decide(raw("major", 4), 4).kind).toBe("approve");
  });
});

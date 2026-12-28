import { expect, it } from "vitest";
import { comparePlayerArtCandidates, comparePlayerArtSeams, gradePlayerArtSeam, PLAYER_ART_FINAL_CHOICE, PLAYER_ART_GAME_VIEW,
  readPlayerArtQuality, type PlayerArtContext } from "../../../domain/generation/player-art-faults";
import { localPatchQualityDisposition, parseLocalPatchVerdict, QUALITY_READER_LOCATED_V2 } from "../local-patch-judge";
import { GOOD_V12_VERDICT } from "./local-patch-dual-fixtures";

const hideId = "synthetic-hide";
const minor = { check: "pictureWhole", where: "Tiny join in a secondary brush below the target.",
  severity: "cosmetic", kind: "incidental-prop-detail" };

function decide(check: string, fault: Record<string, string>, boundary = "pass", cosmeticEdge = false,
  context?: PlayerArtContext, acceptNoticeable = false, finalChoice = false) {
  const verdict = { ...GOOD_V12_VERDICT, [check]: "fail", verdict: "fail", faults: [fault],
    boundaryIntegrity: { ...Object.fromEntries(Object.entries(GOOD_V12_VERDICT.boundaryIntegrity).map(([key, value]) =>
      [key, { ...value, severity: "none", kind: "other" }])),
      left: { status: boundary, observation: "Controlled boundary observation on the returned art.",
        severity: cosmeticEdge ? "cosmetic" : boundary === "pass" ? "none" : "glaring",
        kind: cosmeticEdge ? "incidental-prop-detail" : "other" } } };
  const raw = JSON.stringify({ hides: [{ hideId, verdict }] });
  const effective = readPlayerArtQuality(raw, hideId, acceptNoticeable, context, finalChoice);
  const result = effective && parseLocalPatchVerdict(JSON.parse(effective).hides[0].verdict, 12, QUALITY_READER_LOCATED_V2);
  return localPatchQualityDisposition(result || null, 12, { hideId, reader: QUALITY_READER_LOCATED_V2 }).state;
}

it("accepts a small incidental prop defect without abandoning the paid candidate", () => {
  expect(decide("pictureWhole", minor)).toBe("acceptable");
  expect(decide("neighborsIntact", { ...minor, check: "neighborsIntact" }, "fail", true)).toBe("acceptable");
});

it("keeps a visible break, identity failure, and unverified boundary out of publication", () => {
  expect(decide("pictureWhole", { ...minor, severity: "glaring" })).toBe("retry");
  expect(decide("faceLikeness", { ...minor, check: "faceLikeness" })).toBe("retry");
  expect(decide("pictureWhole", minor, "fail")).toBe("retry");
  expect(decide("pictureWhole", minor, "unsure")).toBe("retry");
  expect(decide("pictureWhole", { check: "pictureWhole", where: minor.where })).toBe("unresolved");
});

it("distinguishes a whole child's minor hand-prop detail from a real anatomy break on the new policy", () => {
  const hand = { ...minor, check: "childComplete", where: "Tiny line where the intact hand meets the small brush." };
  expect(decide("childComplete", hand)).toBe("retry");
  expect(decide("childComplete", hand, "pass", false, PLAYER_ART_GAME_VIEW)).toBe("acceptable");
  expect(decide("childComplete", { ...hand, severity: "glaring" }, "pass", false, PLAYER_ART_GAME_VIEW)).toBe("retry");
  expect(decide("childComplete", { ...hand, kind: "other" }, "pass", false, PLAYER_ART_GAME_VIEW)).toBe("retry");
  expect(decide("childComplete", hand, "unsure", false, PLAYER_ART_GAME_VIEW)).toBe("retry");
  expect(decide("faceLikeness", { ...hand, check: "faceLikeness" }, "pass", false, PLAYER_ART_GAME_VIEW)).toBe("retry");
});

it("keeps a visually usable first attempt available after a second look", () => {
  const noticeable = { ...minor, severity: "noticeable" };
  expect(decide("pictureWhole", noticeable, "pass", false, PLAYER_ART_GAME_VIEW)).toBe("retry");
  expect(decide("pictureWhole", noticeable, "pass", false, PLAYER_ART_GAME_VIEW, true)).toBe("acceptable");
  expect(decide("pictureWhole", { ...minor, severity: "glaring" }, "pass", false, PLAYER_ART_GAME_VIEW, true)).toBe("retry");
});

it("admits a noticeable registration defect after exhaustion only when the returned art stays coherent", () => {
  const finish = { ...minor, kind: "micro-texture-or-registration", severity: "glaring" };
  expect(decide("pictureWhole", finish, "pass", false, PLAYER_ART_FINAL_CHOICE, true)).toBe("retry");
  expect(decide("pictureWhole", finish, "pass", false, PLAYER_ART_FINAL_CHOICE, true, true)).toBe("acceptable");
  expect(decide("pictureWhole", { ...finish, kind: "other" }, "pass", false, PLAYER_ART_FINAL_CHOICE, true, true)).toBe("retry");
  expect(decide("faceLikeness", { ...finish, check: "faceLikeness" }, "pass", false, PLAYER_ART_FINAL_CHOICE, true, true)).toBe("retry");
  expect(decide("styleMatch", { ...finish, check: "styleMatch", where: "Photographic skin gradients stand out among painted faces." },
    "pass", false, PLAYER_ART_FINAL_CHOICE, true, true)).toBe("retry");
  expect(decide("childComplete", { ...finish, check: "childComplete" }, "pass", false, PLAYER_ART_FINAL_CHOICE, true, true)).toBe("retry");
  expect(decide("pictureWhole", finish, "unsure", false, PLAYER_ART_FINAL_CHOICE, true, true)).toBe("retry");
  expect(decide("pictureWhole", finish, "pass", false, PLAYER_ART_GAME_VIEW, true, true)).toBe("retry");
});

const metrics = { borderMeanDiff: 13.11, borderMaxDiff: 162.33, shift: { dx: 1, dy: 0 },
    changedFraction: .5698, strayChangedFraction: 0, verdict: "misaligned" } as const;

it("grades large shifts and background rewrites and favors the quieter join on a visual tie", () => {
  const close = gradePlayerArtSeam(metrics)!;
  const large = gradePlayerArtSeam({ ...metrics, shift: { dx: 3, dy: 0 } })!;
  const rewritten = gradePlayerArtSeam({ ...metrics, borderMeanDiff: 25.41, verdict: "background-rewritten" })!;
  expect(close.grade).toBe("cosmetic");
  expect(large.grade).toBe("glaring");
  expect(rewritten.grade).toBe("glaring");
  expect(comparePlayerArtSeams(close, rewritten)).toBeLessThan(0);
  expect(comparePlayerArtSeams(gradePlayerArtSeam({ ...metrics, borderMeanDiff: 10 })!, close)).toBeLessThan(0);
  expect(gradePlayerArtSeam({ ...metrics, borderMeanDiff: Infinity })).toBeNull();
  expect(gradePlayerArtSeam({ ...metrics, changedFraction: NaN })).toBeNull();
});

it("favours matching render only within the same visible grade of playable art", () => {
  const first = { shot: { attempt: 1 }, seam: gradePlayerArtSeam(metrics)!, faults: 1,
    visible: { severity: 1, locations: 1 }, finishOnly: false };
  const second = { ...first, shot: { attempt: 2 } };
  expect(comparePlayerArtCandidates(first, second)).toBeLessThan(0);
  const outlined = { ...first, renderPenalty: 1 };
  expect(comparePlayerArtCandidates(outlined, { ...second, renderPenalty: 0 })).toBeGreaterThan(0);
  expect(comparePlayerArtCandidates(outlined, { ...second, visible: { severity: 2, locations: 1 } })).toBeLessThan(0);
});

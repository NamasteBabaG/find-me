import { expect, it } from "vitest";
import { PLAYER_ART_GAME_VIEW, readPlayerArtQuality } from "../../../domain/generation/player-art-faults";
import { localPatchQualityDisposition, parseLocalPatchVerdict, QUALITY_READER_LOCATED_V2 } from "../local-patch-judge";
import { GOOD_V12_VERDICT } from "./local-patch-dual-fixtures";

const hideId = "synthetic-hide";
const minor = { check: "pictureWhole", where: "Tiny join in a secondary brush below the target.",
  severity: "cosmetic", kind: "incidental-prop-detail" };

function decide(check: string, fault: Record<string, string>, boundary = "pass", cosmeticEdge = false,
  context?: typeof PLAYER_ART_GAME_VIEW, acceptNoticeable = false) {
  const verdict = { ...GOOD_V12_VERDICT, [check]: "fail", verdict: "fail", faults: [fault],
    boundaryIntegrity: { ...Object.fromEntries(Object.entries(GOOD_V12_VERDICT.boundaryIntegrity).map(([key, value]) =>
      [key, { ...value, severity: "none", kind: "other" }])),
      left: { status: boundary, observation: "Controlled boundary observation on the returned art.",
        severity: cosmeticEdge ? "cosmetic" : boundary === "pass" ? "none" : "glaring",
        kind: cosmeticEdge ? "incidental-prop-detail" : "other" } } };
  const raw = JSON.stringify({ hides: [{ hideId, verdict }] });
  const effective = readPlayerArtQuality(raw, hideId, acceptNoticeable, context);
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

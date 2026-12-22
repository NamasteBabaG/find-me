import { expect, it } from "vitest";
import { readPlayerArtQuality } from "../../../domain/generation/player-art-faults";
import { localPatchQualityDisposition, parseLocalPatchVerdict, QUALITY_READER_LOCATED_V2 } from "../local-patch-judge";
import { GOOD_V12_VERDICT } from "./local-patch-dual-fixtures";

const hideId = "synthetic-hide";
const minor = { check: "pictureWhole", where: "Tiny join in a secondary brush below the target.",
  severity: "cosmetic", kind: "incidental-prop-detail" };

function decide(check: string, fault: Record<string, string>, boundary = "pass") {
  const verdict = { ...GOOD_V12_VERDICT, [check]: "fail", verdict: "fail", faults: [fault],
    boundaryIntegrity: { ...GOOD_V12_VERDICT.boundaryIntegrity,
      left: { status: boundary, observation: "Controlled boundary observation on the returned art." } } };
  const raw = JSON.stringify({ hides: [{ hideId, verdict }] });
  const effective = readPlayerArtQuality(raw, hideId);
  const result = effective && parseLocalPatchVerdict(JSON.parse(effective).hides[0].verdict, 12, QUALITY_READER_LOCATED_V2);
  return localPatchQualityDisposition(result || null, 12, { hideId, reader: QUALITY_READER_LOCATED_V2 }).state;
}

it("accepts a small incidental prop defect without abandoning the paid candidate", () => {
  expect(decide("pictureWhole", minor)).toBe("acceptable");
});

it("keeps a visible break, identity failure, and unverified boundary out of publication", () => {
  expect(decide("pictureWhole", { ...minor, severity: "glaring" })).toBe("retry");
  expect(decide("faceLikeness", { ...minor, check: "faceLikeness" })).toBe("retry");
  expect(decide("pictureWhole", minor, "fail")).toBe("retry");
  expect(decide("pictureWhole", minor, "unsure")).toBe("retry");
  expect(decide("pictureWhole", { check: "pictureWhole", where: minor.where })).toBe("unresolved");
});

import { decideIdentitySheetFromRaw, type IdentitySheetDecision, type SoftIdentityPolicy } from "./identity-sheet-decision";
import type { TimeRender } from "./time-render";

/** The owner decides when the review will not approve any painted base character (owner-sheet-open/v1). */
export const OWNER_SHEET_OPEN = "owner-sheet-open/v1" as const;
export const OWNER_SHEET_CONCERNS = ["likeness", "age", "unsure"] as const;
export type OwnerSheetConcern = typeof OWNER_SHEET_CONCERNS[number];

/** What a child brings to every drawing whatever they wear. One that reads differently is a doubt the owner may
 * settle. Two together describe somebody else, even with the same face shape. Hair cut and glasses never add up to that. */
const LASTING_FEATURES = ["skinTone", "hairColour", "eyeColour", "ageBand"] as const;
const anotherChild = (findings: readonly string[]) => findings.includes("identity:faceShape:different") ||
  LASTING_FEATURES.filter(feature => findings.includes(`identity:${feature}:different`)).length > 1;

/** Which reviewed base character may be offered for approval, and the one thing to tell the owner.
 * Another face, a photographic one, views of different children or a sheet the engine cannot use is never theirs to waive. */
export function assessOwnerSheet(decision: IdentitySheetDecision): { approvable: boolean; concern: OwnerSheetConcern } {
  const severity = decision.severity;
  const blocked = !severity || severity.sourceFaceVisible === "major" || severity.paintedStyle === "major" ||
    severity.sheetLayout === "major" || severity.viewConsistency === "major" || anotherChild(decision.findings);
  const doubted = (reading: string | undefined) => reading === "major" || reading === "unresolved";
  return { approvable: !blocked, concern: doubted(severity?.identity) ? "likeness" : doubted(severity?.age) ? "age" : "unsure" };
}

/** What the last review asked to correct, for the one sheet its owner bought. The stopped decision itself carries none. */
export function ownerSheetFixes(raw: string | null | undefined, policy: SoftIdentityPolicy, render?: TimeRender): readonly string[] {
  return decideIdentitySheetFromRaw(raw, 1, policy, render).fixes;
}

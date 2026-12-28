import { describe, expect, it } from "vitest";
import { assessOwnerArt } from "../owner-art-open";

const id = "synthetic-hide";
const pass = { status: "pass", observation: "A synthetic observation of the picture." };
const edge = { ...pass, severity: "none", kind: "other" };
const CHECKS = ["childPresent", "childOnlyOnce", "childComplete", "pictureWhole", "styleMatch", "scaleRight", "groundContact",
  "faceLikeness", "faceReadable", "severeSeam", "ageAppropriate", "lightingMatch", "neighborsIntact"];
const person = (role: "target" | "bystander" | null, state = "coherent") => ({ role, disposition: state === "coherent" ? "pass" as const : state === "broken" ? "repair" as const : "unresolved" as const });

function picture(over: { checks?: Record<string, string>; face?: string; faults?: { check: string; kind?: string }[];
  subject?: Record<string, string>; subjectFaults?: string[]; edge?: string } = {}) {
  const verdict = { ...Object.fromEntries(CHECKS.map(key => [key, "pass"])), ...over.checks, verdict: "pass", reason: "Synthetic",
    faceRendering: { status: over.face ?? "illustrated", observation: "A synthetic observation of the face." },
    boundaryIntegrity: { left: edge, right: edge, bottom: edge, top: { ...edge, status: over.edge ?? "pass" } },
    faults: (over.faults ?? []).map(f => ({ where: "A synthetic location", severity: "glaring", kind: "other", ...f })) };
  const subject = { hideId: id, checks: Object.fromEntries(["photoLikeness", "canonicalAgreement", "faceVisible", "perceivedAge", "requiredWardrobe"]
    .map(key => [key, { ...pass, status: over.subject?.[key] ?? "pass" }])),
    faults: (over.subjectFaults ?? []).map(check => ({ check, where: "A synthetic location" })) };
  return { hideId: id, quality: JSON.stringify({ hides: [{ hideId: id, verdict }] }), subject: JSON.stringify(subject),
    people: [person("target")], doubt: false };
}

describe("what the owner may approve", () => {
  it.each([
    ["styleMatch", "style"], ["lightingMatch", "lighting"], ["severeSeam", "seam"], ["pictureWhole", "framing"],
    ["neighborsIntact", "neighbours"], ["groundContact", "placement"], ["scaleRight", "scale"], ["ageAppropriate", "age"],
  ])("offers a located %s fault and names it", (check, concern) => {
    expect(assessOwnerArt(picture({ checks: { [check]: "fail" }, faults: [{ check }] })))
      .toEqual({ approvable: true, blocked: [], concerns: [concern] });
  });

  it.each(["faceLikeness", "faceReadable", "childPresent", "childOnlyOnce", "childComplete"])(
    "never offers a confirmed %s fault, but offers a doubt about it", check => {
      expect(assessOwnerArt(picture({ checks: { [check]: "fail" }, faults: [{ check }] })).approvable).toBe(false);
      expect(assessOwnerArt(picture({ checks: { [check]: "unsure" } })).approvable).toBe(true);
    });

  it.each(["photoLikeness", "canonicalAgreement", "faceVisible"])("never offers a child refused by %s, but offers a doubt", check => {
    expect(assessOwnerArt(picture({ subject: { [check]: "fail" }, subjectFaults: [check] })).approvable).toBe(false);
    expect(assessOwnerArt(picture({ subject: { [check]: "unsure" } })).approvable).toBe(true);
  });

  it.each(["photographic", "three-dimensional", "unreadable", "unrendered", "invented"])("never offers a %s face", face => {
    expect(assessOwnerArt(picture({ face })).approvable).toBe(false);
  });

  it.each(["photographic-face", "three-dimensional-face"])("never offers a picture with a %s fault", kind => {
    expect(assessOwnerArt(picture({ checks: { styleMatch: "fail" }, faults: [{ check: "styleMatch", kind }] })).approvable).toBe(false);
  });

  it("warns first when the review could not tell whether the face is drawn", () => {
    expect(assessOwnerArt(picture({ face: "uncertain", checks: { styleMatch: "fail" }, faults: [{ check: "styleMatch" }] })))
      .toEqual({ approvable: true, blocked: [], concerns: ["face-medium", "style"] });
  });

  it("keeps a broken child out and leaves a damaged bystander to the owner", () => {
    const people = (first: "target" | null, second = "coherent") => ({ ...picture(), people: [person(first, second)] });
    expect(assessOwnerArt(people("target", "broken")).approvable).toBe(false);
    // An answer that names nobody may be describing the child.
    expect(assessOwnerArt(people(null, "broken")).approvable).toBe(false);
    expect(assessOwnerArt({ ...picture(), people: [person("target"), person("bystander", "broken")] }))
      .toEqual({ approvable: true, blocked: [], concerns: ["neighbours"] });
    expect(assessOwnerArt(people("target", "unsure"))).toEqual({ approvable: true, blocked: [], concerns: ["body"] });
  });

  it("offers a picture the review only doubted", () => {
    expect(assessOwnerArt({ ...picture(), doubt: true })).toEqual({ approvable: true, blocked: [], concerns: ["unsure"] });
    expect(assessOwnerArt(picture({ edge: "fail" })).concerns).toEqual(["framing"]);
  });

  it("does not need a location to refuse a wrong child, and treats a contradicted pass as a doubt", () => {
    expect(assessOwnerArt(picture({ checks: { faceLikeness: "fail" } })).approvable).toBe(false);
    expect(assessOwnerArt(picture({ checks: { childComplete: "fail" }, faults: [{ check: "pictureWhole, childComplete" }] })).approvable).toBe(false);
    expect(assessOwnerArt(picture({ faults: [{ check: "childComplete" }] })))
      .toEqual({ approvable: true, blocked: [], concerns: ["body"] });
  });

  it("names a damaged neighbour, a cut head, a wrong age and a repeated look without blocking", () => {
    expect(assessOwnerArt({ ...picture(), neighboursPreserved: false, headWhole: false, repeatedLook: true }).concerns)
      .toEqual(["neighbours", "framing", "variety"]);
    const aged = picture(), subject = JSON.parse(aged.subject);
    Object.assign(subject.checks.perceivedAge, { estimatedMinYears: 3, estimatedMaxYears: 5 });
    const age = (ageYears: number) => assessOwnerArt({ ...aged, subject: JSON.stringify(subject), ageYears });
    expect(age(9)).toEqual({ approvable: true, blocked: [], concerns: ["age"] });
    expect(age(4).concerns).toEqual([]);
  });

  it("requires the whole answer about this hide", () => {
    const whole = picture();
    expect(assessOwnerArt({ ...whole, quality: null }).approvable).toBe(false);
    expect(assessOwnerArt({ ...whole, quality: "{" }).approvable).toBe(false);
    expect(assessOwnerArt({ ...whole, subject: null }).approvable).toBe(false);
    expect(assessOwnerArt({ ...whole, hideId: "another-hide" }).approvable).toBe(false);
    expect(assessOwnerArt({ ...whole, people: null }).approvable).toBe(false);
    expect(assessOwnerArt({ ...whole, people: [person("bystander")] }).approvable).toBe(false);
    const partial = JSON.parse(whole.quality);
    delete partial.hides[0].verdict.childComplete;
    expect(assessOwnerArt({ ...whole, quality: JSON.stringify(partial) }).approvable).toBe(false);
  });
});

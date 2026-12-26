import { expect, it } from "vitest";
import { composeGizaFootwearReturn, GIZA_FOOTWEAR_HIDE, readGizaFootwearRefusal } from "../giza-footwear-return";
import { CONTINUITY_READER_BOUNDED, type ContinuityReading } from "../../scene/local-patch-body-continuity";

const stride = 4, width = 512, height = 768;
const pixelAt = (x: number, y: number) => (y * width + x) * stride;
const source = new Uint8Array(width * height * stride).fill(255);

it("extends the previously clipped footwear while preserving the runner and all pixels outside the authored band", () => {
  const shipping = new Uint8Array(source);
  const raw = new Uint8Array(source);
  // Invented paint values exercise the seam, the runner's hand, and the outer edge.
  const edited = pixelAt(221, 588), hand = pixelAt(278, 591), edge = pixelAt(175, 588), ribbon = pixelAt(183, 609);
  for (const point of [edited, hand, edge, ribbon]) raw[point] = 100;
  const result = composeGizaFootwearReturn(source, shipping, raw);
  expect(result.changed).toBe(1);
  expect(result.pixels[edited]).toBe(raw[edited]);
  for (const point of [hand, edge, ribbon]) expect(result.pixels[point]).toBe(shipping[point]);
  const expected = Buffer.from(shipping);
  expected[edited] = raw[edited]!;
  expect(Buffer.from(result.pixels).equals(expected)).toBe(true);
});

it("rejects an altered foreground baseline and refuses incomplete input", () => {
  const shipping = new Uint8Array(source);
  shipping[pixelAt(278, 591)] = 100;
  expect(() => composeGizaFootwearReturn(source, shipping, source)).toThrow("original foreground runner");
  expect(() => composeGizaFootwearReturn(source, source, source.subarray(4))).toThrow("opaque native RGBA");
});

const shoeCut = "SHIPPING cuts the shoe at the bottom edge, while RAW shows the complete shoe.";
const passEdge = { status: "pass", observation: "The edge is continuous.", severity: "none", kind: "other" };
const bottom = { status: "fail", observation: shoeCut, severity: "glaring", kind: "other" };
const fault = (check: string, where = shoeCut) => ({ check, where, severity: "glaring", kind: "other" });
const faults = ["pictureWhole", "childComplete", "severeSeam", "boundaryIntegrity.bottom"].map(check => fault(check));
const faceRendering = { status: "illustrated", observation: "The face is drawn and readable." };
function review(changes: Record<string, unknown> = {}) {
  return JSON.stringify({ hides: [{ hideId: GIZA_FOOTWEAR_HIDE, verdict: {
    verdict: "fail", childPresent: "pass", childOnlyOnce: "pass", childComplete: "fail", pictureWhole: "fail",
    styleMatch: "pass", scaleRight: "pass", groundContact: "pass", faceLikeness: "pass", faceReadable: "pass",
    severeSeam: "fail", ageAppropriate: "pass", lightingMatch: "pass", neighborsIntact: "pass", faults, faceRendering,
    boundaryIntegrity: { top: passEdge, left: passEdge, right: passEdge, bottom }, ...changes,
  } }] });
}

it("opens the Giza footwear route only for a proven shipping-only shoe cut", () => {
  const continuity: Extract<ContinuityReading, { ok: true }> = { ok: true, reader: CONTINUITY_READER_BOUNDED, crowd: false,
    people: [{ id: GIZA_FOOTWEAR_HIDE, role: null, state: "broken", visibleBody: true, headConnection: "connected",
      headTrace: "The head and neck connect.", bodyTrace: shoeCut, occlusion: "", faults: [{ kind: "hard-cut", where: shoeCut }] }] };
  expect(readGizaFootwearRefusal(review(), continuity)).toEqual({ locatedBoundary: [shoeCut] });
  for (const changes of [{ faceLikeness: "fail" }, { faceReadable: "fail" }, { faceRendering: { ...faceRendering, status: "photographic" } },
    { faults: faults.map(f => f.check === "childComplete" ? fault(f.check, "The bottom shoe is cut in both images.") : f) },
    { boundaryIntegrity: { top: passEdge, left: bottom, right: passEdge, bottom } }])
    expect(readGizaFootwearRefusal(review(changes), continuity)).toBeNull();
  const target = continuity.people[0]!;
  expect(readGizaFootwearRefusal(review(), { ...continuity, people: [{ ...target, headConnection: "missing" }] })).toBeNull();
  expect(readGizaFootwearRefusal(review(), { ...continuity, people: [target, { ...target, role: "bystander" }] })).toBeNull();
});

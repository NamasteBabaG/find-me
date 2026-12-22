import { describe, expect, it } from "vitest";
import { canChooseSpare, DISTINCT_SPARE_PAIR, spareCapacity, spareFailureSchema, type SpareFailure } from "../spare-choice";

const sha = (i: number) => String(i).repeat(64);
const first: SpareFailure = {
  hideId: "synthetic-hide-1", rowId: "synthetic-row", identitySha256: sha(0), attempt: 1,
  contractSha256: sha(1), imageSha256: sha(2), receiptSha256: sha(3), edge: "top", kind: "crown",
  renderRequestKey: "synthetic-hide-1:standing:render:1", renderFingerprint: sha(4),
  reviewRequestKey: "review:1", reviewFingerprint: sha(5),
};
const second: SpareFailure = { ...first, attempt: 2, imageSha256: sha(6), receiptSha256: sha(7),
  renderRequestKey: "synthetic-hide-1:standing:render:2", reviewRequestKey: "review:2", edge: "left", kind: "seam" };
const bills = [first, second].flatMap(x => [
  { requestKey: x.renderRequestKey, operationFingerprint: x.renderFingerprint, scope: "image" },
  { requestKey: x.reviewRequestKey, operationFingerprint: x.reviewFingerprint, scope: "judge" },
]).map(x => ({ ...x, state: "settled", conflicts: [], evidence: { amountMicroUsd: 50000 } }));

describe("the ordinary third attempt can change placement only once", () => {
  it("requires two distinct proven paints, not two judge reads, and no started third", () => {
    expect(canChooseSpare(first, second, bills)).toBe(true);
    for (const field of ["imageSha256","receiptSha256","reviewRequestKey","renderRequestKey","attempt"] as const)
      expect(canChooseSpare(first, { ...second, [field]: first[field] }, bills), field).toBe(false);
    expect(canChooseSpare(first, second, [...bills, { ...bills[0]!, requestKey: "synthetic-hide-1:kneeling:render:3" }])).toBe(false);
    expect(canChooseSpare(first, second, [...bills, { ...bills[0]!, requestKey: "synthetic-hide-1:standing:render:3:send:2" }])).toBe(false);
  });
  it("rejects changes of target, identity, window or an unsettled or conflicting purchase", () => {
    for (const field of ["identitySha256","contractSha256","rowId","hideId","renderFingerprint","reviewFingerprint"] as const)
      expect(canChooseSpare(first, { ...second, [field]: sha(8) }, bills), field).toBe(false);
    for (const index of [0,1,2,3]) for (const change of [{ state:"unknown" }, { state:"pending" }, {state:"linked"},
      {unknownReasons:["transport"]}, {conflicts:[{}]}, {evidence:undefined}])
      expect(canChooseSpare(first, second, bills.map((b, i) => i === index ? { ...b, ...change } : b))).toBe(false);
    expect(canChooseSpare(first,second,bills.map(b=>({...b,evidence:{costBasis:"verified-not-dispatched",amountMicroUsd:0}})))).toBe(false);
  });
  it("requires both the image and full MEDIUM coverage in the same unheld six dollar trial", () => {
    const room={held:false, capMicroUsd:6_000_000,remainingMicroUsd:400_000};
    expect(spareCapacity(room)).toBe(true);
    for(const changed of [{held:true},{capMicroUsd:4_000_000},{capMicroUsd:7_000_000},{remainingMicroUsd:399_999},
      {remainingMicroUsd:150_000},{remainingMicroUsd:Number.NaN}]) expect(spareCapacity({...room,...changed})).toBe(false);
  });
  type Edge = "top" | "bottom" | "left" | "right";
  const seam = (base: SpareFailure, ...edges: Edge[]): SpareFailure =>
    ({ ...base, kind: "seam", edge: edges[0]!, ...(edges.length > 1 ? { edges } : {}) });
  it("switches when one seam edge repeats even if each refusal also named other edges", () => {
    const a = seam(first, "top", "left"), b = seam(second, "left", "right");
    expect(spareFailureSchema.safeParse(a).success).toBe(true);
    expect(canChooseSpare(a, b, bills)).toBe(true);
    // A single located left seam recurs inside a wider refusal, in either order.
    expect(canChooseSpare(a, seam(second, "left"), bills)).toBe(true);
    expect(canChooseSpare(seam(first, "left"), b, bills)).toBe(true);
  });
  it("does not switch for several edges that never repeat, or a wider refusal that is not a seam", () => {
    const a = seam(first, "top", "bottom"), b = seam(second, "left", "right");
    expect(canChooseSpare(a, b, bills)).toBe(false);
    expect(canChooseSpare(a, seam(second, "left"), bills)).toBe(false);
    // A crown refusal cannot borrow a wider seam refusal's edges.
    expect(canChooseSpare({ ...first, kind: "crown", edge: "left" }, b, bills)).toBe(false);
    const repeated = seam(second, "top", "right");
    expect(canChooseSpare(a, repeated, bills)).toBe(true);
    // Every other guard of the pair still applies to a wider refusal.
    for (const field of ["identitySha256","contractSha256","rowId","hideId"] as const)
      expect(canChooseSpare(a, { ...repeated, [field]: sha(8) }, bills), field).toBe(false);
    expect(canChooseSpare(a, repeated, [...bills, { ...bills[0]!, requestKey: "synthetic-hide-1:standing:render:3" }])).toBe(false);
  });
  it("permits different conclusive faults only with the pinned pair policy and the same paid source contract", () => {
    const a = seam(first, "top", "bottom"), b = { ...second, edge: "placement", kind: "ground" } as const;
    expect(canChooseSpare(a, b, bills)).toBe(false);
    expect(canChooseSpare(a, b, bills, DISTINCT_SPARE_PAIR)).toBe(true);
    expect(canChooseSpare(a, { ...b, contractSha256: sha(8) }, bills, DISTINCT_SPARE_PAIR)).toBe(false);
    expect(canChooseSpare(a, b, bills.slice(1), DISTINCT_SPARE_PAIR)).toBe(false);
  });
  it("accepts a wider seam fact only in its canonical form", () => {
    for (const bad of [{ edges: ["left", "top"], edge: "left" }, { edges: ["top"], edge: "top" },
      { edges: ["top", "top"], edge: "top" }, { edges: ["top", "left"], edge: "left" },
      { edges: ["top", "left"], edge: "top", kind: "crown" }, { edges: ["top", "left"], edge: "placement", kind: "ground" }])
      expect(spareFailureSchema.safeParse({ ...first, kind: "seam", ...bad }).success, JSON.stringify(bad)).toBe(false);
    expect(spareFailureSchema.safeParse(first).success).toBe(true);
  });
  it("requires recurrence of the same localized defect for the new non-boundary case", () => {
    const a = {...first,edge:"placement",kind:"neighbor-ground"} as const;
    const b = {...second,edge:"placement",kind:"neighbor-ground"} as const;
    expect(canChooseSpare(a,b,bills)).toBe(true);
    expect(canChooseSpare(first,b,bills)).toBe(false);
    expect(canChooseSpare(a,second,bills)).toBe(false);
    expect(canChooseSpare(a,{...b,kind:"ground"},bills)).toBe(false);
    expect(canChooseSpare(a,{...b,kind:"neighbor"},bills)).toBe(false);
  });
});

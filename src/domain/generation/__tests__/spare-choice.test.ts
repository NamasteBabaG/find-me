import { describe, expect, it } from "vitest";
import { canChooseSpare, type SpareFailure } from "../spare-choice";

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
    for (const index of [0,1,2,3]) for (const change of [{ state:"unknown" }, { state:"pending" }, {conflicts:[{}]}, {evidence:undefined}])
      expect(canChooseSpare(first, second, bills.map((b, i) => i === index ? { ...b, ...change } : b))).toBe(false);
    expect(canChooseSpare(first,second,bills.map(b=>({...b,evidence:{costBasis:"verified-not-dispatched",amountMicroUsd:0}})))).toBe(false);
  });
});

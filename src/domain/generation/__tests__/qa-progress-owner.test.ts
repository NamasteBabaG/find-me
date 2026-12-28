import { describe, expect, it } from "vitest";
import { fullSourceChecks } from "../identity-recovery26";
import { QA_HIDE_PUBLICATION, QA_IDENTITY_SELECTION, qaMilestones } from "../qa-progress";

const hour = 60 * 60_000, paidAt = Date.UTC(2026, 11, 28), answered = paidAt + 9 * hour, hex = (c: string) => c.repeat(64);
const checks = Object.fromEntries(Object.keys(fullSourceChecks.shape).map((field, index) => [field, index ? "pass" : "fail"]));
const selection = (changes: object = {}) => ({ action: QA_IDENTITY_SELECTION, entityId: "sheet", createdAt: new Date(answered + 1_000), metaJson: JSON.stringify({
  approved: false, checks, identityAssetId: "sheet", sheetSha256: hex("a"), fingerprint: hex("b"), provenance: { photoAssetId: "photo" },
  ownerSheet: { policy: "owner-sheet-open/v1", choiceId: "aud_owner_sheet_" + hex("c") },
  automaticSelection: { policy: "identity-best-of-two/v1", selectedIdentityAssetId: "sheet", candidates: ["sheet"], sourceFingerprint: hex("b"),
    reason: "owner-decision" }, ...changes }) });
const hide = (minutes: number) => ({ action: QA_HIDE_PUBLICATION, entityId: "game", createdAt: new Date(answered + minutes * 60_000), metaJson: JSON.stringify({
  decision: "allowed-by-policy", policy: "p", gameId: "game", hideId: "h", sceneVersion: 12, identityAssetId: "sheet", identitySha256: hex("a"),
  variantId: "v", assetId: "art", attempts: 1, imageSha256: hex("d"), judgeSha256: hex("e"), geometrySha256: hex("f") }) });
const read = (events: ReturnType<typeof hide>[], ownerAnsweredAt?: number) => qaMilestones({ gameId: "game", paidAt, now: answered + hour,
  identity: { id: "sheet", photoAssetId: "photo" }, slots: [{ id: "v", assetId: "art", attempts: 1, version: 12 }], events, ownerAnsweredAt });

describe("progress after a long wait for the owner", () => {
  it("starts again at the answer and counts the character and the drawings that follow", () => {
    expect(read([], answered)).toEqual({ progress: answered, approved: 0, identityApproved: false });
    expect(read([selection(), hide(5)], answered)).toEqual({ progress: answered + 5 * 60_000, approved: 1, identityApproved: true });
  });
  it("stays a stall when nobody answered, and never trusts a refused character without the owner's decision", () => {
    expect(read([selection(), hide(5)])).toEqual({ progress: paidAt, approved: 0, identityApproved: false });
    expect(read([selection({ ownerSheet: undefined })], answered)).toMatchObject({ identityApproved: false });
  });
});

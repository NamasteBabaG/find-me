import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRIO_SELECTION, TRIO_SNAPSHOT, trioHash, trioId } from "../../../domain/generation/retained-trio";
import { scaleReading } from "../../../domain/generation/play-scale-reading";
import type { Container } from "../../container";
import { recoverTrio, trioMatches } from "../retained-trio";

const mocks = vi.hoisted(() => ({
  gap: vi.fn(), head: vi.fn(), stage: vi.fn(), playerQuestion: vi.fn(), requestPlayerChoice: vi.fn(), readPlayerChoice: vi.fn(),
}));
vi.mock("../authorized-missing-paint", () => ({ authorizedMissingPaint: mocks.gap }));
vi.mock("../../../lib/engine-env", () => ({ engineEnvironment: () => true }));
vi.mock("../fixed-sprite", () => ({ sha256Bytes: (v: Buffer) => sha(v) }));
vi.mock("../local-patch-publication-policy", () => ({
  localPatchPublicationGeometryHash: (row: typeof geometry) => trioHash([row.rectJson, row.hitRectJson, row.headAnchorJson]),
}));
vi.mock("../local-patch-authored-return", () => ({
  authoredLocalPatchReviewBinding: () => undefined, authoredLocalPatchReturnMatches: () => true,
}));
vi.mock("../local-patch-dual-evidence", () => ({
  verifiedDualStage: mocks.stage, readQualityStage: (stage: { verdict: unknown }) => stage.verdict,
}));
vi.mock("../single-review-head-evidence", () => ({ singleReviewHeadEvidenceMatches: mocks.head }));
vi.mock("../single-medium-policy", () => ({ singleMediumReviewPolicyOf: async () => ({ identitySha256: sha(sheet) }) }));
vi.mock("../source-placement-release", () => ({
  sourceBodyForHide: () => null, resolveLocalPatchBoardsForGame: async () => ({ boards: [{ board: "newyork", hides: [hide] }] }),
}));
vi.mock("../local-patch-lifecycle", () => ({ fenceLocalPatchImages: async () => {} }));
vi.mock("../world-cost-rule", () => ({ worldCeilingMicroUsdOf: async () => 6_000_000 }));
vi.mock("../player-choice", () => ({
  playerQuestion: mocks.playerQuestion, requestPlayerChoice: mocks.requestPlayerChoice, readPlayerChoice: mocks.readPlayerChoice,
}));

const sha = (v: Buffer) => createHash("sha256").update(v).digest("hex");
const gameId = "synthetic-trio", rowId = "variant-synthetic", ownerId = "owner-synthetic";
const hide = { id: "newyork-detectives-hide-1", targetId: "hide-1", pose: "standing" };
const geometry = { rectJson: "[]", hitRectJson: "[]", headAnchorJson: "[]" };
const sheet = Buffer.from("synthetic identity"), approval = "a".repeat(64);
const choice = { attempt: 3, fingerprint: "d".repeat(64), answerSha256: "e".repeat(64) };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.gap.mockResolvedValue(approval);
  mocks.head.mockResolvedValue(true);
  mocks.stage.mockResolvedValue({ bytes: Buffer.from("same retained answer") });
  mocks.playerQuestion.mockResolvedValue({ question: { fingerprint: choice.fingerprint } });
  mocks.readPlayerChoice.mockResolvedValue(choice);
});

type RecordRow = { id: string; action: string; actorId: string | null; actorType: string;
  entityType: string; entityId: string; metaJson: string };
function fixture(secondFaults = 1, full = false) {
  if (full) mocks.gap.mockResolvedValue(null);
  const game = { ownerId, status: "TARGETS_GENERATING", childProfile: { identityAssetId: "sheet", ownerId },
    orders: [{ userId: ownerId, paymentStatus: "PAID", paidAt: new Date() }] };
  const records = new Map<string, RecordRow>(), files = new Map([["sheet", sheet]]);
  const shots = [1, 2, 3].map(index => {
    const png = Buffer.from("synthetic image " + index), imageSha256 = sha(png);
    const assetId = "ast_lp_" + trioHash([gameId, hide.id, imageSha256]).slice(0, 24);
    const faults = index === 2 && secondFaults === 2 ? [{ check: "pictureWhole" }, { check: "severeSeam" }] : [{ check: "pictureWhole" }];
    const verdict = { verdict: "fail", childOnlyOnce: "pass", faceLikeness: "pass", faceReadable: "pass",
      ageAppropriate: "pass", scaleRight: "pass", styleMatch: "pass", pictureWhole: "fail", severeSeam: "fail", faults };
    const geometrySha256 = trioHash([geometry.rectJson, geometry.hitRectJson, geometry.headAnchorJson]);
    const quality = { requestKey: "original-review-" + index, verdict,
      headEvidence: { sourceRequestKey: hide.id + ":" + hide.pose + ":render:" + index } };
    const dual = { sceneVersion: 13, single: "single-sol-medium/v1", identitySha256: sha(sheet),
      hideId: hide.id, imageSha256, geometrySha256, quality, subject: {}, continuity: {} };
    const judgeJson = JSON.stringify({ hide: hide.id, pose: hide.pose, judgedSha256: imageSha256, geometrySha256,
      verdict, qualityDisposition: { state: "retry" }, wireFault: null, reviewState: "board-review-complete", boardReview: { dual } });
    const shot = { id: rowId, attempts: index, assetId, judgeJson, geometry, promptVersion: "p" + index, status: "FAILED" };
    if (full || index > 1) {
      files.set(assetId, png);
      const id = trioId(gameId, rowId, index);
      records.set(id, { id, action: TRIO_SNAPSHOT, actorId: null, actorType: "SYSTEM", entityType: "Game",
        entityId: gameId, metaJson: JSON.stringify(shot) });
    }
    return shot;
  });
  const row = { ...shots[2]!, ...geometry, variant: "A", targetInstanceId: "target", costCents: 10,
    rejectedAssetIdsJson: JSON.stringify(shots.slice(full ? 0 : 1).map(s => s.assetId)),
    targetInstance: { targetId: hide.targetId, gameSceneId: "scene", gameScene: { sceneSlug: "newyork", sceneVersion: 13, gameId } } };
  type Query = { where: { id: string } };
  const cas = vi.fn(async () => ({ count: 1 }));
  const db = {
    game: { findUnique: async () => game },
    targetVariantAsset: { findUnique: async () => structuredClone(row),
      update: async ({ data }: { data: object }) => Object.assign(row, data) },
    targetInstance: { update: async () => {} }, gameScene: { update: async () => {} },
    auditLog: { findUnique: async ({ where }: Query) => records.get(where.id) ?? null,
      create: async ({ data }: { data: RecordRow }) => records.set(data.id, { ...data, actorId: null }) },
    asset: { findUnique: async ({ where: { id } }: Query) => id === "sheet"
      ? { ownerId, storagePath: id, type: "IDENTITY_SHEET", visibility: "PRIVATE", status: "READY" }
      : { ownerId, storagePath: id, type: "TARGET_SPRITE", visibility: "GAME", status: "READY",
          width: 512, height: 768, mimeType: "image/png", providerRequestId: gameId, provider: "local-patch" } },
    fileBlob: { findUnique: async ({ where: { key } }: { where: { key: string } }) => files.has(key) ? { data: files.get(key) } : null },
    worldBudgetLedger: { findUnique: async () => ({ worldId: gameId + ":board-wizard", schemaVersion: 1,
      snapshotJson: JSON.stringify({ worldId: gameId + ":board-wizard", requests: [] }), revision: 9 }), updateMany: cas },
    $transaction: async (work: (tx: unknown) => Promise<boolean>) => work(db),
  };
  const c = { db, storage: { id: "db" } } as unknown as Container;
  const recover = (beforeRecheck = async () => {}) => recoverTrio(c, gameId, [structuredClone(row)], beforeRecheck);
  const matches = () => trioMatches(c.db, gameId, rowId, JSON.parse(row.judgeJson));
  return { game, row, records, shots, files, recover, matches, cas };
}

describe("retained non-body attempts after an authorized empty first image", () => {
  it("leaves a third painting its owner bought to that owner", async () => {
    const f = fixture(1);
    const bought = JSON.stringify({ ...JSON.parse(f.row.judgeJson), ownerArtRetry: "a".repeat(64) });
    f.row.judgeJson = bought;
    f.shots[2]!.judgeJson = bought;
    const record = f.records.get(trioId(gameId, rowId, 3))!;
    f.records.set(record.id, { ...record, metaJson: JSON.stringify(f.shots[2]) });
    expect(await f.recover()).toBe(false);
    expect(f.row).toMatchObject({ status: "FAILED", judgeJson: bought });
  });

  it.each([[1, 2], [2, 3]] as const)("ranks by faults then original index, second faults=%i winner=%i", async (faults, winner) => {
    const f = fixture(faults);
    expect(await f.recover()).toBe(true);
    expect(mocks.gap).toHaveBeenCalledWith(expect.anything(), gameId, rowId, hide.id + ":standing:render:1");
    expect(f.row).toMatchObject({ status: "GENERATED", attempts: 3, costCents: 10, assetId: f.shots[winner - 1]!.assetId });
    const { selection, marker } = JSON.parse(f.records.get(trioId(gameId, rowId, 0))!.metaJson);
    expect(selection).toEqual({ shots: f.shots.slice(1).map((s, i) => ({ index: s.attempts, faults: i ? 1 : faults, snapshot: trioHash(s) })),
      judge: null, attempt: winner, missing: { attempt: 1, authorizationSha256: approval } });
    expect(marker.selectionSha256).toBe(trioHash(selection));
    const pending = JSON.parse(f.row.judgeJson);
    expect(pending).toMatchObject({ rankedPainting: marker, playerScale: "player-scale/v1", reviewState: "pending-board-review", verdict: null });
    expect(pending.boardReview).toBeUndefined();
    expect(await f.matches()).toBe(true);
    expect(await f.recover()).toBe(false);
    f.game.status = "READY";
    expect(await f.matches()).toBe(false);
    const complete = (key: string, scale?: unknown) => {
      f.row.judgeJson = JSON.stringify({ ...pending, reviewState: "board-review-complete",
        boardReview: { dual: { single: "single-sol-medium/v1", quality: { requestKey: key, scaleReading: scale } } } });
      return f.matches();
    };
    expect(await complete("new-review")).toBe(false);
    expect(await complete("original-review-" + winner, scaleReading(pending))).toBe(false);
    expect(await complete("new-review", { ...scaleReading(pending), selectionSha256: "0".repeat(64) })).toBe(false);
    expect(await complete("new-review", scaleReading(pending))).toBe(true);
    mocks.gap.mockResolvedValue("f".repeat(64));
    expect(await f.matches()).toBe(false);
    expect(mocks.playerQuestion).not.toHaveBeenCalled();
    expect(mocks.requestPlayerChoice).not.toHaveBeenCalled();
    expect(mocks.readPlayerChoice).not.toHaveBeenCalled();
  });
  it("preserves the three-way comparison and identical original selection format", async () => {
    const f = fixture(1, true);
    expect(await f.recover()).toBe(true);
    expect(mocks.requestPlayerChoice).toHaveBeenCalledOnce();
    const record = f.records.get(trioId(gameId, rowId, 0))!;
    expect(record.action).toBe(TRIO_SELECTION);
    const oldSelection = { shots: f.shots.map(s => ({ index: s.attempts, faults: 1, snapshot: trioHash(s) })), judge: choice, attempt: 3 };
    expect(JSON.parse(record.metaJson)).toEqual({ marker: expect.objectContaining({ selectionSha256: trioHash(oldSelection) }), selection: oldSelection });
    expect(await f.matches()).toBe(true);
  });
  it.each(["missing-grant", "conflicting-first", "foreign-first", "empty-first", "corrupt-first", "missing-second",
    "missing-third", "lost-art", "head", "unpaid", "stale-grant", "stale-shot", "cas"])("holds on %s", async fault => {
    const f = fixture(), first = trioId(gameId, rowId, 1), second = trioId(gameId, rowId, 2);
    if (fault.endsWith("-first")) {
      f.records.set(first, { ...f.records.get(second)!, id: first, actorType: fault === "foreign-first" ? "ADMIN" : "SYSTEM",
        metaJson: fault === "corrupt-first" ? "{" : fault === "empty-first" ? "null" : JSON.stringify(f.shots[0]) });
    }
    if (fault === "missing-grant") mocks.gap.mockResolvedValue(null);
    if (fault === "missing-second") f.records.delete(second);
    if (fault === "missing-third") f.records.delete(trioId(gameId, rowId, 3));
    if (fault === "lost-art") f.files.delete(f.shots[1]!.assetId);
    if (fault === "head") mocks.head.mockResolvedValue(false);
    if (fault === "unpaid") mocks.stage.mockResolvedValue(null);
    if (fault === "cas") f.cas.mockResolvedValue({ count: 0 });
    expect(await f.recover(async () => {
      if (fault === "stale-grant") mocks.gap.mockResolvedValue("f".repeat(64));
      if (fault === "stale-shot") f.records.get(second)!.metaJson = JSON.stringify({ ...f.shots[1], promptVersion: "changed" });
    })).toBe(false);
    expect(f.records.has(trioId(gameId, rowId, 0))).toBe(false);
    expect(f.row.status).toBe("FAILED");
    expect(mocks.requestPlayerChoice).not.toHaveBeenCalled();
  });
});

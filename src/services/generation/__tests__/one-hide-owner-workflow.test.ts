import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyTestSchema } from "../../../lib/test-schema";
import { DbStorage } from "../../../infra/storage/db";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../../domain/generation/single-visual-review";
import { cropOf } from "../../../domain/scene/local-patch-hides";
import { KINGDOM_DETECTIVE_PATCH_BOARDS } from "../../../../content/detectives/kingdom/runtime-release";
import type { Container } from "../../container";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { sha256Bytes } from "../fixed-sprite";
import { ONE_HIDE_HOLD, ONE_HIDE_STEP, OWNER_HIDE_SET, oneHideDigest, readOwnerHidePlan } from "../one-hide-owner-record";
import { ONE_HIDE_AWAITING_OWNER, oneHideExhaustedStep } from "../one-hide-owner-hold";
import { oneHideOwnerOptions, readOneHideOwnerCandidate, stageOneHideOwnerRecovery } from "../one-hide-owner-recovery";
import { ONE_HIDE_FINAL_HOLD, tickOneHideOwnerRecovery } from "../one-hide-owner-worker";
import { runScheduledGeneration, scheduledGenerationGames, scheduledRecoveryGames, tickGeneration } from "../queue";
import { purchaseOnce } from "../paid-operation";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";

const mocks = vi.hoisted(() => ({ paint: vi.fn(), judge: vi.fn(), finish: vi.fn(), single: vi.fn(), birth: vi.fn(),
  storageBytes: Buffer.from("synthetic-approved-path"), geometry: { rect: { x: .2, y: .2, w: .4, h: .4 },
    hitRect: { x: .3, y: .3, w: .1, h: .1 }, anchor: { x: .35, y: .31 } } }));
vi.mock("../../../lib/env", async importOriginal => ({
  ...await importOriginal<typeof import("../../../lib/env")>(),
  env: () => ({ APP_ENV: "qa", GENERATION_RECOVERY_OWNER_EMAIL: "owner@example.invalid" }),
  spendGuard: () => ({}), flag: () => false, adminEmails: () => [],
}));
vi.mock("../local-patch-hide", () => ({ runLocalPatchHide: mocks.paint, readShippedBoardArt: async () => mocks.storageBytes }));
vi.mock("../local-patch-board-review", () => ({ reviewLocalPatchBoard: mocks.judge }));
vi.mock("../local-patch-player", () => ({ finishLocalPatchGame: mocks.finish }));
vi.mock("../single-low-policy", () => ({ singleLowReviewAuthorization: mocks.single }));
vi.mock("../local-patch-geometry", () => ({ localPatchGeometry: async () => ({ geometry: mocks.geometry }) }));
vi.mock("../local-patch-publication-policy", async importOriginal => ({
  ...await importOriginal<typeof import("../local-patch-publication-policy")>(), hasLocalPatchPublicationPolicy: async () => true,
}));
vi.mock("../source-placement-release", async importOriginal => {
  const actual = await importOriginal<typeof import("../source-placement-release")>();
  return { ...actual, resolveLocalPatchBoardsForGame: async () => ({ boards: KINGDOM_DETECTIVE_PATCH_BOARDS }),
    sourceBodyBirthForHide: mocks.birth };
});
vi.mock("../local-patch-world", async importOriginal => ({
  ...await importOriginal<typeof import("../local-patch-world")>(),
  localPatchPainterForGame: async () => ({ prepareBoundedRender: async () => null }),
}));

const owner = "recovery-operator", other = "other-admin", parent = "synthetic-parent", identity = "synthetic-identity";
let directory: string, db: PrismaClient, c: Container;
const byteHash = sha256Bytes(mocks.storageBytes);
const selectedBoard = KINGDOM_DETECTIVE_PATCH_BOARDS[0]!;
const hide = selectedBoard.hides[0]!;
const secondHide = KINGDOM_DETECTIVE_PATCH_BOARDS[1]!.hides[0]!;
const receipt = (state: "retry" | "acceptable") => ({ reviewState: "board-review-complete", qualityDisposition: { state } });
const unreadable = {
  reviewState: "board-review-complete", qualityDisposition: { state: "unresolved" }, wireFault: "not-json", verdict: null,
  boardReview: { dual: { single: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } },
};
const paid = (id: string, micro: number) => ({ providerNamespace: "synthetic", providerRequestId: id, usageId: id,
  rawUsage: { units: 1 }, model: "synthetic", amountMicroUsd: micro, costBasis: "provider-billed" as const });

beforeAll(async () => {
  directory = mkdtempSync(path.join(tmpdir(), "fm-one-hide-workflow-"));
  db = new PrismaClient({ datasources: { db: { url: "file:" + path.join(directory, "synthetic.db").replaceAll("\\", "/") } } });
  await applyTestSchema(db);
  c = { db, storage: new DbStorage(db), adminEmails: ["owner@example.invalid", "other@example.invalid"] } as unknown as Container;
  await db.user.createMany({ data: [{ id: owner, email: "owner@example.invalid" }, { id: other, email: "other@example.invalid" },
    { id: parent, email: "parent@example.invalid" }] });
  await db.fileBlob.create({ data: { key: "synthetic-art", contentType: "image/png", data: mocks.storageBytes } });
  await db.asset.create({ data: { id: identity, ownerId: parent, type: "IDENTITY_SHEET", visibility: "PRIVATE", storagePath: "synthetic-art",
    status: "READY", mimeType: "image/png" } });
  mocks.single.mockResolvedValue({ sceneVersion: 13, identitySha256: byteHash });
});
afterAll(async () => {
  await db.$disconnect();
  if (path.resolve(path.dirname(directory)) === path.resolve(tmpdir()) && path.basename(directory).startsWith("fm-one-hide-workflow-"))
    rmSync(directory, { recursive: true });
});

async function fixture(gameId: string, second?: "refused" | "unreadable") {
  vi.clearAllMocks();
  const now = new Date(), childId = "child-" + gameId;
  await db.childProfile.create({ data: { id: childId, ownerId: parent, ageYears: 6, displayName: "Synthetic", identityAssetId: identity } });
  await db.game.create({ data: { id: gameId, childProfileId: childId, ownerId: parent, packageTier: "ONE_WORLD", paidAt: now,
    styleVersion: "local-patch-world-v1", status: "TARGETS_GENERATING", sceneCount: 9, searchLevel: "detectives" } });
  await db.order.create({ data: { id: "order-" + gameId, gameId, userId: parent, provider: "mock", packageTier: "ONE_WORLD",
    paymentStatus: "PAID", paidAt: now, amountAgorot: 3990 } });
  await db.generationJob.create({ data: { id: "job_" + gameId, gameId, status: "FAILED", currentStep: ONE_HIDE_HOLD, attempts: 96 } });
  const rowIdFor = (hideId: string) => "row-" + gameId + "-" + hideId;
  const candidateFor = (hideId: string) => "ast_lp_" + oneHideDigest([gameId, hideId, byteHash]).slice(0, 24);
  const failedHides = second ? [hide, secondHide] : [hide];
  const ids: string[] = [];
  for (const [orderIndex, board] of KINGDOM_DETECTIVE_PATCH_BOARDS.entries()) {
    const sceneId = gameId + "-" + board.board;
    await db.gameScene.create({ data: { id: sceneId, gameId, sceneSlug: board.board, sceneVersion: 13, orderIndex } });
    for (const spot of board.hides) {
      const targetId = gameId + "-" + spot.id, rowId = rowIdFor(spot.id), raster = cropOf(spot);
      const failed = failedHides.some(item => item.id === spot.id);
      const unreadableSecond = second === "unreadable" && spot.id === secondHide.id;
      const assetId = failed ? candidateFor(spot.id) : "asset-" + targetId;
      await db.asset.create({ data: { id: assetId, ownerId: parent, visibility: "GAME", type: "TARGET_SPRITE", provider: "local-patch",
        providerRequestId: gameId, status: "READY", storagePath: "synthetic-art", mimeType: "image/png", costCents: 6,
        width: raster.width, height: raster.height } });
      await db.targetInstance.create({ data: { id: targetId, gameSceneId: sceneId, targetId: spot.targetId, targetType: "person",
        slotAId: "slot-a", slotBId: "slot-b", status: failed ? "FAILED" : "GENERATED", spriteAssetId: assetId } });
      await db.targetVariantAsset.create({ data: { id: rowId, targetInstanceId: targetId, variant: "A", slotId: "slot-a", assetId,
        attempts: unreadableSecond ? 2 : 3, provider: "local-patch", status: failed ? "FAILED" : "GENERATED",
        lastError: unreadableSecond ? "quality-unresolved: no usable review answer" : null,
        judgeJson: JSON.stringify(unreadableSecond ? unreadable : receipt(failed ? "retry" : "acceptable")) } });
      ids.push(rowId);
    }
  }
  expect(ids).toHaveLength(27);
  const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c);
  for (const failed of failedHides) {
    await purchaseOnce({ ledger, store: new PrismaRetainedPurchaseStore(db) }, { worldId, requestKey: failed.id + ":" + failed.pose + ":render:1",
      scope: "image", operationFingerprint: "synthetic-paid", reserveMicroUsd: 150_000,
      buy: async () => ({ bytes: Buffer.from("synthetic paid answer"), evidence: paid(gameId + "-original-" + failed.id, 60_000) }) });
  }
  await ledger.importSettled(worldId, { scope: "image", operationFingerprint: "other-bills", evidence: paid(gameId + "-others", 3_320_000) });
  const failedIds = failedHides.map(spot => rowIdFor(spot.id));
  const snapshot = () => db.targetVariantAsset.findMany({ where: { id: { in: ids.filter(id => !failedIds.includes(id)) } }, orderBy: { id: "asc" } });
  const before = await snapshot();
  const painter = vi.fn(async () => ({ apiKey: "synthetic" } as never));
  const turn = () => tickOneHideOwnerRecovery(c, gameId, Date.now() + 270_000, painter);
  return { gameId, worldId, rowId: rowIdFor(hide.id), chosen: candidateFor(hide.id), before, snapshot, ledger, painter, turn,
    secondRowId: rowIdFor(secondHide.id), secondCandidate: candidateFor(secondHide.id) };
}

const reason = "The entire subject and its hands are intact.";
const repairDecision = (hideId: string) => ({ hideId, mode: "repair" as const, capMicroUsd: 400_000 });
const ownerSubmissionCount = (gameId: string) =>
  db.auditLog.count({ where: { entityType: "Game", entityId: gameId } });

async function addUnknownCharge(f: Awaited<ReturnType<typeof fixture>>, settledDelta: number, reserveMicroUsd: number) {
  await f.ledger.importSettled(f.worldId, { scope: "judge", operationFingerprint: "earlier-bills",
    evidence: paid(f.gameId + "-earlier", settledDelta) });
  const prior = { scope: "judge" as const, requestKey: "earlier-unknown", operationFingerprint: "earlier-call", reserveMicroUsd };
  await f.ledger.recordUnknown(f.worldId, { ...prior, reason: "Synthetic unknown billing outcome" });
  return prior;
}

describe("admit and run a complete owner recovery plan", () => {
  it("reads candidate bytes only for the configured operator with the exact game, hide and asset", async () => {
    const f = await fixture("synthetic-candidate-access", "refused");
    const anotherGame = await fixture("synthetic-candidate-access-other");
    const input = { gameId: f.gameId, hideId: hide.id, assetId: f.chosen, operatorId: owner };
    const get = vi.spyOn(c.storage, "get");
    try {
      for (const changes of [{ operatorId: other }, { operatorId: parent }, { hideId: secondHide.id },
        { assetId: f.secondCandidate }, { gameId: anotherGame.gameId }]) {
        expect(await readOneHideOwnerCandidate(c, { ...input, ...changes })).toBeNull();
      }
      expect(get).not.toHaveBeenCalled();
      expect(await readOneHideOwnerCandidate(c, input)).toEqual({ bytes: mocks.storageBytes, mimeType: "image/png" });
      expect(get).toHaveBeenCalledTimes(1);
      get.mockResolvedValueOnce(Buffer.from("synthetic wrong bytes"));
      expect(await readOneHideOwnerCandidate(c, input)).toBeNull();
    } finally { get.mockRestore(); }
  });

  it("refuses a fourth from-birth picture before writing the audit and still offers the saved candidate", async () => {
    const f = await fixture("synthetic-fourth-from-birth");
    mocks.birth.mockImplementation((_context, hideId) => hideId === hide.id ? { normalImageAttemptLimit: 3 } : null);
    try {
      expect(await oneHideOwnerOptions(c, f.gameId, owner)).toMatchObject({
        hides: [{ hideId: hide.id, canRepair: false, candidates: [f.chosen] }],
      });
      const auditCount = await ownerSubmissionCount(f.gameId);
      await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, [repairDecision(hide.id)])).rejects.toThrow("repair-not-eligible");
      expect(await ownerSubmissionCount(f.gameId)).toBe(auditCount);
      expect(await db.generationJob.findUnique({ where: { id: `job_${f.gameId}` } })).toMatchObject({ status: "FAILED", attempts: 96 });
    } finally { mocks.birth.mockReset(); }
  });

  it.each(["before reservation", "after reservation", "after retaining the answer", "after a settlement timeout", "unknown charge"])(
    "resumes only the exact approved painting after interruption %s", async checkpoint => {
      const f = await fixture(`synthetic-paint-resume-${checkpoint.replaceAll(" ", "-")}`);
      await stageOneHideOwnerRecovery(c, f.gameId, owner, [repairDecision(hide.id)]);
      const pin = await readOwnerHidePlan(db, f.gameId, "repair", f.rowId);
      if (pin?.choice.mode !== "repair") throw Error("Expected synthetic repair plan");
      const dispatch = vi.fn(async () => ({ bytes: Buffer.from("synthetic answer"), evidence: paid(`${f.gameId}-answer`, 60_000) }));
      const key = pin.choice.imageRequestKey, store = new PrismaRetainedPurchaseStore(db);
      const request = { requestKey: key, scope: "image" as const,
        operationFingerprint: oneHideDigest("synthetic-frozen-recipe"), reserveMicroUsd: 150_000 };
      await db.generationJob.update({ where: { id: `job_${f.gameId}` }, data: { status: "RUNNING", updatedAt: new Date(0) } });
      await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { status: "PENDING", attempts: 4,
        judgeJson: JSON.stringify({ ...receipt("retry"), ownerOneHideRepair: oneHideDigest(pin) }) } });
      if (checkpoint !== "before reservation") await f.ledger.reserve(f.worldId, request);
      if (checkpoint === "unknown charge") await f.ledger.markUnknown(f.worldId, key, "Synthetic unknown charge");
      if (checkpoint === "after retaining the answer" || checkpoint === "after a settlement timeout") {
        const { retainedPayloadDigest, RETAINED_PURCHASE_VERSION } = await import("../paid-operation");
        const bytes = Buffer.from("synthetic answer");
        await store.put(f.worldId, key, { ...request, worldId: f.worldId, version: RETAINED_PURCHASE_VERSION, bytes,
          payloadSha256: retainedPayloadDigest(bytes), evidence: paid(`${f.gameId}-answer`, 60_000), unknownReason: null });
      }
      if (checkpoint === "after a settlement timeout") {
        mocks.paint.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Synthetic settlement timeout", {
          code: "P2028", clientVersion: "synthetic",
        }));
        await expect(f.turn()).resolves.toEqual({ pending: true });
        await db.generationJob.update({ where: { id: `job_${f.gameId}` }, data: { updatedAt: new Date(0) } });
      }
      mocks.paint.mockImplementationOnce(async (_c, _deps, input) => {
        expect(input.ownerOneHideRepair).toBe(oneHideDigest(pin));
        const result = await purchaseOnce({ ledger: f.ledger, store }, { ...request, worldId: f.worldId, buy: dispatch });
        if (result.kind !== "bought") throw Error("Resumed painting must settle from its original key");
        await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { status: "GENERATED",
          judgeJson: JSON.stringify({ ownerOneHideRepair: input.ownerOneHideRepair, reviewState: "pending-board-review" }) } });
        return { state: "generated" };
      });
      if (checkpoint === "unknown charge") {
        await expect(f.turn()).resolves.toEqual({ pending: false, attention: ONE_HIDE_FINAL_HOLD });
        expect(mocks.paint).not.toHaveBeenCalled();
      } else {
        await expect(f.turn()).resolves.toEqual({ pending: true });
        if (checkpoint === "after reservation") expect(mocks.paint).not.toHaveBeenCalled();
        else expect(await f.ledger.readRequest(f.worldId, key)).toMatchObject({ state: "settled" });
      }
      expect(dispatch).toHaveBeenCalledTimes(checkpoint === "before reservation" ? 1 : 0);
      expect((await db.targetVariantAsset.findUniqueOrThrow({ where: { id: f.rowId } })).attempts).toBe(4);
      mocks.paint.mockReset();
    });

  it("admits one repair at five dollars with the entire earlier unknown reserve committed", async () => {
    const f = await fixture("synthetic-one-with-unknown");
    const prior = await addUnknownCharge(f, 265_333, 209_488);
    expect(await oneHideOwnerOptions(c, f.gameId, owner)).toMatchObject({
      hides: [{ hideId: hide.id, canRepair: true }], budget: { committedMicroUsd: 3_854_821, capMicroUsd: 4_000_000 },
    });
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, [repairDecision(hide.id)])).rejects.toThrow("world-cap-unavailable");
    expect(await ownerSubmissionCount(f.gameId)).toBe(0);
    await stageOneHideOwnerRecovery(c, f.gameId, owner, [repairDecision(hide.id)], 5_000_000);
    expect(await ownerSubmissionCount(f.gameId)).toBe(1);
    const pin = await readOwnerHidePlan(db, f.gameId, "repair", f.rowId);
    expect(pin).toMatchObject({
      worldCapMicroUsd: 5_000_000, baselineMicroUsd: 3_854_821,
      version: OWNER_HIDE_SET, budgetAuthorization: { authorizationSha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
    expect(await f.ledger.reserve(f.worldId, prior)).toMatchObject({ acquired: false, request: { state: "unknown" } });
    expect(await f.ledger.audit(f.worldId)).toMatchObject({ capMicroUsd: 4_000_000, reservedMicroUsd: 209_488 });
    const imageKey = `${hide.id}:${hide.pose}:render:4`;
    mocks.paint.mockImplementationOnce(async (_c, _deps, input) => {
      const budget = boardWizardBudgetOf(c, 1, {}, input.ownerBudgetAuthorizationSha256);
      const image = { scope: "image" as const, requestKey: imageKey, operationFingerprint: "new-appearance", reserveMicroUsd: 150_000 };
      await expect(f.ledger.reserve(f.worldId, image)).rejects.toThrow();
      await expect(budget.reserve(f.worldId, { ...image, requestKey: "unrelated-image" })).rejects.toThrow();
      expect(await budget.reserve(f.worldId, image)).toMatchObject({ acquired: true });
      await budget.settle(f.worldId, imageKey, paid("synthetic-new-appearance", 60_000));
      await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { status: "GENERATED", attempts: 4,
        judgeJson: JSON.stringify({ ownerOneHideRepair: input.ownerOneHideRepair, reviewState: "pending-board-review" }) } });
      return { state: "generated" };
    });
    await expect(f.turn()).resolves.toEqual({ pending: true });
    mocks.judge.mockImplementationOnce(async (_c, _scene, deps, options) => {
      expect(options.onlyHideId).toBe(hide.id);
      const budget = boardWizardBudgetOf(c, 1, {}, deps.ownerBudgetAuthorizationSha256);
      const question = { scope: "judge" as const, requestKey: "one-authorized-question", operationFingerprint: "new-question", reserveMicroUsd: 210_000 };
      await expect(budget.reserve(f.worldId, question)).rejects.toThrow();
      await deps.beforeSingleQuestion(question.requestKey, question.reserveMicroUsd);
      expect(await budget.reserve(f.worldId, question)).toMatchObject({ acquired: true });
      await budget.settle(f.worldId, question.requestKey, paid("synthetic-new-review", 50_000));
      await db.targetVariantAsset.update({ where: { id: f.rowId }, data: {
        judgeJson: JSON.stringify({ ...receipt("acceptable"), ownerOneHideRepair: oneHideDigest(pin) }),
      } });
      return { state: "done" };
    });
    await expect(f.turn()).resolves.toEqual({ pending: true });
    mocks.finish.mockImplementationOnce(async (_c, gameId: string, fence: (tx: Prisma.TransactionClient) => Promise<void>, options) => {
      expect(options.ownerBudgetAuthorizationSha256).toMatch(/^[a-f0-9]{64}$/);
      await db.$transaction(async tx => {
        await fence(tx);
        const budget = boardWizardBudgetOf({ ...c, db: tx as Container["db"] }, 1, {}, options.ownerBudgetAuthorizationSha256);
        expect(await budget.audit(f.worldId)).toMatchObject({ held: false, capMicroUsd: 5_000_000,
          committedMicroUsd: 3_964_821, reservedMicroUsd: 209_488, unknownRequestKeys: [prior.requestKey] });
        await tx.generationJob.update({ where: { id: "job_" + gameId }, data: { currentStep: null, status: "DONE" } });
      });
    });
    await expect(f.turn()).resolves.toEqual({ pending: false });
    expect(await f.ledger.readRequest(f.worldId, prior.requestKey)).toMatchObject({ state: "unknown", reserveMicroUsd: 209_488 });
    expect(await f.snapshot()).toEqual(f.before);
  });

  it("rejects five dollars for two repairs above the old ceiling and admits both at six dollars", async () => {
    const f = await fixture("synthetic-two-over-base", "unreadable");
    await addUnknownCharge(f, 636_508, 150_000);
    const decisions = [repairDecision(hide.id), repairDecision(secondHide.id)];
    expect(await oneHideOwnerOptions(c, f.gameId, owner)).toMatchObject({
      hides: [{ canRepair: true }, { canRepair: true }], budget: { committedMicroUsd: 4_226_508, capMicroUsd: 4_000_000 },
    });
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, decisions, 5_000_000)).rejects.toThrow("world-cap-unavailable");
    expect(await ownerSubmissionCount(f.gameId)).toBe(0);
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, decisions, 6_000_000)).resolves.toBeUndefined();
    expect(await ownerSubmissionCount(f.gameId)).toBe(1);
    expect(await readOwnerHidePlan(db, f.gameId, "repair", f.secondRowId)).toMatchObject({ worldCapMicroUsd: 6_000_000 });
  });

  it("still refuses an actual pending provider request before recording an owner submission", async () => {
    const f = await fixture("synthetic-pending-owner");
    await f.ledger.reserve(f.worldId, { scope: "judge", requestKey: "in-flight", operationFingerprint: "active", reserveMicroUsd: 50_000 });
    expect(await oneHideOwnerOptions(c, f.gameId, owner)).toBeNull();
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, [repairDecision(hide.id)], 5_000_000)).rejects.toThrow("ledger-unresolved");
    expect(await ownerSubmissionCount(f.gameId)).toBe(0);
  });

  it("lets only the dedicated owner reuse a paid drawing and protects every other result", async () => {
    const f = await fixture("synthetic-free");
    const jobId = "job_" + f.gameId, fairnessTimestamp = new Date(Date.now() - 10 * 60_000);
    await db.generationJob.update({ where: { id: jobId }, data: { nextEligibleAt: new Date(Date.now() + 60_000),
      lastServedAt: fairnessTimestamp, noProgressClaims: 6, noProgressSince: fairnessTimestamp } });
    expect(await scheduledGenerationGames(c)).not.toContain(f.gameId);
    expect((await scheduledRecoveryGames(c)).games).not.toContain(f.gameId);
    const selection = { mode: "saved" as const, assetId: f.chosen, reason };
    await expect(stageOneHideOwnerRecovery(c, f.gameId, other, selection)).rejects.toThrow("owner-required");
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, { ...selection, assetId: "unrelated" })).rejects.toThrow("candidate-not-in-inventory");
    await stageOneHideOwnerRecovery(c, f.gameId, owner, selection);
    const queued = await db.generationJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(queued).toMatchObject({ status: "QUEUED", currentStep: ONE_HIDE_STEP, nextEligibleAt: null,
      lastServedAt: fairnessTimestamp, noProgressClaims: 0, noProgressSince: null });
    expect(await scheduledGenerationGames(c)).toContain(f.gameId);
    expect((await scheduledRecoveryGames(c)).games).not.toContain(f.gameId);
    await expect(tickGeneration(c, f.gameId, 30_000)).resolves.toMatchObject({ pending: true });
    await expect(runScheduledGeneration(c, f.gameId, 30_000, 270_000, true)).resolves.toMatchObject({ pending: false });
    expect(await db.generationJob.findUnique({ where: { id: jobId } })).toEqual(queued);
    mocks.finish.mockImplementationOnce(async (_c, gameId: string, fence: (tx: Prisma.TransactionClient) => Promise<void>, options) => {
      expect(options.ownerSaved).toMatchObject([{ variantId: f.rowId, assetId: f.chosen }]);
      await db.$transaction(async tx => {
        await fence(tx);
        expect(await tx.targetVariantAsset.count({ where: { targetInstance: { gameScene: { gameId } }, status: { in: ["APPROVED", "GENERATED"] } } })).toBe(27);
        await tx.generationJob.update({ where: { id: "job_" + gameId }, data: { currentStep: null, status: "DONE" } });
      });
    });
    await expect(runScheduledGeneration(c, f.gameId, 30_000, 270_000)).resolves.toMatchObject({ pending: false });
    expect((await db.generationJob.findUniqueOrThrow({ where: { id: jobId } })).lastServedAt!.getTime())
      .toBeGreaterThan(fairnessTimestamp.getTime());
    expect(await f.snapshot()).toEqual(f.before);
    expect((await f.ledger.audit(f.worldId)).committedMicroUsd).toBe(3_380_000);
    expect(f.painter).not.toHaveBeenCalled();
    expect(mocks.paint).not.toHaveBeenCalled();
    expect(mocks.judge).not.toHaveBeenCalled();
  });

  it("keeps held owner jobs out of QA recovery while leaving unrelated exhausted jobs discoverable", async () => {
    const f = await fixture("synthetic-owner-awaiting");
    const otherHold = await fixture("synthetic-other-qa-hold");
    await db.targetVariantAsset.update({ where: { id: otherHold.before[0]!.id }, data: { status: "PENDING" } });
    const where = { id: "job_" + f.gameId };
    const original = await db.generationJob.findUniqueOrThrow({ where });
    await expect(runScheduledGeneration(c, f.gameId, 30_000, 270_000, true))
      .resolves.toMatchObject({ pending: false });
    expect(await db.generationJob.findUniqueOrThrow({ where })).toEqual(original);
    expect((await scheduledRecoveryGames(c)).games).toContain(otherHold.gameId);

    expect(await oneHideExhaustedStep(c, otherHold.gameId)).toBe(ONE_HIDE_HOLD);
    const currentStep = await oneHideExhaustedStep(c, f.gameId);
    expect(currentStep).toBe(ONE_HIDE_AWAITING_OWNER);
    const marked = await db.generationJob.update({ where, data: { currentStep } });
    expect(await scheduledGenerationGames(c)).not.toContain(f.gameId);
    expect((await scheduledRecoveryGames(c)).games).not.toContain(f.gameId);
    await expect(runScheduledGeneration(c, f.gameId, 30_000, 270_000, true))
      .resolves.toMatchObject({ pending: false });
    expect(await db.generationJob.findUniqueOrThrow({ where })).toEqual(marked);
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, { mode: "saved", assetId: f.chosen, reason }))
      .resolves.toBeUndefined();
    expect(await scheduledGenerationGames(c)).toContain(f.gameId);
  });

  it("requires decisions for both failures before queuing and publishes both saved appearances at zero cost", async () => {
    const f = await fixture("synthetic-two-saved", "refused");
    const where = { id: "job_" + f.gameId };
    const job = await db.generationJob.findUniqueOrThrow({ where });
    const auditCount = () => db.auditLog.count({ where: { entityType: "Game", entityId: f.gameId } });
    const auditBefore = await auditCount();
    const first = { hideId: hide.id, mode: "saved" as const, assetId: f.chosen, reason };
    const second = { hideId: secondHide.id, mode: "saved" as const, assetId: f.secondCandidate, reason };
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, [first])).rejects.toThrow("ONE_HIDE:");
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, [first, first])).rejects.toThrow("ONE_HIDE:");
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, [first, { ...second, assetId: f.chosen }]))
      .rejects.toThrow("candidate-not-in-inventory");
    expect(await db.generationJob.findUniqueOrThrow({ where })).toEqual(job);
    expect(await auditCount()).toBe(auditBefore);
    expect(await scheduledGenerationGames(c)).not.toContain(f.gameId);

    await stageOneHideOwnerRecovery(c, f.gameId, owner, [first, second]);
    expect(await auditCount()).toBe(auditBefore + 1);
    expect(await scheduledGenerationGames(c)).toContain(f.gameId);
    mocks.finish.mockImplementationOnce(async (_c, gameId: string, fence: (tx: Prisma.TransactionClient) => Promise<void>, options) => {
      expect(options.ownerSaved).toEqual(expect.arrayContaining([
        expect.objectContaining({ variantId: f.rowId, assetId: f.chosen }),
        expect.objectContaining({ variantId: f.secondRowId, assetId: f.secondCandidate }),
      ]));
      await db.$transaction(async tx => {
        await fence(tx);
        const approved = await tx.targetVariantAsset.findMany({ where: { id: { in: [f.rowId, f.secondRowId] } } });
        expect(approved).toHaveLength(2);
        expect(approved.every(row => row.status === "APPROVED")).toBe(true);
        await tx.generationJob.update({ where: { id: "job_" + gameId }, data: { currentStep: null, status: "DONE" } });
      });
    });
    await expect(f.turn()).resolves.toEqual({ pending: false });
    expect(await db.generationJob.findUniqueOrThrow({ where })).toMatchObject({ status: "DONE" });
    expect(await f.snapshot()).toEqual(f.before);
    expect(await f.ledger.audit(f.worldId)).toMatchObject({ committedMicroUsd: 3_440_000, reservedMicroUsd: 0 });
    expect(f.painter).not.toHaveBeenCalled();
    expect(mocks.judge).not.toHaveBeenCalled();
  });

  it("repairs an unreadable attempt below the ordinary maximum and waits to apply the saved sibling", async () => {
    const f = await fixture("synthetic-mixed-unreadable", "unreadable");
    const first = { hideId: hide.id, mode: "saved" as const, assetId: f.chosen, reason };
    const second = { hideId: secondHide.id, mode: "repair" as const, capMicroUsd: 400_000 };
    await stageOneHideOwnerRecovery(c, f.gameId, owner, [first, second]);
    const pin = await readOwnerHidePlan(db, f.gameId, "repair", f.secondRowId);
    const expectedKey = `${secondHide.id}:${secondHide.pose}:render:3`;
    expect(pin).toMatchObject({ hideId: secondHide.id, attemptsBefore: 2, choice: { mode: "repair", imageRequestKey: expectedKey } });
    mocks.paint.mockImplementationOnce(async (_c, _deps, input) => {
      expect(input.hide.id).toBe(secondHide.id);
      expect(input.ownerOneHideRepair).toBe(oneHideDigest(pin));
      await f.ledger.reserve(f.worldId, { scope: "image", requestKey: expectedKey, operationFingerprint: "exact-new", reserveMicroUsd: 150_000 });
      await f.ledger.settle(f.worldId, expectedKey, paid("synthetic-unreadable-new", 60_000));
      await db.targetVariantAsset.update({ where: { id: f.secondRowId }, data: { status: "GENERATED", attempts: 3,
        judgeJson: JSON.stringify({ ownerOneHideRepair: input.ownerOneHideRepair, reviewState: "pending-board-review" }) } });
      return { state: "generated" };
    });
    await expect(f.turn()).resolves.toEqual({ pending: true });
    expect((await db.targetVariantAsset.findUniqueOrThrow({ where: { id: f.rowId } })).status).toBe("FAILED");
    expect(mocks.finish).not.toHaveBeenCalled();

    mocks.judge.mockImplementationOnce(async (_c, _scene, deps, options) => {
      expect(options.onlyHideId).toBe(secondHide.id);
      const key = "synthetic-unreadable-exact-review";
      await deps.beforeSingleQuestion(key, 210_000);
      await f.ledger.reserve(f.worldId, { scope: "judge", requestKey: key, operationFingerprint: "one-answer", reserveMicroUsd: 210_000 });
      await f.ledger.settle(f.worldId, key, paid("synthetic-unreadable-review", 50_000));
      await db.targetVariantAsset.update({ where: { id: f.secondRowId }, data: {
        judgeJson: JSON.stringify({ ...receipt("acceptable"), ownerOneHideRepair: oneHideDigest(pin) }),
      } });
      return { state: "done" };
    });
    await expect(f.turn()).resolves.toEqual({ pending: true });
    expect((await db.targetVariantAsset.findUniqueOrThrow({ where: { id: f.rowId } })).status).toBe("FAILED");
    expect(mocks.finish).not.toHaveBeenCalled();

    mocks.finish.mockImplementationOnce(async (_c, gameId: string, fence: (tx: Prisma.TransactionClient) => Promise<void>, options) => {
      expect(options.ownerSaved).toMatchObject([{ variantId: f.rowId, assetId: f.chosen }]);
      await db.$transaction(async tx => {
        await fence(tx);
        expect(await tx.targetVariantAsset.count({ where: { targetInstance: { gameScene: { gameId } }, status: { in: ["APPROVED", "GENERATED"] } } })).toBe(27);
        await tx.generationJob.update({ where: { id: "job_" + gameId }, data: { currentStep: null, status: "DONE" } });
      });
    });
    await expect(f.turn()).resolves.toEqual({ pending: false });
    expect(await f.snapshot()).toEqual(f.before);
    expect(await f.ledger.audit(f.worldId)).toMatchObject({ committedMicroUsd: 3_550_000, reservedMicroUsd: 0 });
    expect(mocks.paint).toHaveBeenCalledTimes(1);
    expect(mocks.judge).toHaveBeenCalledTimes(1);
  });

  it("paints once, reviews the selected hide once, and returns to the hold on a refusal", async () => {
    const f = await fixture("synthetic-repair");
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, { mode: "repair", capMicroUsd: 390_000 })).rejects.toThrow("cap-too-low");
    await stageOneHideOwnerRecovery(c, f.gameId, owner, { mode: "repair", capMicroUsd: 500_000 });
    const pin = await readOwnerHidePlan(db, f.gameId, "repair", f.rowId);
    expect(pin?.choice.mode).toBe("repair");
    mocks.paint.mockImplementationOnce(async (_c, _deps, input) => {
      expect(input.ownerOneHideRepair).toBe(oneHideDigest(pin));
      const key = pin!.choice.mode === "repair" ? pin!.choice.imageRequestKey : "";
      await f.ledger.reserve(f.worldId, { scope: "image", requestKey: key, operationFingerprint: "exact-new", reserveMicroUsd: 150_000 });
      await f.ledger.settle(f.worldId, key, paid("synthetic-single-new", 60_000));
      await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { status: "GENERATED", attempts: 4,
        judgeJson: JSON.stringify({ ownerOneHideRepair: input.ownerOneHideRepair, reviewState: "pending-board-review" }) } });
      return { state: "generated" };
    });
    await expect(f.turn()).resolves.toEqual({ pending: true });
    mocks.judge.mockImplementationOnce(async (_c, _scene, deps, options) => {
      expect(options.onlyHideId).toBe(hide.id);
      const key = "synthetic-exact-review";
      await deps.beforeSingleQuestion(key, 210_000);
      await f.ledger.reserve(f.worldId, { scope: "judge", requestKey: key, operationFingerprint: "one-answer", reserveMicroUsd: 210_000 });
      await f.ledger.settle(f.worldId, key, paid("synthetic-one-review", 50_000));
      await expect(deps.beforeSingleQuestion("synthetic-second-review", 210_000)).rejects.toThrow("second-judgment-forbidden");
      await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { status: "FAILED" } });
      return { state: "retry" };
    });
    await expect(f.turn()).resolves.toEqual({ pending: false, attention: ONE_HIDE_FINAL_HOLD });
    await expect(f.turn()).resolves.toEqual({ pending: false });
    expect(await scheduledGenerationGames(c)).not.toContain(f.gameId);
    expect((await scheduledRecoveryGames(c)).games).not.toContain(f.gameId);
    await expect(runScheduledGeneration(c, f.gameId, 30_000, 270_000, true)).resolves.toMatchObject({ pending: false });
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, { mode: "repair", capMicroUsd: 500_000 })).rejects.toThrow();
    expect(mocks.paint).toHaveBeenCalledTimes(1);
    expect(mocks.judge).toHaveBeenCalledTimes(1);
    expect(mocks.finish).not.toHaveBeenCalled();
    expect(await f.snapshot()).toEqual(f.before);
    expect(await f.ledger.audit(f.worldId)).toMatchObject({ committedMicroUsd: 3_490_000, reservedMicroUsd: 0 });
  });

  it("stops before painting when an already approved appearance changes", async () => {
    const f = await fixture("synthetic-stale");
    await stageOneHideOwnerRecovery(c, f.gameId, owner, { mode: "repair", capMicroUsd: 500_000 });
    await db.targetVariantAsset.update({ where: { id: f.before[0]!.id }, data: { judgeJson: "{}" } });
    await expect(f.turn()).resolves.toEqual({ pending: false, attention: ONE_HIDE_FINAL_HOLD });
    expect(mocks.paint).not.toHaveBeenCalled();
    expect(mocks.judge).not.toHaveBeenCalled();
    expect((await f.ledger.audit(f.worldId)).committedMicroUsd).toBe(3_380_000);
  });

  it("does not admit an owner recovery against an already published world", async () => {
    const f = await fixture("synthetic-published", "refused");
    const published = { status: "READY", readyAt: new Date(), configJson: '{"fixture":"already published"}' };
    await db.game.update({ where: { id: f.gameId }, data: published });
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, [
      { hideId: hide.id, mode: "saved", assetId: f.chosen, reason },
      { hideId: secondHide.id, mode: "saved", assetId: f.secondCandidate, reason },
    ])).rejects.toThrow("world-ineligible");
    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).toMatchObject(published);
    expect(await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + f.gameId } })).toMatchObject({ status: "FAILED", currentStep: ONE_HIDE_HOLD });
    expect(mocks.finish).not.toHaveBeenCalled();
  });
});

import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyTestSchema } from "../../../lib/test-schema";
import { DbStorage } from "../../../infra/storage/db";
import { cropOf } from "../../../domain/scene/local-patch-hides";
import { KINGDOM_DETECTIVE_PATCH_BOARDS } from "../../../../content/detectives/kingdom/runtime-release";
import type { Container } from "../../container";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { sha256Bytes } from "../fixed-sprite";
import { ONE_HIDE_HOLD, ONE_HIDE_STEP, oneHideDigest, readOneHideRecord } from "../one-hide-owner-record";
import { stageOneHideOwnerRecovery } from "../one-hide-owner-recovery";
import { ONE_HIDE_FINAL_HOLD, tickOneHideOwnerRecovery } from "../one-hide-owner-worker";
import { runScheduledGeneration, scheduledGenerationGames, scheduledRecoveryGames, tickGeneration } from "../queue";
import { purchaseOnce } from "../paid-operation";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";

const mocks = vi.hoisted(() => ({ paint: vi.fn(), judge: vi.fn(), finish: vi.fn(), single: vi.fn(),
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
  return { ...actual, resolveLocalPatchBoardsForGame: async () => ({ boards: KINGDOM_DETECTIVE_PATCH_BOARDS }) };
});

const owner = "recovery-operator", other = "other-admin", parent = "synthetic-parent", identity = "synthetic-identity";
let directory: string, db: PrismaClient, c: Container;
const byteHash = sha256Bytes(mocks.storageBytes);
const selectedBoard = KINGDOM_DETECTIVE_PATCH_BOARDS[0]!;
const hide = selectedBoard.hides[0]!;
const receipt = (state: "retry" | "acceptable") => ({ reviewState: "board-review-complete", qualityDisposition: { state } });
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

async function fixture(gameId: string) {
  vi.clearAllMocks();
  const now = new Date(), childId = "child-" + gameId;
  await db.childProfile.create({ data: { id: childId, ownerId: parent, ageYears: 6, displayName: "Synthetic", identityAssetId: identity } });
  await db.game.create({ data: { id: gameId, childProfileId: childId, ownerId: parent, packageTier: "ONE_WORLD", paidAt: now,
    styleVersion: "local-patch-world-v1", status: "TARGETS_GENERATING", sceneCount: 9, searchLevel: "detectives" } });
  await db.order.create({ data: { id: "order-" + gameId, gameId, userId: parent, provider: "mock", packageTier: "ONE_WORLD",
    paymentStatus: "PAID", paidAt: now, amountAgorot: 3990 } });
  await db.generationJob.create({ data: { id: "job_" + gameId, gameId, status: "FAILED", currentStep: ONE_HIDE_HOLD, attempts: 96 } });
  const ids: string[] = [];
  const chosen = "ast_lp_" + oneHideDigest([gameId, hide.id, byteHash]).slice(0, 24);
  for (const [orderIndex, board] of KINGDOM_DETECTIVE_PATCH_BOARDS.entries()) {
    const sceneId = gameId + "-" + board.board;
    await db.gameScene.create({ data: { id: sceneId, gameId, sceneSlug: board.board, sceneVersion: 13, orderIndex } });
    for (const spot of board.hides) {
      const targetId = gameId + "-" + spot.id, rowId = "row-" + targetId, failed = spot.id === hide.id, raster = cropOf(spot);
      const assetId = failed ? chosen : "asset-" + targetId;
      await db.asset.create({ data: { id: assetId, ownerId: parent, visibility: "GAME", type: "TARGET_SPRITE", provider: "local-patch",
        providerRequestId: gameId, status: "READY", storagePath: "synthetic-art", mimeType: "image/png", costCents: 6,
        width: raster.width, height: raster.height } });
      await db.targetInstance.create({ data: { id: targetId, gameSceneId: sceneId, targetId: spot.targetId, targetType: "person",
        slotAId: "slot-a", slotBId: "slot-b", status: failed ? "FAILED" : "GENERATED", spriteAssetId: assetId } });
      await db.targetVariantAsset.create({ data: { id: rowId, targetInstanceId: targetId, variant: "A", slotId: "slot-a", assetId,
        attempts: 3, provider: "local-patch", status: failed ? "FAILED" : "GENERATED", judgeJson: JSON.stringify(receipt(failed ? "retry" : "acceptable")) } });
      ids.push(rowId);
    }
  }
  expect(ids).toHaveLength(27);
  const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c);
  await purchaseOnce({ ledger, store: new PrismaRetainedPurchaseStore(db) }, { worldId, requestKey: hide.id + ":" + hide.pose + ":render:1",
    scope: "image", operationFingerprint: "synthetic-paid", reserveMicroUsd: 150_000,
    buy: async () => ({ bytes: Buffer.from("synthetic paid answer"), evidence: paid(gameId + "-original", 60_000) }) });
  await ledger.importSettled(worldId, { scope: "image", operationFingerprint: "other-bills", evidence: paid(gameId + "-others", 3_320_000) });
  const rowId = "row-" + gameId + "-" + hide.id;
  const snapshot = () => db.targetVariantAsset.findMany({ where: { id: { in: ids.filter(id => id !== rowId) } }, orderBy: { id: "asc" } });
  const before = await snapshot();
  const painter = vi.fn(async () => ({ apiKey: "synthetic" } as never));
  const turn = () => tickOneHideOwnerRecovery(c, gameId, Date.now() + 270_000, painter);
  return { gameId, worldId, rowId, chosen, before, snapshot, ledger, painter, turn };
}

describe("admit and run only one exhausted hide", () => {
  it("lets only the dedicated owner reuse a paid drawing and protects every other result", async () => {
    const f = await fixture("synthetic-free");
    const jobId = "job_" + f.gameId, fairnessTimestamp = new Date(Date.now() - 10 * 60_000);
    await db.generationJob.update({ where: { id: jobId }, data: { nextEligibleAt: new Date(Date.now() + 60_000),
      lastServedAt: fairnessTimestamp, noProgressClaims: 6, noProgressSince: fairnessTimestamp } });
    expect(await scheduledGenerationGames(c)).not.toContain(f.gameId);
    expect((await scheduledRecoveryGames(c)).games).toContain(f.gameId);
    const selection = { mode: "saved" as const, assetId: f.chosen, reason: "The entire subject and its hands are intact." };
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
      expect(options.ownerSaved.assetId).toBe(f.chosen);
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

  it("paints once, reviews the selected hide once, and returns to the hold on a refusal", async () => {
    const f = await fixture("synthetic-repair");
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, { mode: "repair", capMicroUsd: 390_000 })).rejects.toThrow("cap-too-low");
    await stageOneHideOwnerRecovery(c, f.gameId, owner, { mode: "repair", capMicroUsd: 500_000 });
    const pin = await readOneHideRecord(db, f.gameId, "repair");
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
});

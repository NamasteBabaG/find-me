import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyTestSchema } from "../../../lib/test-schema";
import { DbStorage } from "../../../infra/storage/db";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../../domain/generation/single-visual-review";
import { parseGameConfig } from "../../../domain/game/config";
import { cropOf, maskForHide, type LocalPatchHide } from "../../../domain/scene/local-patch-hides";
import { KINGDOM_DETECTIVE_PATCH_BOARDS } from "../../../../content/detectives/kingdom/runtime-release";
import { detectiveSourceBoard } from "../../../../content/detectives/kingdom/source-release";
import { GET as getAsset } from "@/app/api/assets/[assetId]/route";
import { readAsset } from "../../asset.service";
import type { Container } from "../../container";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { sha256Bytes } from "../fixed-sprite";
import { ONE_HIDE_ACTION, ONE_HIDE_HOLD, ONE_HIDE_STEP, OWNER_HIDE_SET, oneHideDigest, oneHideKey, ownerHideSetKey,
  readOwnerHideBudgetGrant, readOwnerHidePlan, readOwnerHideSet } from "../one-hide-owner-record";
import { ONE_HIDE_AWAITING_OWNER, oneHideExhaustedStep } from "../one-hide-owner-hold";
import { oneHideOwnerOptions, oneHideSiblings, oneHideState, readOneHideOwnerCandidate, stageOneHideOwnerRecovery } from "../one-hide-owner-recovery";
import { ONE_HIDE_FINAL_HOLD, tickOneHideOwnerRecovery } from "../one-hide-owner-worker";
import { runScheduledGeneration, scheduledGenerationGames, scheduledRecoveryGames, tickGeneration } from "../queue";
import { purchaseOnce } from "../paid-operation";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";
import { pinParallelHides } from "../parallel-hide-release";
import { claimParallelPaintDispatch, parallelHidePurchaseLedger, setParallelPilotStopped } from "../parallel-hide-purchase-budget";

const mocks = vi.hoisted(() => ({ paint: vi.fn(), judge: vi.fn(), finish: vi.fn(), single: vi.fn(), birth: vi.fn(),
  routeContainer: vi.fn(), routeUser: vi.fn(), pilotDatasource: undefined as string | undefined, parallel: false,
  storageBytes: Buffer.from("synthetic-approved-path") }));
vi.mock("@/services/container", () => ({ getContainer: mocks.routeContainer }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/server/session", () => ({ currentUser: mocks.routeUser, isAdminEmail: (email?: string) => email === "other@example.invalid" }));
vi.mock("../../../lib/env", async importOriginal => ({
  ...await importOriginal<typeof import("../../../lib/env")>(),
  env: () => ({ APP_ENV: "qa", GENERATION_RECOVERY_OWNER_EMAIL: "owner@example.invalid", DATABASE_URL: mocks.pilotDatasource,
    LOCAL_PATCH_PARALLEL_HIDES: mocks.parallel ? "on" : "off" }),
  spendGuard: () => ({}), flag: () => false, adminEmails: () => [],
}));
vi.mock("../local-patch-hide", async importOriginal => ({
  ...await importOriginal<typeof import("../local-patch-hide")>(),
  runLocalPatchHide: mocks.paint, readShippedBoardArt: async () => mocks.storageBytes,
}));
vi.mock("../local-patch-board-review", () => ({ reviewLocalPatchBoard: mocks.judge }));
vi.mock("../local-patch-player", () => ({ finishLocalPatchGame: mocks.finish }));
vi.mock("../single-low-policy", () => ({ singleLowReviewAuthorization: mocks.single }));
vi.mock("../local-patch-geometry", () => ({ localPatchGeometry: async ({ hide, board }: {
  hide: LocalPatchHide; board: { width: number; height: number };
}) => ({ geometry: fixtureGeometry(hide, board) }) }));
vi.mock("../local-patch-publication-policy", async importOriginal => ({
  ...await importOriginal<typeof import("../local-patch-publication-policy")>(), hasLocalPatchPublicationPolicy: async () => true,
}));
vi.mock("../source-placement-release", async importOriginal => {
  const actual = await importOriginal<typeof import("../source-placement-release")>();
  return { ...actual, resolveLocalPatchBoardsForGame: async () => ({ boards: KINGDOM_DETECTIVE_PATCH_BOARDS }),
    sourceBodyBirthForHide: mocks.birth, isKingdomAlternate: () => false };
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

function fixtureGeometry(hide: LocalPatchHide, { width, height }: { width: number; height: number }) {
  const crop = cropOf(hide), mask = maskForHide(hide);
  const rect = { x: crop.left / width, y: crop.top / height, w: crop.width / width, h: crop.height / height };
  const hitRect = { x: (crop.left + mask.left + mask.width / 4) / width, y: (crop.top + mask.top + mask.height / 4) / height,
    w: mask.width / (2 * width), h: mask.height / (2 * height) };
  return { rect, hitRect, anchor: { x: hitRect.x + hitRect.w / 2, y: hitRect.y } };
}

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

async function seedPaidResends(gameId: string, variantId: string, failed: LocalPatchHide) {
  const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c);
  await pinParallelHides(db, gameId);
  const store = new PrismaRetainedPurchaseStore(db);
  mocks.parallel = true;
  try {
    for (const attempt of [1, 2, 3]) {
      const base = `${failed.id}:${failed.pose}:render:${attempt}`;
      for (const requestKey of [base, base + ":send:2"]) {
        const binding = { gameId, variantId, hideId: failed.id, targetId: failed.targetId, pose: failed.pose,
          attempt, requestKey, identitySha256: byteHash };
        await db.targetVariantAsset.update({ where: { id: variantId }, data: { status: "PENDING", attempts: attempt,
          judgeJson: JSON.stringify({ parallelPaint: { ...binding, wave: attempt } }) } });
        const submission = { worldId, requestKey, operationFingerprint: oneHideDigest([base]), wireFingerprint: oneHideDigest([requestKey]) };
        const result = await purchaseOnce({ ledger: parallelHidePurchaseLedger(c, ledger, binding), store }, {
          worldId, requestKey, scope: "image", operationFingerprint: submission.operationFingerprint, reserveMicroUsd: 150_000,
          authorizeDispatch: async end => {
            if (requestKey === base) await setParallelPilotStopped(c, gameId, true);
            return claimParallelPaintDispatch(c, binding, submission, async () => {}, end);
          },
          buy: async () => ({ bytes: Buffer.from(JSON.stringify({ submission })), evidence: paid(gameId + requestKey, 60_000) }),
        });
        expect(result.kind).toBe(requestKey === base ? "cancelled" : "bought");
        if (requestKey === base) await setParallelPilotStopped(c, gameId, false);
      }
    }
  } finally { mocks.parallel = false; }
  await db.targetVariantAsset.update({ where: { id: variantId }, data: { status: "FAILED", judgeJson: JSON.stringify(receipt("retry")) } });
}

async function fixture(gameId: string, second?: "refused" | "unreadable", parallelRetry = false) {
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
    const art = detectiveSourceBoard(board.board);
    await db.gameScene.create({ data: { id: sceneId, gameId, sceneSlug: board.board, sceneVersion: 13, orderIndex } });
    for (const spot of board.hides) {
      const targetId = gameId + "-" + spot.id, rowId = rowIdFor(spot.id), raster = cropOf(spot);
      const failed = failedHides.some(item => item.id === spot.id);
      const unreadableSecond = second === "unreadable" && spot.id === secondHide.id;
      const assetId = failed ? candidateFor(spot.id) : "asset-" + targetId;
      const geometry = fixtureGeometry(spot, art);
      await db.asset.create({ data: { id: assetId, ownerId: parent, visibility: "GAME", type: "TARGET_SPRITE", provider: "local-patch",
        providerRequestId: gameId, status: "READY", storagePath: "synthetic-art", mimeType: "image/png", costCents: 6,
        width: raster.width, height: raster.height } });
      await db.targetInstance.create({ data: { id: targetId, gameSceneId: sceneId, targetId: spot.targetId, targetType: "person",
        slotAId: "slot-a", slotBId: "slot-b", status: failed ? "FAILED" : "GENERATED", spriteAssetId: assetId } });
      await db.targetVariantAsset.create({ data: { id: rowId, targetInstanceId: targetId, variant: "A", slotId: "slot-a", assetId,
        attempts: unreadableSecond ? 2 : 3, provider: "local-patch", status: failed ? "FAILED" : "GENERATED",
        rectJson: JSON.stringify(geometry.rect), hitRectJson: JSON.stringify(geometry.hitRect), headAnchorJson: JSON.stringify(geometry.anchor),
        lastError: unreadableSecond ? "quality-unresolved: no usable review answer" : null,
        judgeJson: JSON.stringify(unreadableSecond ? unreadable : receipt(failed ? "retry" : "acceptable")) } });
      if (parallelRetry && failed) await seedPaidResends(gameId, rowId, spot);
      ids.push(rowId);
    }
  }
  expect(ids).toHaveLength(27);
  const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c);
  if (!parallelRetry) for (const failed of failedHides) {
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

async function seedOldRepairPlan(f: Awaited<ReturnType<typeof fixture>>, mode: "repair" | typeof OWNER_HIDE_SET) {
  const { job, rows, authoritySha256 } = await oneHideState(c, f.gameId);
  const row = rows.find(item => item.id === f.rowId)!;
  const world = await f.ledger.audit(f.worldId);
  const pinned = { gameId: f.gameId, jobId: job.id, operatorId: owner, ownerId: parent, identityAssetId: identity,
    identitySha256: byteHash, authoritySha256, siblingsSha256: oneHideSiblings(rows, new Set([row.id])),
    createdAtMs: Date.now(), baselineMicroUsd: world.committedMicroUsd, worldCapMicroUsd: world.capMicroUsd };
  const decision = { sceneId: row.targetInstance.gameSceneId, hideId: hide.id, variantId: row.id, targetId: row.targetInstanceId,
    initialRowSha256: oneHideDigest(row), attemptsBefore: row.attempts, choice: { mode: "repair" as const,
      extraCapMicroUsd: 400_000, imageRequestKey: `${hide.id}:${hide.pose}:render:${row.attempts + 1}` } };
  await db.auditLog.create({ data: { entityId: f.gameId, entityType: "Game", actorType: "ADMIN", actorId: owner,
    ...(mode === "repair" ? { id: oneHideKey(f.gameId, mode), action: ONE_HIDE_ACTION,
      metaJson: JSON.stringify({ version: "owner-one-hide/v1", ...pinned, ...decision }) }
      : { id: ownerHideSetKey(f.gameId), action: OWNER_HIDE_SET,
        metaJson: JSON.stringify({ version: OWNER_HIDE_SET, ...pinned, decisions: [decision] }) }) } });
  await db.generationJob.update({ where: { id: job.id }, data: { status: "QUEUED", currentStep: ONE_HIDE_STEP, lastError: mode } });
  const plan = await readOwnerHidePlan(db, f.gameId, "repair", row.id);
  if (plan?.choice.mode !== "repair") throw Error("Expected an authenticated synthetic legacy plan");
  return { plan, choice: plan.choice };
}

async function addUnknownCharge(f: Awaited<ReturnType<typeof fixture>>, settledDelta: number, reserveMicroUsd: number) {
  await f.ledger.importSettled(f.worldId, { scope: "judge", operationFingerprint: "earlier-bills",
    evidence: paid(f.gameId + "-earlier", settledDelta) });
  const prior = { scope: "judge" as const, requestKey: "earlier-unknown", operationFingerprint: "earlier-call", reserveMicroUsd };
  await f.ledger.recordUnknown(f.worldId, { ...prior, reason: "Synthetic unknown billing outcome" });
  return prior;
}

async function preparePlayerPublication(gameId: string) {
  const avatarId = `${gameId}-avatar`;
  await db.asset.create({ data: { id: avatarId, ownerId: parent, type: "AVATAR", visibility: "GAME", status: "READY",
    storagePath: "synthetic-art", mimeType: "image/png" } });
  await db.childProfile.update({ where: { id: `child-${gameId}` }, data: { avatarAssetId: avatarId } });
  return { ...c, secret: "synthetic-only", appUrl: "https://synthetic.invalid" };
}

describe("admit and run a complete owner recovery plan", () => {
  it("uses the verified parallel inventory for saved R4 recovery after every first send was cancelled", async () => {
    const f = await fixture("synthetic-owner-parallel-resends", undefined, true);
    const selection = { mode: "saved" as const, assetId: f.chosen, reason };
    const ledger = () => db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: f.worldId } });
    const before = await ledger();
    const action = "local-patch:parallel-paint-reservation/v1";
    const paidMarkers = await db.auditLog.findMany({ where: { entityId: f.gameId, action, metaJson: { contains: ":send:2" } } });
    expect(paidMarkers).toHaveLength(3);
    const ids = paidMarkers.map(r => r.id);
    // A paid-looking suffix, ledger and retained bill alone cannot establish
    // the game/variant/target binding if the corresponding markers are gone.
    await db.auditLog.updateMany({ where: { id: { in: ids } }, data: { action: "unrelated" } });
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, selection)).rejects.toThrow("no-settled-image-proof");
    const first = paidMarkers[0]!, meta = JSON.parse(first.metaJson!);
    for (const change of [{targetId:"other"}, {operationFingerprint:"a".repeat(64)}]) {
      await db.auditLog.update({ where: { id:first.id }, data: { action, metaJson:JSON.stringify({...meta,...change}) } });
      await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, selection)).rejects.toThrow("no-settled-image-proof");
    }
    expect(await readOwnerHideSet(db,f.gameId)).toBeNull();
    await db.auditLog.update({ where: { id:first.id }, data: { metaJson:first.metaJson } });
    await db.auditLog.updateMany({ where: { id: { in: ids } }, data: { action } });
    const publication = await preparePlayerPublication(f.gameId);
    await stageOneHideOwnerRecovery(c, f.gameId, owner, selection);
    const { finishLocalPatchGame } = await vi.importActual<typeof import("../local-patch-player")>("../local-patch-player");
    mocks.finish.mockImplementationOnce((_container, gameId, fence, options) => finishLocalPatchGame(publication, gameId, fence, options));
    expect(await f.turn()).toEqual({ pending:false });
    expect((await db.game.findUniqueOrThrow({ where: {id:f.gameId} })).status).toBe("READY");
    expect(await ledger()).toEqual(before);
    expect(f.painter).not.toHaveBeenCalled();
    expect(mocks.judge).not.toHaveBeenCalled();
  });
  it("refuses a six-dollar saved-only authorization for an enrolled four-dollar pilot", async () => {
    const f = await fixture("synthetic-pilot-owner-ceiling", "unreadable");
    await addUnknownCharge(f, 636_508, 150_000);
    await pinParallelHides(db, f.gameId);
    const auditCount = await ownerSubmissionCount(f.gameId);
    mocks.pilotDatasource = "postgresql://127.0.0.1/fixture?schema=qa_parallel_pilot";
    try {
      const decisions = [
        { hideId: hide.id, mode: "saved" as const, assetId: f.chosen, reason },
        { hideId: secondHide.id, mode: "saved" as const, assetId: f.secondCandidate, reason },
      ];
      await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, decisions, 6_000_000)).rejects.toThrow("world-cap-unavailable");
      expect(await ownerSubmissionCount(f.gameId)).toBe(auditCount);
      expect(await oneHideOwnerOptions(c, f.gameId, owner)).toBeNull();
    } finally { mocks.pilotDatasource = undefined; }
  });

  it("refuses to apply an existing wider owner recovery authorization inside the pilot", async () => {
    const f = await fixture("synthetic-pilot-owner-old-grant", "unreadable");
    await addUnknownCharge(f, 636_508, 150_000);
    await stageOneHideOwnerRecovery(c, f.gameId, owner, [
      { hideId: hide.id, mode: "saved", assetId: f.chosen, reason },
      { hideId: secondHide.id, mode: "saved", assetId: f.secondCandidate, reason },
    ], 6_000_000);
    await db.generationJob.update({ where: { id: `job_${f.gameId}` }, data: { status: "RUNNING" } });
    const plans = await readOwnerHideSet(db, f.gameId);
    const authorization = plans?.[0]?.budgetAuthorization?.authorizationSha256;
    if (!authorization) throw Error("Expected an existing synthetic authorization");
    const ledger = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: f.worldId } });
    const snapshot = JSON.parse(ledger.snapshotJson);
    expect(await readOwnerHideBudgetGrant(db, snapshot, authorization, 4_000_000)).toMatchObject({ capMicroUsd: 6_000_000, requests: [] });

    await pinParallelHides(db, f.gameId);
    mocks.pilotDatasource = "postgresql://127.0.0.1/fixture?schema=qa_parallel_pilot";
    try {
      await expect(readOwnerHideBudgetGrant(db, snapshot, authorization, 4_000_000)).rejects.toThrow("invalid budget ceiling");
    } finally { mocks.pilotDatasource = undefined; }
  });

  it("publishes all 27 appearances with two stored candidates above the old ceiling and zero new spend", async () => {
    const f = await fixture("synthetic-two-stored-above-ceiling", "unreadable");
    await addUnknownCharge(f, 636_508, 150_000);
    const ledgerWhere = { worldId: f.worldId };
    const ledgerBefore = await db.worldBudgetLedger.findUniqueOrThrow({ where: ledgerWhere });
    const snapshot = JSON.parse(ledgerBefore.snapshotJson);
    const decisions = [
      { hideId: hide.id, mode: "saved" as const, assetId: f.chosen, reason },
      { hideId: secondHide.id, mode: "saved" as const, assetId: f.secondCandidate, reason },
    ];
    const publicationContainer = await preparePlayerPublication(f.gameId);
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, decisions)).rejects.toThrow("world-cap-unavailable");
    expect(await ownerSubmissionCount(f.gameId)).toBe(0);
    await stageOneHideOwnerRecovery(c, f.gameId, owner, decisions, 5_000_000);
    const { finishLocalPatchGame } = await vi.importActual<typeof import("../local-patch-player")>("../local-patch-player");
    mocks.finish.mockImplementationOnce(async (_container, gameId, fence, options) => {
      const key = options.ownerBudgetAuthorizationSha256;
      expect(await readOwnerHideBudgetGrant(db, snapshot, key, 4_000_000)).toMatchObject({ capMicroUsd: 5_000_000, requests: [] });
      const changed = structuredClone(snapshot);
      changed.requests[0].operationFingerprint = "synthetic-unrelated-evidence";
      await expect(readOwnerHideBudgetGrant(db, changed, key, 4_000_000)).rejects.toThrow("budget baseline changed");
      const scoped = boardWizardBudgetOf(c, 1, {}, key);
      for (const scope of ["image", "judge"] as const) {
        await expect(scoped.reserve(f.worldId, { scope, requestKey: `forbidden-${scope}`,
          operationFingerprint: `synthetic-${scope}`, reserveMicroUsd: 1 })).rejects.toMatchObject({ code: "cap_exceeded" });
      }
      return finishLocalPatchGame(publicationContainer, gameId, fence, options);
    });
    const outcome = await f.turn();
    await mocks.finish.mock.results[0]?.value;
    expect(outcome).toEqual({ pending: false });
    const game = await db.game.findUniqueOrThrow({ where: { id: f.gameId } });
    expect(game.status).toBe("READY");
    expect(await db.targetVariantAsset.count({ where: { id: { in: [f.rowId, f.secondRowId] }, status: "APPROVED" } })).toBe(2);
    const sprites = parseGameConfig(game.configJson!).scenes.flatMap(scene => scene.targets.map(target => target.sprite));
    expect(sprites).toHaveLength(27);
    for (const sprite of sprites) {
      if (sprite.kind !== "image") throw Error("Every published appearance must use its image");
      const url = new URL(sprite.url, publicationContainer.appUrl);
      await expect(readAsset(publicationContainer, url.pathname.split("/").at(-1)!, {
        userId: null, isAdmin: false, signature: url.searchParams.get("s"), expires: url.searchParams.get("e"),
      })).resolves.toMatchObject({ buffer: mocks.storageBytes, cacheable: true });
    }
    expect(await db.worldBudgetLedger.findUniqueOrThrow({ where: ledgerWhere })).toEqual(ledgerBefore);
    expect(f.painter).not.toHaveBeenCalled();
    expect(mocks.judge).not.toHaveBeenCalled();
  });

  it("keeps a candidate private when another admin's GET overlaps the owner submission", async () => {
    const f = await fixture("synthetic-candidate-submission-race");
    const appUrl = "https://synthetic.invalid";
    const request = () => getAsset(new Request(`${appUrl}/api/assets/${f.chosen}`), {
      params: Promise.resolve({ assetId: f.chosen }),
    });
    mocks.routeContainer.mockReturnValue({ ...c, appUrl });
    mocks.routeUser.mockResolvedValue({ id: other, email: "other@example.invalid" });
    expect((await request()).status).toBe(404);

    let writer: Promise<void> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const reader = db.$extends({ query: { auditLog: { async findUnique({ args, query }) {
      const value = await query(args);
      if (args.where.id === ownerHideSetKey(f.gameId) && !value && !writer) {
        writer = stageOneHideOwnerRecovery(c, f.gameId, owner, { mode: "saved", assetId: f.chosen, reason });
        // A SQLite read transaction can hold the writer at commit. Allow the
        // GET to finish in that case, while exposing a split read on the old code.
        await Promise.race([writer, new Promise<void>(resolve => { timeout = setTimeout(resolve, 1_000); })]);
      }
      return value;
    } } } });
    mocks.routeContainer.mockReturnValue({ ...c, db: reader, appUrl });
    try {
      expect.soft((await request()).status).toBe(404);
      expect(writer).toBeDefined();
      await writer;
      expect(await db.generationJob.findUnique({ where: { id: `job_${f.gameId}` } })).toMatchObject({ currentStep: ONE_HIDE_STEP });
      expect((await request()).status).toBe(404);
    } finally {
      clearTimeout(timeout);
      await writer;
    }
  });

  it.each(["current", "legacy"])("keeps the replaced R4 candidate private when publishing a %s plan", async version => {
    const f = await fixture(`synthetic-replaced-candidate-${version}`);
    const publicationContainer = await preparePlayerPublication(f.gameId);
    const latestBytes = Buffer.from("synthetic replaced drawing");
    const latestId = "ast_lp_" + oneHideDigest([f.gameId, hide.id, sha256Bytes(latestBytes)]).slice(0, 24);
    const storagePath = `game/${latestId}.png`;
    const raster = cropOf(hide);
    await c.storage.put(storagePath, latestBytes, "image/png");
    await db.asset.create({ data: { id: latestId, ownerId: parent, visibility: "GAME", type: "TARGET_SPRITE", provider: "local-patch",
      providerRequestId: f.gameId, status: "READY", storagePath, mimeType: "image/png", costCents: 6,
      width: raster.width, height: raster.height } });
    const row = await db.targetVariantAsset.update({ where: { id: f.rowId }, data: {
      assetId: latestId, rejectedAssetIdsJson: JSON.stringify([f.chosen]),
    } });
    await db.targetInstance.update({ where: { id: row.targetInstanceId }, data: { spriteAssetId: latestId } });
    await stageOneHideOwnerRecovery(c, f.gameId, owner, { mode: "saved", assetId: f.chosen, reason });
    const where = { id: ownerHideSetKey(f.gameId) };
    const pinned = JSON.parse((await db.auditLog.findUniqueOrThrow({ where })).metaJson!);
    expect(pinned.decisions[0].candidateAssetIds).toHaveLength(2);
    expect(pinned.decisions[0].candidateAssetIds).toEqual(expect.arrayContaining([latestId, f.chosen]));
    if (version === "legacy") {
      delete pinned.decisions[0].candidateAssetIds;
      await db.auditLog.update({ where, data: { metaJson: JSON.stringify(pinned) } });
    }
    const { finishLocalPatchGame } = await vi.importActual<typeof import("../local-patch-player")>("../local-patch-player");
    mocks.finish.mockImplementationOnce((_c, gameId, fence, options) => finishLocalPatchGame(publicationContainer, gameId, fence, options));
    const outcome = await f.turn();
    await mocks.finish.mock.results[0]?.value;
    expect(outcome).toEqual({ pending: false });
    const game = await db.game.findUniqueOrThrow({ where: { id: f.gameId } });
    expect(game.status).toBe("READY");
    const sprite = parseGameConfig(game.configJson!).scenes.find(scene => scene.slug === selectedBoard.board)
      ?.targets.find(target => target.id === hide.targetId)?.sprite;
    expect(game.configJson).not.toContain(latestId);
    if (sprite?.kind !== "image") throw Error("Expected the published drawing");
    expect(new URL(sprite.url, publicationContainer.appUrl).pathname).toBe(`/api/assets/${f.chosen}`);

    mocks.routeContainer.mockReturnValue(publicationContainer);
    for (const viewer of [{ id: parent, email: "parent@example.invalid" }, { id: other, email: "other@example.invalid" }]) {
      mocks.routeUser.mockResolvedValue(viewer);
      const response = await getAsset(new Request(`${publicationContainer.appUrl}/api/assets/${latestId}`), {
        params: Promise.resolve({ assetId: latestId }),
      });
      expect.soft(response.status, viewer.id).toBe(404);
    }
    mocks.routeUser.mockResolvedValue(null);
    const published = await getAsset(new Request(new URL(sprite.url, publicationContainer.appUrl)), {
      params: Promise.resolve({ assetId: f.chosen }),
    });
    expect(published.status).toBe(200);
    expect(Buffer.from(await published.arrayBuffer())).toEqual(mocks.storageBytes);
  });

  it("refuses staging paid repair without an audit even with a bounded painter available", async () => {
    const f = await fixture("synthetic-disabled-paid-admission");
    const where = { id: `job_${f.gameId}` };
    const originalJob = await db.generationJob.findUniqueOrThrow({ where });
    await expect(stageOneHideOwnerRecovery(c, f.gameId, owner, [repairDecision(hide.id)]))
      .rejects.toThrow("paid-repairs-disabled");
    expect(await ownerSubmissionCount(f.gameId)).toBe(0);
    expect(await db.generationJob.findUniqueOrThrow({ where })).toEqual(originalJob);
  });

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

  it.each(["repair", OWNER_HIDE_SET] as const)("keeps a persisted %s repair from reserving even with a bounded painter", async mode => {
    const f = await fixture(`synthetic-disable-paid-worker-${mode.replaceAll("/", "-")}`);
    const { choice } = await seedOldRepairPlan(f, mode);
    const before = await f.ledger.audit(f.worldId);
    const requestKey = choice.imageRequestKey, store = new PrismaRetainedPurchaseStore(db);
    const dispatch = vi.fn(async () => ({ bytes: Buffer.from("synthetic answer"), evidence: paid("synthetic-new-image", 60_000) }));
    const painterCapability = vi.fn();
    f.painter.mockResolvedValueOnce({ apiKey: "synthetic", prepareBoundedRender: painterCapability } as never);
    mocks.paint.mockImplementationOnce(async () => {
      await purchaseOnce({ ledger: f.ledger, store }, { worldId: f.worldId, requestKey, scope: "image",
        operationFingerprint: "synthetic-old-approved-request", reserveMicroUsd: 150_000, buy: dispatch });
      return { state: "generated" };
    });
    try {
      const result = await f.turn();
      expect(await f.ledger.readRequest(f.worldId, requestKey)).toBeNull();
      expect(await f.ledger.audit(f.worldId)).toEqual(before);
      expect(dispatch).not.toHaveBeenCalled();
      expect(f.painter).not.toHaveBeenCalled();
      expect(mocks.judge).not.toHaveBeenCalled();
      expect(result).toEqual({ pending: false, attention: ONE_HIDE_FINAL_HOLD });
    } finally { mocks.paint.mockReset(); }
  });

  it.each(["before reservation", "after reservation", "after retaining the answer", "after a settlement timeout", "unknown charge", "late retained answer"])(
    "never reserves again and reconciles only the retained legacy painting after interruption %s", async checkpoint => {
      const f = await fixture(`synthetic-paint-resume-${checkpoint.replaceAll(" ", "-")}`);
      const { plan: pin, choice } = await seedOldRepairPlan(f, OWNER_HIDE_SET);
      const dispatch = vi.fn(async () => ({ bytes: Buffer.from("synthetic answer"), evidence: paid(`${f.gameId}-answer`, 60_000) }));
      const key = choice.imageRequestKey, store = new PrismaRetainedPurchaseStore(db);
      const request = { requestKey: key, scope: "image" as const,
        operationFingerprint: oneHideDigest("synthetic-frozen-recipe"), reserveMicroUsd: 150_000 };
      await db.generationJob.update({ where: { id: `job_${f.gameId}` }, data: { status: "RUNNING", updatedAt: new Date(0) } });
      await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { status: "PENDING", attempts: 4,
        judgeJson: JSON.stringify({ ...receipt("retry"), ownerOneHideRepair: oneHideDigest(pin) }) } });
      if (checkpoint !== "before reservation") await f.ledger.reserve(f.worldId, request);
      if (checkpoint === "unknown charge" || checkpoint === "late retained answer") await f.ledger.markUnknown(f.worldId, key, "Synthetic unknown charge");
      if (["after retaining the answer", "after a settlement timeout", "late retained answer"].includes(checkpoint)) {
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
      const painterCapability = vi.fn();
      f.painter.mockResolvedValueOnce({ apiKey: "synthetic", prepareBoundedRender: painterCapability } as never);
      mocks.paint.mockImplementationOnce(async (_c, deps, input) => {
        expect(input.ownerOneHideRepair).toBe(oneHideDigest(pin));
        expect(deps.prepareBoundedRender).toBeUndefined();
        const result = await purchaseOnce({ ledger: f.ledger, store }, { ...request, worldId: f.worldId, buy: dispatch });
        if (result.kind !== "bought") throw Error("Resumed painting must settle from its original key");
        await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { status: "GENERATED",
          judgeJson: JSON.stringify({ ownerOneHideRepair: input.ownerOneHideRepair, reviewState: "pending-board-review" }) } });
        return { state: "generated" };
      });
      if (checkpoint === "unknown charge" || checkpoint === "before reservation") {
        await expect(f.turn()).resolves.toEqual({ pending: false, attention: ONE_HIDE_FINAL_HOLD });
        expect(mocks.paint).not.toHaveBeenCalled();
        if (checkpoint === "before reservation") expect(await f.ledger.readRequest(f.worldId, key)).toBeNull();
      } else {
        await expect(f.turn()).resolves.toEqual({ pending: true });
        if (checkpoint === "after reservation") expect(mocks.paint).not.toHaveBeenCalled();
        else expect(await f.ledger.readRequest(f.worldId, key)).toMatchObject({ state: "settled" });
      }
      expect(dispatch).not.toHaveBeenCalled();
      expect((await db.targetVariantAsset.findUniqueOrThrow({ where: { id: f.rowId } })).attempts).toBe(4);
      mocks.paint.mockReset();
    });

  it("parks a persisted repair that has an image but would need a new review", async () => {
    const f = await fixture("synthetic-disable-paid-review");
    const { plan, choice } = await seedOldRepairPlan(f, "repair");
    const store = new PrismaRetainedPurchaseStore(db);
    const image = { worldId: f.worldId, requestKey: choice.imageRequestKey, scope: "image" as const,
      operationFingerprint: "synthetic-existing-paid-image", reserveMicroUsd: 150_000 };
    await purchaseOnce({ ledger: f.ledger, store }, { ...image, buy: async () =>
      ({ bytes: Buffer.from("synthetic paid image"), evidence: paid("synthetic-existing-paid", 60_000) }) });
    await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { status: "GENERATED", attempts: 4,
      judgeJson: JSON.stringify({ ownerOneHideRepair: oneHideDigest(plan), reviewState: "pending-board-review" }) } });
    const before = await f.ledger.audit(f.worldId);
    mocks.judge.mockImplementationOnce(async (_c, _input, deps) => {
      const requestKey = "synthetic-would-create-review";
      await deps.beforeSingleQuestion(requestKey, 210_000);
      await f.ledger.reserve(f.worldId, { requestKey, scope: "judge", operationFingerprint: "review", reserveMicroUsd: 210_000 });
      return { state: "pending" };
    });
    try {
      await expect(f.turn()).resolves.toEqual({ pending: false, attention: ONE_HIDE_FINAL_HOLD });
      expect(await f.ledger.audit(f.worldId)).toEqual(before);
      expect(mocks.judge).not.toHaveBeenCalled();
      expect(mocks.finish).not.toHaveBeenCalled();
    } finally { mocks.judge.mockReset(); }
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


  it("stops before publishing saved candidates when another approved appearance changes", async () => {
    const f = await fixture("synthetic-stale");
    await stageOneHideOwnerRecovery(c, f.gameId, owner, { mode: "saved", assetId: f.chosen, reason });
    await db.targetVariantAsset.update({ where: { id: f.before[0]!.id }, data: { judgeJson: "{}" } });
    await expect(f.turn()).resolves.toEqual({ pending: false, attention: ONE_HIDE_FINAL_HOLD });
    expect(mocks.paint).not.toHaveBeenCalled();
    expect(mocks.judge).not.toHaveBeenCalled();
    expect(mocks.finish).not.toHaveBeenCalled();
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

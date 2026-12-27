import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../../lib/test-schema";
import { DbStorage } from "../../../infra/storage/db";
import { localPatchBoardsForVersion } from "../../../domain/scene/local-patch-catalog";
import { installReleasedTimeTravel } from "../time-travel-bootstrap";
import { productionReviewReservesConfirmed } from "../structured-server-recovery";
import { confirmedImageReservation } from "../image-interruption-reservation";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { PENDING_IMAGE_LEASE_MS } from "../../../domain/generation/pending-image-lease";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from "../../../domain/generation/sunburst-painter";
import type { Container } from "../../container";
import { boardsOfWorlds } from "../../world-catalog.service";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { reconcilePendingLocalPatchImages } from "../local-patch-pending-image";
import { recoverLocalPatchImageInterruptions, localPatchBudgetReadyForPublication } from "../local-patch-interruption-recovery";
import { LocalPatchRetainedPurchaseStore, LocalPatchDeleted } from "../local-patch-lifecycle";
import { purchaseOnce, RETAINED_PURCHASE_VERSION, retainedPayloadDigest } from "../paid-operation";
import { LOCAL_PATCH_SUNBURST_PAINTER, pinLocalPatchPainter } from "../painter-release";
import { LOCAL_PATCH_LEAN_RELEASE, pinLeanRelease } from "../lean-release";
import { DUAL_VISUAL_REVIEW_V3, pinVisualReviewRelease } from "../visual-review-release";
import { pinWorldCostRule, WORLD_COST_RULE, WORLD_COST_RULE_CEILING_MICRO_USD } from "../world-cost-rule";

const policy = vi.hoisted(() => ({ kind: "from-birth" as string, version: 12 }));
vi.mock("../../../lib/env", () => ({ env: () => ({ APP_ENV: "qa", GENERATION_ENABLED: "on", STORAGE_PROVIDER: "db", LOCAL_PATCH_PROMPT_RELEASE: "v19" }) }));
// Authority/source hash verification has whole-world regressions of its own.
// These tests keep a qualified authority while exercising real DB/CAS/receipts.
vi.mock("../single-low-policy", () => ({ singleLowReviewAuthorization: async () => policy.kind === "none" ? null : ({
  kind: policy.kind, sceneVersion: policy.version, authorizationSha256: "b".repeat(64), identitySha256: "c".repeat(64),
}) }));
vi.mock("../detective-automatic-recovery", () => ({ detectiveAutomaticRecoveryQualified: async () => true }));
let db: PrismaClient, c: Container, directory: string;
const journey = new Set(boardsOfWorlds(["journey"]));
const sunburstCatalogs = (["journey", "kingdom", "time-travel"] as const).flatMap(world =>
  [12, 13].map(version => ({ world, version })));
beforeAll(async () => {
  directory = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-pending-image-")));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(directory, "test.db").replaceAll("\\", "/")}` } } });
  await applyTestSchema(db); c = { db, storage: new DbStorage(db), payment: { id: "mock" } } as unknown as Container;
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("No live provider in lease regressions"); }));
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); policy.kind = "from-birth"; policy.version = 12; });
afterAll(async () => {
  vi.unstubAllGlobals(); await db.$disconnect();
  if (path.dirname(directory) === realpathSync(tmpdir()) && path.basename(directory).startsWith("findme-pending-image-")) rmSync(directory, { recursive: true });
});
async function seed(id: string, count = 1, version = 12, options: {
  world?: "journey" | "kingdom" | "time-travel";
  attempt?: number;
  sunburst?: boolean;
  reserveMicroUsd?: number;
  placement?: { board: string; targetId: string };
} = {}) {
  policy.version = version;
  if (options.world === "time-travel") installReleasedTimeTravel();
  const selected = options.world === "kingdom" ? new Set(boardsOfWorlds(["kingdom"])) : journey;
  const boards = localPatchBoardsForVersion(version).filter(b =>
    options.world === "time-travel" ? b.board.startsWith("time-") : selected.has(b.board));
  expect(boards).toHaveLength(9);
  await db.user.create({ data: { id: "usr-" + id, email: id + "@example.invalid" } });
  await db.game.create({ data: { id, ownerId: "usr-" + id, packageTier: "ONE_WORLD", status: options.sunburst ? "DRAFT" : "TARGETS_GENERATING",
    styleVersion: "local-patch-world-v1", searchLevel: version === 13 ? "detectives" : "explorers", sceneCount: 9 } });
  if (options.sunburst) {
    await db.$transaction(async tx => {
      await pinVisualReviewRelease(tx, id, DUAL_VISUAL_REVIEW_V3);
      await pinLeanRelease(tx, id, LOCAL_PATCH_LEAN_RELEASE);
      await pinWorldCostRule(tx, id, WORLD_COST_RULE);
      await pinLocalPatchPainter(tx, id, LOCAL_PATCH_SUNBURST_PAINTER);
    });
    await db.game.update({ where: { id }, data: { status: "TARGETS_GENERATING", paidAt: new Date() } });
  }
  await db.order.create({ data: { id: "ord-" + id, gameId: id, userId: "usr-" + id, provider: "mock", packageTier: "ONE_WORLD", amountAgorot: 3900, paymentStatus: "PAID", paidAt: new Date() } });
  await db.generationJob.create({ data: { id: "job_" + id, gameId: id, status: "RUNNING", currentStep: "local-patch", attempts: 2 } });
  for (const [i, b] of boards.entries()) await db.gameScene.create({ data: { id: `sc-${id}-${b.board}`, gameId: id, sceneSlug: b.board, sceneVersion: version, orderIndex: i } });
  const budget = boardWizardBudgetOf(c), worldId = boardWizardWorldId(id);
  const placement = options.placement;
  const placements = placement
    ? boards.filter(board => board.board === placement.board).map(board => ({ board, hide: board.hides.find(hide => hide.targetId === placement.targetId)! }))
    : boards.slice(0, count).map(board => ({ board, hide: board.hides[0]! }));
  const attempts = options.attempt ?? 1;
  const requests = placements.map(({ hide }) => ({ requestKey: `${hide.id}:${hide.pose}:render:${attempts}`, scope: "image" as const,
    operationFingerprint: "a".repeat(64), reserveMicroUsd: options.reserveMicroUsd ?? 120_000 }));
  for (const [i, request] of requests.entries()) {
    const { board: b, hide: h } = placements[i]!;
    const slotAId = `${h.targetId}-A`, slotBId = `${h.targetId}-B`;
    await db.targetInstance.create({ data: { id: `tgt-${id}-${i}`, gameSceneId: `sc-${id}-${b.board}`, targetId: h.targetId, targetType: "child", slotAId, slotBId, status: "PENDING" } });
    await db.targetVariantAsset.create({ data: { id: `row-${id}-${i}`, targetInstanceId: `tgt-${id}-${i}`, variant: "A", slotId: slotAId, status: "PENDING", attempts, provider: "local-patch" } });
    await budget.reserve(worldId, request);
  }
  const claim = async (n: number) => {
    await db.generationJob.update({ where: { id: "job_" + id }, data: { status: "RUNNING", currentStep: "local-patch", attempts: n } });
    return async (tx: Prisma.TransactionClient) => {
      const result = await tx.generationJob.updateMany({ where: { id: "job_" + id, attempts: n, status: "RUNNING", currentStep: "local-patch" }, data: { currentStep: "local-patch" } });
      if (result.count !== 1) throw Error("claim lost");
    };
  };
  return { id, budget, worldId, requests, claim, store: new LocalPatchRetainedPurchaseStore(c, id, budget) };
}
const knownBill = (id: string) => ({ providerNamespace: "synthetic", providerRequestId: "req-" + id, usageId: "usage-" + id,
  rawUsage: { image_tokens: 1 }, model: "gpt-image-2", amountMicroUsd: 1000, costBasis: "conservative-upper-estimate" as const });
const dbError = (code = "P2028") => new Prisma.PrismaClientKnownRequestError("Synthetic transaction admission failure", { code, clientVersion: "test" });

describe("pending image ownership and conservative automatic continuation", () => {
  it.each([12,13])("recovers an unanswered first image in version %i only after a later full lease; keeps its bill and key closed", async version => {
    const f = await seed("missing-image-" + version, 1, version);
    vi.useFakeTimers({ toFake: ["Date"] }); const start = Date.now();
    expect(await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2))).toBe(0);
    vi.setSystemTime(start + PENDING_IMAGE_LEASE_MS + 1);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2))).toBe(0);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 3, await f.claim(3))).toBe(1);
    expect(await recoverLocalPatchImageInterruptions(c, f.id)).toBe(1);
    expect(await f.budget.audit(f.worldId)).toMatchObject({ reservedMicroUsd: 120000, settledMicroUsd: 0, capMicroUsd: 4000000, held: false });
    expect(await f.budget.readRequest(f.worldId, f.requests[0]!.requestKey)).toMatchObject({ state: "unknown", reserveMicroUsd: 120000 });
    const buy = vi.fn();
    expect(await purchaseOnce({ ledger: f.budget, store: f.store }, { worldId: f.worldId, ...f.requests[0]!, buy })).toMatchObject({ kind: "unresolved" });
    expect(buy).not.toHaveBeenCalled();
    expect(await localPatchBudgetReadyForPublication(f.budget, f.worldId, version, { reviewRecoveryV3: true })).toBe(true);
    await expect(f.budget.reserve(f.worldId, { ...f.requests[0]!, requestKey: "too-much", reserveMicroUsd: 3880001 })).rejects.toMatchObject({ code: "cap_exceeded" });
    expect(await f.budget.reserve(f.worldId, { ...f.requests[0]!, requestKey: f.requests[0]!.requestKey.replace(/:1$/, ":2") })).toMatchObject({ acquired: true });
    expect(await reconcilePendingLocalPatchImages(c, f.id, 4, await f.claim(4))).toBe(0);
  });
  it.each(sunburstCatalogs)("closes a $world v$version Sunburst reservation only after a later full lease", async ({ world, version }) => {
    const f = await seed(world + "-sunburst-pending-" + version, 1, version, {
      world, sunburst: true, reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD,
      ...(world === "journey" && version === 13 ? { placement: { board: "sydney", targetId: "hide-2" } } : {}),
    });
    const request = f.requests[0]!;
    if (world === "journey" && version === 13) expect(request.requestKey).toBe("sydney-detectives-hide-2:kneeling:render:1");
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    expect(await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2))).toBe(0);
    vi.setSystemTime(start + PENDING_IMAGE_LEASE_MS - 1);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 3, await f.claim(3))).toBe(0);
    expect(await f.budget.readRequest(f.worldId, request.requestKey)).toMatchObject({ state: "pending" });
    vi.setSystemTime(start + PENDING_IMAGE_LEASE_MS + 1);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 4, await f.claim(4))).toBe(1);
    expect(await recoverLocalPatchImageInterruptions(c, f.id)).toBe(0);
    expect(await f.budget.readContinuationApproval(f.worldId, request.requestKey)).toBeNull();
    await db.paymentEvent.create({ data: { id: "paid-" + f.id, providerEventId: "evt-" + f.id, orderId: "ord-" + f.id,
      provider: "mock", kind: "PAID", payloadJson: "{}" } });
    expect(await recoverLocalPatchImageInterruptions(c, f.id)).toBe(1);
    expect(await recoverLocalPatchImageInterruptions(c, f.id)).toBe(0);
    expect(await f.budget.readRequest(f.worldId, request.requestKey)).toMatchObject({ state: "unknown", reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD });
    expect(await productionReviewReservesConfirmed(db, f.id, [request.requestKey])).toBe(true);
    const { approvedSiblingReservations26 } = await import("../same-pixel-review");
    const target = { hideId: "other-hide", variantId: "other-row", imageSha256: "f".repeat(64) };
    expect(await approvedSiblingReservations26(db, f.id, target)).toBe(true);
    expect(await approvedSiblingReservations26(db, f.id, { ...target, hideId: request.requestKey.split(":")[0]! })).toBe(false);
    expect(await approvedSiblingReservations26(db, f.id, { ...target, variantId: `row-${f.id}-0` })).toBe(false);
    expect(await f.budget.audit(f.worldId)).toMatchObject({ reservedMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD,
      settledMicroUsd: 0, capMicroUsd: WORLD_COST_RULE_CEILING_MICRO_USD, held: false, pendingRequestKeys: [] });
    expect(await db.targetVariantAsset.findUnique({ where: { id: `row-${f.id}-0` } })).toMatchObject({ status: "FAILED", attempts: 1 });
    const buy = vi.fn();
    expect(await purchaseOnce({ ledger: f.budget, store: f.store }, { worldId: f.worldId, ...request, buy })).toMatchObject({ kind: "unresolved" });
    expect(buy).not.toHaveBeenCalled();
    expect(await localPatchBudgetReadyForPublication(f.budget, f.worldId, version, { reviewRecoveryV3: true })).toBe(true);
  });
  it.each([
    ["Sunburst-sized reservation without its painter pin", "journey-no-sunburst-pin", false, SUNBURST_IMAGE_RESERVE_MICRO_USD],
    ["legacy-sized reservation with a Sunburst painter pin", "journey-wrong-sunburst-reserve", true, 120_000],
  ] as const)("leaves a Journey %s pending", async (_case, id, sunburst, reserveMicroUsd) => {
    const f = await seed(id, 1, 13, {
      sunburst, reserveMicroUsd, placement: { board: "sydney", targetId: "hide-2" },
    });
    const countAuditRows = () => db.auditLog.count({ where: { entityId: f.id } });
    const auditRowsBefore = await countAuditRows();
    vi.useFakeTimers({ toFake: ["Date"] });
    expect(await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2))).toBe(0);
    vi.setSystemTime(Date.now() + PENDING_IMAGE_LEASE_MS + 1);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 3, await f.claim(3))).toBe(0);
    expect(await f.budget.readRequest(f.worldId, f.requests[0]!.requestKey)).toMatchObject({ state: "pending", reserveMicroUsd });
    expect(await countAuditRows()).toBe(auditRowsBefore);
  });
  it("does not infer abandonment from a rapid new claim or refreshed variant timestamps", async () => {
    const f = await seed("fresh-pending");
    expect(await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2))).toBe(0);
    for (const n of [3,4,5]) {
      await db.targetVariantAsset.update({ where: { id: "row-" + f.id + "-0" }, data: { lastError: null } });
      expect(await reconcilePendingLocalPatchImages(c, f.id, n, await f.claim(n))).toBe(0);
    }
    expect((await f.budget.readRequest(f.worldId, f.requests[0]!.requestKey))?.state).toBe("pending");
    expect(await db.auditLog.count({ where: { entityId: f.id } })).toBe(1);
  });
  it("requires every reserved first image to have its own unedited system evidence", async () => {
    const f = await seed("two-lost", 2, 12, { sunburst: true, reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD });
    const keys = f.requests.map(r => r.requestKey);
    vi.useFakeTimers({ toFake: ["Date"] });
    await db.paymentEvent.create({ data: { id: "paid-" + f.id, providerEventId: "evt-" + f.id, orderId: "ord-" + f.id,
      provider: "mock", kind: "PAID", payloadJson: "{}" } });
    expect(await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2))).toBe(0);
    vi.setSystemTime(Date.now() + PENDING_IMAGE_LEASE_MS + 1);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 3, await f.claim(3))).toBe(2);
    expect(await productionReviewReservesConfirmed(db, f.id, keys)).toBe(false);
    expect(await recoverLocalPatchImageInterruptions(c, f.id)).toBe(2);
    const confirmed = () => productionReviewReservesConfirmed(db, f.id, keys);
    expect(await confirmed()).toBe(true);
    const snapshot = (await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(f.worldId))!.snapshot;
    expect(await confirmedImageReservation(db, "foreign-game", snapshot, keys[0]!)).toBe(false);
    const wrong = structuredClone(snapshot);
    Object.assign(wrong.requests[0]!, { reserveMicroUsd: 120_000 });
    expect(await confirmedImageReservation(db, f.id, wrong, wrong.requests[0]!.requestKey)).toBe(false);
    const id = (await f.budget.readContinuationApproval(f.worldId, keys[1]!))!.approvalId;
    const { metaJson } = await db.auditLog.findUniqueOrThrow({ where: { id } });
    for (const data of [{ actorType: "ADMIN" }, { actorType: "SYSTEM", entityId: "another-game" },
      { entityId: f.id, metaJson: metaJson + " " }]) {
      await db.auditLog.update({ where: { id }, data });
      expect(await confirmed()).toBe(false);
    }
    await db.auditLog.update({ where: { id }, data: { metaJson } });
    expect(await confirmed()).toBe(true);
    await db.auditLog.delete({ where: { id } });
    expect(await confirmed()).toBe(false);
    expect(await f.budget.audit(f.worldId)).toMatchObject({ reservedMicroUsd: 300_000 });
  });
  it.each([2, 3])("does not authorize an extra paint after a lost attempt %i", async attempt => {
    const f = await seed("no-extra-" + attempt, 1, 12, { sunburst: true, attempt, reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD });
    const key = f.requests[0]!.requestKey;
    vi.useFakeTimers({ toFake: ["Date"] });
    expect(await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2))).toBe(0);
    vi.setSystemTime(Date.now() + PENDING_IMAGE_LEASE_MS + 1);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 3, await f.claim(3))).toBe(0);
    expect(await f.budget.readRequest(f.worldId, key)).toMatchObject({ state: "pending" });
    expect(await f.budget.readContinuationApproval(f.worldId, key)).toBeNull();
    expect(await productionReviewReservesConfirmed(db, f.id, [key])).toBe(false);
  });
  it.each([...sunburstCatalogs.map(row => ({ ...row, sunburst: true })),
    { world: "journey" as const, version: 12, sunburst: false }])(
    "replays a late answer before replacement on $world v$version Sunburst=$sunburst", async ({ world, version, sunburst }) => {
    const f = await seed(`late-kept-${world}-${version}-${sunburst}`, 1, version, sunburst ? {
      world, sunburst: true, reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD,
      ...(world === "journey" && version === 13 ? { placement: { board: "sydney", targetId: "hide-2" } } : {}),
    } : {});
    vi.useFakeTimers({ toFake: ["Date"] }); const start = Date.now();
    await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2));
    const bytes = Buffer.from("synthetic-paid-answer");
    await f.store.put(f.worldId, f.requests[0]!.requestKey, { version: RETAINED_PURCHASE_VERSION, worldId: f.worldId,
      ...f.requests[0]!, bytes, payloadSha256: retainedPayloadDigest(bytes), evidence: knownBill(f.id), unknownReason: null });
    vi.setSystemTime(start + PENDING_IMAGE_LEASE_MS + 1);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 3, await f.claim(3))).toBe(0);
    const buy = vi.fn();
    expect(await purchaseOnce({ ledger: f.budget, store: f.store }, { worldId: f.worldId, ...f.requests[0]!, buy })).toMatchObject({ kind: "bought", replayed: true });
    expect(buy).not.toHaveBeenCalled();
    expect(await f.budget.audit(f.worldId)).toMatchObject({ settledMicroUsd: 1000, reservedMicroUsd: 0 });
  });
  it("settles an authentic answer retained after closure and resumes only its exact accounting hold", async () => {
    const f = await seed("late-after-closure");
    vi.useFakeTimers({ toFake: ["Date"] }); const start = Date.now();
    await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2));
    vi.setSystemTime(start + PENDING_IMAGE_LEASE_MS + 1);
    await reconcilePendingLocalPatchImages(c, f.id, 3, await f.claim(3));
    const bytes = Buffer.from("real-retained-answer");
    await f.store.put(f.worldId, f.requests[0]!.requestKey, { version: RETAINED_PURCHASE_VERSION, worldId: f.worldId,
      ...f.requests[0]!, bytes, payloadSha256: retainedPayloadDigest(bytes), evidence: knownBill(f.id), unknownReason: null });
    await db.generationJob.update({ where: { id: "job_" + f.id }, data: { status: "FAILED", currentStep: "local-patch:needs-release",
      lastError: "local-patch: the world ledger is held; reconcile its unresolved charge before continuing" } });
    expect(await recoverLocalPatchImageInterruptions(c, f.id)).toBe(0);
    expect(await f.budget.audit(f.worldId)).toMatchObject({ settledMicroUsd: 1000, reservedMicroUsd: 0, held: false });
    expect(await db.generationJob.findUnique({ where: { id: "job_" + f.id } })).toMatchObject({ status: "QUEUED", currentStep: "local-patch" });
    expect(await db.targetVariantAsset.findUnique({ where: { id: "row-" + f.id + "-0" } })).toMatchObject({ attempts: 1, status: "PENDING" });
  });
  it("does not trust an operator-edited observation", async () => {
    const f = await seed("edited-observation");
    await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2));
    await db.auditLog.updateMany({ where: { entityId: f.id }, data: { actorType: "ADMIN" } });
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + PENDING_IMAGE_LEASE_MS + 1);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 3, await f.claim(3))).toBe(0);
    expect((await f.budget.readRequest(f.worldId, f.requests[0]!.requestKey))?.state).toBe("pending");
  });
  it("keeps the existing bound of two replacements and all three unknown holds", async () => {
    const f = await seed("bounded-pending", 3);
    vi.useFakeTimers({ toFake: ["Date"] }); const start = Date.now();
    await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2));
    vi.setSystemTime(start + PENDING_IMAGE_LEASE_MS + 1);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 3, await f.claim(3))).toBe(3);
    expect(await recoverLocalPatchImageInterruptions(c, f.id)).toBe(2);
    expect(await f.budget.audit(f.worldId)).toMatchObject({ reservedMicroUsd: 360000, capMicroUsd: 4000000, held: true });
  });
  it.each(["historical", "none"])("leaves %s authority unchanged", async kind => {
    const f = await seed("policy-" + kind); policy.kind = kind;
    expect(await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2))).toBe(0);
    expect(await db.auditLog.count({ where: { entityId: f.id } })).toBe(0);
  });
  it("cannot create an observation after losing the claim", async () => {
    const f = await seed("lost-claim"), oldFence = await f.claim(2); await f.claim(3);
    await expect(reconcilePendingLocalPatchImages(c, f.id, 2, oldFence)).rejects.toThrow("claim lost");
    expect(await db.auditLog.count({ where: { entityId: f.id } })).toBe(0);
  });
  it("cannot continue a refunded order", async () => {
    const f = await seed("refunded-pending");
    await reconcilePendingLocalPatchImages(c, f.id, 2, await f.claim(2));
    await db.order.update({ where: { id: "ord-" + f.id }, data: { paymentStatus: "REFUNDED", refundedAt: new Date() } });
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + PENDING_IMAGE_LEASE_MS + 1);
    expect(await reconcilePendingLocalPatchImages(c, f.id, 3, await f.claim(3))).toBe(0);
    expect((await f.budget.readRequest(f.worldId, f.requests[0]!.requestKey))?.state).toBe("pending");
  });
});

describe("parallel database admission keeps the paid answer in memory until retained", () => {
  it.each(["P2028", "P2024", "P2034", "P1008"])("retries only the same immutable put after %s, with one provider purchase", async code => {
    const f = await seed("retention-" + code), original = db.$transaction.bind(db);
    const tx = vi.spyOn(db, "$transaction"); tx.mockRejectedValueOnce(dbError(code));
    tx.mockImplementation(original as typeof db.$transaction);
    const buy = vi.fn(async () => ({ bytes: Buffer.from("paid-once"), evidence: knownBill(f.id) }));
    const key = { ...f.requests[0]!, requestKey: "fresh-paid-answer" };
    expect(await purchaseOnce({ ledger: f.budget, store: f.store }, { worldId: f.worldId, ...key, buy })).toMatchObject({ kind: "bought" });
    expect(buy).toHaveBeenCalledTimes(1); expect(tx).toHaveBeenCalledTimes(2);
    expect((await f.store.get(f.worldId, key.requestKey))?.bytes.toString()).toBe("paid-once");
  });
  it("does not retry a socket timeout inside the receipt transaction", async () => {
    const f = await seed("retention-inside"), original = db.$transaction.bind(db);
    const tx = vi.spyOn(db, "$transaction");
    tx.mockImplementationOnce((async (work: (client: Prisma.TransactionClient) => Promise<void>) =>
      original(async client => { await work(client); throw dbError("P1008"); })) as unknown as typeof db.$transaction);
    tx.mockImplementation(original as typeof db.$transaction);
    const buy = vi.fn(async () => ({ bytes: Buffer.from("not-committed"), evidence: knownBill(f.id) }));
    const key = { ...f.requests[0]!, requestKey: "inside-image" };
    await expect(purchaseOnce({ ledger: f.budget, store: f.store }, { worldId: f.worldId, ...key, buy })).rejects.toMatchObject({ code: "P1008" });
    expect(tx).toHaveBeenCalledTimes(2); // one write, one read to check for a lost acknowledgement
    expect(await f.store.get(f.worldId, key.requestKey)).toBeNull();
    expect(buy).toHaveBeenCalledTimes(1);
  });
  it.each(["P2028", "P1008"])("a lost commit acknowledgement (%s) replays the identical retained bytes", async code => {
    const f = await seed("retention-ack-" + code), original = db.$transaction.bind(db);
    const tx = vi.spyOn(db, "$transaction");
    tx.mockImplementationOnce((async (...args: Parameters<typeof db.$transaction>) => { await original(...args); throw dbError(code); }) as unknown as typeof db.$transaction);
    tx.mockImplementation(original as typeof db.$transaction);
    const buy = vi.fn(async () => ({ bytes: Buffer.from("kept-before-ack"), evidence: knownBill(f.id) }));
    expect(await purchaseOnce({ ledger: f.budget, store: f.store }, { worldId: f.worldId, ...f.requests[0]!, requestKey: "ack-image", buy })).toMatchObject({ kind: "bought" });
    expect(buy).toHaveBeenCalledTimes(1); expect(tx).toHaveBeenCalledTimes(2);
  });
  it("is bounded after three storage failures and never rebuys the reserved key", async () => {
    const f = await seed("retention-limit"), tx = vi.spyOn(db, "$transaction").mockRejectedValue(dbError());
    const buy = vi.fn(async () => ({ bytes: Buffer.from("paid-but-not-kept"), evidence: knownBill(f.id) }));
    const key = { ...f.requests[0]!, requestKey: "limited-image" };
    await expect(purchaseOnce({ ledger: f.budget, store: f.store }, { worldId: f.worldId, ...key, buy })).rejects.toMatchObject({ code: "P2028" });
    expect(tx).toHaveBeenCalledTimes(3); tx.mockRestore();
    expect(await purchaseOnce({ ledger: f.budget, store: f.store }, { worldId: f.worldId, ...key, buy })).toMatchObject({ kind: "in-progress" });
    expect(buy).toHaveBeenCalledTimes(1);
  });
  it("retains an already returned image across a conflict after the purchase deadline", async () => {
    const f = await seed("retention-late"), original = db.$transaction.bind(db);
    const store = new LocalPatchRetainedPurchaseStore(c, f.id, f.budget, Date.now() - 10_000);
    const tx = vi.spyOn(db, "$transaction").mockRejectedValueOnce(dbError("P2034"));
    tx.mockImplementation(original as typeof db.$transaction);
    const buy = vi.fn(async () => ({ bytes: Buffer.from("late-answer"), evidence: knownBill(f.id) }));
    const key = { ...f.requests[0]!, requestKey: "late-image" };
    expect(await purchaseOnce({ ledger: f.budget, store }, { worldId: f.worldId, ...key, buy })).toMatchObject({ kind: "bought" });
    expect(tx).toHaveBeenCalledTimes(2);
    expect(buy).toHaveBeenCalledOnce();
    expect((await store.get(f.worldId, key.requestKey))?.bytes.toString()).toBe("late-answer");
  });
  it("does not retry past the request's retention deadline", async () => {
    const f = await seed("retention-deadline"), original = db.$transaction.bind(db);
    vi.useFakeTimers({ toFake: ["Date"] }); const start = Date.now();
    const tx = vi.spyOn(db, "$transaction");
    tx.mockImplementationOnce((async () => { vi.setSystemTime(start + 10001); throw dbError(); }) as unknown as typeof db.$transaction);
    tx.mockImplementation(original as typeof db.$transaction);
    const store = new LocalPatchRetainedPurchaseStore(c, f.id, f.budget, start + 10000);
    const buy = vi.fn(async () => ({ bytes: Buffer.from("paid-once-before-deadline"), evidence: knownBill(f.id) }));
    await expect(purchaseOnce({ ledger: f.budget, store }, { worldId: f.worldId, ...f.requests[0]!, requestKey: "deadline-image", buy })).rejects.toMatchObject({ code: "P2028" });
    expect(tx).toHaveBeenCalledTimes(1); expect(buy).toHaveBeenCalledTimes(1);
  });
  it("rechecks deletion on the retry and records the bill without retaining child bytes", async () => {
    const f = await seed("retention-delete"), original = db.$transaction.bind(db);
    const tx = vi.spyOn(db, "$transaction");
    tx.mockImplementationOnce((async () => { await db.game.update({ where: { id: f.id }, data: { status: "DELETED", deletedAt: new Date() } }); throw dbError(); }) as unknown as typeof db.$transaction);
    tx.mockImplementation(original as typeof db.$transaction);
    const buy = vi.fn(async () => ({ bytes: Buffer.from("must-not-be-kept"), evidence: knownBill(f.id) }));
    const key = { ...f.requests[0]!, requestKey: "deleted-image" };
    await expect(purchaseOnce({ ledger: f.budget, store: f.store }, { worldId: f.worldId, ...key, buy })).rejects.toBeInstanceOf(LocalPatchDeleted);
    expect(buy).toHaveBeenCalledTimes(1); expect(await f.store.get(f.worldId, key.requestKey)).toBeNull();
    expect((await f.budget.readRequest(f.worldId, key.requestKey))?.state).toBe("settled");
  });
});

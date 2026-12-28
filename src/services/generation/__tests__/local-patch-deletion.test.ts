import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../../lib/test-schema";
import { DbStorage } from "../../../infra/storage/db";
import { LOCAL_PATCH_SCENE_VERSION } from "../../../../content/scenes/local-patch-release";
import { PrismaRetainedPurchaseStore, retainedPurchaseKey } from "../../../infra/db/prisma-retained-purchase-store";
import { QA_FLOWERS_SHA256, registeredPrimary } from "../../../../content/detectives/spare-release";
import { LOCAL_PATCH_MAX_ATTEMPTS } from "../../../domain/scene/local-patch-attempts";
import { JOURNEY_WALL_PROVIDER_RETRY_KEY } from "../../../domain/generation/journey-source-head";
import { buyLocalPatch, localPatchRenderPolicySha256 } from "../../../infra/generation/openai-local-patch";
import type { Container } from "../../container";
import { deleteGame, updateGift } from "../../game.service";
import { LOCAL_PATCH_STYLE, localPatchPrivateInventory } from "../local-patch-world";
import { runLocalPatchHide, type LocalPatchHideDeps } from "../local-patch-hide";
import { LocalPatchDeleted } from "../local-patch-lifecycle";
import { seedAdminAlertNotification, expectAdminAlertPurged, expectAdminAlertUnchanged } from "../../__tests__/admin-alert-deletion-fixture";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { JOURNEY_SUNBURST_TAIL_ACTION } from "../../../domain/generation/journey-sunburst-tail";
import { QA_FIVE_COMPLETION_ACTION, qaFiveCompletionId } from "../../../domain/generation/qa-five-dollar-completion";
import { QA_SUNBURST_TAIL_COMPLETION_ACTION, qaSunburstTailCompletionId } from "../../../domain/generation/qa-sunburst-tail-completion";
import { ONE_HIDE_ACTION, ONE_HIDE_HOLD, ONE_HIDE_REVIEW_ACTION, ONE_HIDE_STEP, OWNER_HIDE_SET, oneHideDigest, oneHideKey, oneHideReviewId, ownerHideSetKey, readOwnerHidePlan } from "../one-hide-owner-record";
import { OWNER_ART_ACTION, OWNER_ART_DECIDED, OWNER_ART_REQUEST_ATTEMPT } from "../owner-art-choice-record";
import { OWNER_SHEET_ACTION, OWNER_SHEET_DECIDED } from "../owner-sheet-record";
import { OWNER_ART_SHOT_ACTION } from "../player-art-final-receipt";
import { purchaseOnce } from "../paid-operation";
import { LOCAL_PATCH_TEST_BOARD, bill, boardPng, clearWorld, paintedCrop, paintedOk, reply, seedApprovedGame } from "./local-patch-fixtures";

const fakes = vi.hoisted(() => ({ testers: [] as string[] }));
vi.mock("../../../lib/env", () => ({
  env: () => ({ APP_ENV: "qa", GENERATION_ENABLED: "on", GENERATION_DAILY_CENTS: 0,
    GENERATION_PROVIDER: "openai", GENERATION_MODEL: "gpt-image-2", GENERATION_QUALITY: "medium", OPENAI_API_KEY: "synthetic-never-live" }),
  spendGuard: () => ({ appEnv: "qa", realGeneration: true, testers: fakes.testers }),
  flag: () => false, adminEmails: () => [],
}));

const BOARD = LOCAL_PATCH_TEST_BOARD, HIDE = BOARD.hides[1]!;
const renderKey = `${HIDE.id}:${HIDE.pose}:render:1`, judgeKey = `${HIDE.id}:${HIDE.pose}:judge:1`;
let scratch: string, scratchRoot: string, db: PrismaClient, c: Container;
beforeAll(async () => {
  scratchRoot = realpathSync(tmpdir());
  scratch = realpathSync(mkdtempSync(path.join(scratchRoot, "findme-local-patch-deletion-")));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "delete.sqlite").split(path.sep).join("/")}` } } });
  await applyTestSchema(db);
  c = { db, storage: new DbStorage(db), secret: "test-secret", appUrl: "http://localhost:3000" } as unknown as Container;
}, 180_000);
afterAll(async () => {
  await db.$disconnect();
  if (path.dirname(scratch) === scratchRoot && path.basename(scratch).startsWith("findme-local-patch-deletion-")) {
    rmSync(scratch, { recursive: true, force: true });
  }
});
beforeEach(async () => {
  fakes.testers = []; c.adminEmails = [];
  await db.shareLink.deleteMany({});
  await clearWorld(db);
});

async function seed() {
  const seeded = await seedApprovedGame(c, db, { styleVersion: LOCAL_PATCH_STYLE, status: "TARGETS_GENERATING", withJob: true,
    scenes: [{ slug: BOARD.board, version: LOCAL_PATCH_SCENE_VERSION }] });
  fakes.testers.push(seeded.email);
  return seeded;
}
function worker(overrides: Partial<LocalPatchHideDeps> = {}): LocalPatchHideDeps {
  return { renderPolicySha256: "p".repeat(64), readBoardArt: async () => boardPng(),
    render: async ({ stylePng }) => paintedOk(await paintedCrop(stylePng, HIDE), bill("req-render-delete")),
    judge: async () => reply(), ...overrides };
}
const run = (gameId: string, deps = worker()) => runLocalPatchHide(c, deps, { gameId, board: BOARD, hide: HIDE });
const remove = (gameId: string, userId: string) => deleteGame(c, gameId, { type: "USER", id: userId }, userId);

describe("local-patch deletion through the owner/admin game action", () => {
  it.each(["owner-one-hide/v1", OWNER_HIDE_SET] as const)("purges exact %s image and judge replies after a bought repair fails to publish", async version => {
    const { gameId, userId } = await seed();
    await run(gameId);
    const target = await db.targetVariantAsset.findFirstOrThrow({ include: { targetInstance: true } });
    const worldId = boardWizardWorldId(gameId), store = new PrismaRetainedPurchaseStore(db), ledger = boardWizardBudgetOf(c);
    const imageRequestKey = `${HIDE.id}:${HIDE.pose}:render:4`;
    const reviewKey = "synthetic-owner-review:exact-request";
    const hash = "a".repeat(64);
    const detachedCandidate = "synthetic-detached-owner-candidate";
    const candidateStoragePath = `game/${detachedCandidate}.png`;
    if (version === OWNER_HIDE_SET) {
      await c.storage.put(candidateStoragePath, Buffer.from("synthetic owner candidate"), "image/png");
      await db.asset.create({ data: { id: detachedCandidate, ownerId: userId, type: "TARGET_SPRITE", visibility: "GAME", status: "READY",
        provider: "local-patch", providerRequestId: gameId, storagePath: candidateStoragePath, mimeType: "image/png" } });
    }
    const decision = { sceneId: target.targetInstance.gameSceneId, hideId: HIDE.id, variantId: target.id, targetId: target.targetInstanceId,
      initialRowSha256: hash, attemptsBefore: 3, choice: { mode: "repair", imageRequestKey, extraCapMicroUsd: 400_000 },
      ...(version === OWNER_HIDE_SET ? { candidateAssetIds: [detachedCandidate] } : {}) };
    const shared = { version, gameId, jobId: `job_${gameId}`, operatorId: "synthetic-operator", ownerId: userId,
      identityAssetId: `ast-sheet-${gameId}`, identitySha256: hash, authoritySha256: hash, siblingsSha256: hash,
      createdAtMs: Date.now(), baselineMicroUsd: (await ledger.audit(worldId)).committedMicroUsd, worldCapMicroUsd: 4_000_000 };
    const planId = version === OWNER_HIDE_SET ? ownerHideSetKey(gameId) : oneHideKey(gameId, "repair");
    const reviewId = oneHideReviewId(gameId, version === OWNER_HIDE_SET ? target.id : undefined);
    await db.auditLog.create({ data: { id: planId, actorType: "ADMIN", actorId: shared.operatorId, entityType: "Game", entityId: gameId,
      action: version === OWNER_HIDE_SET ? OWNER_HIDE_SET : ONE_HIDE_ACTION,
      metaJson: JSON.stringify(version === OWNER_HIDE_SET ? { ...shared, decisions: [decision] } : { ...shared, ...decision }) } });
    const plan = await readOwnerHidePlan(db, gameId, "repair", target.id);
    expect(plan).not.toBeNull();
    await db.auditLog.create({ data: { id: reviewId, actorType: "SYSTEM", action: ONE_HIDE_REVIEW_ACTION, entityType: "Game", entityId: gameId,
      metaJson: JSON.stringify({ plan: oneHideDigest(plan), key: reviewKey }) } });
    await db.generationJob.update({ where: { id: shared.jobId }, data: { status: "RUNNING", currentStep: ONE_HIDE_STEP, lastError: OWNER_HIDE_SET } });
    for (const [scope, requestKey] of [["image", imageRequestKey], ["judge", reviewKey]] as const) {
      await purchaseOnce({ ledger, store }, { worldId, requestKey, scope, operationFingerprint: `synthetic-${scope}`,
        reserveMicroUsd: 150_000, buy: async () => ({ bytes: Buffer.from(`synthetic ${scope} reply`), evidence: bill(`req-${scope}-owner-delete`) }) });
      expect(await store.get(worldId, requestKey)).not.toBeNull();
    }
    await db.generationJob.update({ where: { id: shared.jobId }, data: { status: "FAILED", currentStep: ONE_HIDE_HOLD, lastError: "synthetic publish failure" } });
    const before = await ledger.audit(worldId);

    expect(await remove(gameId, userId)).toBe(true);
    expect(await store.get(worldId, imageRequestKey)).toBeNull();
    expect(await store.get(worldId, reviewKey)).toBeNull();
    expect(await db.auditLog.findMany({ where: { id: { in: [planId, reviewId] } }, select: { metaJson: true } })).toEqual([{ metaJson: null }, { metaJson: null }]);
    if (version === OWNER_HIDE_SET) {
      expect(await db.asset.findUnique({ where: { id: detachedCandidate } })).toMatchObject({ status: "DELETED" });
      expect(await db.fileBlob.findUnique({ where: { key: candidateStoragePath } })).toBeNull();
    }
    expect(await ledger.audit(worldId)).toEqual(before);
  });

  it("redacts only the deleted game's repair and release evidence while preserving both ledgers and another game's evidence", async () => {
    const { gameId, userId } = await seed();
    await run(gameId);
    const other = await seedApprovedGame(c, db, { gameId: "other-pilot-game", styleVersion: LOCAL_PATCH_STYLE,
      status: "TARGETS_GENERATING", withJob: true, scenes: [{ slug: BOARD.board, version: LOCAL_PATCH_SCENE_VERSION }] });
    const actions = ["local-patch:quality-pilot", "local-patch:quality-pilot:review-requeued", "local-patch:extra-attempt", "local-patch:partial-release",
      "local-patch:legacy-head-source-corrected", "local-patch:qa-guided-repair-context", "local-patch:visible-head-policy-corrected", "local-patch:retained-normal-head-restored", JOURNEY_SUNBURST_TAIL_ACTION,
      QA_FIVE_COMPLETION_ACTION, QA_SUNBURST_TAIL_COMPLETION_ACTION];
    const auditId = (prefix: string, entityId: string, index: number) => actions[index] === QA_FIVE_COMPLETION_ACTION ? qaFiveCompletionId(entityId)
      : actions[index] === QA_SUNBURST_TAIL_COMPLETION_ACTION ? qaSunburstTailCompletionId(entityId) : `pilot-${prefix}-${index}`;
    for (const [prefix, entityId] of [["deleted", gameId], ["retained", other.gameId]] as const) {
      for (const [index, action] of actions.entries()) await db.auditLog.create({ data: {
        id: auditId(prefix, entityId, index), actorType: "SYSTEM", action, entityType: "Game", entityId,
        metaJson: JSON.stringify({ previousJudgeJson: JSON.stringify({ raw: "Private child face assessment", hide: `${prefix}-hide` }) }),
      } });
    }
    await db.auditLog.create({ data: { id: "unrelated-pilot-audit", actorType: "SYSTEM", action: "other:metadata",
      entityType: "Game", entityId: gameId, metaJson: '{"accounting":"retained"}' } });
    await db.auditLog.create({ data: { id: "other-entity-pilot-audit", actorType: "SYSTEM", action: actions[0]!,
      entityType: "Asset", entityId: gameId, metaJson: '{"unrelatedEntity":true}' } });
    const finance = await import('../qa-five-dollar-completion'), tail = await import('../qa-sunburst-tail-completion');
    for (const [id, reader] of [[qaFiveCompletionId(gameId), finance.readQaFiveCompletionBudget],
      [qaSunburstTailCompletionId(gameId), tail.readQaSunburstTailCompletionBudget]] as const) {
      const authority = await db.auditLog.findUniqueOrThrow({ where: { id } });
      await db.auditLog.update({ where: { id }, data: { metaJson: null } });
      await expect(reader(c, boardWizardWorldId(gameId))).rejects.toThrow('without completed deletion');
      await db.auditLog.update({ where: { id }, data: { metaJson: authority.metaJson } });
    }
    const ledgerBefore = await db.worldBudgetLedger.findMany({ orderBy: { worldId: "asc" } });
    const othersBefore = await db.auditLog.findMany({ where: { id: { in: [...actions.map((_, index) => auditId('retained', other.gameId, index)),
      "unrelated-pilot-audit", "other-entity-pilot-audit"] } }, orderBy: { id: "asc" } });
    const otherGameBefore = await db.game.findUniqueOrThrow({ where: { id: other.gameId } });

    expect(await remove(gameId, userId)).toBe(true);
    for (const [index, action] of actions.entries()) expect(await db.auditLog.findUnique({ where: { id: auditId('deleted', gameId, index) } }))
      .toMatchObject({ action, entityType: "Game", entityId: gameId, metaJson: null });
    expect(await db.auditLog.findMany({ where: { id: { in: othersBefore.map(row => row.id) } }, orderBy: { id: "asc" } })).toEqual(othersBefore);
    expect(await db.worldBudgetLedger.findMany({ orderBy: { worldId: "asc" } })).toEqual(ledgerBefore);
    expect(await db.game.findUniqueOrThrow({ where: { id: other.gameId } })).toEqual(otherGameBefore);
    expect(await c.storage.exists(`private/sheet-${other.gameId}.png`)).toBe(true);
    // A real receipt's private state is redacted, its audit event and bills stay.
    // Null metadata on a live world is still corruption, never a silent fallback.
    expect(await finance.readQaFiveCompletionBudget(c, boardWizardWorldId(gameId))).toBeNull();
    expect(await tail.readQaSunburstTailCompletionBudget(c, boardWizardWorldId(gameId))).toBeNull();
  }, 180_000);

  it("purges published, retained, rejected and orphan imagery, revokes the claim and links, and retains accounting", async () => {
    const { gameId, userId } = await seed();
    await run(gameId);
    const alert = await seedAdminAlertNotification(db, gameId, "sending");
    const before = await boardWizardBudgetOf(c).audit(boardWizardWorldId(gameId));
    for (const id of ["ast-orphan", "ast-rejected"]) {
      await db.asset.create({ data: { id, ownerId: userId, type: "REJECTED_PATCH", visibility: "PRIVATE",
        storagePath: `private/${id}.png`, mimeType: "image/png", provider: "local-patch", providerRequestId: gameId } });
      await c.storage.put(`private/${id}.png`, Buffer.from("synthetic rejected image"), "image/png");
    }
    await db.targetVariantAsset.updateMany({ data: { rejectedAssetIdsJson: JSON.stringify(["ast-rejected"]) } });
    await db.shareLink.create({ data: { id: "share-delete", gameId, tokenHash: "synthetic-share" } });
    await c.storage.put("private/unrelated", Buffer.from("another resource"), "text/plain");
    await db.game.update({ where: { id: gameId }, data: { configJson: "{}", title: "child title", giftJson: "{}" } });
    const inventory = await localPatchPrivateInventory(c, gameId);
    expect(inventory.assetIds).toContain("ast-orphan");
    expect(inventory.assetIds).toContain("ast-rejected");
    expect((await db.fileBlob.findMany()).filter(b => inventory.retainedPurchaseKeys.includes(b.key))).toHaveLength(2);

    expect(await remove(gameId, userId)).toBe(true);
    await expectAdminAlertPurged(db, alert);
    expect(await remove(gameId, userId)).toBe(false);
    expect(await db.game.findUnique({ where: { id: gameId } })).toMatchObject({ status: "DELETED", configJson: null, title: null, giftJson: null });
    expect(await db.generationJob.findUnique({ where: { id: `job_${gameId}` } })).toMatchObject({ status: "DONE", currentStep: null, attempts: 1 });
    expect(await db.shareLink.findUnique({ where: { id: "share-delete" } })).toMatchObject({ active: false });
    expect(await db.asset.count({ where: { status: { not: "DELETED" } } })).toBe(0);
    expect((await db.fileBlob.findMany()).map(b => b.key)).toEqual(["private/unrelated"]);
    expect(await db.targetVariantAsset.findFirst()).toMatchObject({ assetId: null, rejectedAssetIdsJson: null, judgeJson: null });
    expect(await db.targetInstance.findFirst()).toMatchObject({ spriteAssetId: null });
    expect(await db.childProfile.findFirst()).toMatchObject({ originalPhotoAssetId: null, identityAssetId: null });
    expect((await boardWizardBudgetOf(c).audit(boardWizardWorldId(gameId))).settledMicroUsd).toBe(before.settledMicroUsd);
    expect(await db.auditLog.count({ where: { action: "local_patch.deleted" } })).toBe(1);
  }, 180_000);

  it.each([false, true])("protects the two direct identity answers through deletion (shared: %s)", async shared => {
    const { gameId, userId } = await seed();
    if (shared) await db.game.create({ data: { id: "active-sibling", ownerId: userId, childProfileId: `chl-${gameId}`, status: "PAID" } });
    const entityId = `ast-sheet-${gameId}`;
    const ids = ["synthetic-likeness", "synthetic-combined"];
    await db.auditLog.createMany({ data: ids.map((id, i) => ({
      id, actorType: "SYSTEM", entityType: "Asset", entityId, metaJson: "{}",
      action: i === 0 ? "board-wizard:identity-direct-likeness" : "board-wizard:identity-style-reviewed",
    })) });
    expect(await remove(gameId, userId)).toBe(true);
    expect(await db.auditLog.count({ where: { id: { in: ids }, metaJson: shared ? "{}" : null } })).toBe(2);
  });

  it("clears every record of its owner's answers with the game, and a shared character's approval with its last game", async () => {
    const { gameId, userId } = await seed();
    await db.game.create({ data: { id: "sibling", ownerId: userId, childProfileId: `chl-${gameId}`, status: "PAID", styleVersion: LOCAL_PATCH_STYLE } });
    const actions = [OWNER_ART_ACTION, OWNER_ART_DECIDED, OWNER_ART_REQUEST_ATTEMPT, OWNER_ART_SHOT_ACTION, OWNER_SHEET_ACTION, OWNER_SHEET_DECIDED];
    await db.auditLog.createMany({ data: actions.map(action => ({ id: "own-" + action, actorType: "SYSTEM", entityType: "Game", entityId: gameId, action,
      metaJson: JSON.stringify({ private: "synthetic review of a child" }) })) });
    const kept = async () => (await db.auditLog.findMany({ where: { id: { startsWith: "own-" }, metaJson: { not: null } } })).map(row => row.action);
    expect(await remove(gameId, userId)).toBe(true);
    // The sibling still shows this character, and publishes only with the answer that approved it.
    expect(await kept()).toEqual([OWNER_SHEET_DECIDED]);
    expect(await remove("sibling", userId)).toBe(true);
    expect(await kept()).toEqual([]);
    expect(await db.auditLog.count({ where: { id: { startsWith: "own-" } } })).toBe(actions.length);
  }, 180_000);

  it("preserves a child still used by another live game", async () => {
    const { gameId, userId } = await seed();
    await db.game.create({ data: { id: "other-game", ownerId: userId, childProfileId: `chl-${gameId}`, status: "PAID" } });
    expect(await remove(gameId, userId)).toBe(true);
    expect(await db.childProfile.findFirst()).toMatchObject({ deletedAt: null, identityAssetId: `ast-sheet-${gameId}` });
    expect(await c.storage.exists(`private/sheet-${gameId}.png`)).toBe(true);
    expect(await c.storage.exists(`private/photo-${gameId}.jpg`)).toBe(true);
    expect(await db.game.findUnique({ where: { id: "other-game" } })).toMatchObject({ status: "PAID", deletedAt: null });
  }, 180_000);

  it("preserves storage aliases while clearing the deleted child's own references", async () => {
    const { gameId, userId } = await seed();
    await db.asset.create({ data: { id: "alias-sheet", ownerId: userId, type: "IDENTITY_SHEET", storagePath: `private/sheet-${gameId}.png`, mimeType: "image/png" } });
    expect(await remove(gameId, userId)).toBe(true);
    expect(await c.storage.exists(`private/sheet-${gameId}.png`)).toBe(true);
    expect(await c.storage.exists(`private/photo-${gameId}.jpg`)).toBe(false);
    expect(await db.childProfile.findFirst()).toMatchObject({ identityAssetId: null, originalPhotoAssetId: null });
    expect(await db.asset.findUnique({ where: { id: "alias-sheet" } })).toMatchObject({ status: "READY" });
  }, 180_000);

  it("requires the owner or a configured, authenticated administrator", async () => {
    const { gameId, userId } = await seed();
    const alert = await seedAdminAlertNotification(db, gameId);
    expect(await remove(gameId, "other-owner")).toBe(false);
    await expect(deleteGame(c, gameId, { type: "SYSTEM" }, userId)).rejects.toThrow(/Owner authorization/);
    await expect(deleteGame(c, gameId, { type: "ADMIN", id: userId })).rejects.toThrow(/Administrator not authorized/);
    await expectAdminAlertUnchanged(db, alert);
    expect(await db.game.findUnique({ where: { id: gameId } })).toMatchObject({ deletedAt: null });
    c.adminEmails = [`${gameId}@example.com`];
    expect(await deleteGame(c, gameId, { type: "ADMIN", id: userId })).toBe(true);
    await expectAdminAlertPurged(db, alert);
  }, 180_000);

  it("rolls the whole deletion back if its final durable write fails", async () => {
    const { gameId, userId } = await seed();
    const alert = await seedAdminAlertNotification(db, gameId);
    const before = await db.fileBlob.count();
    await db.$executeRawUnsafe(`CREATE TRIGGER fail_local_delete BEFORE INSERT ON AuditLog WHEN NEW.action = 'local_patch.deleted'
      BEGIN SELECT RAISE(ABORT, 'injected deletion failure'); END`);
    // Prisma maps SQLite trigger aborts to a generic constraint error.
    try { await expect(remove(gameId, userId)).rejects.toThrow(); }
    finally { await db.$executeRawUnsafe("DROP TRIGGER fail_local_delete"); }
    expect(await db.fileBlob.count()).toBe(before);
    await expectAdminAlertUnchanged(db, alert);
    expect(await db.game.findUnique({ where: { id: gameId } })).toMatchObject({ deletedAt: null, status: "TARGETS_GENERATING" });
    expect(await db.generationJob.findUnique({ where: { id: `job_${gameId}` } })).toMatchObject({ status: "QUEUED", attempts: 0 });
    expect(await db.childProfile.findFirst()).toMatchObject({ deletedAt: null, identityAssetId: `ast-sheet-${gameId}` });
    expect(await remove(gameId, userId)).toBe(true);
    await expectAdminAlertPurged(db, alert);
  }, 180_000);

  it.each([false, true])("a late render records its bill/unknown charge without recreating imagery or buying a judge (unknown=%s)", async unknown => {
    const { gameId, userId } = await seed();
    const judge = vi.fn(async () => reply());
    const render = vi.fn(async ({ stylePng }: Parameters<LocalPatchHideDeps["render"]>[0]) => {
      const png = await paintedCrop(stylePng, HIDE);
      expect(await remove(gameId, userId)).toBe(true);
      return unknown ? { png, rejected: null, quarantined: null, evidence: null, unknownReason: "usage missing" }
        : paintedOk(png, bill("req-late-render"));
    });
    await expect(run(gameId, worker({ render, judge }))).rejects.toBeInstanceOf(LocalPatchDeleted);
    expect(render).toHaveBeenCalledTimes(1); expect(judge).not.toHaveBeenCalled();
    const budget = boardWizardBudgetOf(c), world = boardWizardWorldId(gameId);
    expect(await budget.readRequest(world, renderKey)).toMatchObject({ state: unknown ? "unknown" : "settled" });
    expect(await budget.readRequest(world, judgeKey)).toBeNull();
    expect((await budget.audit(world)).held).toBe(unknown);
    expect(await db.fileBlob.count()).toBe(0);
    expect(await db.asset.count({ where: { provider: "local-patch" } })).toBe(0);
    await expect(run(gameId, worker({ render, judge }))).rejects.toThrow(/owned, live game/);
    expect(render).toHaveBeenCalledTimes(1);
  }, 180_000);

  it("a late judge records its bill but cannot restore the purged render or publish an asset", async () => {
    const { gameId, userId } = await seed();
    const judge = vi.fn(async () => { expect(await remove(gameId, userId)).toBe(true); return reply(); });
    await expect(run(gameId, worker({ judge }))).rejects.toBeInstanceOf(LocalPatchDeleted);
    expect(judge).toHaveBeenCalledTimes(1);
    const budget = boardWizardBudgetOf(c), world = boardWizardWorldId(gameId);
    expect(await budget.readRequest(world, renderKey)).toMatchObject({ state: "settled" });
    expect(await budget.readRequest(world, judgeKey)).toMatchObject({ state: "settled" });
    expect(await db.fileBlob.count()).toBe(0);
    expect(await db.asset.count({ where: { provider: "local-patch" } })).toBe(0);
  }, 180_000);

  it("still finds retained replies after their scene row was removed", async () => {
    const { gameId, userId } = await seed();
    await run(gameId);
    await db.targetVariantAsset.deleteMany({});
    await db.targetInstance.deleteMany({});
    await db.gameScene.deleteMany({});
    expect(await remove(gameId, userId)).toBe(true);
    expect(await db.fileBlob.count()).toBe(0);
    expect(await db.worldBudgetLedger.count()).toBe(1);
  }, 180_000);

  it("purges retained fourth and fifth recovery paints that no authored attempt bound or plan names", async () => {
    const { gameId, userId } = await seed();
    await run(gameId);
    const worldId = boardWizardWorldId(gameId), store = new PrismaRetainedPurchaseStore(db), ledger = boardWizardBudgetOf(c);
    // Source-head, whole-source context and native-mask tails paint render:4; a
    // corrected source body may paint render:5; the Great Wall provider retry is its own fourth key.
    const keys = [`${HIDE.id}:${HIDE.pose}:render:4`, `${HIDE.id}:${HIDE.pose}:render:5`, JOURNEY_WALL_PROVIDER_RETRY_KEY];
    for (const requestKey of keys) {
      await purchaseOnce({ ledger, store }, { worldId, requestKey, scope: "image", operationFingerprint: `synthetic-${requestKey}`,
        reserveMicroUsd: 150_000, buy: async () => ({ bytes: Buffer.from(`synthetic child image ${requestKey}`), evidence: bill(`req-${requestKey}`) }) });
      expect(await store.get(worldId, requestKey)).not.toBeNull();
    }
    const before = await ledger.audit(worldId);
    expect(await remove(gameId, userId)).toBe(true);
    for (const requestKey of keys) expect(await store.get(worldId, requestKey), requestKey).toBeNull();
    expect(await ledger.audit(worldId)).toEqual(before);
  }, 180_000);

  it("lists every attempt's paint and judge at the pinned flowers first placement", async () => {
    const { profile } = registeredPrimary(QA_FLOWERS_SHA256)!;
    const gameId = "flowers-deletion-inventory", worldId = boardWizardWorldId(gameId);
    const { retainedPurchaseKeys } = await localPatchPrivateInventory(c, gameId);
    for (let attempt = 1; attempt <= LOCAL_PATCH_MAX_ATTEMPTS; attempt++) for (const stage of ["render", "judge"]) {
      const requestKey = [profile.hideId, profile.replacement.pose, stage, attempt].join(":");
      expect(retainedPurchaseKeys, requestKey).toContain(retainedPurchaseKey(worldId, requestKey));
    }
  });

  it("refuses a corrupted pointer to another resource without widening the purge", async () => {
    const { gameId, userId } = await seed();
    await run(gameId);
    await db.asset.create({ data: { id: "unrelated-sheet", ownerId: userId, type: "IDENTITY_SHEET", visibility: "PRIVATE",
      storagePath: "private/unrelated-sheet.png", mimeType: "image/png" } });
    await c.storage.put("private/unrelated-sheet.png", Buffer.from("unrelated"), "image/png");
    await db.targetVariantAsset.updateMany({ data: { rejectedAssetIdsJson: JSON.stringify(["unrelated-sheet"]) } });
    const before = await db.fileBlob.count();
    await expect(remove(gameId, userId)).rejects.toThrow(/ownership or purpose/);
    expect(await db.fileBlob.count()).toBe(before);
    expect(await db.game.findUnique({ where: { id: gameId } })).toMatchObject({ deletedAt: null });
  }, 180_000);

  it("does not restore a gift from a snapshot read before deletion", async () => {
    const { gameId, userId } = await seed();
    const read = db.game.findFirst.bind(db.game);
    const afterSnapshot = (async (args: Parameters<typeof db.game.findFirst>[0]) => {
      const game = await read(args);
      expect(await remove(gameId, userId)).toBe(true);
      return game;
    }) as unknown as typeof db.game.findFirst;
    const intercepted = vi.spyOn(db.game, "findFirst").mockImplementationOnce(afterSnapshot);
    try { expect(await updateGift(c, gameId, userId, { message: "late gift" })).toBe(false); }
    finally { intercepted.mockRestore(); }
    expect(await db.game.findUnique({ where: { id: gameId } })).toMatchObject({ status: "DELETED", giftJson: null, configJson: null });
  }, 180_000);
});

describe("combined image and billing failures on the real durable purchase path", () => {
  it.each(["medium", "high"])("retains %s quality with the right quarantine verdict and no replay dispatch", async quality => {
    const { gameId, userId } = await seed();
    const png = await sharp({ create: { width: 768, height: 1152, channels: 4, background: "#8090a0" } }).png().toBuffer();
    const fetchOnce = vi.fn(async () => new Response(JSON.stringify({ model: "gpt-image-2", quality,
      usage: { input_tokens: 1 }, data: [{ b64_json: png.toString("base64") }],
    }), { status: 200, headers: { "x-request-id": "req-combined-quality" } }));
    const judge = vi.fn(async () => reply());
    const deps = worker({ renderPolicySha256: localPatchRenderPolicySha256(), judge,
      render: input => buyLocalPatch("synthetic-never-live", input, { fetchOnce: fetchOnce as unknown as typeof fetch }) });
    expect((await run(gameId, deps)).state).toBe("stopped");
    const world = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(c);
    const kept = await new PrismaRetainedPurchaseStore(db).get(world, renderKey);
    expect(kept?.evidence).toBeNull(); expect(kept?.unknownReason).toBeTruthy();
    const envelope = JSON.parse(kept!.bytes.toString());
    expect(Buffer.from(envelope.bytesBase64, "base64").equals(png)).toBe(true);
    if (quality === "medium") expect(envelope.rejected).toBeNull();
    else expect(envelope.rejected).toBeTruthy();
    expect((await budget.audit(world)).held).toBe(true);
    expect((await run(gameId, deps)).state).toBe("stopped");
    expect(fetchOnce).toHaveBeenCalledTimes(1); expect(judge).not.toHaveBeenCalled();
    expect(await budget.readRequest(world, renderKey)).toMatchObject({ state: "unknown" });
    expect(await budget.readRequest(world, judgeKey)).toBeNull();
    expect(await remove(gameId, userId)).toBe(true);
    expect(await new PrismaRetainedPurchaseStore(db).get(world, renderKey)).toBeNull();
    expect(await db.fileBlob.count()).toBe(0);
  }, 180_000);
});

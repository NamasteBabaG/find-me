import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { DETECTIVE_PATCH_BOARDS } from "../../../../content/detectives/runtime-release";
import { HEAD_RETURN_WORKER_EXHAUSTED, SPARSE_PUBLICATION_WORKER_EXHAUSTED } from "../../../domain/generation/head-return-worker-recovery";
import { BODY_SEAM_VERSION, PLAYER_SCALE } from "../../../domain/generation/source-body-seam";
import { CHILD_PROVIDER_GRANT } from "../../../domain/generation/child-provider-grant";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { DbStorage } from "../../../infra/storage/db";
import { applyTestSchema } from "../../../lib/test-schema";
import type { Container } from "../../container";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { HEAD_RETURN_RESUME_ACTION, SPARSE_PUBLICATION_RESUME_ACTION } from "../head-return-worker-recovery";
import { image26EnrollmentOf, sealImage26 } from "../image26-enrollment";
import { pinIdentitySourceRelease } from "../identity-source-release";
import { LOCAL_PATCH_LEAN_RELEASE, pinLeanRelease } from "../lean-release";
import { LOCAL_PATCH_SUNBURST_PAINTER, pinLocalPatchPainter } from "../painter-release";
import { runScheduledGeneration, scheduledGenerationGames, scheduledRecoveryGames } from "../queue";
import { pinDetectiveSourceScope, sealDetectiveSourceFamily } from "../source-family-scope";
import { DETECTIVES_OPERATIONAL_RELEASE } from "../../../domain/generation/detectives-operational-policy";
import { pinJourneyWindowRelease } from "../journey-window-release";
import { JOURNEY_WINDOW_RELEASE } from "../../../../content/detectives/journey-window-release-v1";
import { DUAL_VISUAL_REVIEW_V3, pinVisualReviewRelease } from "../visual-review-release";
import { WORLD_COST_RULE, pinWorldCostRule } from "../world-cost-rule";
import { bill, seedApprovedGame } from "./local-patch-fixtures";

const state = vi.hoisted(() => ({ production: false, launch: true, legacy: false, testers: [] as string[],
  proof: vi.fn(async () => true), publication: vi.fn(async () => false) }));
// A production world is enrolled the only way this build admits one (image26-production/v1): the launched engine,
// the image26 switch, the child grant (stubbed below), live PayPlus, face crop + soft review and a daily ceiling.
// `legacy` is the old launch env a pre-switchover draft was pinned under (full source, no image26 switch); such a
// world is drained at switchover (owner decision 22.12, no legacy lane) and may not reserve new spend on this build.
vi.mock("../../../lib/env", () => ({
  env: () => ({ APP_ENV: state.production ? "production" : "qa", GENERATION_ENABLED: "on", GENERATION_PROVIDER: "openai",
    OPENAI_API_KEY: "synthetic-never-live", LOCAL_PATCH_PROMPT_RELEASE: "v19", LOCAL_PATCH_IDENTITY_SOURCE: "full-source-v1",
    ...(state.production ? { ENGINE_RELEASE: state.launch ? "launch-v1" : undefined, PAYMENT_PROVIDER: "payplus", PAYPLUS_ENVIRONMENT: "live",
      ...(state.legacy ? {} : { ENGINE_IMAGE26_RELEASE: "prod-v1", STORAGE_PROVIDER: "db", GENERATION_MODEL: "gpt-image-2.6-sunburst",
        GENERATION_QUALITY: "medium", LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", LOCAL_PATCH_IDENTITY_REVIEW: "soft-v2",
        GENERATION_DAILY_CENTS: 15_000 }) } : {}) }),
  spendGuard: () => ({ appEnv: state.production ? "production" : "qa", realGeneration: true, testers: state.testers }),
}));
// Only the expensive retained-pixel diagnosis is stubbed. Real pins, billing,
// owner eligibility, scheduling, SQLite CAS and duplicate receipts run below.
vi.mock("../source-body-gap", async original => ({
  ...await original<typeof import("../source-body-gap")>(), canResumeSparseBodySeam: state.proof,
}));
vi.mock("../sparse-publication-replay", () => ({ canResumeSparsePublication: state.publication }));

let directory: string, db: PrismaClient, sequence = 0;
beforeAll(async () => {
  directory = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-seam-wake-")));
  db = new PrismaClient({ datasources: { db: { url: "file:" + path.join(directory, "test.db").replaceAll("\\", "/") } } });
  await applyTestSchema(db);
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("No HTTP allowed in scheduler regressions"); }));
});
beforeEach(() => {
  state.production = false; state.launch = true;
  state.proof.mockReset().mockResolvedValue(true);
  state.publication.mockReset().mockResolvedValue(false);
  vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
});
afterAll(async () => {
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); await db.$disconnect();
  if (path.dirname(directory) === realpathSync(tmpdir()) && path.basename(directory).startsWith("findme-seam-wake-"))
    rmSync(directory, { recursive: true });
});

/** In production the world is sealed at checkout and gets its empty wallet at the first claim, as a real enrolled
 * production world does. `enroll: false` is a pre-switchover draft: pinned under the old launch env and never
 * sealed. It still gets a wallet, so only the reservation guard can refuse it. */
async function held(spend = 66_500, { enroll = true } = {}) {
  const id = "synthetic-seam-" + ++sequence, provider = state.production ? "payplus" : "mock";
  const c = { db, storage: new DbStorage(db), payment: { id: provider } } as unknown as Container;
  const { userId, email } = await seedApprovedGame(c, db, { gameId: id, status: "DRAFT", styleVersion: "local-patch-world-v1",
    approved: false, scenes: DETECTIVE_PATCH_BOARDS.map(board => ({ slug: board.board, version: 13 })) });
  state.testers.push(email);
  await db.game.update({ where: { id }, data: { searchLevel: "detectives" } });
  const child = { id: "chl-" + id };
  await db.childProfile.update({ where: child, data: { originalPhotoAssetId: null, identityAssetId: null } });
  const enrolled = state.production && enroll;
  state.legacy = state.production && !enroll;
  await db.$transaction(async tx => {
    await pinVisualReviewRelease(tx, id, DUAL_VISUAL_REVIEW_V3);
    await pinLeanRelease(tx, id, LOCAL_PATCH_LEAN_RELEASE);
    await pinIdentitySourceRelease(tx, id);
    await pinLocalPatchPainter(tx, id, LOCAL_PATCH_SUNBURST_PAINTER);
    await pinDetectiveSourceScope(tx, id, DETECTIVES_OPERATIONAL_RELEASE, c.storage.id);
    await pinJourneyWindowRelease(tx, id, JOURNEY_WINDOW_RELEASE);
    await pinWorldCostRule(tx, id, WORLD_COST_RULE);
    await tx.game.update({ where: { id }, data: { status: "PACKAGE_SELECTED" } });
    await tx.childProfile.update({ where: child, data: { originalPhotoAssetId: "ast-photo-" + id,
      ...(enrolled ? { photoCropJson: JSON.stringify({ x: .25, y: .25, w: .5, h: .5 }) } : {}) } });
    await sealDetectiveSourceFamily(tx, id);
    if (enrolled) await sealImage26(tx, id, "payplus");
  }).finally(() => { state.legacy = false; });
  if (state.production) {
    // The checkout's own seal and pin, read back the way every production gate reads them.
    if (enrolled) expect(await image26EnrollmentOf(db, id)).toMatchObject({ gameId: id, trial: null, authority: { kind: "production" } });
    await db.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, boardWizardWorldId(id)));
  }
  await db.childProfile.update({ where: child, data: { identityAssetId: "ast-sheet-" + id } });
  await db.game.update({ where: { id }, data: { status: "TARGETS_GENERATING", paidAt: new Date() } });
  await db.order.create({ data: { id, gameId: id, userId, paymentStatus: "PAID", paidAt: new Date(), packageTier: "ONE_WORLD",
    amountAgorot: 2900, provider, providerPaymentId: "sale-" + id, events: { create: {
      id, kind: "PAID", provider, providerEventId: "event-" + id, payloadJson: "{}",
    } } } });
  const targets = DETECTIVE_PATCH_BOARDS.flatMap(board => board.hides.map(hide => ({
    id: id + "-" + hide.id, gameSceneId: "gsc-" + id + "-" + board.board, targetId: hide.targetId,
    targetType: "child", slotAId: "A", slotBId: "B",
  })));
  await db.targetInstance.createMany({ data: targets });
  const hide = "giza-detectives-hide-2", rowId = id + "-" + hide;
  await db.targetVariantAsset.createMany({ data: targets.map(target => ({
    id: target.id, targetInstanceId: target.id, variant: "A", slotId: "A", provider: "local-patch", assetId: "asset-" + target.id,
    ...(target.id === rowId ? { status: "FAILED", attempts: 3, judgeJson: JSON.stringify({
      hide, sourceBodyBirth: { rowId, hideId: hide, attempt: 3 }, boardReview: { dual: { single: "single-sol-medium/v1" } },
      reviewState: "board-review-complete", wireFault: null, qualityDisposition: { state: "retry" },
      verdict: { verdict: "fail", faceLikeness: "pass", faceReadable: "pass", scaleRight: "pass", childOnlyOnce: "pass",
        ageAppropriate: "pass", styleMatch: "pass", neighborsIntact: "fail", faults: [{ check: "neighborsIntact" }] },
    }) } : { status: "GENERATED", attempts: 1 }),
  })) });
  const worldId = boardWizardWorldId(id), budget = boardWizardBudgetOf(c), requestKey = hide + ":standing:render:3";
  await budget.reserve(worldId, { requestKey, operationFingerprint: "b".repeat(64), scope: "image", reserveMicroUsd: spend });
  await budget.settle(worldId, requestKey, bill(id, spend));
  const checkpoint = { status: "FAILED", currentStep: "local-patch:recovery-exhausted", attempts: 18,
    noProgressClaims: 7, noProgressSince: new Date(Date.now() - 21 * 60_000), lastError: HEAD_RETURN_WORKER_EXHAUSTED };
  const where = { id: "job_" + id };
  await db.generationJob.create({ data: { ...where, gameId: id, ...checkpoint } });
  return { c, id, rowId, where, checkpoint, worldId, budget, job: () => db.generationJob.findUniqueOrThrow({ where }),
    wake: () => runScheduledGeneration(c, id, 30_000, 270_000, true),
    receipts: () => db.auditLog.count({ where: { entityId: id, action: HEAD_RETURN_RESUME_ACTION } }) };
}

async function pendingPublication(f: Awaited<ReturnType<typeof held>>) {
  const hash = "7".repeat(64), hide = "giza-detectives-hide-2";
  const receipt = { hide, reviewState: "pending-board-review", wireFault: null, verdict: null, judgedSha256: hash,
    playerScale: PLAYER_SCALE, sourceBodyGapFill: {
      gameId: f.id, rowId: f.rowId, hideId: hide, version: BODY_SEAM_VERSION, attempts: 3, selectedAttempt: 2,
      auditId: "aud_body_gap_" + "8".repeat(40), selectionSha256: hash, authoritySha256: hash,
      baselineReceiptSha256: hash, baselineAssetId: "synthetic-previous", baselineImageSha256: hash,
      sourceRequestKey: hide + ":standing:render:3", sourceFingerprint: hash, sourcePayloadSha256: hash,
      normalizedRawSha256: hash, sourcePngSha256: hash, geometrySha256: hash, identitySha256: hash, candidateSha256: hash,
    } };
  const save = (value: unknown) => db.targetVariantAsset.update({ where: { id: f.rowId },
    data: { status: "GENERATED", judgeJson: JSON.stringify(value) } });
  await save(receipt);
  const hold = { ...f.checkpoint, lastError: SPARSE_PUBLICATION_WORKER_EXHAUSTED, attempts: 19 };
  await db.generationJob.update({ where: f.where, data: hold });
  const count = () => db.auditLog.count({ where: { entityId: f.id, action: SPARSE_PUBLICATION_RESUME_ACTION } });
  return { save, receipt, hold, count };
}

it.each(["qa", "production"])("allows a separate, proven publication replay after the selector wake in %s", async mode => {
  state.production = mode === "production";
  const f = await held();
  expect((await f.wake()).pending).toBe(true);
  expect(await f.receipts()).toBe(1);
  const { count, hold } = await pendingPublication(f);
  const ledger = await f.budget.audit(f.worldId);
  expect((await scheduledRecoveryGames(f.c)).games).toContain(f.id);
  expect(await scheduledGenerationGames(f.c)).not.toContain(f.id);
  state.publication.mockResolvedValue(true);
  expect((await f.wake()).pending).toBe(true);
  expect(await f.job()).toMatchObject({ ...hold, status: "QUEUED", currentStep: "local-patch", lastError: null });
  expect(await scheduledGenerationGames(f.c)).toContain(f.id);
  await db.generationJob.update({ where: f.where, data: { ...hold, attempts: 20 } });
  expect((await f.wake()).pending).toBe(false);
  expect(await count()).toBe(1);
  expect(await f.receipts()).toBe(1);
  expect(state.publication).toHaveBeenCalledTimes(1);
  expect(state.proof).toHaveBeenCalledTimes(1);
  expect(await f.budget.audit(f.worldId)).toEqual(ledger);
  expect(fetch).not.toHaveBeenCalled();
});

it("requires a pending sparse row and a positive acceptance replay, never a generic publication failure", async () => {
  const f = await held();
  const { receipt, hold, save, count } = await pendingPublication(f);
  for (const changed of [{ ...receipt, reviewState: "board-review-complete" }, { ...receipt, sourceBodyGapFill: undefined },
    { ...receipt, sourceBodyGapFill: { ...receipt.sourceBodyGapFill, gameId: "other" } }]) {
    await save(changed);
    expect((await f.wake()).pending).toBe(false);
  }
  expect(state.publication).not.toHaveBeenCalled();
  await save(receipt);
  expect((await f.wake()).pending).toBe(false);
  expect(state.publication).toHaveBeenCalledTimes(1);
  expect(await f.job()).toMatchObject(hold);
  expect(state.proof).not.toHaveBeenCalled();
  expect(await count()).toBe(0);
});

it("rejects a changed selection during acceptance replay and leaves a normal retry to the ordinary cron", async () => {
  const f = await held();
  const { receipt, hold, save, count } = await pendingPublication(f);
  state.publication.mockImplementationOnce(async () => {
    await save({ ...receipt, sourceBodyGapFill: { ...receipt.sourceBodyGapFill, selectedAttempt: 3 } });
    return true;
  });
  expect((await f.wake()).pending).toBe(false);
  expect(await f.job()).toMatchObject(hold);
  await db.generationJob.update({ where: f.where, data: { currentStep: "local-patch",
    lastError: "Unsupported or unresolved local-patch publication quality policy", nextEligibleAt: new Date(Date.now() + 60_000) } });
  expect(await scheduledGenerationGames(f.c)).not.toContain(f.id);
  await db.generationJob.update({ where: f.where, data: { nextEligibleAt: new Date(Date.now() - 1) } });
  expect(await scheduledGenerationGames(f.c)).toContain(f.id);
  expect(await count()).toBe(0);
  expect(state.publication).toHaveBeenCalledTimes(1);
});

it.each(["qa", "production"])("requeues one proven exhausted selector for an ordinary scheduled turn in %s", async mode => {
  state.production = mode === "production";
  const f = await held(), ledger = await f.budget.audit(f.worldId);
  expect(await scheduledGenerationGames(f.c)).not.toContain(f.id);
  expect((await scheduledRecoveryGames(f.c)).games).toContain(f.id);
  expect(await f.wake()).toMatchObject({ pending: true });
  expect(await f.job()).toMatchObject({ ...f.checkpoint, status: "QUEUED", currentStep: "local-patch", lastError: null });
  expect(await scheduledGenerationGames(f.c)).toContain(f.id);
  expect(await f.budget.audit(f.worldId)).toEqual(ledger);
  expect(await f.receipts()).toBe(1);
  await db.generationJob.update({ where: f.where, data: { ...f.checkpoint, attempts: 19 } });
  await f.wake();
  expect((await f.job()).status).toBe("FAILED");
  expect(state.proof).toHaveBeenCalledTimes(1);
  expect(await f.receipts()).toBe(1);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps a single queue transition when another worker finishes during pixel verification", async () => {
  const f = await held(), ledger = await f.budget.audit(f.worldId);
  state.proof.mockImplementationOnce(async () => {
    expect((await f.wake()).pending).toBe(true);
    return true;
  });
  expect((await f.wake()).pending).toBe(false);
  expect(state.proof).toHaveBeenCalledTimes(2);
  expect((await f.job()).status).toBe("QUEUED");
  expect(await f.receipts()).toBe(1);
  expect(await f.budget.audit(f.worldId)).toEqual(ledger);
  expect(fetch).not.toHaveBeenCalled();
});

it("does not wake on unlaunched production or with the wrong payment provider", async () => {
  state.production = true;
  const f = await held();
  state.launch = false;
  expect((await scheduledRecoveryGames(f.c)).games).not.toContain(f.id);
  await f.wake();
  state.launch = true;
  const mock = { ...f.c, payment: { id: "mock" } } as unknown as Container;
  expect((await scheduledRecoveryGames(mock)).games).not.toContain(f.id);
  await runScheduledGeneration(mock, f.id, 30_000, 270_000, true);
  expect(state.proof).not.toHaveBeenCalled();
  expect(await f.receipts()).toBe(0);
  expect((await f.job()).status).toBe("FAILED");
});

it("refuses new spend for an unenrolled production world (drained at switchover) and writes nothing", async () => {
  state.production = true;
  // A pre-switchover draft on the old launch path: pinned full-source, never sealed. Its wallet exists, so the
  // refusal is the production reservation guard itself, inside the reservation transaction.
  await expect(held(66_500, { enroll: false })).rejects.toThrow("a production reservation requires a production enrollment");
  const id = "synthetic-seam-" + sequence, worldId = boardWizardWorldId(id);
  expect(await image26EnrollmentOf(db, id)).toBeNull();
  const wallet = await new PrismaWorldBudgetStore(db).read(worldId);
  expect(wallet).toMatchObject({ revision: 0, snapshot: { requests: [] } });
  expect(await db.generationJob.count({ where: { gameId: id } })).toBe(0);
});

it("refuses a different reason, premature exhaustion, active lease, explicit owner hold or missing proof", async () => {
  const f = await held();
  for (const change of [{ lastError: HEAD_RETURN_WORKER_EXHAUSTED + " " }, { noProgressClaims: 4 }, { noProgressSince: new Date() },
    { status: "RUNNING" }, { currentStep: "local-patch:one-hide-awaiting-owner" }]) {
    await db.generationJob.update({ where: f.where, data: { ...f.checkpoint, ...change } });
    await f.wake();
    expect(await f.job()).toMatchObject({ ...f.checkpoint, ...change });
  }
  expect(state.proof).not.toHaveBeenCalled();
  await db.generationJob.update({ where: f.where, data: f.checkpoint });
  state.proof.mockResolvedValueOnce(false);
  await f.wake();
  expect(state.proof).toHaveBeenCalledTimes(1);
  expect(await f.job()).toMatchObject(f.checkpoint);
  expect(await f.receipts()).toBe(0);
});

it("refuses a denied owner, absent paid event, changed provider row, pending charge or insufficient review capacity", async () => {
  const f = await held();
  const email = state.testers.pop()!;
  await f.wake(); state.testers.push(email);
  await db.paymentEvent.update({ where: { id: f.id }, data: { kind: "FAILED" } });
  await f.wake();
  await db.paymentEvent.update({ where: { id: f.id }, data: { kind: "PAID" } });
  await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { provider: "mock" } });
  await f.wake();
  await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { provider: "local-patch" } });
  await f.budget.reserve(f.worldId, { scope: "judge", requestKey: "pending", operationFingerprint: "c".repeat(64), reserveMicroUsd: 25_000 });
  await f.wake();
  const tight = await held(5_800_000);
  await tight.wake();
  expect(state.proof).not.toHaveBeenCalled();
  expect(await f.receipts()).toBe(0);
  expect(await tight.receipts()).toBe(0);
});

it.each(["lease", "row", "refund", "ledger"])("rejects a concurrent %s change during the read-only diagnosis", async change => {
  const f = await held();
  state.proof.mockImplementationOnce(async () => {
    if (change === "lease") await db.generationJob.update({ where: f.where, data: { attempts: 19, status: "RUNNING" } });
    if (change === "row") await db.targetVariantAsset.update({ where: { id: f.rowId }, data: { assetId: "changed" } });
    if (change === "refund") await db.order.update({ where: { id: f.id }, data: { refundedAt: new Date() } });
    if (change === "ledger") await f.budget.reserve(f.worldId, { scope: "judge", requestKey: "late", operationFingerprint: "e".repeat(64), reserveMicroUsd: 25_000 });
    return true;
  });
  await f.wake();
  expect(state.proof).toHaveBeenCalledTimes(1);
  expect((await f.job()).status).toBe(change === "lease" ? "RUNNING" : "FAILED");
  expect(await f.receipts()).toBe(0);
});

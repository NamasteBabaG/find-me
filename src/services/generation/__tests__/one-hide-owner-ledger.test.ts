import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyTestSchema } from "../../../lib/test-schema";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../../infra/db/world-budget-repository";
import { boardWizardBudget } from "../board-wizard-budget";
import { boardWizardBudgetOf } from "../board-conditioned-wizard";
import { DbStorage } from "../../../infra/storage/db";
import type { Container } from "../../container";
import { ONE_HIDE_ACTION, ONE_HIDE_HOLD, ONE_HIDE_REVIEW_ACTION, ONE_HIDE_STEP, OWNER_HIDE_SET, oneHideDigest, oneHideKey, oneHideRecord, oneHideReservationCap,
  oneHideReviewId, ownerFourthAttemptAuthorized, ownerHideSetKey, ownerHideSetRecord, ownerSavedAppearanceAuthorized, readOwnerHideSet } from "../one-hide-owner-record";

let db: PrismaClient, directory: string;
const digest = "a".repeat(64), gameId = "synthetic-recovery-ledger", worldId = gameId + ":board-wizard";
const paid = (id: string, microUsd: number) => ({ providerNamespace: "mock", providerRequestId: id, usageId: id, rawUsage: { units: 1 },
  model: "synthetic", amountMicroUsd: microUsd, costBasis: "provider-billed" as const });
const reserve = (requestKey: string, scope: "image" | "judge", reserveMicroUsd: number) =>
  ({ requestKey, scope, reserveMicroUsd, operationFingerprint: "synthetic:" + requestKey });
const base = { version: "owner-one-hide/v1", gameId, jobId: "job_" + gameId, operatorId: "synthetic-admin", ownerId: "synthetic-owner",
  sceneId: "synthetic-scene", variantId: "synthetic-variant", hideId: "synthetic-hide", targetId: "synthetic-target",
  identityAssetId: "synthetic-identity", identitySha256: digest, authoritySha256: digest, siblingsSha256: digest, initialRowSha256: digest,
  attemptsBefore: 3, createdAtMs: Date.now(), baselineMicroUsd: 3_380_000, worldCapMicroUsd: 4_000_000 };
beforeAll(async () => {
  directory = mkdtempSync(path.join(tmpdir(), "fm-one-hide-ledger-"));
  db = new PrismaClient({ datasources: { db: { url: "file:" + path.join(directory, "synthetic.db").replaceAll("\\", "/") } } });
  await applyTestSchema(db);
});
afterAll(async () => {
  await db.$disconnect();
  if (path.resolve(path.dirname(directory)) === path.resolve(tmpdir()) && path.basename(directory).startsWith("fm-one-hide-ledger-"))
    rmSync(directory, { recursive: true });
});

describe("owner one-hide ledger", () => {
  it("admits only new requests under the matching submission's budget authority and keeps an old unknown charged", async () => {
    const gameId = "synthetic-scoped-owner", worldId = `${gameId}:board-wizard`;
    const c = { db, storage: new DbStorage(db) } as unknown as Container;
    const budget = boardWizardBudgetOf(c);
    const past = reserve("historical-unknown", "image", 209_488);
    const paint = reserve("exact-owner-paint", "image", 150_000);
    const assess = reserve("exact-owner-judge", "judge", 250_000);
    await budget.importSettled(worldId, { scope: "image", operationFingerprint: "earlier-bill", evidence: paid("scoped-earlier", 3_645_333) });
    await budget.recordUnknown(worldId, { ...past, reason: "Synthetic historical unknown outcome" });
    const ledger = await new PrismaWorldBudgetStore(db).read(worldId);
    function submissionFor(id: string, createdAtMs = Date.now()) {
      const receipt = ownerHideSetRecord.parse({ version: OWNER_HIDE_SET, gameId: id, jobId: `job_${id}`,
        operatorId: base.operatorId, ownerId: base.ownerId, identityAssetId: base.identityAssetId, identitySha256: digest,
        authoritySha256: digest, siblingsSha256: digest, createdAtMs, baselineMicroUsd: 3_854_821, worldCapMicroUsd: 5_000_000,
        decisions: [{ sceneId: base.sceneId, hideId: base.hideId, variantId: base.variantId, targetId: base.targetId,
          initialRowSha256: digest, attemptsBefore: 3,
          choice: { mode: "repair", imageRequestKey: paint.requestKey, extraCapMicroUsd: 400_000 } }],
      });
      const authorizationBody = { worldId: `${id}:board-wizard`, baseCapMicroUsd: 4_000_000,
        baselineLedgerSha256: oneHideDigest({ ...ledger!.snapshot, worldId: `${id}:board-wizard` }) };
      const budgetAuthorization = { ...authorizationBody, authorizationSha256: oneHideDigest([receipt, authorizationBody]) };
      return { ...receipt, budgetAuthorization };
    }
    const receipt = submissionFor(gameId);
    await db.game.create({ data: { id: gameId, status: "TARGETS_GENERATING" } });
    await db.generationJob.create({ data: { id: receipt.jobId, gameId, status: "RUNNING", currentStep: ONE_HIDE_STEP, lastError: OWNER_HIDE_SET } });
    await db.auditLog.create({ data: { id: ownerHideSetKey(gameId), action: OWNER_HIDE_SET, actorType: "ADMIN",
      actorId: receipt.operatorId, entityType: "Game", entityId: gameId, metaJson: JSON.stringify(receipt) } });
    const scoped = boardWizardBudgetOf(c, 1, {}, receipt.budgetAuthorization.authorizationSha256);
    expect(await scoped.audit(worldId)).toMatchObject({ capMicroUsd: 5_000_000, committedMicroUsd: 3_854_821, held: false,
      unknownRequestKeys: [past.requestKey] });
    expect(await budget.audit(worldId)).toMatchObject({ capMicroUsd: 4_000_000, committedMicroUsd: 3_854_821, held: true });
    await expect(scoped.reserve(worldId, past)).resolves.toMatchObject({ acquired: false, request: { state: "unknown" } });
    await expect(budget.reserve(worldId, paint)).rejects.toMatchObject({ code: "world_held" });
    await expect(scoped.reserve(worldId, reserve("unrelated", "judge", 50_000))).rejects.toBeDefined();
    expect(await budget.readRequest(worldId, "unrelated")).toBeNull();
    await expect(scoped.reserve(worldId, paint)).resolves.toMatchObject({ acquired: true });
    const [plan] = (await readOwnerHideSet(db, gameId))!;
    await db.auditLog.create({ data: { id: oneHideReviewId(gameId, plan!.variantId), action: ONE_HIDE_REVIEW_ACTION, actorType: "SYSTEM",
      entityType: "Game", entityId: gameId, metaJson: JSON.stringify({ plan: oneHideDigest(plan), key: assess.requestKey }) } });
    await expect(scoped.reserve(worldId, assess)).rejects.toMatchObject({ code: "world_held" });
    await budget.settle(worldId, paint.requestKey, paid("scoped-paint", 61_500));
    await expect(scoped.reserve(worldId, assess)).resolves.toMatchObject({ acquired: true });
    const changed = submissionFor(gameId, receipt.createdAtMs + 1);
    await db.auditLog.update({ where: { id: ownerHideSetKey(gameId) }, data: { metaJson: JSON.stringify(changed) } });
    await expect(scoped.audit(worldId)).rejects.toThrow("invalid budget authority");
    await db.auditLog.update({ where: { id: ownerHideSetKey(gameId) }, data: { metaJson: JSON.stringify(receipt) } });
    await budget.markUnknown(worldId, past.requestKey, "Different evidence at the same amount");
    await expect(scoped.audit(worldId)).rejects.toThrow("budget baseline changed");
  });

  it("admits only one image and one bound judge under both ceilings", async () => {
    const budget = boardWizardBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(db)), 1, {}, undefined,
      (world, request) => oneHideReservationCap(db, world, request));
    await budget.importSettled(worldId, { scope: "image", operationFingerprint: "historical", evidence: paid("historical", base.baselineMicroUsd) });
    const pin = oneHideRecord.parse({ ...base, choice: { mode: "repair", imageRequestKey: "exact-paint", extraCapMicroUsd: 400_000 } });
    await db.auditLog.create({ data: { id: oneHideKey(gameId, "repair"), action: ONE_HIDE_ACTION, actorType: "ADMIN",
      actorId: base.operatorId, entityType: "Game", entityId: gameId, metaJson: JSON.stringify(pin) } });
    await expect(budget.reserve(worldId, reserve("other-paint", "image", 1))).rejects.toMatchObject({ code: "cap_exceeded" });
    await expect(budget.reserve(worldId, reserve("exact-paint", "judge", 1))).rejects.toMatchObject({ code: "cap_exceeded" });
    await budget.reserve(worldId, reserve("exact-paint", "image", 150_000));
    await budget.settle(worldId, "exact-paint", paid("exact-paint", 60_000));
    await expect(budget.reserve(worldId, reserve("exact-judge", "judge", 1))).rejects.toMatchObject({ code: "cap_exceeded" });
    await db.auditLog.create({ data: { id: oneHideReviewId(gameId), action: ONE_HIDE_REVIEW_ACTION, actorType: "SYSTEM",
      entityType: "Game", entityId: gameId, metaJson: JSON.stringify({ plan: oneHideDigest(pin), key: "exact-judge" }) } });
    await expect(budget.reserve(worldId, reserve("exact-judge", "judge", 340_001))).rejects.toMatchObject({ code: "cap_exceeded" });
    await budget.reserve(worldId, reserve("exact-judge", "judge", 340_000));
    await expect(budget.reserve(worldId, reserve("second-judge", "judge", 1))).rejects.toMatchObject({ code: "cap_exceeded" });
    await budget.reserve(worldId, reserve("exact-judge", "judge", 340_000));
    expect(await budget.audit(worldId)).toMatchObject({ capMicroUsd: 4_000_000, committedMicroUsd: 3_780_000,
      pendingRequestKeys: ["exact-judge"] });
    const bound = { gameId, hideId: base.hideId, variantId: base.variantId, attempts: 4, sceneVersion: 13,
      judgeJson: JSON.stringify({ ownerOneHideRepair: oneHideDigest(pin) }) };
    expect(await ownerFourthAttemptAuthorized(db, bound)).toBe(true);
    expect(await ownerFourthAttemptAuthorized(db, { ...bound, sceneVersion: 12 })).toBe(false);
    expect(await ownerFourthAttemptAuthorized(db, { ...bound, variantId: "unrelated" })).toBe(false);
  });

  it("binds a zero-cost human decision to the original identity, exact pixels and geometry", async () => {
    const pin = oneHideRecord.parse({ ...base, choice: { mode: "saved", assetId: "synthetic-image", imageSha256: digest,
      geometrySha256: digest, reason: "The intended child and the complete hand are visible." } });
    await db.auditLog.create({ data: { id: oneHideKey(gameId, "saved"), action: ONE_HIDE_ACTION, actorType: "ADMIN",
      actorId: base.operatorId, entityType: "Game", entityId: gameId, metaJson: JSON.stringify(pin) } });
    const selected = { gameId, hideId: base.hideId, variantId: base.variantId, identityAssetId: base.identityAssetId, identitySha256: digest,
      assetId: "synthetic-image", imageSha256: digest, geometrySha256: digest, attempts: 3 };
    expect(await ownerSavedAppearanceAuthorized(db, selected)).toBe(true);
    for (const key of ["assetId", "imageSha256", "identitySha256", "geometrySha256", "hideId"] as const) {
      expect(await ownerSavedAppearanceAuthorized(db, { ...selected, [key]: "tampered" })).toBe(false);
    }
  });

  it("enforces two individual repair caps without treating one hide's unused allowance as the other's", async () => {
    const gameId = "synthetic-two-repairs", worldId = gameId + ":board-wizard";
    const budget = boardWizardBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(db)), 1, {}, undefined,
      (world, request, snapshot) => oneHideReservationCap(db, world, request, snapshot));
    const repairs = [{ hide: "first", cap: 400_000 }, { hide: "second", cap: 500_000 }];
    const batch = ownerHideSetRecord.parse({ version: OWNER_HIDE_SET, gameId, jobId: "job_" + gameId,
      operatorId: base.operatorId, ownerId: base.ownerId, identityAssetId: base.identityAssetId, identitySha256: digest,
      authoritySha256: digest, siblingsSha256: digest, createdAtMs: base.createdAtMs,
      baselineMicroUsd: 3_000_000, worldCapMicroUsd: 4_000_000,
      decisions: repairs.map(({ hide, cap }) => ({ sceneId: `scene-${hide}`, hideId: hide, variantId: `row-${hide}`,
        targetId: `target-${hide}`, initialRowSha256: digest, attemptsBefore: 3,
        choice: { mode: "repair", imageRequestKey: `paint-${hide}`, extraCapMicroUsd: cap } })),
    });
    await budget.importSettled(worldId, { scope: "image", operationFingerprint: "earlier", evidence: paid("earlier", batch.baselineMicroUsd) });
    await db.game.create({ data: { id: gameId, status: "TARGETS_GENERATING" } });
    await db.generationJob.create({ data: { id: batch.jobId, gameId, status: "FAILED", currentStep: ONE_HIDE_HOLD } });
    await db.auditLog.create({ data: { id: ownerHideSetKey(gameId), action: OWNER_HIDE_SET, actorType: "ADMIN",
      actorId: batch.operatorId, entityType: "Game", entityId: gameId, metaJson: JSON.stringify(batch) } });
    await expect(budget.reserve(worldId, reserve("paint-first", "image", 150_000))).rejects.toMatchObject({ code: "cap_exceeded" });
    await db.generationJob.update({ where: { id: batch.jobId }, data: { status: "RUNNING", currentStep: ONE_HIDE_STEP, lastError: OWNER_HIDE_SET } });
    for (const plan of (await readOwnerHideSet(db, gameId))!) {
      if (plan.choice.mode !== "repair") throw Error("Expected a synthetic repair");
      const key = plan.choice.imageRequestKey;
      await budget.reserve(worldId, reserve(key, "image", 150_000));
      await budget.settle(worldId, key, paid(key, 60_000));
      await db.auditLog.create({ data: { id: oneHideReviewId(gameId, plan.variantId), action: ONE_HIDE_REVIEW_ACTION, actorType: "SYSTEM",
        entityType: "Game", entityId: gameId, metaJson: JSON.stringify({ plan: oneHideDigest(plan), key: `judge-${plan.hideId}` }) } });
    }
    await expect(budget.reserve(worldId, reserve("judge-first", "judge", 340_001))).rejects.toMatchObject({ code: "cap_exceeded" });
    await budget.reserve(worldId, reserve("judge-first", "judge", 340_000));
    await budget.settle(worldId, "judge-first", paid("judge-first", 30_000));
    await expect(budget.reserve(worldId, reserve("judge-second", "judge", 440_001))).rejects.toMatchObject({ code: "cap_exceeded" });
    await expect(budget.reserve(worldId, reserve("unnamed-review", "judge", 1))).rejects.toMatchObject({ code: "cap_exceeded" });
    await budget.reserve(worldId, reserve("judge-second", "judge", 440_000));
    expect(await budget.audit(worldId)).toMatchObject({ capMicroUsd: 4_000_000, committedMicroUsd: 3_590_000,
      pendingRequestKeys: ["judge-second"] });
    await budget.settle(worldId, "judge-second", paid("judge-second", 40_000));
    await db.generationJob.update({ where: { id: batch.jobId }, data: { status: "DONE", currentStep: null, lastError: null } });
    await db.game.update({ where: { id: gameId }, data: { status: "READY", readyAt: new Date() } });
    await expect(budget.reserve(worldId, reserve("later-published-review", "judge", 10_000))).resolves.toMatchObject({ acquired: true });
  });
});

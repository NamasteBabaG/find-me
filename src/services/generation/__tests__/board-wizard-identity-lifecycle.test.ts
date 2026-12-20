import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../../lib/test-schema";

// Read the historical wire contract behind the synthetic transport only.
vi.mock("../../../infra/generation/child-transport", async importOriginal => ({
  ...await importOriginal<typeof import("../../../infra/generation/child-transport")>(),
  privateProviderFetch: (await import("./historical-child-wire")).historicalTestWire,
}));
import { DbStorage } from "../../../infra/storage/db";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../../infra/db/world-budget-repository";
import type { Container } from "../../container";
import type { CharacterOutput } from "../../../infra/generation/types";
import { findScene } from "../../../../content/scenes";

const fake = vi.hoisted(() => ({ appEnv: "qa", launch: false, testers: [] as string[], png: null as Buffer | null, catalogSha256: "", atlasSha256: "", styleMissing: false,
  styleVersion: "board-matched-identity/v1", requestedStyleVersions: [] as (string | undefined)[], release: "v15" as "v15" | "v16" | "v17" }));
vi.mock("../../../lib/env", () => ({
  env: () => ({ APP_ENV: fake.appEnv, GENERATION_ENABLED: "on", GENERATION_DAILY_CENTS: 0, GENERATION_PROVIDER: "openai", GENERATION_MODEL: "gpt-image-2", GENERATION_QUALITY: "medium", OPENAI_API_KEY: "synthetic-never-live",
    ...(fake.launch ? { ENGINE_RELEASE: "launch-v1", PAYMENT_PROVIDER: "payplus", PAYPLUS_ENVIRONMENT: "live" } : {}),
    LOCAL_PATCH_PROMPT_RELEASE: fake.release }),
  spendGuard: () => ({ appEnv: fake.appEnv, realGeneration: true, testers: fake.testers }), flag: () => false,
}));
// Only static-art preflight/style are stubbed. Actual pipeline, reservation,
// enrollment, database fences, queue and deletion execute below; no HTTP.
vi.mock("../board-conditioned-wizard", async original => ({
  ...await original<typeof import("../board-conditioned-wizard")>(), preflightBoardConditionedWizard: async () => undefined,
}));
vi.mock("../scene-art", () => ({ loadSceneArt: async () => fake.png }));
vi.mock("../patch", async original => ({ ...await original<typeof import("../patch")>(), styleReference: async () => fake.png }));
vi.mock("../board-wizard-identity-style", () => ({ buildBoardWizardIdentityStyle: async (_root?: string, version?: string) => {
  if (fake.styleMissing) throw new Error("Synthetic mandatory original-people atlas missing");
  fake.requestedStyleVersions.push(version);
  return { png: fake.png!, version: version ?? fake.styleVersion, catalogSha256: fake.catalogSha256, atlasSha256: fake.atlasSha256, examples: [] };
} }));
vi.mock("../local-patch-identity", async original => ({
  ...await original<typeof import("../local-patch-identity")>(), preflightLocalPatchIdentity: async () => undefined,
}));

import { generateBoardWizardIdentity, withBoardWizardIdentityClaim, type BoardWizardIdentityClaim } from "../board-wizard-identity-lifecycle";
import { boardWizardBudgetOf, boardWizardWorldId, enrollBoardConditionedWizard, reserveBoardWizardIdentity } from "../board-conditioned-wizard";
import { readBoardConditionedCatalog } from "../board-conditioned-catalog";
import { runGenerationPipeline } from "../pipeline";
import { nextPendingGame } from "../queue";
import { deleteGame } from "../../game.service";
import { reviewBoardWizardIdentity, IDENTITY_GATE_ACTION, IDENTITY_GATE_KEY, type IdentityProvenance } from "../board-wizard-identity-gate";
import { boardWizardBudget } from "../board-wizard-budget";
import * as rules from "../world-cost-rule";
import { recoveredFirstAttempt } from "../board-wizard-identity-lifecycle";
import { MockPaymentProvider } from "../../../infra/payment/mock";
import { Prisma as PrismaRuntime } from "@prisma/client";
import { sha256Bytes } from "../fixed-sprite";
import { LOCAL_PATCH_STYLE } from "../local-patch-world";
import { createDraft } from "../../create-flow.service";
import { identityApprovedForDisplay } from "../board-wizard-identity-gate";
import { LOCAL_PATCH_EMERGENCY_BUDGET_POLICY } from "../local-patch-budget-recovery";
import { bill } from "./local-patch-fixtures";
import { seedAdminAlertNotification, expectAdminAlertPurged, expectAdminAlertUnchanged } from "../../__tests__/admin-alert-deletion-fixture";

let db: PrismaClient, scratch: string, png: Buffer, seq = 0;
beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-identity-fence-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  png = await sharp({ create: { width: 32, height: 32, channels: 4, background: "#4c697c" } }).png().toBuffer();
  fake.png = png;
  fake.atlasSha256 = sha256Bytes(png); fake.catalogSha256 = (await readBoardConditionedCatalog()).sha256;
});
beforeEach(() => {
  process.env.QA_BOARD_CONDITIONED_WIZARD = "true"; fake.appEnv = "qa"; fake.styleMissing = false;
  fake.styleVersion = "board-matched-identity/v1"; fake.requestedStyleVersions = [];
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected HTTP is forbidden in identity lifecycle tests"); }));
});
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => {
  delete process.env.QA_BOARD_CONDITIONED_WIZARD; await db.$disconnect();
  const target = path.resolve(scratch);
  if (path.dirname(target) === realpathSync(tmpdir()) && path.basename(target).startsWith("findme-identity-fence-")) rmSync(target, { recursive: true, force: true });
});
async function fixture() {
  const id = `identity-fence-${++seq}`, ownerId = `${id}-owner`, childId = `${id}-child`, photoId = `${id}-photo`, email = `${id}@example.invalid`;
  await db.user.create({ data: { id: ownerId, email } }); fake.testers.push(email);
  await db.asset.create({ data: { id: photoId, ownerId, type: "ORIGINAL_PHOTO", visibility: "PRIVATE", storagePath: `private/${photoId}.png`, mimeType: "image/png", bytes: png.length, width: 32, height: 32 } });
  await db.fileBlob.create({ data: { key: `private/${photoId}.png`, contentType: "image/png", data: new Uint8Array(png) } });
  await db.childProfile.create({ data: { id: childId, ownerId, displayName: "Synthetic", ageYears: 6, originalPhotoAssetId: photoId } });
  await db.game.create({ data: { id, ownerId, childProfileId: childId, status: "AVATAR_GENERATING", packageTier: "ONE_WORLD", paidAt: new Date() } });
  const definition = findScene("newyork")!;
  await db.gameScene.create({ data: { id: `${id}-scene`, gameId: id, sceneSlug: definition.slug, sceneVersion: definition.version, orderIndex: 0 } });
  await db.generationJob.create({ data: { id: `job_${id}`, gameId: id, status: "RUNNING", currentStep: "avatar", attempts: 1, stepsJson: JSON.stringify({ avatar: { status: "running" } }) } });
  const c = { db, storage: new DbStorage(db), analytics: { track() {} }, avatars: { id: "openai" }, adminEmails: [] } as unknown as Container;
  const claim: BoardWizardIdentityClaim = { gameId: id, jobId: `job_${id}`, jobAttempt: 1, styleVersion: "collage-v1", ownerId, childId,
    photoAssetId: photoId, avatarAssetId: null, identityAssetId: null, childName: "Synthetic", ageYears: 6 };
  const reserve = () => reserveBoardWizardIdentity(c, id, { childId, photoId, policy: "synthetic-medium-one-attempt" });
  const provenance: IdentityProvenance = { promptVersion: "character-v3-board-matched-matte", quality: "medium",
    photoAssetId: photoId, photoSha256: sha256Bytes(png), crop: null, ageYears: 6,
    style: { version: "board-matched-identity/v1", catalogSha256: fake.catalogSha256, atlasSha256: fake.atlasSha256 } };
  const result = (): CharacterOutput => ({ sheetPng: png, sheetWidth: 32, sheetHeight: 32, avatarPng: png, avatarWidth: 32, avatarHeight: 32,
    costCents: 5.2, model: "gpt-image-2", usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 }, providerRequestId: `req_${id}`, attempts: 1, durationMs: 1 });
  const game = () => db.game.findUniqueOrThrow({ where: { id } });
  const job = () => db.generationJob.findUniqueOrThrow({ where: { id: claim.jobId } });
  const ledger = async () => JSON.parse((await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: `${id}:board-wizard` } })).snapshotJson);
  return { c, id, ownerId, childId, photoId, claim, reserve, result, game, job, ledger, provenance };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
async function fullWorld(f: Awaited<ReturnType<typeof fixture>>, pinnedVersion?: number) {
  const { catalog } = await readBoardConditionedCatalog();
  await db.gameScene.deleteMany({ where: { gameId: f.id } });
  for (const [i, board] of catalog.boards.entries()) await db.gameScene.create({ data: { id: `${f.id}-board-${i}`, gameId: f.id,
    sceneSlug: board.boardId, sceneVersion: pinnedVersion ?? board.sceneVersion, orderIndex: i } });
  await db.game.update({ where: { id: f.id }, data: { sceneCount: 9 } });
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
describe("QA first identity durability", () => {
  async function fresh() {
    const f = await fixture();
    await fullWorld(f, 13);
    f.claim.styleVersion = LOCAL_PATCH_STYLE;
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE, searchLevel: "detectives" } });
    await db.order.create({ data: { id: f.id, userId: f.ownerId, gameId: f.id, provider: "mock", paymentStatus: "PAID", paidAt: new Date(),
      packageTier: "ONE_WORLD", amountAgorot: 2900, events: { create: { id: f.id, provider: "mock", providerEventId: f.id, kind: "PAID", payloadJson: "{}" } } } });
    return { ...f, c: { ...f.c, payment: new MockPaymentProvider("https://qa.example.invalid", "synthetic") } };
  }
  it("rechecks the verified sale at retry and refuses a later refund, using only synthetic provider records", async () => {
    const f = await fresh();
    const cap = vi.spyOn(rules, "worldCeilingMicroUsdOf").mockResolvedValue(6_000_000);
    const previous = fake.appEnv;
    try {
      fake.appEnv = "production"; fake.launch = true;
      const local = { ...f.c, payment: { id: "payplus" } } as unknown as Container;
      await db.order.update({ where: { id: f.id }, data: { provider: "payplus", providerPaymentId: "synthetic-sale" } });
      await db.paymentEvent.update({ where: { id: f.id }, data: { provider: "payplus" } });
      const generate = vi.fn(async () => { throw Error("unexpected dispatch"); });
      await generateBoardWizardIdentity(local, f.claim, { attempt: 1, provenance: f.provenance, generate,
        reserve: async () => { throw Error("before reservation"); } });
      const marker = JSON.parse((await f.job()).stepsJson).firstIdentityRetry;
      expect(await recoveredFirstAttempt(local, f.id, f.photoId, marker)).toBe(1);
      await db.order.update({ where: { id: f.id }, data: { refundedAt: new Date() } });
      await expect(recoveredFirstAttempt(local, f.id, f.photoId, marker)).rejects.toThrow();
      expect(generate).not.toHaveBeenCalled();
    } finally {
      cap.mockRestore(); fake.appEnv = previous; fake.launch = false;
      await db.paymentEvent.deleteMany({ where: { orderId: f.id } });
      await db.order.deleteMany({ where: { gameId: f.id } });
      await db.game.delete({ where: { id: f.id } });
    }
  });
  it.each(["before reservation", "after settlement", "unknown response"] as const)("retains the original spend and chooses a bounded next action %s", async phase => {
    const f = await fresh();
    const cap = vi.spyOn(rules, "worldCeilingMicroUsdOf").mockResolvedValue(6_000_000);
    const generate = vi.fn(async () => {
      if (phase === "unknown response") throw Error("response unavailable");
      // Fail inside the asset write after settlement, without contacting a provider.
      return Object.defineProperty(f.result(), "avatarPng", { get() { throw Error("synthetic storage fault"); } });
    });
    try {
      expect(await generateBoardWizardIdentity(f.c, f.claim, { attempt: 1, provenance: f.provenance, generate,
        reserve: phase === "before reservation" ? async () => { throw Error("no dispatch"); } : f.reserve })).toBe(false);
      const job = await f.job(), marker = JSON.parse(job.stepsJson).firstIdentityRetry;
      expect(generate).toHaveBeenCalledTimes(phase === "before reservation" ? 0 : 1);
      if (phase === "unknown response") {
        expect(marker).toBeUndefined();
        expect((await f.ledger()).requests[0].state).toBe("unknown");
        expect((await f.game()).status).toBe("MANUAL_REVIEW");
        return;
      }
      expect(job.status).toBe("QUEUED");
      expect((await f.game()).status).toBe("AVATAR_GENERATING");
      expect(await recoveredFirstAttempt(f.c, f.id, f.photoId, marker)).toBe(phase === "before reservation" ? 1 : 2);
      await expect(recoveredFirstAttempt(f.c, f.id, "changed", marker)).rejects.toThrow();
      if (phase === "after settlement") expect((await f.ledger()).requests[0].state).toBe("settled");
    } finally {
      cap.mockRestore();
      await db.paymentEvent.deleteMany({ where: { orderId: f.id } });
      await db.order.deleteMany({ where: { gameId: f.id } });
      await db.game.delete({ where: { id: f.id } });
    }
  });
  it.each(["P2034", "P2024"] as const)("retains the same paid identity across transient receipt and settlement writes (%s)", async code => {
    const f = await fresh();
    const failure = () => new PrismaRuntime.PrismaClientKnownRequestError("synthetic write failure", { code, clientVersion: "synthetic" });
    const audit = vi.spyOn(db.auditLog, "create").mockRejectedValueOnce(failure());
    const ledger = vi.spyOn(db.worldBudgetLedger, "updateMany").mockRejectedValueOnce(failure());
    const generate = vi.fn(async () => f.result()), reserve = vi.fn(f.reserve);
    try {
      expect(await generateBoardWizardIdentity(f.c, f.claim, { attempt: 1, provenance: f.provenance, reserve, generate })).toBe(true);
      expect(generate).toHaveBeenCalledTimes(1);
      expect(reserve).toHaveBeenCalledTimes(1);
      expect(audit).toHaveBeenCalledTimes(2);
      expect(audit.mock.calls[0]![0].data.id).toBe(audit.mock.calls[1]![0].data.id);
      expect(ledger).toHaveBeenCalledTimes(2);
      expect(await db.auditLog.count({ where: { entityId: f.id, action: "board-wizard:identity-response" } })).toBe(1);
      expect((await f.ledger()).requests).toMatchObject([{ state: "settled", evidence: {
        providerRequestId: f.result().providerRequestId, amountMicroUsd: 52_000,
      } }]);
      expect(await db.asset.count({ where: { ownerId: f.ownerId, type: "IDENTITY_SHEET" } })).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
    } finally { audit.mockRestore(); ledger.mockRestore(); }
  });
  it("a permanent receipt fault keeps the known charge without publishing or dispatching twice", async () => {
    const f = await fresh();
    const audit = vi.spyOn(db.auditLog, "create").mockRejectedValueOnce(new Error("unexpected write outcome"));
    const generate = vi.fn(async () => f.result());
    try {
      expect(await generateBoardWizardIdentity(f.c, f.claim, { attempt: 1, provenance: f.provenance, reserve: f.reserve, generate })).toBe(false);
      expect(generate).toHaveBeenCalledTimes(1);
      expect(audit).toHaveBeenCalledTimes(1);
      expect((await f.ledger()).requests).toMatchObject([{ state: "settled", evidence: { amountMicroUsd: 52_000 } }]);
      expect(await f.game()).toMatchObject({ status: "MANUAL_REVIEW" });
      expect(await db.asset.count({ where: { ownerId: f.ownerId, type: "IDENTITY_SHEET" } })).toBe(0);
    } finally { audit.mockRestore(); }
  });
  it("an obsolete worker rejected before reservation leaves its replacement's live purchase pending", async () => {
    const f = await fresh();
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { attempts: { increment: 1 } } });
    await f.reserve();
    const pending = await f.ledger();
    const generate = vi.fn(async () => f.result()), reserve = vi.fn(f.reserve);
    expect(await generateBoardWizardIdentity(f.c, f.claim, { attempt: 1, provenance: f.provenance, reserve, generate })).toBe(false);
    expect(generate).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
    expect(await f.ledger()).toEqual(pending);
    expect(pending.requests[0].state).toBe("pending");
    expect(await f.game()).toMatchObject({ status: "AVATAR_GENERATING" });
    expect(await f.job()).toMatchObject({ status: "RUNNING", attempts: 2 });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("a late response cannot replace a concurrent hold or add an extra reason to it", async () => {
    const f = await fresh();
    const generate = vi.fn(async () => {
      await boardWizardBudgetOf(f.c).markUnknown(boardWizardWorldId(f.id), "wizard:identity:1", "pre-existing hold");
      return f.result();
    });
    expect(await generateBoardWizardIdentity(f.c, f.claim, { attempt: 1, provenance: f.provenance, reserve: f.reserve, generate })).toBe(false);
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await f.ledger()).requests).toMatchObject([{ state: "unknown", unknownReasons: ["pre-existing hold"] }]);
    expect(await db.asset.count({ where: { ownerId: f.ownerId, type: "IDENTITY_SHEET" } })).toBe(0);
  });
  it.each(["P2034", "P2024", "P2028"])("retries only the identity write after %s and stores exactly one paid result", async code => {
    const f = await fixture();
    const generate = vi.fn(async () => f.result());
    const message = code === "P2028" ? "Unable to start a transaction in the given time" : "aborted";
    const persist = vi.fn().mockRejectedValueOnce(new PrismaRuntime.PrismaClientKnownRequestError(message, { code, clientVersion: "synthetic" })).mockResolvedValue(undefined);
    expect(await generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, generate, onPersisted: persist })).toBe(true);
    expect(persist).toHaveBeenCalledTimes(2);
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await f.ledger()).requests).toHaveLength(1);
    expect(await db.asset.count({ where: { ownerId: f.ownerId, type: "IDENTITY_SHEET" } })).toBe(1);
  });
});
function styleAnswer(paintedStyle: "pass" | "fail" | "uncertain" = "pass") {
  return { model: "gpt-5.6-sol", service_tier: "default", usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ checks: { identity: "pass", age: "pass", paintedStyle, sheetLayout: "pass" },
      reason: paintedStyle === "pass" ? "Synthetic board-matched matte illustration." : "Synthetic painted-style mismatch or uncertainty." }) } }] };
}
function stubStyleFetch(f: Fixture, style: "pass" | "fail" | "uncertain" = "pass") {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    const request = JSON.parse(String(init?.body));
    expect(request).toMatchObject({ model: "gpt-5.6-sol", reasoning_effort: "high", store: false });
    expect(request.messages[0].content.filter((x: { type: string }) => x.type === "image_url")).toHaveLength(3);
    return new Response(JSON.stringify(styleAnswer(style)), { headers: { "x-request-id": `req_style_${f.id}` } });
  });
  vi.stubGlobal("fetch", fetch); return fetch;
}
async function reviewPublished(f: Fixture, reviewer = { review: async () => ({ httpOk: true, requestId: `req_style_${f.id}`, body: styleAnswer() }) }) {
  const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
  const claim = { ...f.claim, identityAssetId: child.identityAssetId, avatarAssetId: child.avatarAssetId };
  return reviewBoardWizardIdentity({ db, apiKey: "synthetic-never-live", budget: boardWizardBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(db))), reviewer,
    beforeDispatch: () => withBoardWizardIdentityClaim(f.c, claim, async () => undefined), write: work => withBoardWizardIdentityClaim(f.c, claim, work) },
  { gameId: f.id, identityAssetId: child.identityAssetId!, sheet: png, photo: png, atlas: png, provenance: f.provenance });
}

describe("QA identity lifecycle: real DB and synthetic provider only", () => {
  it.each([
    { refusedScope: "identity", exhausted: false }, { refusedScope: "judge", exhausted: false }, { refusedScope: "planning-floor", exhausted: false },
    { refusedScope: "identity", exhausted: true }, { refusedScope: "judge", exhausted: true },
  ] as const)("catalog12 requests exact $refusedScope reservations (existing fifth dollar exhausted: $exhausted)", async ({ refusedScope, exhausted }) => {
    const f = await fixture(); await fullWorld(f, 12);
    await db.childProfile.update({ where: { id: f.childId }, data: { ageYears: 8 } });
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE } });
    await db.order.create({ data: { id: `order-${f.id}`, gameId: f.id, userId: f.ownerId, provider: "mock", packageTier: "ONE_WORLD",
      paymentStatus: "PAID", paidAt: new Date(), amountAgorot: 3900 } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "QUEUED", attempts: 0, currentStep: null } });
    const budget = boardWizardBudgetOf(f.c), worldId = boardWizardWorldId(f.id), previousAmount = refusedScope === "identity" ? 3_450_000 : refusedScope === "judge" ? 3_500_000 : 3_430_000;
    await budget.reserve(worldId, { requestKey: "retained-work", scope: "identity", operationFingerprint: "retained-synthetic-work", reserveMicroUsd: previousAmount });
    await budget.settle(worldId, "retained-work", bill(`retained-${f.id}`, previousAmount));
    const retained = await budget.readRequest(worldId, "retained-work");
    let calls = 0, reviews = 0;
    f.c.avatars.createCharacter = vi.fn(async request => {
      calls++; expect(request.qaStyleContract?.version).toBe("board-matched-identity/v4");
      return { ...f.result(), costCents: refusedScope === "judge" ? 50 : 5.2, providerRequestId: `req_${f.id}_${calls}` };
    });
    vi.stubGlobal("fetch", vi.fn(async () => {
      reviews++;
      return new Response(JSON.stringify({ model: "gpt-5.6-luna", usage: { prompt_tokens: 2000, completion_tokens: 400 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ checks: {
          identity: refusedScope !== "judge" && reviews === 1 ? "fail" : "pass", age: "pass", paintedStyle: "pass", sheetLayout: "pass" },
          reason: "Synthetic identity review evidence", ...(reviews > 1 ? { preferredCandidate: "second" } : {}) }) } }] }),
        { headers: { "x-request-id": `req_review_${f.id}_${reviews}` } });
    }));
    await runGenerationPipeline(f.c, f.id);
    if (refusedScope === "planning-floor") {
      // The historical $0.54 combined floor would loop here. The actual $0.50
      // image fits, settles below its reserve, and leaves room for its review.
      expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING", configJson: null });
      expect(calls).toBe(2); expect(reviews).toBe(2);
      expect(await budget.audit(worldId)).toMatchObject({ capMicroUsd: 4_000_000, held: false });
      expect(await budget.readRequest(worldId, "retained-work")).toEqual(retained);
      expect(await db.auditLog.count({ where: { entityId: f.id, action: LOCAL_PATCH_EMERGENCY_BUDGET_POLICY } })).toBe(0);
      expect((await f.ledger()).requests.every((r: { state: string }) => r.state === "settled")).toBe(true);
      await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
      return;
    }
    expect(await f.game()).toMatchObject({ status: "AVATAR_GENERATING", configJson: null, readyAt: null });
    expect(await f.job()).toMatchObject({ status: "QUEUED", currentStep: "avatar" });
    expect(calls).toBe(1); expect(reviews).toBe(refusedScope === "identity" ? 1 : 0);
    const grant = await db.auditLog.findFirstOrThrow({ where: { entityId: f.id, action: LOCAL_PATCH_EMERGENCY_BUDGET_POLICY } });
    const receipt = JSON.parse(grant.metaJson!);
    expect(receipt).toMatchObject({ capMicroUsd: 5_000_000, refusedReservation: { scope: refusedScope,
      reserveMicroUsd: refusedScope === "identity" ? 500_000 : 40_000,
      requestKey: refusedScope === "identity" ? "wizard:identity:2" : expect.stringMatching(/^wizard:identity-style:1:/) } });
    expect(await budget.readRequest(worldId, receipt.refusedReservation.requestKey)).toBeNull();
    expect(await budget.audit(worldId)).toMatchObject({ capMicroUsd: 5_000_000, held: false });
    if (exhausted) {
      const leaveMicroUsd = refusedScope === "identity" ? 100_000 : 20_000;
      const fillMicroUsd = (await budget.audit(worldId)).remainingMicroUsd - leaveMicroUsd;
      await budget.reserve(worldId, { requestKey: "retained-fifth-dollar-work", scope: "identity", operationFingerprint: "retained-fifth-dollar-work", reserveMicroUsd: fillMicroUsd });
      await budget.settle(worldId, "retained-fifth-dollar-work", bill(`fifth-dollar-${f.id}`, fillMicroUsd));
      const before = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } });
      const childBefore = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
      const assetCount = await db.asset.count({ where: { ownerId: f.ownerId } });
      // The generic cap refuses before adapter metadata is attached. Deferral
      // must keep the existing receipt, money and images over repeated ticks.
      for (let tick = 0; tick < 2; tick++) {
        await runGenerationPipeline(f.c, f.id);
        expect(await f.game()).toMatchObject({ status: "AVATAR_GENERATING", configJson: null });
        expect(await f.job()).toMatchObject({ status: "FAILED", currentStep: "local-patch:recovery-exhausted" });
        expect((await f.job()).lastError).toContain("authorized 5 USD world budget");
      }
      expect(calls).toBe(1); expect(reviews).toBe(refusedScope === "identity" ? 1 : 0);
      expect(await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } })).toEqual(before);
      expect(await budget.readRequest(worldId, receipt.refusedReservation.requestKey)).toBeNull();
      expect(await db.auditLog.findUniqueOrThrow({ where: { id: grant.id } })).toEqual(grant);
      expect(await db.auditLog.count({ where: { entityId: f.id, action: LOCAL_PATCH_EMERGENCY_BUDGET_POLICY } })).toBe(1);
      expect(await db.asset.count({ where: { ownerId: f.ownerId } })).toBe(assetCount);
      const childAfter = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
      expect(childAfter.identityAssetId).toBe(childBefore.identityAssetId); expect(childAfter.avatarAssetId).toBe(childBefore.avatarAssetId);
      expect(await budget.audit(worldId)).toMatchObject({ capMicroUsd: 5_000_000, remainingMicroUsd: leaveMicroUsd, held: false });
      await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
      return;
    }
    // A short worker slice must not consume the grant twice or repurchase the
    // retained first identity; the next normal slice resumes its exact key.
    await runGenerationPipeline(f.c, f.id, { hardDeadlineAt: Date.now() + 10_000 });
    expect(calls).toBe(1); expect(await f.game()).toMatchObject({ status: "AVATAR_GENERATING" });
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING", configJson: null });
    expect(await f.job()).toMatchObject({ status: "QUEUED", currentStep: "local-patch" });
    expect(calls).toBe(refusedScope === "identity" ? 2 : 1); expect(reviews).toBe(refusedScope === "identity" ? 2 : 1);
    expect(await db.auditLog.findUniqueOrThrow({ where: { id: grant.id } })).toEqual(grant);
    expect(await db.auditLog.count({ where: { entityId: f.id, action: LOCAL_PATCH_EMERGENCY_BUDGET_POLICY } })).toBe(1);
    expect(await budget.readRequest(worldId, "retained-work")).toEqual(retained);
    expect((await f.ledger()).requests.every((r: { state: string }) => r.state === "settled")).toBe(true);
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    expect(await identityApprovedForDisplay(f.c, child, 12)).toBe(true);
    await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
  });
  it("never defers a dispatched identity or releases its unresolved purchase", async () => {
    const f = await fixture(), deferReservation = vi.fn(async () => true);
    const generated = await generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, deferReservation,
      generate: async () => { throw new Error("Synthetic provider transport interruption after dispatch"); } });
    expect(generated).toBe(false); expect(deferReservation).not.toHaveBeenCalled();
    expect((await f.ledger()).requests[0]).toMatchObject({ state: "unknown", reserveMicroUsd: 500_000 });
    expect(await f.game()).toMatchObject({ status: "MANUAL_REVIEW" });
  });
  it("catalog11 diagnoses two likeness/age failures, resumes a changed third attempt, and deletes every candidate", async () => {
    const f = await fixture(); await fullWorld(f, 11);
    await db.childProfile.update({ where: { id: f.childId }, data: { ageYears: 8 } });
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", attempts: 0, currentStep: null } });
    let calls = 0, reviews = 0;
    f.c.avatars.createCharacter = vi.fn(async request => {
      calls++;
      expect(request.ageYears).toBe(8);
      expect(request.qaStyleContract?.version).toBe("board-matched-identity/v3");
      if (calls === 3) {
        expect(request.identityRepair?.reason).toContain("diagnose-after-two");
        expect(request.identityRepair?.reason).toContain("original photo FIRST");
        expect(request.identityRepair?.reason).toContain("explicit age 8");
      }
      return { ...f.result(), providerRequestId: `req_${f.id}_${calls}` };
    });
    vi.stubGlobal("fetch", vi.fn(async () => {
      reviews++;
      return new Response(JSON.stringify({ model: "gpt-5.6-luna", usage: { prompt_tokens: 2000, completion_tokens: 400 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ checks: {
          identity: reviews < 3 ? "fail" : "pass", age: reviews < 3 ? "fail" : "pass", paintedStyle: "pass", sheetLayout: "pass" },
          reason: "Synthetic face borrowed neighbour eye shape and body looks age5", ...(reviews > 1 ? { preferredCandidate: "second" } : {}) }) } }] }),
        { headers: { "x-request-id": `req_review_${f.id}_${reviews}` } });
    }));
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "AVATAR_GENERATING", configJson: null });
    expect(await f.job()).toMatchObject({ status: "QUEUED" });
    expect(JSON.parse((await f.job()).stepsJson).identityBestOfTwo.recovery.nextAttempt).toBe(3);
    expect(calls).toBe(2); expect(reviews).toBe(2);
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING" });
    expect(calls).toBe(3); expect(reviews).toBe(3);
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    expect(await identityApprovedForDisplay(f.c, child, 11)).toBe(true);
    const ledger = await f.ledger(); expect(ledger.requests).toHaveLength(6);
    expect(ledger.requests.every((r: { state: string }) => r.state === "settled")).toBe(true);
    await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId);
    expect(await db.asset.count({ where: { ownerId: f.ownerId, status: "READY" } })).toBe(0);
  });
  it.each(["v15", "v16", "v17"] as const)("catalog12 repairs a twice-failed identity; under %s the strategy reaches the provider window only when it comes first", async release => {
    fake.release = release;
    try {
      const f = await fixture(); await fullWorld(f, 12);
      await db.childProfile.update({ where: { id: f.childId }, data: { ageYears: 8 } });
      await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE } });
      await db.order.create({ data: { id: `order-${f.id}`, gameId: f.id, userId: f.ownerId, provider: "mock", packageTier: "ONE_WORLD",
        paymentStatus: "PAID", paidAt: new Date(), amountAgorot: 3900 } });
      await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "QUEUED", attempts: 0, currentStep: null } });
      // An allowed 584-character review, as measured on 9 October.
      const reason = "Synthetic face borrows a neighbour's eye spacing and every full-body view reads younger than eight. ".repeat(8).slice(0, 584);
      const repairs: string[] = [], styles: (string | undefined)[] = []; let calls = 0, reviews = 0;
      f.c.avatars.createCharacter = vi.fn(async request => {
        calls++; styles.push(request.qaStyleContract?.version); if (request.identityRepair) repairs.push(request.identityRepair.reason);
        return { ...f.result(), providerRequestId: `req_${f.id}_${calls}` };
      });
      vi.stubGlobal("fetch", vi.fn(async () => {
        reviews++;
        return new Response(JSON.stringify({ model: "gpt-5.6-luna", usage: { prompt_tokens: 2000, completion_tokens: 400 },
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ checks: {
            identity: reviews < 3 ? "fail" : "pass", age: reviews < 3 ? "fail" : "pass", paintedStyle: "pass", sheetLayout: "pass" },
            reason, ...(reviews > 1 ? { preferredCandidate: "second" } : {}) }) } }] }),
          { headers: { "x-request-id": `req_review_${f.id}_${reviews}` } });
      }));
      for (let tick = 0; tick < 4 && calls < 3; tick++) await runGenerationPipeline(f.c, f.id);
      expect(calls).toBe(3);
      const checkpoint = JSON.parse((await f.job()).stepsJson).identityBestOfTwo;
      // The provider reads at most the first 1,200 characters of the feedback.
      const third = repairs.at(-1)!, seen = third.slice(0, 1200);
      // A new v12 identity under v16 or v17 draws the sheet's hair from the photograph (style v5), all three candidates alike.
      expect(styles).toEqual(Array(3).fill(release !== "v15" ? "board-matched-identity/v5" : "board-matched-identity/v4"));
      const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
      expect(await identityApprovedForDisplay(f.c, child, 12)).toBe(true);
      if (release !== "v15") {
        expect(checkpoint.feedback).toBe("strategy-first/v1");
        expect(third.length).toBeLessThanOrEqual(1200);
        expect(seen).toContain("original photo FIRST"); expect(seen).toContain("explicit age 8");
        expect(JSON.parse(third)).toMatchObject({ order: "strategy-first/v1", attempt: 3 });
      } else {
        // A checkpoint that began before v16 keeps its exact feedback, whose strategy lies past the window.
        expect(checkpoint.feedback).toBeUndefined();
        expect(third).toContain("explicit age 8"); expect(seen).not.toContain("explicit age 8");
      }
      await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
    } finally { fake.release = "v15"; }
  });
  it.each(["first", "second"] as const)("catalog9 chooses %s from two candidates and continues despite subjective warnings", async preferredCandidate => {
    const f = await fixture(); await fullWorld(f, 9); fake.styleVersion = "board-matched-identity/v2";
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", attempts: 0, currentStep: null } });
    let calls = 0, reviews = 0;
    const generate = vi.fn(async request => {
      calls++; if (calls === 2) expect(request.identityRepair.reason).toContain("uncertain");
      return { ...f.result(), providerRequestId: `req_${f.id}_${calls}` };
    });
    f.c.avatars.createCharacter = generate;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      reviews++; const body = JSON.parse(String(init?.body));
      expect(body.messages[0].content.filter((x: { type: string }) => x.type === "image_url")).toHaveLength(reviews === 1 ? 3 : 5);
      return new Response(JSON.stringify({ model: "gpt-5.6-luna", usage: { prompt_tokens: 2000, completion_tokens: 400 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ checks: { identity: "uncertain", age: "fail", paintedStyle: "pass", sheetLayout: "pass" },
          reason: "Synthetic uncertain likeness and age warning", ...(reviews === 2 ? { preferredCandidate } : {}) }) } }] }),
      { headers: { "x-request-id": `req_review_${f.id}_${reviews}` } });
    }));
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING", styleVersion: LOCAL_PATCH_STYLE });
    const checkpoint = JSON.parse((await f.job()).stepsJson).identityBestOfTwo;
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    expect(child.identityAssetId).toBe(checkpoint[preferredCandidate].identityAssetId);
    const selection = await db.auditLog.findFirstOrThrow({ where: { action: IDENTITY_GATE_ACTION, entityId: child.identityAssetId! }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(selection.metaJson!)).toMatchObject({ approved: false, checks: { identity: "uncertain", age: "fail" }, automaticSelection: { policy: "identity-best-of-two/v1", reason: "best-of-two" } });
    expect(calls).toBe(2); expect(reviews).toBe(2);
    const ledger = await f.ledger(); expect(ledger.requests).toHaveLength(4);
    expect(ledger.requests.every((r: { state: string }) => r.state === "settled")).toBe(true);
    expect(await identityApprovedForDisplay(f.c, child, 9)).toBe(true);
    // Deletion must include both candidates, not just the chosen profile pointer.
    await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId);
    expect(await db.asset.count({ where: { ownerId: f.ownerId, status: "READY" } })).toBe(0);
  });

  it("catalog9 resumes the comparison across three request windows without buying any candidate twice", async () => {
    const f = await fixture(); await fullWorld(f, 9); fake.styleVersion = "board-matched-identity/v2";
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", attempts: 0, currentStep: null } });
    let now = Date.now(), calls = 0, reviews = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    f.c.avatars.createCharacter = async () => { calls++; now += calls === 1 ? 130_000 : 160_000; return { ...f.result(), providerRequestId: `req_${f.id}_${calls}` }; };
    vi.stubGlobal("fetch", vi.fn(async () => {
      reviews++; return new Response(JSON.stringify({ model: "gpt-5.6-luna", usage: { prompt_tokens: 2000, completion_tokens: 400 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ checks: { identity: "uncertain", age: "pass", paintedStyle: "pass", sheetLayout: "pass" }, reason: "Synthetic comparison", ...(reviews === 2 ? { preferredCandidate: "second" } : {}) }) } }] }),
      { headers: { "x-request-id": `req_review_${f.id}_${reviews}` } });
    }));
    try {
      await runGenerationPipeline(f.c, f.id, { hardDeadlineAt: now + 270_000 });
      expect(calls).toBe(1); expect(reviews).toBe(1); expect((await f.job()).status).toBe("QUEUED");
      await runGenerationPipeline(f.c, f.id, { hardDeadlineAt: now + 270_000 });
      expect(calls).toBe(2); expect(reviews).toBe(1); expect((await f.job()).status).toBe("QUEUED");
      await runGenerationPipeline(f.c, f.id, { hardDeadlineAt: now + 270_000 });
      expect(calls).toBe(2); expect(reviews).toBe(2); expect((await f.game()).status).toBe("TARGETS_GENERATING");
    } finally { clock.mockRestore(); }
    await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId);
  });

  it("catalog9 falls back to the usable first image when there is no room for a second purchase", async () => {
    const f = await fixture(); await fullWorld(f, 9); fake.styleVersion = "board-matched-identity/v2";
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", attempts: 0, currentStep: null } });
    const budget = boardWizardBudgetOf(f.c), world = boardWizardWorldId(f.id);
    await budget.reserve(world, { requestKey: "synthetic:prior-cost", scope: "judge", operationFingerprint: sha256Bytes(png), reserveMicroUsd: 3_500_000 });
    await budget.settle(world, "synthetic:prior-cost", { providerNamespace: "openai:find-me-existing", providerRequestId: `prior_${f.id}`,
      model: "gpt-5.6-luna", usageId: sha256Bytes(png), rawUsage: { synthetic: true }, amountMicroUsd: 3_500_000, costBasis: "conservative-upper-estimate" });
    const generate = vi.fn(async () => f.result()); f.c.avatars.createCharacter = generate;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ model: "gpt-5.6-luna", usage: { prompt_tokens: 2000, completion_tokens: 400 },
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ checks: { identity: "uncertain", age: "pass", paintedStyle: "pass", sheetLayout: "pass" }, reason: "Synthetic likeness doubt" }) } }] }),
      { headers: { "x-request-id": `req_review_${f.id}` } })));
    await runGenerationPipeline(f.c, f.id);
    expect((await f.game()).status).toBe("TARGETS_GENERATING");
    expect(generate).toHaveBeenCalledOnce(); expect(fetch).toHaveBeenCalledOnce();
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    const receipt = await db.auditLog.findFirstOrThrow({ where: { action: IDENTITY_GATE_ACTION, entityId: child.identityAssetId! }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(receipt.metaJson!)).toMatchObject({ approved: false, automaticSelection: { reason: "budget-fallback" } });
    expect((await budget.audit(world)).held).toBe(false);
    await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId);
  });

  it("catalog9 keeps a sufficient first identity without a second purchase", async () => {
    const f = await fixture(); await fullWorld(f, 9); fake.styleVersion = "board-matched-identity/v2";
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", attempts: 0, currentStep: null } });
    const generate = vi.fn(async () => f.result()); f.c.avatars.createCharacter = generate;
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ...styleAnswer("fail"), model: "gpt-5.6-luna" }), { headers: { "x-request-id": `req_style_${f.id}` } }));
    vi.stubGlobal("fetch", fetch);
    await runGenerationPipeline(f.c, f.id);
    expect((await f.game()).status).toBe("TARGETS_GENERATING");
    expect(generate).toHaveBeenCalledOnce(); expect(fetch).toHaveBeenCalledOnce();
    expect((await f.ledger()).requests).toHaveLength(2);
    await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId);
  });
  it("pins new QA drafts to local patches without changing production drafts", async () => {
    const c = { db, analytics: { track() {} } } as unknown as Container;
    delete process.env.QA_BOARD_CONDITIONED_WIZARD;
    const qa = await createDraft(c, null, "he");
    expect(await db.game.findUniqueOrThrow({ where: { id: qa.gameId } })).toMatchObject({ status: "DRAFT", styleVersion: LOCAL_PATCH_STYLE });
    fake.appEnv = "production";
    const production = await createDraft(c, null, "en");
    expect(await db.game.findUniqueOrThrow({ where: { id: production.gameId } })).toMatchObject({ status: "DRAFT", styleVersion: "collage-v1" });
  });

  it("new local-patch identity uses v2 face atlas, v4 prompt provenance and v2 approval without the old wizard flag", async () => {
    const f = await fixture(); await fullWorld(f, 6);
    fake.styleVersion = "board-matched-identity/v2";
    delete process.env.QA_BOARD_CONDITIONED_WIZARD;
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE, status: "PAID" } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "QUEUED", attempts: 0, currentStep: null } });
    const fetch = stubStyleFetch(f);
    const fallback = vi.fn(); f.c.avatars.createAvatar = fallback;
    const generate = vi.fn(async (request: Parameters<NonNullable<Container["avatars"]["createCharacter"]>>[0]) => {
      expect(request.styleRef).toEqual(png);
      expect(request.qaStyleContract).toEqual({ ...f.provenance.style, version: "board-matched-identity/v2" });
      expect(request.ageYears).toBe(6);
      return f.result();
    });
    f.c.avatars.createCharacter = generate;
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING", styleVersion: LOCAL_PATCH_STYLE, configJson: null });
    expect(await f.job()).toMatchObject({ status: "QUEUED", currentStep: "local-patch" });
    const steps = JSON.parse((await f.job()).stepsJson);
    expect(steps.avatar.status).toBe("done"); expect(steps).not.toHaveProperty("boardWizard");
    expect(await db.targetInstance.count({ where: { gameScene: { gameId: f.id } } })).toBe(0);
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    const review = await db.auditLog.findFirstOrThrow({ where: { action: IDENTITY_GATE_ACTION, entityId: child.identityAssetId! } });
    expect(JSON.parse(review.metaJson!)).toMatchObject({ version: "board-wizard-identity-style-sol-high/v2",
      provenance: { promptVersion: "character-v4-board-drawn-face-reference", style: { version: "board-matched-identity/v2" } } });
    expect(await identityApprovedForDisplay(f.c, child)).toBe(true);
    expect((await f.ledger()).requests.every((r: { state: string }) => r.state === "settled")).toBe(true);
    expect(generate).toHaveBeenCalledOnce(); expect(fetch).toHaveBeenCalledOnce(); expect(fallback).not.toHaveBeenCalled();
    await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
  });

  it("local-patch identity defers its review to a fresh tick without repainting or showing an unapproved avatar", async () => {
    const f = await fixture(); await fullWorld(f, 6);
    delete process.env.QA_BOARD_CONDITIONED_WIZARD;
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE, status: "PAID" } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "QUEUED", attempts: 0, currentStep: null } });
    const fetch = stubStyleFetch(f), start = Date.now(); let now = start;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const generate = vi.fn(async () => { now += 170_000; return f.result(); }); f.c.avatars.createCharacter = generate;
    try {
      await runGenerationPipeline(f.c, f.id, { hardDeadlineAt: start + 270_000 });
      expect(await f.game()).toMatchObject({ status: "AVATAR_GENERATING", styleVersion: LOCAL_PATCH_STYLE });
      expect(await f.job()).toMatchObject({ status: "QUEUED", currentStep: null });
      expect(fetch).not.toHaveBeenCalled();
      const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
      expect(child.avatarAssetId).not.toBeNull(); expect(await identityApprovedForDisplay(f.c, child)).toBe(false);
      // Simulate a deployment between the purchased identity and its review.
      fake.styleVersion = "board-matched-identity/v2";
      await runGenerationPipeline(f.c, f.id, { hardDeadlineAt: now + 270_000 });
      expect(fake.requestedStyleVersions).toEqual([undefined, "board-matched-identity/v1"]);
      const review = await db.auditLog.findFirstOrThrow({ where: { action: IDENTITY_GATE_ACTION, entityId: child.identityAssetId! } });
      expect(JSON.parse(review.metaJson!).version).toBe("board-wizard-identity-style-sol-high/v1");
      expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING", styleVersion: LOCAL_PATCH_STYLE });
      expect(generate).toHaveBeenCalledOnce(); expect(fetch).toHaveBeenCalledOnce();
      expect(await identityApprovedForDisplay(f.c, child)).toBe(true);
      await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
    } finally { clock.mockRestore(); }
  });

  it("catalog7 selects real board-style identity before drawing, reviews at Luna LOW, and derives an unclipped display without changing the sheet", async () => {
    const f = await fixture(); await fullWorld(f, 7);
    fake.styleVersion = "board-matched-identity/v2";
    delete process.env.QA_BOARD_CONDITIONED_WIZARD;
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE, status: "PAID" } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "QUEUED", attempts: 0, currentStep: null } });
    const fallback = vi.fn(); f.c.avatars.createAvatar = fallback;
    const generate = vi.fn(async (request: Parameters<NonNullable<Container["avatars"]["createCharacter"]>>[0]) => {
      expect(request.styleRef).toEqual(png);
      expect(request.qaStyleContract).toEqual({ ...f.provenance.style, version: "board-matched-identity/v2" });
      expect(request.ageYears).toBe(6);
      return f.result();
    });
    f.c.avatars.createCharacter = generate;
    const wire = vi.fn(async (_url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      expect(request).toMatchObject({ model: "gpt-5.6-luna", reasoning_effort: "low", max_completion_tokens: 3000, store: false });
      expect(request.messages[0].content.filter((part: { type: string }) => part.type === "image_url")).toHaveLength(3);
      return new Response(JSON.stringify({ ...styleAnswer("uncertain"), model: "gpt-5.6-luna" }), { headers: { "x-request-id": `req_luna_${f.id}` } });
    });
    vi.stubGlobal("fetch", wire);
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING", styleVersion: LOCAL_PATCH_STYLE });
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    const identity = await db.asset.findUniqueOrThrow({ where: { id: child.identityAssetId! } });
    const avatar = await db.asset.findUniqueOrThrow({ where: { id: child.avatarAssetId! } });
    expect(await f.c.storage.get(identity.storagePath)).toEqual(png);
    expect(avatar).toMatchObject({ width: 512, height: 512 });
    const receipt = await db.auditLog.findFirstOrThrow({ where: { action: IDENTITY_GATE_ACTION, entityId: identity.id } });
    expect(JSON.parse(receipt.metaJson!)).toMatchObject({ version: "board-wizard-identity-style-luna-low-advisory/v3", approved: false,
      model: "gpt-5.6-luna", effort: "low", checks: { paintedStyle: "uncertain" }, provenance: { promptVersion: "character-v4-board-drawn-face-reference" } });
    expect(await identityApprovedForDisplay(f.c, child, 7)).toBe(true);
    expect(await identityApprovedForDisplay(f.c, child, 6)).toBe(false);
    expect(generate).toHaveBeenCalledOnce(); expect(wire).toHaveBeenCalledOnce(); expect(fallback).not.toHaveBeenCalled();
    expect((await f.ledger()).requests.every((row: { state: string }) => row.state === "settled")).toBe(true);
    // This file also tests the shared queue selector; do not leave this fixture runnable.
    await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
  });

  it("a refused local-patch identity stays private and never enters either board engine", async () => {
    const f = await fixture(); await fullWorld(f, 6);
    delete process.env.QA_BOARD_CONDITIONED_WIZARD;
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "QUEUED", attempts: 0, currentStep: null } });
    const fetch = stubStyleFetch(f, "fail"), generate = vi.fn(async () => f.result()); f.c.avatars.createCharacter = generate;
    await runGenerationPipeline(f.c, f.id);
    await runGenerationPipeline(f.c, f.id);
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    expect(await f.game()).toMatchObject({ status: "MANUAL_REVIEW", styleVersion: LOCAL_PATCH_STYLE, configJson: null });
    expect(await identityApprovedForDisplay(f.c, child)).toBe(false);
    expect(JSON.parse((await f.job()).stepsJson)).not.toHaveProperty("boardWizard");
    expect(generate).toHaveBeenCalledOnce(); expect(fetch).toHaveBeenCalledOnce();
  });

  it("a missing local-patch style atlas stops before any identity or review purchase", async () => {
    const f = await fixture(); await fullWorld(f, 6);
    delete process.env.QA_BOARD_CONDITIONED_WIZARD;
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "QUEUED", attempts: 0, currentStep: null } });
    fake.styleMissing = true;
    const generate = vi.fn(async () => f.result()), fallback = vi.fn();
    f.c.avatars.createCharacter = generate; f.c.avatars.createAvatar = fallback;
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "MANUAL_REVIEW", styleVersion: LOCAL_PATCH_STYLE });
    expect(await db.worldBudgetLedger.findUnique({ where: { worldId: `${f.id}:board-wizard` } })).toBeNull();
    expect(generate).not.toHaveBeenCalled(); expect(fallback).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });

  it("deletion during the paid call wins, but exact known billing is retained", async () => {
    const f = await fixture(), started = deferred<void>(), answer = deferred<CharacterOutput>();
    const alert = await seedAdminAlertNotification(db, f.id, "sending");
    const running = generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, generate: () => { started.resolve(); return answer.promise; } });
    await started.promise;
    expect(await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId)).toBe(true);
    await expectAdminAlertPurged(db, alert);
    answer.resolve(f.result()); expect(await running).toBe(false);
    expect(await f.game()).toMatchObject({ status: "DELETED", configJson: null });
    expect(await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } })).toMatchObject({ identityAssetId: null, avatarAssetId: null, originalPhotoAssetId: null });
    expect(await db.asset.count({ where: { ownerId: f.ownerId, status: "READY" } })).toBe(0);
    expect((await f.ledger()).requests[0]).toMatchObject({ state: "settled", evidence: { providerRequestId: `req_${f.id}`, amountMicroUsd: 52_000 } });
    expect(await db.auditLog.count({ where: { action: "board-wizard:identity-response", entityId: f.id } })).toBe(1);
    expect((await f.job()).stepsJson).toBe("{}");
  });

  it("deletion after publication reads the current identity IDs and removes both images", async () => {
    const f = await fixture();
    const alert = await seedAdminAlertNotification(db, f.id);
    expect(await generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, generate: async () => f.result() })).toBe(true);
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    expect(child.identityAssetId).toBeTruthy(); expect(child.avatarAssetId).toBeTruthy();
    const assets = await db.asset.findMany({ where: { ownerId: f.ownerId }, select: { storagePath: true } });
    expect(await deleteGame(f.c, f.id, { type: "USER", id: "other-owner" }, "other-owner")).toBe(false);
    await expectAdminAlertUnchanged(db, alert);
    await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId);
    await expectAdminAlertPurged(db, alert);
    expect(await db.asset.count({ where: { ownerId: f.ownerId, status: "READY" } })).toBe(0);
    expect(await db.fileBlob.count({ where: { key: { in: assets.map(a => a.storagePath) } } })).toBe(0);
    expect((await f.ledger()).requests[0].state).toBe("settled");
  });

  it("reroutes deletion when enrollment commits between the initial style read and transactional identity read", async () => {
    const f = await fixture(); await fullWorld(f);
    await generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, generate: async () => f.result(), provenance: f.provenance });
    expect((await reviewPublished(f)).approved).toBe(true);
    const read = db.game.findUnique.bind(db.game);
    let enrolledBetweenReads = false, firstRead = true;
    const controlledRead = (async args => {
      if (!firstRead) return read(args);
      firstRead = false;
      expect(args).toEqual({ where: { id: f.id }, select: { styleVersion: true } });
      const old = await read(args);
      await enrollBoardConditionedWizard(f.c, f.id, f.claim.jobId, f.claim.jobAttempt);
      enrolledBetweenReads = true;
      return old;
    }) as typeof db.game.findUnique;
    // Do not spy/restore Prisma's lazy delegate properties: isolate the one
    // interleaving on a wrapper while transactions keep the real DB connection.
    const delegate = new Proxy(db.game, { get: (target, property) => property === "findUnique" ? controlledRead : Reflect.get(target, property) });
    const database = new Proxy(db, { get: (target, property) => {
      if (property === "game") return delegate;
      const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
    } });
    expect(await deleteGame({ ...f.c, db: database }, f.id, { type: "USER", id: f.ownerId }, f.ownerId)).toBe(true);
    expect(enrolledBetweenReads).toBe(true);
    expect(await f.game()).toMatchObject({ status: "DELETED", styleVersion: "fixed-sprite-board-wizard-v1", configJson: null });
    expect((await f.job()).stepsJson).toBe("{}");
    expect(await db.asset.count({ where: { ownerId: f.ownerId, status: "READY" } })).toBe(0);
    expect((await f.ledger()).requests).toHaveLength(2);
  });

  it("the reservation keeps deletion fenced even if the feature flag is switched off mid-call", async () => {
    const f = await fixture(), started = deferred<void>(), answer = deferred<CharacterOutput>();
    const running = generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, generate: () => { started.resolve(); return answer.promise; } });
    await started.promise; process.env.QA_BOARD_CONDITIONED_WIZARD = "false";
    await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId);
    answer.resolve(f.result()); expect(await running).toBe(false);
    expect((await f.game()).status).toBe("DELETED");
    expect(await db.asset.count({ where: { ownerId: f.ownerId, status: "READY" } })).toBe(0);
  });

  it("an obsolete lease cannot publish images or hold its replacement runner", async () => {
    const f = await fixture(), started = deferred<void>(), answer = deferred<CharacterOutput>();
    const running = generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, generate: () => { started.resolve(); return answer.promise; } });
    await started.promise;
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { attempts: 2 } });
    answer.resolve(f.result()); expect(await running).toBe(false);
    expect(await f.job()).toMatchObject({ status: "RUNNING", attempts: 2 });
    expect((await f.game()).status).toBe("AVATAR_GENERATING");
    expect(await db.asset.count({ where: { ownerId: f.ownerId, type: { in: ["IDENTITY_SHEET", "AVATAR"] } } })).toBe(0);
    expect((await f.ledger()).requests[0].state).toBe("settled");
    await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
  });

  it("a missing-usage response is retained privately but held, never reported free or repurchased", async () => {
    const f = await fixture(); let calls = 0;
    const generate = async () => { calls++; return { ...f.result(), costUnknown: true, usage: undefined }; };
    expect(await generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, generate })).toBe(false);
    expect(await f.game()).toMatchObject({ status: "MANUAL_REVIEW", configJson: null });
    expect((await f.ledger()).requests[0]).toMatchObject({ state: "unknown", reserveMicroUsd: 500_000 });
    expect(await db.asset.count({ where: { ownerId: f.ownerId, type: "IDENTITY_SHEET", visibility: "PRIVATE" } })).toBe(1);
    await runGenerationPipeline(f.c, f.id); expect(calls).toBe(1);
  });

  it("the actual pipeline holds transport failure and the queue moves on to another game", async () => {
    const f = await fixture(); let calls = 0;
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", attempts: 0, currentStep: null } });
    f.c.avatars.createCharacter = async () => { calls++; throw new Error("synthetic sensitive failure must not be persisted"); };
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "MANUAL_REVIEW" });
    expect((await f.job()).lastError).not.toContain("synthetic sensitive");
    expect((await f.ledger()).requests[0]).toMatchObject({ state: "unknown", reserveMicroUsd: 500_000 });
    const next = await fixture();
    // A fresh RUNNING fixture belongs to another worker; select it only after
    // that worker releases its lease, rather than spending a cron turn on it.
    expect(await nextPendingGame(f.c)).toBeNull();
    await db.generationJob.update({ where: { id: next.claim.jobId }, data: { status: "QUEUED" } });
    expect(await nextPendingGame(f.c)).toBe(next.id);
    await runGenerationPipeline(f.c, f.id); expect(calls).toBe(1);
    await db.game.update({ where: { id: next.id }, data: { status: "MANUAL_REVIEW" } });
  });

  it("the actual pipeline holds an existing reservation without sending the identity again", async () => {
    const f = await fixture(); await f.reserve(); let calls = 0;
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", attempts: 0, currentStep: null } });
    f.c.avatars.createCharacter = async () => { calls++; return f.result(); };
    await runGenerationPipeline(f.c, f.id);
    expect(calls).toBe(0); expect((await f.game()).status).toBe("MANUAL_REVIEW");
    expect((await f.ledger()).requests).toHaveLength(1);
  });

  it("the actual pipeline enrolls a known identity with its original charge exactly once", async () => {
    const f = await fixture(); await fullWorld(f); let calls = 0;
    const fetch = stubStyleFetch(f);
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", attempts: 0, currentStep: null } });
    f.c.avatars.createCharacter = async request => {
      calls++; expect(request.styleRef).toEqual(png); expect(request.qaStyleContract).toEqual(f.provenance.style); return f.result();
    };
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING", styleVersion: "fixed-sprite-board-wizard-v1" });
    const envelope = JSON.parse((await f.job()).stepsJson);
    expect(envelope.avatar.status).toBe("done"); expect(envelope.boardWizard.boards).toHaveLength(9);
    const ledger = await f.ledger(); expect(ledger.requests).toHaveLength(2); expect(calls).toBe(1); expect(fetch).toHaveBeenCalledOnce();
    expect(ledger.requests.map((r: { requestKey: string }) => r.requestKey)).toEqual(expect.arrayContaining(["wizard:identity:1", IDENTITY_GATE_KEY]));
    expect(ledger.requests.every((r: { state: string }) => r.state === "settled")).toBe(true);
    const approval = await db.auditLog.findFirstOrThrow({ where: { action: IDENTITY_GATE_ACTION, entityId: envelope.boardWizard.identityAssetId } });
    expect(JSON.parse(approval.metaJson!)).toMatchObject({ approved: true, provenance: f.provenance });
    await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId);
  });

  it("a historical existing avatar without trustworthy billing is held at enrollment, not retried", async () => {
    const f = await fixture(); await fullWorld(f);
    await generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, generate: async () => f.result() });
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    await db.auditLog.updateMany({ where: { action: "sheet:painted", entityId: child.identityAssetId! }, data: { metaJson: JSON.stringify({ costUnknown: true }) } });
    await db.game.update({ where: { id: f.id }, data: { status: "GENERATION_FAILED" } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", currentStep: null } });
    const generate = vi.fn(async () => f.result()); f.c.avatars.createCharacter = generate;
    await runGenerationPipeline(f.c, f.id); await runGenerationPipeline(f.c, f.id);
    expect(generate).not.toHaveBeenCalled(); expect((await f.game()).status).toBe("MANUAL_REVIEW");
    expect((await f.job()).lastError).toContain("identity-enrollment-failed");
    expect((await f.ledger()).requests).toHaveLength(1);
  });

  it.each(["fail", "uncertain"] as const)("the fresh actual pipeline holds paintedStyle=%s before any board call or enrollment", async style => {
    const f = await fixture(); await fullWorld(f); const fetch = stubStyleFetch(f, style);
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", attempts: 0, currentStep: null } });
    const generate = vi.fn(async () => f.result()); f.c.avatars.createCharacter = generate;
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "MANUAL_REVIEW", styleVersion: "collage-v1", configJson: null });
    const envelope = JSON.parse((await f.job()).stepsJson);
    expect(envelope).not.toHaveProperty("boardWizard");
    expect(envelope.boardWizardIdentity).toMatchObject({ state: "held", reason: "identity-style-review-required" });
    expect((await f.job()).status).toBe("DONE");
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    const reviewed = await db.auditLog.findFirstOrThrow({ where: { action: IDENTITY_GATE_ACTION, entityId: child.identityAssetId! } });
    expect(JSON.parse(reviewed.metaJson!)).toMatchObject({ approved: false, checks: { paintedStyle: style } });
    const ledger = await f.ledger(); expect(ledger.requests).toHaveLength(2);
    expect(ledger.requests.every((r: { state: string }) => r.state === "settled")).toBe(true);
    expect(await db.asset.count({ where: { ownerId: f.ownerId, providerRequestId: f.id } })).toBe(0);
    await runGenerationPipeline(f.c, f.id);
    expect(generate).toHaveBeenCalledOnce(); expect(fetch).toHaveBeenCalledOnce();
  });

  it("direct enrollment cannot bypass the actual mandatory identity approval gate", async () => {
    const f = await fixture(); await fullWorld(f);
    expect(await generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, generate: async () => f.result(), provenance: f.provenance })).toBe(true);
    await expect(enrollBoardConditionedWizard(f.c, f.id, f.claim.jobId, f.claim.jobAttempt)).rejects.toThrow("Identity style approval is required");
    expect(await f.game()).toMatchObject({ status: "AVATAR_GENERATING", styleVersion: "collage-v1", configJson: null });
    expect(JSON.parse((await f.job()).stepsJson)).not.toHaveProperty("boardWizard");
    expect((await f.ledger()).requests).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
    await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
  });

  it("the actual pipeline retains an unknown review charge and does not retry or enroll", async () => {
    const f = await fixture(); await fullWorld(f);
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "DONE", attempts: 0, currentStep: null } });
    const generate = vi.fn(async () => f.result()); f.c.avatars.createCharacter = generate;
    const response = styleAnswer(), { usage: _missingUsage, ...unverifiable } = response;
    const fetch = vi.fn(async () => new Response(JSON.stringify(unverifiable), { headers: { "x-request-id": `req_style_${f.id}` } }));
    vi.stubGlobal("fetch", fetch);
    await runGenerationPipeline(f.c, f.id);
    expect(await f.game()).toMatchObject({ status: "MANUAL_REVIEW", styleVersion: "collage-v1", configJson: null });
    expect(JSON.parse((await f.job()).stepsJson)).not.toHaveProperty("boardWizard");
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    const review = await db.auditLog.findFirstOrThrow({ where: { action: IDENTITY_GATE_ACTION, entityId: child.identityAssetId! } });
    expect(JSON.parse(review.metaJson!)).toMatchObject({ approved: false, checks: null, usage: null });
    const ledger = await f.ledger(); expect(ledger.requests).toHaveLength(2);
    expect(ledger.requests.find((r: { requestKey: string }) => r.requestKey === IDENTITY_GATE_KEY)).toMatchObject({ state: "unknown", reserveMicroUsd: 400_000 });
    await runGenerationPipeline(f.c, f.id);
    expect(generate).toHaveBeenCalledOnce(); expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(["deleted", "replaced-lease"] as const)("a %s review writer cannot publish approval after the model answers", async change => {
    const f = await fixture(); await fullWorld(f);
    await generateBoardWizardIdentity(f.c, f.claim, { reserve: f.reserve, generate: async () => f.result(), provenance: f.provenance });
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    const started = deferred<void>(), answer = deferred<{ httpOk: boolean; requestId: string; body: ReturnType<typeof styleAnswer> }>();
    const reviewer = { review: vi.fn(() => { started.resolve(); return answer.promise; }) };
    const running = reviewPublished(f, reviewer);
    const outcome = running.then(() => "unexpected publication", (e: Error) => e.message);
    await started.promise;
    if (change === "deleted") await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId);
    else await db.generationJob.update({ where: { id: f.claim.jobId }, data: { attempts: 2 } });
    answer.resolve({ httpOk: true, requestId: `req_style_${f.id}`, body: styleAnswer() });
    expect(await outcome).toContain("stale or deleted identity claim");
    expect(await db.auditLog.count({ where: { action: IDENTITY_GATE_ACTION, entityId: child.identityAssetId! } })).toBe(0);
    expect((await f.ledger()).requests).toHaveLength(2);
    expect((await f.ledger()).requests.every((r: { state: string }) => r.state === "settled")).toBe(true);
    expect(reviewer.review).toHaveBeenCalledOnce();
    expect(JSON.parse((await f.job()).stepsJson)).not.toHaveProperty("boardWizard");
    if (change === "deleted") {
      expect((await f.game()).status).toBe("DELETED");
      expect(await db.asset.count({ where: { ownerId: f.ownerId, status: "READY" } })).toBe(0);
    } else {
      expect(await f.job()).toMatchObject({ status: "RUNNING", attempts: 2 });
      await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
    }
  });
});


describe("full-source release through the real identity pipeline (synthetic providers)", () => {
  it("keeps its new source contract through reservation, HIGH review and the handoff; no game is published", async () => {
    const { IDENTITY_SOURCE_ACTION, identitySourceAuditId, identitySourceReceipt } = await import("../identity-source-release");
    const f = await fixture(); await fullWorld(f, 12);
    await db.game.update({ where: { id: f.id }, data: { styleVersion: LOCAL_PATCH_STYLE } });
    await db.order.create({ data: { id: `order-${f.id}`, gameId: f.id, userId: f.ownerId, provider: "mock", packageTier: "ONE_WORLD",
      paymentStatus: "PAID", paidAt: new Date(), amountAgorot: 3900 } });
    await db.generationJob.update({ where: { id: f.claim.jobId }, data: { status: "QUEUED", attempts: 0, currentStep: null } });
    await db.auditLog.create({ data: { id: identitySourceAuditId(f.id), actorType: "SYSTEM", action: IDENTITY_SOURCE_ACTION,
      entityType: "Game", entityId: f.id, metaJson: JSON.stringify(identitySourceReceipt(f.id)) } });
    f.c.avatars.createCharacter = vi.fn(async request => {
      expect(request.qaStyleContract?.version).toBe("board-matched-identity/v6");
      return { ...f.result(), costCents: 5.2, providerRequestId: `req_${f.id}_source` };
    });
    const reviews = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)); expect(body.reasoning_effort).toBe("high");
      expect(body.messages[0].content.filter((item: { type: string }) => item.type === "image_url")).toHaveLength(4);
      return Response.json({ model: "gpt-6.1-sol", usage: { prompt_tokens: 2000, completion_tokens: 400 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ checks: { identity: "pass", age: "pass", paintedStyle: "pass", sheetLayout: "pass",
          sourceFaceVisible: "pass", facialVolume: "pass", viewConsistency: "pass" }, reason: "Synthetic full-source evidence; not visual acceptance" }) } }] },
        { headers: { "x-request-id": `req_${f.id}_source_review` } });
    });
    vi.stubGlobal("fetch", reviews);
    await runGenerationPipeline(f.c, f.id);
    expect(f.c.avatars.createCharacter).toHaveBeenCalledOnce(); expect(reviews).toHaveBeenCalledOnce();
    expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING", configJson: null, readyAt: null });
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    const receipt = await db.auditLog.findFirstOrThrow({ where: { entityId: child.identityAssetId!, action: IDENTITY_GATE_ACTION }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(receipt.metaJson!)).toMatchObject({ version: "board-wizard-identity-source-sol-high/v5", approved: true,
      provenance: { promptVersion: "character-v8-full-source-volume-identity", style: { version: "board-matched-identity/v6" } } });
    expect(await identityApprovedForDisplay(f.c, child, 12)).toBe(true);
  });
});

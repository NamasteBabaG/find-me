import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../../lib/test-schema";

// The child wire only ever reaches the test's own mocked fetch; no provider is called.
vi.mock("../../../infra/generation/child-transport", async importOriginal => ({
  ...await importOriginal<typeof import("../../../infra/generation/child-transport")>(),
  privateProviderFetch: (await import("./historical-child-wire")).historicalTestWire,
}));
import { DbStorage } from "../../../infra/storage/db";
import type { Container } from "../../container";
import type { CharacterOutput } from "../../../infra/generation/types";
import { findScene } from "../../../../content/scenes";

const fake = vi.hoisted(() => ({ png: null as Buffer | null, catalogSha256: "", atlasSha256: "", testers: [] as string[] }));
vi.mock("../../../lib/env", () => ({
  env: () => ({ APP_ENV: "qa", GENERATION_ENABLED: "on", GENERATION_DAILY_CENTS: 0, GENERATION_PROVIDER: "openai", GENERATION_MODEL: "gpt-image-2",
    GENERATION_QUALITY: "medium", OPENAI_API_KEY: "synthetic-never-live", LOCAL_PATCH_PROMPT_RELEASE: "v15" }),
  spendGuard: () => ({ appEnv: "qa", realGeneration: true, testers: fake.testers }), flag: () => false,
}));
vi.mock("../board-conditioned-wizard", async original => ({
  ...await original<typeof import("../board-conditioned-wizard")>(), preflightBoardConditionedWizard: async () => undefined,
}));
vi.mock("../scene-art", () => ({ loadSceneArt: async () => fake.png }));
vi.mock("../patch", async original => ({ ...await original<typeof import("../patch")>(), styleReference: async () => fake.png }));
vi.mock("../board-wizard-identity-style", () => ({ buildBoardWizardIdentityStyle: async (_root?: string, version?: string) =>
  ({ png: fake.png!, version: version!, catalogSha256: fake.catalogSha256, atlasSha256: fake.atlasSha256, examples: [] }) }));
vi.mock("../local-patch-identity", async original => ({
  ...await original<typeof import("../local-patch-identity")>(), preflightLocalPatchIdentity: async () => undefined,
}));
const alerts = vi.hoisted(() => ({ sent: [] as { gameId: string; kind: string; problems?: string[] }[] }));
vi.mock("../../admin-alert.service", async original => ({
  ...await original<typeof import("../../admin-alert.service")>(),
  sendAdminAlert: vi.fn(async (_c: unknown, input: { gameId: string; kind: string; problems?: string[] }) => {
    alerts.sent.push(input); return { sent: [], failed: [], skipped: [] };
  }),
}));

import { readBoardConditionedCatalog } from "../board-conditioned-catalog";
import { runGenerationPipeline } from "../pipeline";
import { deleteGame } from "../../game.service";
import { IDENTITY_GATE_ACTION, identityApprovedForDisplay } from "../board-wizard-identity-gate";
import { sha256Bytes } from "../fixed-sprite";
import { LOCAL_PATCH_STYLE } from "../local-patch-world";
import { IDENTITY_FEATURES, SHEET_CHECKS, SOFT_IDENTITY_GATE_VERSION } from "../../../domain/generation/identity-sheet-decision";
import { IDENTITY_REVIEW_POLICY_ACTION, IDENTITY_SOURCE_ACTION, identityReviewPolicyAuditId, identityReviewPolicyReceipt,
  identitySourceAuditId, identitySourceReceipt } from "../identity-source-release";

let db: PrismaClient, scratch: string, png: Buffer, seq = 0;
beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-identity-soft-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  png = await sharp({ create: { width: 32, height: 32, channels: 4, background: "#4c697c" } }).png().toBuffer();
  fake.png = png; fake.atlasSha256 = sha256Bytes(png); fake.catalogSha256 = (await readBoardConditionedCatalog()).sha256;
});
beforeEach(() => {
  process.env.QA_BOARD_CONDITIONED_WIZARD = "true"; alerts.sent = [];
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected HTTP is forbidden in soft identity tests"); }));
});
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => {
  delete process.env.QA_BOARD_CONDITIONED_WIZARD; await db.$disconnect();
  const target = path.resolve(scratch);
  if (path.dirname(target) === realpathSync(tmpdir()) && path.basename(target).startsWith("findme-identity-soft-")) rmSync(target, { recursive: true, force: true });
});

type Patch = { visibility?: string; features?: Record<string, string>; checks?: Record<string, string> };
const softAnswer = (patch: Patch = {}) => ({
  sourcePhoto: { visibility: patch.visibility ?? "clear", note: "Synthetic: complete face visible." },
  features: Object.fromEntries(IDENTITY_FEATURES.map(f => [f, { source: "synthetic photo " + f, sheet: "synthetic sheet " + f, match: patch.features?.[f] ?? "same" }])),
  checks: Object.fromEntries(SHEET_CHECKS.map(k => [k, { severity: patch.checks?.[k] ?? "none", note: "synthetic " + k }])),
  fixes: [], reason: "Synthetic correspondence summary; no visual quality claim.",
});

/** A paid catalog-12 world pinned at draft time to the full source and the soft review. */
async function world(opts: { softPin?: boolean } = {}) {
  const id = `identity-soft-${++seq}`, ownerId = `${id}-owner`, childId = `${id}-child`, photoId = `${id}-photo`, email = `${id}@example.invalid`;
  await db.user.create({ data: { id: ownerId, email } }); fake.testers.push(email);
  await db.asset.create({ data: { id: photoId, ownerId, type: "ORIGINAL_PHOTO", visibility: "PRIVATE", storagePath: `private/${photoId}.png`, mimeType: "image/png", bytes: png.length, width: 32, height: 32 } });
  await db.fileBlob.create({ data: { key: `private/${photoId}.png`, contentType: "image/png", data: new Uint8Array(png) } });
  await db.childProfile.create({ data: { id: childId, ownerId, displayName: "Synthetic", ageYears: 8, originalPhotoAssetId: photoId } });
  await db.game.create({ data: { id, ownerId, childProfileId: childId, status: "AVATAR_GENERATING", packageTier: "ONE_WORLD", paidAt: new Date(), styleVersion: LOCAL_PATCH_STYLE, sceneCount: 9 } });
  const { catalog } = await readBoardConditionedCatalog();
  for (const [i, board] of catalog.boards.entries()) await db.gameScene.create({ data: { id: `${id}-board-${i}`, gameId: id, sceneSlug: board.boardId, sceneVersion: 12, orderIndex: i } });
  void findScene;
  await db.order.create({ data: { id: `order-${id}`, gameId: id, userId: ownerId, provider: "mock", packageTier: "ONE_WORLD", paymentStatus: "PAID", paidAt: new Date(), amountAgorot: 3900 } });
  await db.generationJob.create({ data: { id: `job_${id}`, gameId: id, status: "QUEUED", currentStep: null, attempts: 0, stepsJson: JSON.stringify({}) } });
  await db.auditLog.create({ data: { id: identitySourceAuditId(id), actorType: "SYSTEM", action: IDENTITY_SOURCE_ACTION, entityType: "Game", entityId: id, metaJson: JSON.stringify(identitySourceReceipt(id)) } });
  if (opts.softPin !== false) await db.auditLog.create({ data: { id: identityReviewPolicyAuditId(id), actorType: "SYSTEM", action: IDENTITY_REVIEW_POLICY_ACTION,
    entityType: "Game", entityId: id, metaJson: JSON.stringify(identityReviewPolicyReceipt(id)) } });
  const c = { db, storage: new DbStorage(db), analytics: { track() {} }, avatars: { id: "openai" }, adminEmails: [] } as unknown as Container;
  const repairs: (string | undefined)[] = [];
  const createCharacter = vi.fn(async (request: { identityRepair?: { reason: string }; qaStyleContract?: { version: string } }): Promise<CharacterOutput> => {
    expect(request.qaStyleContract?.version).toBe("board-matched-identity/v6");
    repairs.push(request.identityRepair?.reason);
    return { sheetPng: png, sheetWidth: 32, sheetHeight: 32, avatarPng: png, avatarWidth: 32, avatarHeight: 32, costCents: 5.2, model: "gpt-image-2",
      usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 }, providerRequestId: `req_${id}_${createCharacter.mock.calls.length}`, attempts: 1, durationMs: 1 };
  });
  c.avatars.createCharacter = createCharacter as unknown as Container["avatars"]["createCharacter"];
  return { c, id, childId, ownerId, createCharacter, repairs,
    game: () => db.game.findUniqueOrThrow({ where: { id } }), job: () => db.generationJob.findUniqueOrThrow({ where: { id: `job_${id}` } }),
    ledger: async () => JSON.parse((await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: `${id}:board-wizard` } })).snapshotJson) };
}
function judge(answers: (n: number) => unknown, message: (n: number) => Record<string, unknown> = () => ({})) {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    const n = fetch.mock.calls.length, body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: "gpt-6.1-sol", reasoning_effort: "high", store: false, response_format: { type: "json_schema", json_schema: { name: "identity_sheet_soft_v1" } } });
    expect(body.messages[0].content[0].text).toContain("IDENTITY_SHEET_SOFT_V1");
    expect(body.messages[0].content[0].text).not.toMatch(/fictional|synthetic/i);
    expect(body.messages[0].content.filter((x: { type: string }) => x.type === "image_url")).toHaveLength(4);
    return Response.json({ model: "gpt-6.1-sol", usage: { prompt_tokens: 2000, completion_tokens: 400 },
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answers(n)), ...message(n) } }] }, { headers: { "x-request-id": `req_soft_review_${n}` } });
  });
  vi.stubGlobal("fetch", fetch); return fetch;
}
const marker = async (f: Awaited<ReturnType<typeof world>>) => JSON.parse((await f.job()).stepsJson).boardWizardIdentity;

describe("identity-sheet-soft/v1 through the real identity pipeline (synthetic providers, zero spend)", () => {
  it("approves a softened first sheet with minor findings and hands off without a repaint", async () => {
    const f = await world(), reviews = judge(() => softAnswer({ features: { hairColour: "close", faceShape: "close" }, checks: { facialVolume: "major", paintedStyle: "minor" } }));
    await runGenerationPipeline(f.c, f.id);
    expect(f.createCharacter).toHaveBeenCalledOnce(); expect(reviews).toHaveBeenCalledOnce();
    expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING", configJson: null, readyAt: null });
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    const row = await db.auditLog.findFirstOrThrow({ where: { entityId: child.identityAssetId!, action: IDENTITY_GATE_ACTION }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(row.metaJson!)).toMatchObject({ version: SOFT_IDENTITY_GATE_VERSION, approved: true,
      soft: { attempt: 1, decision: { kind: "approve" } }, automaticSelection: { reason: "soft-decision", candidates: [child.identityAssetId] } });
    expect(await identityApprovedForDisplay(f.c, child, 12)).toBe(true);
    expect(alerts.sent).toEqual([]);
  });

  it("repaints with the judge's concrete fixes, approves the third sheet and deletes every sheet", async () => {
    const f = await world(), reviews = judge(n => softAnswer(n < 3 ? { features: { glasses: "different" } } : {}));
    await runGenerationPipeline(f.c, f.id);
    expect(f.createCharacter).toHaveBeenCalledTimes(3); expect(reviews).toHaveBeenCalledTimes(3);
    expect(f.repairs[0]).toBeUndefined();
    for (const [i, feedback] of f.repairs.slice(1).entries()) {
      expect(feedback!.length).toBeLessThanOrEqual(1200);
      expect(JSON.parse(feedback!)).toMatchObject({ order: "soft-fixes/v1", attempt: i + 2 });
      expect(feedback).toContain("glasses");
    }
    expect(await f.game()).toMatchObject({ status: "TARGETS_GENERATING" });
    const checkpoint = JSON.parse((await f.job()).stepsJson).identityBestOfTwo;
    expect(checkpoint.soft.sheets).toHaveLength(3);
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    expect(child.identityAssetId).toBe(checkpoint.soft.sheets[2].identityAssetId);
    expect(checkpoint.selected).toEqual(checkpoint.soft.sheets[2]);
    expect(await identityApprovedForDisplay(f.c, child, 12)).toBe(true);
    const ledger = await f.ledger();
    expect(ledger.requests.map((r: { requestKey: string }) => r.requestKey).filter((k: string) => k.startsWith("wizard:identity:"))).toEqual(["wizard:identity:1", "wizard:identity:2", "wizard:identity:3"]);
    expect(ledger.requests.every((r: { state: string }) => r.state === "settled")).toBe(true);
    await deleteGame(f.c, f.id, { type: "USER", id: f.ownerId }, f.ownerId);
    expect(await db.asset.count({ where: { ownerId: f.ownerId, status: "READY" } })).toBe(0);
  });

  it("stops spending after three repaints, holds and alerts; a later tick buys nothing", async () => {
    const f = await world(), reviews = judge(() => softAnswer({ features: { hairColour: "different" } }));
    await runGenerationPipeline(f.c, f.id);
    expect(f.createCharacter).toHaveBeenCalledTimes(4); expect(reviews).toHaveBeenCalledTimes(4);
    expect(await f.game()).toMatchObject({ status: "MANUAL_REVIEW", configJson: null, readyAt: null });
    expect(await marker(f)).toMatchObject({ state: "held", reason: "identity-attempt-limit" });
    expect(alerts.sent).toEqual([expect.objectContaining({ gameId: f.id, kind: "held-for-review",
      problems: [expect.stringContaining("identity-attempt-limit at sheet 4 of 4"), expect.stringContaining("identity:hairColour:different")] })]);
    expect(JSON.stringify(alerts.sent)).not.toContain("Synthetic");
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    expect(await identityApprovedForDisplay(f.c, child, 12)).toBe(false);
    const before = await f.ledger();
    await runGenerationPipeline(f.c, f.id);
    expect(f.createCharacter).toHaveBeenCalledTimes(4); expect(reviews).toHaveBeenCalledTimes(4);
    expect(await f.ledger()).toEqual(before);
    await db.game.update({ where: { id: f.id }, data: { status: "MANUAL_REVIEW" } });
  });

  it("asks for a new photo instead of repainting when the source photo cannot support the comparison", async () => {
    const f = await world(), reviews = judge(() => softAnswer({ visibility: "unusable" }));
    await runGenerationPipeline(f.c, f.id);
    expect(f.createCharacter).toHaveBeenCalledOnce(); expect(reviews).toHaveBeenCalledOnce();
    expect(await f.game()).toMatchObject({ status: "MANUAL_REVIEW" });
    expect(await marker(f)).toMatchObject({ state: "held", reason: "identity-new-photo-needed" });
    expect(alerts.sent).toEqual([expect.objectContaining({ kind: "held-for-review", problems: [expect.stringContaining("needs-new-photo, source-photo-unclear"), expect.anything()] })]);
  });

  it("a refusal holds at once: never an approval and never a repaint", async () => {
    const f = await world(), reviews = judge(() => softAnswer(), () => ({ refusal: "I can't help with that." }));
    await runGenerationPipeline(f.c, f.id);
    expect(f.createCharacter).toHaveBeenCalledOnce(); expect(reviews).toHaveBeenCalledOnce();
    expect(await marker(f)).toMatchObject({ state: "held", reason: "unresolved-identity" });
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    expect(await identityApprovedForDisplay(f.c, child, 12)).toBe(false);
  });

  it("an unpinned game keeps the strict v5 review: soft schema never sent", async () => {
    const f = await world({ softPin: false });
    const reviews = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).response_format).toEqual({ type: "json_object" });
      return Response.json({ model: "gpt-6.1-sol", usage: { prompt_tokens: 2000, completion_tokens: 400 }, choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
        checks: { identity: "pass", age: "pass", paintedStyle: "pass", sheetLayout: "pass", sourceFaceVisible: "pass", facialVolume: "pass", viewConsistency: "pass" },
        reason: "Synthetic full-source evidence; not visual acceptance" }) } }] }, { headers: { "x-request-id": "req_strict_review" } });
    });
    vi.stubGlobal("fetch", reviews);
    await runGenerationPipeline(f.c, f.id);
    expect(reviews).toHaveBeenCalledOnce();
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.childId } });
    const row = await db.auditLog.findFirstOrThrow({ where: { entityId: child.identityAssetId!, action: IDENTITY_GATE_ACTION }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(row.metaJson!)).toMatchObject({ version: "board-wizard-identity-source-sol-high/v5" });
    expect(JSON.parse(row.metaJson!)).not.toHaveProperty("soft");
  });
});

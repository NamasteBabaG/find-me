import { c, db, draft, state } from "./image26-fixture";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHILD_PROVIDER_GRANT } from "../../../domain/generation/child-provider-grant";
import { FACE_IDENTITY26, IDENTITY26, IMAGE26 } from "../../../domain/generation/planner/image26";
import { IDENTITY_FEATURES, SHEET_CHECKS, SOFT_IDENTITY_POLICY_V2, softIdentityPrompt } from "../../../domain/generation/identity-sheet-decision";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { GenerationPaused, assertGenerationSpendAllowed, boardWizardBudgetOf, boardWizardWorldId, reserveBoardWizardIdentity } from "../board-conditioned-wizard";
import { identityProvenanceSchema } from "../board-wizard-identity-gate";
import { recoveredFirstAttempt, type BoardWizardIdentityClaim } from "../board-wizard-identity-lifecycle";
import { sha256Bytes } from "../fixed-sprite";
import { identityDispatch } from "../image26-dispatch";
import { image26EnrollmentOf, sealImage26 } from "../image26-enrollment";
import { productionSpendConfirmed, trialSpendConfirmed } from "../image26-financial";
import { runGenerationPipeline } from "../pipeline";
import { sealDetectiveSourceFamily } from "../source-family-scope";
import { syntheticImage26Wire } from "./image26-complete-wire";

/**
 * image26-production/v1, step 5 (admission and money): a production game sealed at checkout and PAID through the
 * webhook passes the same money and admission gates a QA trial game does, under the production authority instead of a
 * trial seat. Synthetic ids, photos and orders only; no provider is called except the simulated wire below.
 */
const payplus = { ...c, payment: { id: "payplus" } } as unknown as typeof c;
const face = { x: .25, y: .25, w: .5, h: .5 };
beforeEach(() => {
  state.production = true;
  state.face = true;
  state.dailyLimit = 15_000;
  vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

/** A production draft sealed under PayPlus, then a declined card and a second, paid order (the webhook's record). */
async function paidProduction(name: string, { declined = true, world = "journey", detectives = true, image = undefined as Buffer | undefined } = {}) {
  const f = await draft(name, world, detectives);
  if (image) {
    await db.fileBlob.update({ where: { key: "private/photo-" + f.gameId + ".jpg" }, data: { data: new Uint8Array(image) } });
    await db.asset.update({ where: { id: f.claim.photoAssetId }, data: { bytes: image.length } });
  }
  await db.$transaction(async tx => { await sealDetectiveSourceFamily(tx, f.gameId); await sealImage26(tx, f.gameId, "payplus"); });
  const order = (id: string, status: "FAILED" | "PAID") => db.order.create({ data: { id: "ord-" + id + "-" + f.gameId, gameId: f.gameId,
    userId: f.userId, provider: "payplus", packageTier: "ONE_WORLD", paymentStatus: status, amountAgorot: 2900,
    ...(status === "PAID" ? { paidAt: new Date(), providerPaymentId: "pp-sale-" + f.gameId } : {}),
    events: { create: { id: "evt-" + id + "-" + f.gameId, provider: "payplus", providerEventId: "pp-" + id + "-" + f.gameId,
      kind: status, payloadJson: "{}" } } } });
  if (declined) await order("declined", "FAILED");
  await order("paid", "PAID");
  await db.game.update({ where: { id: f.gameId }, data: { status: "PAID", paidAt: new Date() } });
  return f;
}

/** The identity stage claimed: AVATAR_GENERATING, a RUNNING avatar job and the empty wallet the first claim writes. */
async function admitted(f: Awaited<ReturnType<typeof paidProduction>>) {
  await db.game.update({ where: { id: f.gameId }, data: { status: "AVATAR_GENERATING" } });
  await db.generationJob.create({ data: { id: f.claim.jobId, gameId: f.gameId, attempts: 1, currentStep: "avatar", status: "RUNNING", stepsJson: "{}" } });
  await db.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, boardWizardWorldId(f.gameId)));
  const photo = Buffer.from((await db.fileBlob.findUniqueOrThrow({ where: { key: "private/photo-" + f.gameId + ".jpg" } })).data);
  const provenance = identityProvenanceSchema.parse({ promptVersion: FACE_IDENTITY26.prompt, quality: "medium",
    photoAssetId: f.claim.photoAssetId, photoSha256: sha256Bytes(photo), crop: face, ageYears: 8,
    style: { version: IDENTITY26.style, atlasSha256: "f".repeat(64), catalogSha256: "b".repeat(64) } });
  return { photo, provenance, claim: f.claim as BoardWizardIdentityClaim };
}
const dispatchOf = (f: Awaited<ReturnType<typeof admitted>>, ctx = payplus) =>
  identityDispatch(ctx, f.claim, f.provenance, f.photo, 1, { childId: f.claim.childId, name: f.claim.childName });
const identityRequest = (fingerprint: string) => ({ requestKey: "wizard:identity:1", scope: "identity", reserveMicroUsd: 500_000,
  operationFingerprint: fingerprint }) as const;
/** Trial seats and QA stop records that name this game: a production world holds none. */
const seatAndStopRows = (gameId: string) => db.auditLog.count({ where: { action: { in: ["generation:trial26-seat/v1",
  "generation:trial26-purchases-stopped/v1"] }, metaJson: { contains: gameId } } });

describe("the final financial check (image26-financial)", () => {
  it("confirms a production POST on a declined-then-paid order, the $6 world and the daily ceiling, with no trial", async () => {
    const f = await admitted(await paidProduction("prod-fin-ok"));
    const dispatch = await dispatchOf(f);
    await reserveBoardWizardIdentity(payplus, f.claim.gameId, dispatch.fingerprint, 1);
    const request = { requestKey: "wizard:identity:1", scope: "identity" as const, reserveMicroUsd: 500_000,
      operationFingerprint: (await boardWizardBudgetOf(payplus).readRequest(boardWizardWorldId(f.claim.gameId), "wizard:identity:1"))!.operationFingerprint };
    const confirm = (rt = { paymentId: "payplus", storageId: "db" }, r = request) =>
      db.$transaction(tx => productionSpendConfirmed(tx, f.claim.gameId, "AVATAR_GENERATING", r, rt));
    expect(await confirm()).toBe(true);
    // The QA rule never confirms a production enrollment.
    expect(await db.$transaction(tx => trialSpendConfirmed(tx, f.claim.gameId, "AVATAR_GENERATING", request))).toBe(false);
    expect(await confirm({ paymentId: "mock", storageId: "db" })).toBe(false);
    expect(await confirm(undefined, { ...request, reserveMicroUsd: 499_999 })).toBe(false);
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    expect(await confirm()).toBe(false);
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    state.dailyLimit = 0; // A production without a daily ceiling is closed, not unlimited.
    expect(await confirm()).toBe(false);
    state.dailyLimit = 1;
    expect(await confirm()).toBe(false);
    state.dailyLimit = 15_000;
    await db.order.updateMany({ where: { gameId: f.claim.gameId, paymentStatus: "PAID" }, data: { refundedAt: new Date() } });
    expect(await confirm()).toBe(false);
    expect(await seatAndStopRows(f.claim.gameId)).toBe(0);
  });

  it("never confirms a QA trial enrollment, whatever the runtime", async () => {
    state.production = false;
    const qa = await draft("qa-fin-alias");
    await qa.checkout();
    const request = identityRequest("e".repeat(64));
    for (const rt of [{ paymentId: "mock", storageId: "db" }, { paymentId: "payplus", storageId: "db" }])
      expect(await db.$transaction(tx => productionSpendConfirmed(tx, qa.gameId, "AVATAR_GENERATING", request, rt))).toBe(false);
  });
});

describe("the identity dispatch (image26-dispatch)", () => {
  it("dispatches a production face sheet on gpt-image-2.6 under the family route, and sends only while the authority holds", async () => {
    const f = await admitted(await paidProduction("prod-dispatch"));
    const dispatch = await dispatchOf(f);
    expect(dispatch.model).toBe(IMAGE26);
    expect(dispatch.input).toMatchObject({ imageModel: IMAGE26, faceCrop26: "face-crop-v1" });
    expect(dispatch.input).not.toHaveProperty("allowFullSource26");
    expect(dispatch.fingerprint).toMatchObject({ contract: FACE_IDENTITY26, enrollment: { authority: { kind: "production" } } });
    await reserveBoardWizardIdentity(payplus, f.claim.gameId, dispatch.fingerprint, 1);
    await expect(dispatch.input.beforeImageSend!({ sourceSha256: f.provenance.photoSha256, crop: face, ageYears: 8,
      atlasSha256: "f".repeat(64), catalogSha256: "b".repeat(64), repair: false })).resolves.toBeUndefined();
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    await expect(dispatch.input.beforeImageSend!({ sourceSha256: f.provenance.photoSha256, crop: face, ageYears: 8,
      atlasSha256: "f".repeat(64), catalogSha256: "b".repeat(64), repair: false })).rejects.toBeInstanceOf(GenerationPaused);
    expect(await seatAndStopRows(f.claim.gameId)).toBe(0);
  });

  it("holds (a resumable pause, not a fault) before any reservation when the grant is gone or the runtime is not PayPlus", async () => {
    const f = await admitted(await paidProduction("prod-dispatch-closed"));
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    await expect(dispatchOf(f)).rejects.toMatchObject({ name: "GenerationPaused", why: "production-authority" });
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    await expect(dispatchOf(f, c)).rejects.toMatchObject({ name: "GenerationPaused", why: "production-authority" });
    // A refunded sale is a fault, not a pause: the money is gone.
    await db.order.updateMany({ where: { gameId: f.claim.gameId, paymentStatus: "PAID" }, data: { refundedAt: new Date() } });
    await expect(dispatchOf(f)).rejects.toThrow(/unauthorised/);
    expect(await boardWizardBudgetOf(payplus).readRequest(boardWizardWorldId(f.claim.gameId), "wizard:identity:1")).toBeNull();
  });
});

describe("the reservation transaction (board-conditioned-wizard budget)", () => {
  it("checks the authority, the $6 world and the daily ceiling inside the reservation, and keeps no pending row when refused", async () => {
    const f = await admitted(await paidProduction("prod-reserve"));
    const wallet = boardWizardWorldId(f.claim.gameId), ledger = boardWizardBudgetOf(payplus);
    const pending = async () => (await ledger.audit(wallet)).pendingRequestKeys;
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    await expect(ledger.reserve(wallet, identityRequest("1".repeat(64)))).rejects.toMatchObject({ why: "production-authority" });
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    state.dailyLimit = 0;
    await expect(ledger.reserve(wallet, identityRequest("1".repeat(64)))).rejects.toMatchObject({ why: "daily-ceiling" });
    state.dailyLimit = 1;
    await expect(ledger.reserve(wallet, identityRequest("1".repeat(64)))).rejects.toMatchObject({ why: "daily-ceiling" });
    expect(await pending()).toEqual([]);
    state.dailyLimit = 15_000;
    await ledger.reserve(wallet, { requestKey: "prior", scope: "judge", operationFingerprint: "2".repeat(64), reserveMicroUsd: 5_600_000 });
    await expect(ledger.reserve(wallet, identityRequest("1".repeat(64)))).rejects.toMatchObject({ code: "cap_exceeded" });
    expect(await pending()).toEqual(["prior"]);
    expect(await seatAndStopRows(f.claim.gameId)).toBe(0);
  });
});

describe("the spend check (board-conditioned-wizard)", () => {
  it("permits a declined-then-paid production world, pauses when the authority is gone, and refuses a refund", async () => {
    const f = await admitted(await paidProduction("prod-spend"));
    await expect(assertGenerationSpendAllowed(payplus, f.claim.ownerId, f.claim.gameId)).resolves.toBeUndefined();
    await expect(assertGenerationSpendAllowed(c, f.claim.ownerId, f.claim.gameId)).rejects.toMatchObject({ why: "production-authority" });
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    await expect(assertGenerationSpendAllowed(payplus, f.claim.ownerId, f.claim.gameId)).rejects.toMatchObject({ why: "production-authority" });
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    state.dailyLimit = 0;
    await expect(assertGenerationSpendAllowed(payplus, f.claim.ownerId, f.claim.gameId)).rejects.toMatchObject({ why: "daily-ceiling" });
    state.dailyLimit = 15_000;
    await expect(assertGenerationSpendAllowed(payplus, "usr-someone-else", f.claim.gameId)).rejects.toThrow();
    await db.order.updateMany({ where: { gameId: f.claim.gameId, paymentStatus: "PAID" }, data: { refundedAt: new Date() } });
    await expect(assertGenerationSpendAllowed(payplus, f.claim.ownerId, f.claim.gameId)).rejects.toThrow(/payment authority|paid, unrefunded/);
  });
});

describe("the identity lifecycle", () => {
  it("recovers a first attempt of a declined-then-paid production world", async () => {
    const f = await admitted(await paidProduction("prod-recover"));
    const marker = { version: "generation:missing-first-identity/v1", source: (await import("../board-conditioned-source")).boardConditioningHash([f.claim.gameId, f.claim.photoAssetId]), attempt: 2 };
    await db.auditLog.create({ data: { id: "aud_missing_identity_" + f.claim.gameId, actorType: "SYSTEM", entityType: "Game",
      entityId: f.claim.gameId, action: "generation:missing-first-identity/v1", metaJson: JSON.stringify(marker) } });
    expect(await recoveredFirstAttempt(payplus, f.claim.gameId, f.claim.photoAssetId, marker)).toBe(2);
  });
});

describe("the pipeline (admission)", () => {
  const answer = JSON.stringify({ sourcePhoto: { visibility: "clear", note: "Synthetic routing only." },
    features: Object.fromEntries(IDENTITY_FEATURES.map(k => [k, { source: "synthetic " + k, sheet: "synthetic " + k, match: "same" }])),
    checks: Object.fromEntries(SHEET_CHECKS.map(k => [k, { severity: "none", note: "synthetic " + k }])), fixes: [], reason: "Synthetic routing only." });

  it("leaves a production world untouched, with a named hold, while its authority does not hold here", async () => {
    const f = await paidProduction("prod-pipe-closed");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const avatars = new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" });
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    await runGenerationPipeline({ ...payplus, avatars }, f.gameId);
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    await runGenerationPipeline({ ...c, avatars }, f.gameId); // the right grant on a mock till
    expect(await db.generationJob.findUnique({ where: { id: f.claim.jobId } })).toBeNull();
    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).toMatchObject({ status: "PAID" });
    expect(warn.mock.calls.filter(([m]) => String(m).includes("production-authority-not-live"))).toHaveLength(2);
  });

  it("admits a declined-then-paid production world: one identity sheet and one soft review under the grant, no trial seat", async () => {
    const image = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } }).png().toBuffer();
    const f = await paidProduction("prod-pipe-run", { image });
    const wire = syntheticImage26Wire(13);
    let images = 0, reviews = 0;
    const send = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/images/edits")) { images++; return wire.send(url, init); }
      if (!String(url).endsWith("/chat/completions") || init?.method !== "POST") throw Error("Unexpected provider operation");
      const body = JSON.parse(String(init.body));
      expect(body.messages[0].content[0].text).toBe(softIdentityPrompt(8, "face-crop", SOFT_IDENTITY_POLICY_V2));
      reviews++;
      return Response.json({ model: body.model, usage: { prompt_tokens: 2000, completion_tokens: 400 },
        choices: [{ finish_reason: "stop", message: { content: answer } }] }, { headers: { "x-request-id": "req_synthetic_prod_" + reviews } });
    });
    vi.stubGlobal("fetch", send);
    const ctx = { ...payplus, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) };
    for (let i = 0; i < 4; i++) {
      await runGenerationPipeline(ctx, f.gameId, { hardDeadlineAt: Date.now() + 290_000 });
      if ((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).status !== "AVATAR_GENERATING") break;
    }
    const game = await db.game.findUniqueOrThrow({ where: { id: f.gameId }, include: { childProfile: true } });
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: f.claim.jobId } });
    expect({ images, reviews, status: game.status, error: game.lastError, jobError: job.lastError })
      .toMatchObject({ images: 1, reviews: 1, status: "TARGETS_GENERATING" });
    expect(wire.stats().errors).toEqual([]);
    const rows = JSON.parse((await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: boardWizardWorldId(f.gameId) } })).snapshotJson).requests;
    expect(rows.map((r: { requestKey: string; state: string }) => [r.requestKey.split(":").slice(0, 2).join(":"), r.state]))
      .toEqual([["wizard:identity", "settled"], ["wizard:identity-style", "settled"]]);
    expect((await image26EnrollmentOf(db, f.gameId))!.authority.kind).toBe("production");
    // The handoff to painting (enrollment steps 6 and 7, image26-production-paint.test.ts). This container has no
    // background review transport, so the world refuses to enroll its subject policy before any purchase: a named
    // planner stop, never a silent no-op, and nothing is sent or bought.
    const sent = send.mock.calls.length;
    await runGenerationPipeline(ctx, f.gameId, { hardDeadlineAt: Date.now() + 290_000 });
    expect(send).toHaveBeenCalledTimes(sent);
    expect(await db.generationJob.findUniqueOrThrow({ where: { id: f.claim.jobId } })).toMatchObject({
      currentStep: "local-patch:planner-fault", lastError: expect.stringContaining("the background review transport is not configured") });
    expect(JSON.parse((await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: boardWizardWorldId(f.gameId) } })).snapshotJson)
      .requests).toHaveLength(2);
    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).toMatchObject({ status: "TARGETS_GENERATING" });
    expect(await seatAndStopRows(f.claim.gameId)).toBe(0);
  }, 120_000);
});

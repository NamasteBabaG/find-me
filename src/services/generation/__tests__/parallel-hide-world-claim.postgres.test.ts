import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { DETECTIVE_PATCH_BOARDS } from "../../../../content/detectives/runtime-release";
import { DETECTIVES_OPERATIONAL_RELEASE } from "../../../domain/generation/detectives-operational-policy";
import { GUIDED_FRAME_RECOVERY_VERSION, guidedFrameGeometry } from "../../../domain/generation/guided-frame-recovery";
import { nativeMaskTailCandidate, NATIVE_MASK_TAIL_VERSION } from "../../../domain/generation/native-mask-tail";
import { cropOf, maskForHide } from "../../../domain/scene/local-patch-hides";
import { localPatchReturnRegion } from "../../../domain/scene/local-patch-return-region";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";
import { DbStorage } from "../../../infra/storage/db";
import { createEmpiricalSunburstEditAdapter } from "../../../infra/generation/bounded-local-patch-edit";
import { fixedSourceFailureReceipt } from "../../../infra/generation/fixed-source-diagnostics";
import { LOCAL_PATCH_SUNBURST_IMAGE_POLICY, localPatchRenderPolicySha256 } from "../../../infra/generation/openai-local-patch";
import type { BackgroundReviewTransport } from "../../../infra/generation/types";
import type { Container } from "../../container";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { reviewBoardWizardIdentity } from "../board-wizard-identity-gate";
import { buildBoardWizardIdentityStyle } from "../board-wizard-identity-style";
import { pinDetectivesOperationalPolicy } from "../detectives-operational-policy";
import { sha256Bytes } from "../fixed-sprite";
import { pinIdentitySourceRelease } from "../identity-source-release";
import { LOCAL_PATCH_LEAN_RELEASE, pinLeanRelease } from "../lean-release";
import { enrollLeanWorld } from "../lean-enrollment";
import { readShippedBoardArt, type LocalPatchHideDeps } from "../local-patch-hide";
import { LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION } from "../local-patch-prompt";
import { LOCAL_PATCH_STYLE, runLocalPatchWorldSlice } from "../local-patch-world";
import { LOCAL_PATCH_SUNBURST_PAINTER, pinLocalPatchPainter } from "../painter-release";
import { pinParallelHides } from "../parallel-hide-release";
import { pinLocalPatchSourceFamily, resolveLocalPatchBoardsForGame } from "../source-placement-release";
import { DUAL_VISUAL_REVIEW_V3, pinVisualReviewRelease } from "../visual-review-release";
import { bill, paintedOk, seedApprovedGame } from "./local-patch-fixtures";
import * as completion from "../detectives-completion-budget";

const fixtureEnv = vi.hoisted(() => ({ owners: [] as string[], appEnv: "qa" as "qa" | "production", parallelGate: "on" }));
vi.mock("../../../lib/env", () => ({ env: () => ({
  APP_ENV: fixtureEnv.appEnv, GENERATION_ENABLED: "on", GENERATION_DAILY_CENTS: 0, LOCAL_PATCH_PLAYER_REVIEW: "on",
  LOCAL_PATCH_PARALLEL_HIDES: fixtureEnv.parallelGate,
  GENERATION_PROVIDER: "openai", GENERATION_MODEL: "gpt-image-2", GENERATION_QUALITY: "medium",
  LOCAL_PATCH_PROMPT_RELEASE: "v19", LOCAL_PATCH_IDENTITY_SOURCE: "full-source-v1", LOCAL_PATCH_PARALLEL_PAINTS: 3,
}), spendGuard: () => ({ appEnv: fixtureEnv.appEnv, realGeneration: true, testers: fixtureEnv.owners }), flag: () => false, adminEmails: () => [] }));

// Opt in with the isolated PG client used by the R5 load tests, and a fresh
// synthetic_parallel_claim database and owner role. Apply the scratch schema.
const database = process.env.FINDME_PG_PARALLEL_CLAIM_URL;

function postgres() {
  const url = new URL(database!);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hostname !== "127.0.0.1"
    || url.username !== "synthetic_parallel_claim" || url.pathname !== "/synthetic_parallel_claim" || url.search || url.hash)
    throw Error("FINDME_PG_PARALLEL_CLAIM_URL must name the dedicated loopback claim fixture");
  const clientPath = process.env.FINDME_PG_ASSET_LOAD_CLIENT;
  if (!clientPath || !isAbsolute(clientPath)) throw Error("Set FINDME_PG_ASSET_LOAD_CLIENT to the isolated PostgreSQL client");
  const { PrismaClient: Pg } = createRequire(import.meta.url)(clientPath) as { PrismaClient: typeof PrismaClient };
  url.searchParams.set("connection_limit", "1");
  url.searchParams.set("pool_timeout", "10");
  url.searchParams.set("pgbouncer", "true");
  const databaseUrl = url.toString();
  const clients = Array.from({ length: 3 }, () => new Pg({ datasources: { db: { url: databaseUrl } } }));
  return { clients, databaseUrl, close: () => Promise.all(clients.map(db => db.$disconnect())) };
}

async function seed(c: Container, gameId: string) {
  const { db } = c;
  const { userId, email, sheet } = await seedApprovedGame(c, db, {
    gameId, approved: false, status: "DRAFT", withJob: false, styleVersion: LOCAL_PATCH_STYLE,
    scenes: DETECTIVE_PATCH_BOARDS.map(board => ({ slug: board.board, version: 13 })),
  });
  fixtureEnv.owners.push(email);
  const childId = `chl-${gameId}`, photoId = `ast-photo-${gameId}`, identityId = `ast-sheet-${gameId}`;
  await db.game.update({ where: { id: gameId }, data: { searchLevel: "detectives" } });
  await db.childProfile.update({ where: { id: childId }, data: { originalPhotoAssetId: null } });
  await db.$transaction(async tx => {
    await pinVisualReviewRelease(tx, gameId, DUAL_VISUAL_REVIEW_V3);
    await pinLeanRelease(tx, gameId, LOCAL_PATCH_LEAN_RELEASE);
    await pinLocalPatchPainter(tx, gameId, LOCAL_PATCH_SUNBURST_PAINTER);
    await pinIdentitySourceRelease(tx, gameId);
    await pinLocalPatchSourceFamily(tx, gameId, { sceneVersion: 13, searchLevel: "detectives" });
    await pinDetectivesOperationalPolicy(tx, gameId, DETECTIVES_OPERATIONAL_RELEASE, c.storage.id);
    await pinParallelHides(tx, gameId);
  });
  await c.storage.put(`private/photo-${gameId}.jpg`, sheet, "image/png");
  await db.childProfile.update({ where: { id: childId }, data: { originalPhotoAssetId: photoId } });
  const paidAt = new Date();
  await db.order.create({ data: { id: `order-${gameId}`, gameId, userId, provider: "mock", packageTier: "ONE_WORLD",
    amountAgorot: 3900, paymentStatus: "PAID", paidAt } });
  await db.game.update({ where: { id: gameId }, data: { status: "TARGETS_GENERATING", paidAt } });
  await db.generationJob.create({ data: { id: `job_${gameId}`, gameId, status: "QUEUED" } });
  const atlas = await buildBoardWizardIdentityStyle(undefined, "board-matched-identity/v6", "journey", undefined, { sceneVersion: 13 });
  const checks = { identity: "pass", age: "pass", paintedStyle: "pass", sheetLayout: "pass", sourceFaceVisible: "pass", facialVolume: "pass", viewConsistency: "pass" };
  const receipt = await reviewBoardWizardIdentity({ db, apiKey: "mock", budget: boardWizardBudgetOf(c), beforeDispatch: async () => {},
    write: work => db.$transaction(work), reviewer: { review: async () => ({ httpOk: true, requestId: `req_identity_${gameId}`,
      body: { model: "gpt-6.1-sol", usage: { prompt_tokens: 1500, completion_tokens: 150 }, choices: [{ finish_reason: "stop",
        message: { content: JSON.stringify({ checks, reason: "Synthetic identity with controlled reply" }) } }] } }) } },
  { gameId, identityAssetId: identityId, sheet, photo: sheet, atlas: atlas.png, contentVersion: 13,
    provenance: { promptVersion: "character-v8-full-source-volume-identity", quality: "medium", photoAssetId: photoId,
      photoSha256: sha256Bytes(sheet), ageYears: 8, crop: null,
      style: { version: "board-matched-identity/v6", catalogSha256: atlas.catalogSha256, atlasSha256: atlas.atlasSha256 } } });
  expect(receipt.approved).toBe(true);
}

async function claimFixture(respond?: (input: Parameters<LocalPatchHideDeps["render"]>[0], source: Container,
  index: number) => Promise<Awaited<ReturnType<LocalPatchHideDeps["render"]>> | undefined>, boardSlug?: string) {
  const { clients, databaseUrl, close } = postgres();
  const [observer, ...workers] = clients;
  const gameId = `game_synthetic_parallel_claim_${randomUUID()}`;
  const jobId = `job_${gameId}`;
  const network = vi.fn(async () => { throw Error("Live providers are disabled in this fixture"); });
  vi.stubGlobal("fetch", network);
  let reviews = 0;
  const backgroundReview: BackgroundReviewTransport = { namespace: "openai:find-me-existing",
    create: async () => ({ responseId: `resp_synthetic_claim_${++reviews}` }), retrieve: async () => ({ status: "in_progress" }), cancel: async () => {} };
  const container = (db: PrismaClient) => ({ db, databaseUrl, storage: new DbStorage(db), backgroundReview, visualReview: { request: network },
    email: { id: "console", send: async () => ({ id: "synthetic-no-send" }) }, appUrl: "https://synthetic.invalid",
    secret: "synthetic-no-auth", adminEmails: [], analytics: { track: vi.fn() }, emailFallbackTo: null } as unknown as Container);
  try {
    const source = container(observer!);
    await seed(source, gameId);
    const firstScene = await observer!.gameScene.findFirstOrThrow({ where: { gameId }, orderBy: { orderIndex: "asc" } });
    const { boards } = await resolveLocalPatchBoardsForGame(observer!, gameId, 13);
    const board = boards.find(item => item.board === (boardSlug ?? firstScene.sceneSlug))!;
    const paints: { worker: number; requestKey: string }[] = [];
    const paintDigests = new Map<string, string>();
    const deps = (worker: number): LocalPatchHideDeps => ({ readBoardArt: readShippedBoardArt,
      renderPolicySha256: localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY), render: network, judge: network,
      prepareBoundedRender: async input => {
        const submission = { worldId: input.worldId, requestKey: input.requestKey, operationFingerprint: input.operationFingerprint,
          wireFingerprint: input.operationFingerprint };
        return { submission, usageCeiling: { textInputTokens: 0, imageInputTokens: 0, imageOutputTokens: 150_000 },
        rateCard: { textInput: 0, imageInput: 0, imageOutput: 1 }, dispatch: async () => {
          const hide = board.hides.find(item => input.requestKey.startsWith(`${item.id}:`));
          if (!hide) throw Error("Unexpected board in the first concurrent wave");
          paints.push({ worker, requestKey: input.requestKey });
          const injected = await respond?.(input, source, paints.length - 1);
          if (injected) return { ...injected, submission };
          const mask = maskForHide(hide), returned = localPatchReturnRegion(cropOf(hide), mask, hide.returnRect).local;
          const frame = input.placementGuidePng ? guidedFrameGeometry(mask, returned).target : mask;
          const figure = await sharp({ create: { width: Math.round(frame.width * .6), height: Math.round(frame.height * .8),
            channels: 4, background: input.requestKey.endsWith(":render:3") ? "#b1382d" : "#203ca0" } }).png().toBuffer();
          const png = await sharp(input.stylePng).composite([{ input: figure, left: frame.left + Math.round(frame.width * .2),
            top: frame.top + Math.round(frame.height * .2) }]).png().toBuffer();
          paintDigests.set(input.requestKey, sha256Bytes(png));
          return { ...paintedOk(png, { ...bill(`${gameId}-${input.requestKey}`, 66_500), model: "gpt-image-2.6-sunburst" }), submission };
        } }; },
    });
    return { observer: observer!, workers, gameId, jobId, board, boards, source, container, network, paints, paintDigests, deps,
      close: async () => { vi.unstubAllGlobals(); await close(); } };
  } catch (error) {
    vi.unstubAllGlobals();
    await close();
    throw error;
  }
}

it.skipIf(!database)("admits one world claim and one three-hide paint wave when two PostgreSQL workers race", async () => {
  const { observer, workers, gameId, jobId, board, source, container, network, paints, deps, close } = await claimFixture();
  try {
    const expected = board.hides.map(hide => `${hide.id}:${hide.pose}:render:1`);
    let arrived = 0;
    let releaseClaim!: () => void;
    const claimBarrier = new Promise<void>(resolve => { releaseClaim = resolve; });
    const contenders = workers.map(worker => worker.$extends({ query: { generationJob: { async updateMany({ args, query }) {
      if (args.where?.id === jobId && args.data.status === "RUNNING" && ++arrived === 2) releaseClaim();
      if (args.where?.id === jobId && args.data.status === "RUNNING") await claimBarrier;
      return query(args);
    } } } }) as unknown as PrismaClient);
    const results = await Promise.all(contenders.map((db, worker) => runLocalPatchWorldSlice(container(db), deps(worker), gameId,
      { hardDeadlineAt: Date.now() + 270_000 })));
    expect(arrived).toBe(2);
    expect(results.map(result => result.claimed).sort()).toEqual([false, true]);
    expect(paints.map(paint => paint.requestKey).sort()).toEqual([...expected].sort());
    expect([...new Set(paints.map(paint => paint.worker))]).toEqual([results.findIndex(result => result.claimed)]);
    expect(results.find(result => result.claimed)?.outcomes).toHaveLength(3);
    expect((await observer!.generationJob.findUniqueOrThrow({ where: { id: jobId } })).attempts).toBe(1);
    const paid = await Promise.all(expected.map(key => boardWizardBudgetOf(source).readRequest(boardWizardWorldId(gameId), key)));
    expect(paid).toMatchObject(expected.map(requestKey => ({ requestKey, state: "settled",
      evidence: { providerRequestId: `${gameId}-${requestKey}`, amountMicroUsd: 66_500 } })));

    // A live lease stays held even if this caller read the current attempt.
    const job = observer!.generationJob;
    await job.update({ where: { id: jobId }, data: { status: "RUNNING", currentStep: "local-patch" } });
    await expect(runLocalPatchWorldSlice(container(workers[0]!), deps(0), gameId)).resolves.toMatchObject({ claimed: false });
    await job.update({ where: { id: jobId }, data: { status: "QUEUED", currentStep: "local-patch" } });
    // A changed attempt denies an old caller even while the job is eligible.
    let changedAttempt = false;
    const stale = workers[0]!.$extends({ query: { generationJob: { async updateMany({ args, query }) {
      if (args.where?.id === jobId && args.data.status === "RUNNING" && !changedAttempt) {
        changedAttempt = true;
        await job.update({ where: { id: jobId }, data: { attempts: { increment: 1 } } });
      }
      return query(args);
    } } } }) as unknown as PrismaClient;
    await expect(runLocalPatchWorldSlice(container(stale), deps(0), gameId)).resolves.toMatchObject({ claimed: false });
    expect(changedAttempt).toBe(true);
    expect((await job.findUniqueOrThrow({ where: { id: jobId } })).attempts).toBe(2);
    expect(paints).toHaveLength(3);
    expect(network).not.toHaveBeenCalled();
  } finally { await close(); }
}, 55_000);

it.skipIf(!database)("holds after two account failures, takes the last independent answer, and buys nothing on the next turn", async () => {
  let releaseWave!: () => void;
  let rejectWave!: (reason: Error) => void;
  let waveTimer: ReturnType<typeof setTimeout> | undefined;
  const started = new Promise<void>((resolve, reject) => {
    releaseWave = resolve; rejectWave = reject;
  });
  void started.catch(() => {});
  const { observer, workers, gameId, jobId, source, container, network, paints, deps, close } = await claimFixture(async (input, source, index) => {
    if (index === 0) waveTimer = setTimeout(() => rejectWave(Error("The three mock dispatches did not all start")), 20_000);
    if (index === 2) { clearTimeout(waveTimer); releaseWave(); }
    await started;
    if (index >= 2) return;
    const reserved = await boardWizardBudgetOf(source).readRequest(input.worldId, input.requestKey);
    expect(reserved).toMatchObject({ state: "pending" });
    const failureReceipt = fixedSourceFailureReceipt({ worldId: input.worldId, requestKey: input.requestKey,
      fingerprint: reserved!.operationFingerprint, model: "gpt-image-2.6-sunburst", quality: "high", reason: "charge-evidence",
      billing: "unknown", response: new Response(null, { status: 403, headers: { "x-request-id": `req_synthetic_account_denied_${index}` } }),
      json: { error: { code: "permission_denied", type: "permission_error" } }, jsonStatus: "parsed" });
    return { png: null, rejected: "Synthetic account failure", quarantined: null, evidence: null,
      unknownReason: "Synthetic response did not state the charge", failureReceipt };
  });
  try {
    const world = container(workers[0]!);
    const run = () => runLocalPatchWorldSlice(world, deps(0), gameId, { hardDeadlineAt: Date.now() + 270_000 });
    const result = await run();
    expect(result).toMatchObject({ claimed: true, pending: false, attention: expect.stringContaining("repeated provider failures") });
    expect(paints).toHaveLength(3);
    const states = await Promise.all(paints.map(({ requestKey }) => boardWizardBudgetOf(source).readRequest(boardWizardWorldId(gameId), requestKey)));
    expect(states.map(request => request?.state)).toEqual(["unknown", "unknown", "settled"]);
    expect(result.outcomes.filter(outcome => outcome.state === "generated")).toHaveLength(1);
    expect(await observer.generationJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({
      status: "FAILED", lastError: expect.stringContaining("repeated provider failures"),
    });
    await expect(run()).resolves.toMatchObject({ claimed: false, pending: false });
    expect(paints).toHaveLength(3);
    expect(network).not.toHaveBeenCalled();
  } finally { clearTimeout(waveTimer); await close(); }
}, 55_000);

it.skipIf(!database)("retains the exact paid wave when its identity is switched, without publishing or rebuying the stale answers", async () => {
  let arrived!: () => void;
  let continueWave!: () => void;
  const dispatched = new Promise<void>(resolve => { arrived = resolve; });
  const sourceSwitched = new Promise<void>(resolve => { continueWave = resolve; });
  const { observer, workers, gameId, jobId, source, container, network, paints, paintDigests, deps, close } = await claimFixture(async (_input, _source, index) => {
    if (index === 2) arrived();
    await sourceSwitched;
    return undefined;
  });
  let wave: ReturnType<typeof runLocalPatchWorldSlice> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const worldId = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(source);
    const job = await observer.generationJob.findUniqueOrThrow({ where: { id: jobId }, include: { game: { include: { childProfile: true } } } });
    const child = job.game.childProfile!;
    const replacement = await sharp({ create: { width: 384, height: 384, channels: 3, background: "#823112" } }).png().toBuffer();
    const replacementId = `ast-synthetic-revised-${gameId}`, storagePath = `private/synthetic-revised-${gameId}.png`;
    await source.storage.put(storagePath, replacement, "image/png");
    await observer.asset.create({ data: { id: replacementId, ownerId: child.ownerId, type: "IDENTITY_SHEET", visibility: "PRIVATE", status: "READY",
      storagePath, mimeType: "image/png", bytes: replacement.length } });
    const run = (worker: number) => runLocalPatchWorldSlice(container(workers[worker]!), deps(worker), gameId, { hardDeadlineAt: Date.now() + 270_000 });
    wave = run(0);
    const stalled = new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(Error("The three mock draws did not start")), 45_000); });
    await Promise.race([dispatched, stalled, wave.then(() => { throw Error("The slice stopped before the three mock draws started"); })]);
    clearTimeout(timeout);
    const readBills = () => Promise.all(paints.map(paint => budget.readRequest(worldId, paint.requestKey)));
    expect((await readBills()).map(request => request?.state)).toEqual(["pending", "pending", "pending"]);
    await observer.childProfile.update({ where: { id: child.id }, data: { identityAssetId: replacementId } });
    continueWave();
    const [result] = await Promise.allSettled([wave]);

    const before = await readBills();
    expect(before).toMatchObject(paints.map(({ requestKey }) => ({ requestKey, state: "settled",
      evidence: { providerRequestId: `${gameId}-${requestKey}`, amountMicroUsd: 66_500 } })));
    const retained = new PrismaRetainedPurchaseStore(observer);
    const readRetained = () => Promise.all(paints.map(paint => retained.get(worldId, paint.requestKey)));
    const replies = await readRetained();
    replies.forEach((reply, index) => {
      const charge = before[index];
      expect(reply).toMatchObject({ evidence: charge?.state === "settled" && charge.evidence, scope: "image" });
      const png = Buffer.from(JSON.parse(reply!.bytes.toString()).bytesBase64, "base64");
      expect(sha256Bytes(png)).toBe(paintDigests.get(paints[index]!.requestKey));
    });
    const assertNoPublication = async () => {
      const targets = await observer.targetInstance.findMany({ where: { gameScene: { gameId } }, include: { variants: true } });
      expect(targets).toHaveLength(3);
      expect(targets.every(target => !target.spriteAssetId && target.variants.every(variant => !variant.assetId))).toBe(true);
      expect(await observer.asset.count({ where: { ownerId: child.ownerId, type: "TARGET_SPRITE" } })).toBe(0);
      expect(await observer.auditLog.count({ where: { entityId: gameId, action: "local-patch:parallel-paint-result/v1" } })).toBe(0);
    };
    await assertNoPublication();
    expect(result).toMatchObject({ status: "fulfilled", value: { claimed: true, paused: true, outcomes: [] } });
    // The new source remains deliberately unapproved in this fixture.
    await observer.generationJob.update({ where: { id: jobId }, data: { nextEligibleAt: null } });
    await expect(run(1)).rejects.toThrow(/identity style approval|required.*identity/i);
    expect(paints).toHaveLength(3);
    expect(await readBills()).toEqual(before);
    expect(await readRetained()).toEqual(replies);
    await assertNoPublication();
    expect(network).not.toHaveBeenCalled();
  } finally { clearTimeout(timeout); continueWave(); await wave?.catch(() => {}); await close(); }
}, 90_000);

it.skipIf(!database).each(["missing-bound", "production"] as const)("refuses a pinned world before claiming or reserving: %s", async mode => {
  const { observer, workers, gameId, jobId, source, container, network, paints, deps, close } = await claimFixture();
  try {
    const worldId = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(source);
    const before = await budget.audit(worldId);
    const worker = deps(0);
    if (mode === "production") fixtureEnv.appEnv = "production";
    await expect(runLocalPatchWorldSlice(container(workers[0]!), mode === "missing-bound" ? { ...worker, prepareBoundedRender: undefined } : worker, gameId))
      .resolves.toMatchObject({ claimed: false, paused: true, pending: false, attention: expect.stringContaining("verified bounded painter") });
    expect(await budget.audit(worldId)).toEqual(before);
    expect(await observer.generationJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ attempts: 0, status: "QUEUED" });
    expect(await observer.targetVariantAsset.count({ where: { targetInstance: { gameScene: { gameId } } } })).toBe(0);
    expect(paints).toEqual([]);
    expect(network).not.toHaveBeenCalled();
  } finally { fixtureEnv.appEnv = "qa"; await close(); }
}, 30_000);

it.skipIf(!database)("uses the serial path without looking up the pilot pin when the gate is off", async () => {
  const { workers, gameId, container, paints, deps, close } = await claimFixture();
  try {
    fixtureEnv.parallelGate = "off";
    const markerRead = vi.fn(), purchaseRead = vi.fn();
    const db = workers[0]!.$extends({ query: { auditLog: {
      async findUnique({ args, query }) {
        if (args.where.id === `aud_parallel_hides_${gameId}`) markerRead();
        return query(args);
      },
      async findMany({ args, query }) {
        if (args.where?.action === "local-patch:parallel-paint-reservation/v1") purchaseRead();
        return query(args);
      },
    } } }) as unknown as PrismaClient;
    const result = await runLocalPatchWorldSlice(container(db), { ...deps(0), prepareBoundedRender: undefined }, gameId,
      { hardDeadlineAt: Date.now() + 30_000 });
    expect(result).toMatchObject({ claimed: false, paused: false });
    expect(markerRead).not.toHaveBeenCalled();
    expect(purchaseRead).not.toHaveBeenCalled();
    expect(paints).toEqual([]);
  } finally { fixtureEnv.parallelGate = "on"; await close(); }
}, 90_000);

it.skipIf(!database)("dispatches a scoped v13 fourth paint only through the bounded adapter", async () => {
  const fixture = await claimFixture(undefined, "paris");
  const { observer: db, workers, gameId, board, boards, container, network, deps, close } = fixture;
  const hide = board.hides.find(item => item.targetId === "hide-2")!;
  const rowId = `native4-${gameId}`, priorId = `${rowId}-old`;
  const proof = { version: NATIVE_MASK_TAIL_VERSION, authorizationSha256: "a".repeat(64), previousAuthorizationSha256: "b".repeat(64),
    rowId, sourceRowSha256: "c".repeat(64), retainedRenderSha256: "d".repeat(64), originalAttempts: 3 as const, authorizedAttempt: 4 as const };
  const authorityCheck = vi.spyOn(completion, "detectivesNativeMaskTail").mockImplementation(async (_c, id, variant) =>
    id === gameId && variant === rowId ? { selected: { rowId } } as Awaited<ReturnType<typeof completion.detectivesNativeMaskTail>> : null);
  const rendererAuthorization = vi.spyOn(completion, "requireDetectivesNativeMaskTail").mockImplementation(async (_c, id, variant) => {
    expect([id, variant]).toEqual([gameId, rowId]);
    return proof;
  });
  const wallClock = Date.now.bind(Date);
  let elapsed = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => wallClock() + elapsed);
  const send = vi.fn<typeof fetch>(async (_url, init) => {
    const form = init?.body as FormData;
    expect(form.get("model")).toBe("gpt-image-2.6-sunburst");
    expect(form.get("quality")).toBe("high");
    expect(form.get("prompt")).toContain("NATIVE EDIT MASK");
    const style = Buffer.from(await (form.getAll("image[]")[0] as File).arrayBuffer());
    const frame = maskForHide(hide);
    const figure = await sharp({ create: { width: Math.round(frame.width * .6), height: Math.round(frame.height * .8),
      channels: 4, background: "#203ca0" } }).png().toBuffer();
    const png = await sharp(style).composite([{ input: figure, left: frame.left + Math.round(frame.width * .2),
      top: frame.top + Math.round(frame.height * .2) }]).resize(768, 1152).png().toBuffer();
    elapsed = 255_000; // Keep the review for a later slice. This fixture authorizes just the painting.
    return Response.json({ data: [{ b64_json: png.toString("base64") }], usage: { input_tokens: 16, output_tokens: 2213,
      input_tokens_details: { text_tokens: 8, image_tokens: 8 } } }, { headers: { "x-request-id": `req_synthetic_native_${gameId}` } });
  });
  try {
    expect(await enrollLeanWorld(container(db), gameId, async () => {})).toMatchObject({ state: "enrolled" });
    const scenes = await db.gameScene.findMany({ where: { gameId } });
    const targets = scenes.flatMap(scene => boards.find(item => item.board === scene.sceneSlug)!.hides.map(candidate => ({
      id: `${gameId}-${candidate.id}`, targetId: candidate.targetId, gameSceneId: scene.id, targetType: "child", slotAId: candidate.id, slotBId: candidate.id,
    })));
    const selectedTarget = `${gameId}-${hide.id}`;
    const prior = await db.game.findUniqueOrThrow({ where: { id: gameId }, select: { ownerId: true } });
    await db.asset.create({ data: { id: priorId, ownerId: prior.ownerId!, type: "REJECTED_PATCH", visibility: "PRIVATE",
      status: "READY", storagePath: `private/${priorId}.png`, mimeType: "image/png" } });
    await db.$transaction([
      db.targetInstance.createMany({ data: targets }),
      db.targetVariantAsset.createMany({ data: targets.map(target => target.id === selectedTarget ? {
        id: rowId, targetInstanceId: target.id, variant: "A", slotId: target.slotAId, attempts: 3, status: "FAILED", assetId: priorId,
        provider: "local-patch", promptVersion: LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION,
        lastError: "quality-seam: measured boundary rewrite", judgeJson: JSON.stringify({
          guidedFrameRecovery: { version: GUIDED_FRAME_RECOVERY_VERSION, authorizationSha256: proof.previousAuthorizationSha256,
            sourceAssetId: priorId, sourceImageSha256: "c".repeat(64), sourceReviewRequestKey: "synthetic-settled-third", originalAttempts: 2, repairCyclesPreserved: 3 },
          renderFault: "quality-seam: measured boundary rewrite", compositionPermission: "refused",
          seam: { verdict: "background-rewritten", borderMeanDiff: 25, shift: { dx: 0, dy: 0 } },
        }),
      } : { id: `patch-${target.id}`, targetInstanceId: target.id, variant: "A", slotId: target.slotAId, attempts: 1, status: "APPROVED" }) }),
    ]);
    const worker = container(workers[0]!);
    expect(nativeMaskTailCandidate(await db.targetVariantAsset.findUniqueOrThrow({ where: { id: rowId } }))).toBe(true);
    const actualAdapter = createEmpiricalSunburstEditAdapter("synthetic-transport-only", send);
    const result = await runLocalPatchWorldSlice(worker, { ...deps(0), prepareBoundedRender: actualAdapter }, gameId,
      { hardDeadlineAt: Date.now() + 270_000 });
    const requestKey = `${hide.id}:${hide.pose}:render:4`;
    expect(authorityCheck, JSON.stringify(result)).toHaveBeenCalled();
    expect(rendererAuthorization, JSON.stringify(result)).toHaveBeenCalledTimes(1);
    expect(send, JSON.stringify(result)).toHaveBeenCalledTimes(1);
    expect(network).not.toHaveBeenCalled();
    expect(await boardWizardBudgetOf(worker).readRequest(boardWizardWorldId(gameId), requestKey)).toMatchObject({ state: "settled", reserveMicroUsd: 150_000,
      evidence: { providerRequestId: `req_synthetic_native_${gameId}` } });
    expect(await db.targetVariantAsset.findUniqueOrThrow({ where: { id: rowId } })).toMatchObject({ attempts: 4, status: "GENERATED" });
  } finally { clock.mockRestore(); authorityCheck.mockRestore(); rendererAuthorization.mockRestore(); await close(); }
}, 120_000);

it.skipIf(!database)("a recovery slice prioritizes the selected repair and preserves its two siblings in PostgreSQL", async () => {
  const { observer, workers, gameId, jobId, board, boards, container, network, paints, deps, close } = await claimFixture();
  try {
    const world = container(workers[0]!);
    const run = () => runLocalPatchWorldSlice(world, deps(0), gameId, { hardDeadlineAt: Date.now() + 270_000 });
    expect((await run()).outcomes).toHaveLength(3);
    const rows = () => observer.targetVariantAsset.findMany({ where: { targetInstance: { gameScene: { gameId } } },
      orderBy: { targetInstanceId: "asc" }, include: { targetInstance: true } });
    const receipts = () => observer.auditLog.findMany({ where: { entityId: gameId, action: "local-patch:parallel-paint-result/v1" } });
    const first = await rows();
    const firstReceipts = await receipts();
    expect(first).toHaveLength(3);
    expect(firstReceipts).toHaveLength(3);
    expect(first.every(row => row.attempts === 1 && row.status === "GENERATED" && row.assetId && row.judgeJson)).toBe(true);
    const selected = first.find(row => row.targetInstance.targetId === board.hides[0]!.targetId)!;
    const siblings = first.filter(row => row.id !== selected.id);
    // Start the retry from a synthetic, otherwise completed world. The two
    // siblings here still have their original patches and ongoing reviews.
    const scenes = await observer.gameScene.findMany({ where: { gameId, sceneSlug: { not: board.board } } });
    const completed = scenes.flatMap(scene => boards.find(value => value.board === scene.sceneSlug)!.hides.map(hide => ({
      id: `synthetic-completed-${gameId}-${hide.id}`, gameSceneId: scene.id, targetId: hide.targetId, targetType: "child",
      slotAId: hide.id, slotBId: hide.id, status: "APPROVED",
    })));
    await observer.$transaction([
      observer.targetInstance.createMany({ data: completed }),
      observer.targetVariantAsset.createMany({ data: completed.map(target => ({ id: `patch-${target.id}`, targetInstanceId: target.id,
        variant: "A", slotId: target.slotAId, attempts: 1, status: "APPROVED" })) }),
      observer.gameScene.updateMany({ where: { id: { in: scenes.map(scene => scene.id) } }, data: { generationStatus: "GENERATED" } }),
    ]);
    const originalPaint = JSON.parse(selected.judgeJson!).parallelPaint;
    const priorReview = { requestKey: `${board.hides[0]!.id}:synthetic-retained-review` };
    await observer.targetVariantAsset.update({ where: { id: selected.id }, data: { attempts: 2, status: "FAILED",
      lastError: "quality-retry: a synthetic boundary refusal", judgeJson: JSON.stringify({ ...JSON.parse(selected.judgeJson!),
        boardReview: priorReview, reviewState: "board-review-complete", verdict: { verdict: "fail", pictureWhole: "fail" } }) } });
    await observer.generationJob.update({ where: { id: jobId }, data: { status: "QUEUED", currentStep: "local-patch", nextEligibleAt: null } });
    const result = await run();
    const hide = board.hides[0]!;
    const requestKey = `${hide.id}:${hide.pose}:render:3`;
    expect(paints.slice(3).map(paint => paint.requestKey), result.attention ?? "expected a new bounded repair")
      .toEqual([requestKey]);
    const repaired = await observer.targetVariantAsset.findUniqueOrThrow({ where: { id: selected.id } });
    expect(repaired).toMatchObject({ attempts: 3, status: "GENERATED", assetId: expect.any(String) });
    expect(repaired.assetId).not.toBe(selected.assetId);
    expect(JSON.parse(repaired.judgeJson!).reviewHistory).toMatchObject([
      { boardReview: priorReview, paint: originalPaint, assetId: selected.assetId, supersededBy: requestKey },
    ]);
    expect(JSON.parse(repaired.rejectedAssetIdsJson!)).toContain(selected.assetId);
    expect((await rows()).filter(row => siblings.some(sibling => sibling.id === row.id))).toEqual(siblings);
    const afterReceipts = await receipts();
    expect(afterReceipts).toHaveLength(4);
    expect(afterReceipts).toEqual(expect.arrayContaining(firstReceipts));
    const newReceipt = afterReceipts.find(receipt => !firstReceipts.some(firstReceipt => firstReceipt.id === receipt.id))!;
    expect(JSON.parse(newReceipt.metaJson!)).toMatchObject({ variantId: selected.id, hideId: hide.id, requestKey, assetId: repaired.assetId });
    expect(network).not.toHaveBeenCalled();
  } finally { await close(); }
}, 120_000);

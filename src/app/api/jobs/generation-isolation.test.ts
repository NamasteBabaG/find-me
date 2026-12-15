import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Container } from "@/services/container";
import { applyTestSchema } from "@/lib/test-schema";
import { CasWorldBudgetRepository } from "@/infra/db/world-budget-repository";
import { PrismaWorldBudgetStore } from "@/infra/db/prisma-world-budget-store";
import { DbStorage } from "@/infra/storage/db";
import { WorldBudget } from "@/domain/generation/world-budget";
import { parseGameConfig } from "@/domain/game/config";
import { WORLD_LOCAL_PATCH_HIDES } from "@/domain/scene/local-patch-hides";
import { type LocalPatchHideDeps } from "@/services/generation/local-patch-hide";
import { LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_STYLE, type LocalPatchSliceResult } from "@/services/generation/local-patch-world";
import { boardWizardBudgetOf, boardWizardWorldId } from "@/services/generation/board-conditioned-wizard";
import { bill, boardPng, paintedCrop, paintedOk, reply, seedApprovedGame, seedStalledLocalPatchGame } from "@/services/generation/__tests__/local-patch-fixtures";
import { POST as cron } from "./tick/route";
import { POST as worker } from "./worker/route";

const fixture = vi.hoisted(() => ({
  container: undefined as Container | undefined,
  after: [] as Array<{ gameId: string; run: () => void | Promise<void> }>,
  testers: [] as string[],
  slice: vi.fn(),
}));
const workerRequest = new AsyncLocalStorage<string>();

// Keep scheduler, authorization, ordering, eligibility, job writes and
// budgeting real. Only the serverless transport/lifetime and provider turn
// are simulated. There are no sockets or live provider credentials here.
vi.mock("next/server", async importOriginal => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (run: () => void | Promise<void>) => {
    const gameId = workerRequest.getStore();
    if (!gameId) throw new Error("Generation was scheduled outside a named worker request");
    fixture.after.push({ gameId, run });
  },
}));
vi.mock("@/services/container", () => ({ getContainer: () => fixture.container }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/server/session", () => ({
  currentUser: async () => null, draftTokenFromCookie: async () => null, isAdminEmail: () => false,
}));
vi.mock("@/lib/env", () => ({
  env: () => ({
    APP_ENV: "qa", APP_URL: "https://fixture.example", CRON_SECRET: "fixture-cron",
    // Exercise the real adapter policy checks. Provider calls are injected below
    // and the transport stub rejects any URL except the local worker fixture.
    GENERATION_DAILY_CENTS: 0, GENERATION_ENABLED: "on", GENERATION_PROVIDER: "openai",
    GENERATION_MODEL: "gpt-image-2", GENERATION_QUALITY: "medium",
  }),
  spendGuard: () => ({ appEnv: "qa", realGeneration: true, testers: fixture.testers }),
  flag: () => false,
}));
vi.mock("@/services/generation/local-patch-spend-pause", async importOriginal => ({
  ...await importOriginal<typeof import("@/services/generation/local-patch-spend-pause")>(),
  pauseLocalPatchForSpendGuard: async () => null,
}));
vi.mock("@/services/generation/local-patch-world", async importOriginal => ({
  ...await importOriginal<typeof import("@/services/generation/local-patch-world")>(),
  localPatchPainterForGame: async () => ({}),
  runLocalPatchWorldSlice: fixture.slice,
}));

const origin = "https://fixture.example";
const epoch = Date.parse("2026-01-01T00:00:00.000Z");
const cronIntervalMs = 60_000;
const mockProviderMs = 180_000;
const hidesPerWorld = 27;
const mockCharge = 1_000;
type Behavior = "healthy" | "no-progress" | "provider-error";
type SimulatedWorld = {
  id: string;
  behavior: Behavior;
  started: number;
  receipts: string[];
  finishedAt: number | null;
};
type PendingTurn = {
  gameId: string;
  dueAt: number;
  release: () => void;
};

let scratch: string;
let db: PrismaClient;
let budget: WorldBudget;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "findme-isolated-dispatch-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "dispatch.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  fixture.container = { db, appUrl: origin, storage: new DbStorage(db), secret: "synthetic-isolation",
    analytics: { track: async () => {} }, email: { id: "console", send: async () => ({ id: "synthetic-mail" }) },
    emailFallbackTo: null, adminEmails: [] } as unknown as Container;
  budget = new WorldBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(db)));
}, 60_000);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db?.$disconnect();
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

function request(route: string, body?: unknown) {
  return new Request(origin + route, {
    method: "POST", headers: { authorization: "Bearer fixture-cron", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function seed(label: string, behavior: Behavior): Promise<SimulatedWorld> {
  const id = "game-" + label;
  const userId = "owner-" + label;
  const paidAt = new Date(Date.now());
  await db.user.create({ data: { id: userId, email: label + "@qa.example" } });
  await db.game.create({ data: { id, status: "TARGETS_GENERATING", styleVersion: LOCAL_PATCH_STYLE, ownerId: userId, paidAt, packageTier: "ONE_WORLD" } });
  await db.order.create({ data: { id: "order-" + label, gameId: id, userId, amountAgorot: 100, packageTier: "ONE_WORLD",
    provider: "mock", paymentStatus: "PAID", paidAt } });
  await db.generationJob.create({ data: { id: "job_" + id, gameId: id, status: "QUEUED", currentStep: "local-patch", updatedAt: paidAt } });
  return { id, behavior, started: 0, receipts: [], finishedAt: null };
}

async function seedForPublication(c: Container, label: string, behavior: Behavior): Promise<SimulatedWorld> {
  const id = "game-" + label;
  const { userId, email, sheet } = await seedApprovedGame(c, db, { gameId: id, status: "TARGETS_GENERATING",
    styleVersion: LOCAL_PATCH_STYLE, withJob: true, scenes: WORLD_LOCAL_PATCH_HIDES.map(board => ({ slug: board.board, version: 6 })) });
  fixture.testers.push(email);
  const paidAt = new Date();
  await db.game.update({ where: { id }, data: { paidAt } });
  await db.order.create({ data: { id: "order-" + label, gameId: id, userId, amountAgorot: 100, packageTier: "ONE_WORLD",
    provider: "mock", paymentStatus: "PAID", paidAt } });
  const avatarAssetId = "avatar-" + label;
  const storagePath = "game/" + avatarAssetId + ".png";
  await c.storage.put(storagePath, sheet, "image/png");
  await db.asset.create({ data: { id: avatarAssetId, ownerId: userId, type: "AVATAR", visibility: "GAME", status: "READY",
    storagePath, mimeType: "image/png", bytes: sheet.length } });
  await db.childProfile.update({ where: { id: "chl-" + id }, data: { avatarAssetId } });
  return { id, behavior, started: 0, receipts: [], finishedAt: null };
}

async function benchmark(label: string, behaviors: readonly Behavior[], publish = false) {
  const startedAt = Date.now();
  const worlds: SimulatedWorld[] = [];
  const { runLocalPatchWorldSlice: realSlice } = publish
    ? await vi.importActual<typeof import("@/services/generation/local-patch-world")>("@/services/generation/local-patch-world")
    : { runLocalPatchWorldSlice: undefined };
  let stalled: Awaited<ReturnType<typeof seedStalledLocalPatchGame>> | undefined;
  for (const [index, behavior] of behaviors.entries()) {
    const name = label + "-" + index;
    if (publish && behavior === "no-progress") {
      const id = "game-" + name;
      stalled = await seedStalledLocalPatchGame(fixture.container!, db, id);
      worlds.push({ id, behavior, started: 0, receipts: [], finishedAt: null });
    } else {
      worlds.push(publish ? await seedForPublication(fixture.container!, name, behavior) : await seed(name, behavior));
    }
  }
  const pending = new Map<string, PendingTurn>();
  const background = new Map<string, Promise<void>>();
  const ended = new Set<string>();
  const healthyErrors: unknown[] = [];
  const providerFailures = vi.spyOn(console, "error").mockImplementation(() => {});
  const syntheticArt = publish ? boardPng() : undefined;
  const authoredHides = WORLD_LOCAL_PATCH_HIDES.flatMap(board => board.hides);
  let submitted: string[] = [];
  let peakWorkerCount = 0;
  let stopping = false;
  let failedProviderCalls = 0;
  const forbidLoopPurchase = vi.fn(async () => { throw Error("The looping world tried to buy new provider work"); });
  function occupyTurn(gameId: string, duration: number, onStart?: (turn: PendingTurn) => void) {
    return new Promise<void>(release => {
      expect(pending.has(gameId)).toBe(false);
      const turn = { gameId, dueAt: Date.now() + duration, release };
      pending.set(gameId, turn);
      onStart?.(turn);
      peakWorkerCount = Math.max(peakWorkerCount, pending.size);
    });
  }
  fixture.slice.mockImplementation(async (container: Container, _provider: unknown, gameId: string, options: { hardDeadlineAt: number }): Promise<LocalPatchSliceResult> => {
    const world = worlds.find(candidate => candidate.id === gameId);
    if (!world) throw new Error("Fixture dispatch escaped its scenario");
    if (realSlice && world.behavior === "no-progress") {
      // Yield this world's committed lease while the other workers progress.
      // Resuming with only 150 seconds left reproduces an unchanged real turn.
      const loopDb = db.$extends({ query: { generationJob: {
        async updateMany({ args, query }) {
          const result = await query(args);
          if (!stopping && args.data.status === "RUNNING" && result.count === 1)
            await occupyTurn(gameId, 2 * cronIntervalMs);
          return result;
        },
      } } });
      try {
        const result = await realSlice({ ...container, db: loopDb as unknown as PrismaClient },
          { renderPolicySha256: "f".repeat(64), render: forbidLoopPurchase, judge: forbidLoopPurchase }, gameId,
          { ...options, boardJudge: forbidLoopPurchase, diagnose: forbidLoopPurchase });
        if (result.claimed) world.started++;
        return result;
      } catch (error) {
        healthyErrors.push(error);
        throw error;
      } finally {
        pending.delete(gameId);
      }
    }
    if (realSlice) {
      let requestedHide: string | undefined;
      let ownedTurn: PendingTurn | undefined;
      const holdProvider = (duration: number) => occupyTurn(gameId, duration, turn => { ownedTurn = turn; });
      const deps: LocalPatchHideDeps = {
        renderPolicySha256: "f".repeat(64),
        readBoardArt: async () => syntheticArt!,
        render: async ({ requestKey, stylePng }) => {
          const hide = authoredHides.find(candidate => requestKey.startsWith(candidate.id + ":"))!;
          requestedHide = hide.id;
          expect(world.receipts).not.toContain(hide.id);
          if (world.behavior === "provider-error") {
            failedProviderCalls++;
            if (!stopping) await holdProvider(cronIntervalMs);
            throw Error("Synthetic transport failure after image dispatch");
          }
          if (!stopping) await holdProvider(mockProviderMs);
          return paintedOk(await paintedCrop(stylePng, hide), bill(gameId + ":" + requestKey));
        },
        judge: async () => reply({ requestId: gameId + ":judge:" + requestedHide }),
      };
      try {
        const result = await realSlice(container, deps, gameId, options);
        if (result.claimed) world.started++;
        if (world.behavior === "healthy") expect(result.attention).toBeNull();
        for (const generated of result.outcomes.filter(outcome => outcome.state === "generated")) world.receipts.push(generated.hideId);
        const game = await db.game.findUniqueOrThrow({ where: { id: gameId }, select: { readyAt: true } });
        world.finishedAt = game.readyAt?.getTime() ?? null;
        return result;
      } catch (error) {
        healthyErrors.push(error);
        throw error;
      } finally {
        if (ownedTurn && pending.get(gameId) === ownedTurn) pending.delete(gameId);
      }
    }
    const jobId = "job_" + gameId;
    const enterAt = Date.now();
    const lease = await db.generationJob.updateMany({ where: { id: jobId, status: "QUEUED" }, data: { status: "RUNNING", updatedAt: new Date(enterAt) } });
    const base = { gameId, outcomes: [], blocked: [], attention: null, paused: false };
    if (lease.count === 0) return { ...base, claimed: false, pending: true };
    world.started++;
    expect(options.hardDeadlineAt - enterAt).toBeGreaterThanOrEqual(mockProviderMs);
    const key = "hide-" + (world.receipts.length + 1);
    try {
      if (world.behavior === "healthy") {
        const result = await budget.reserve(gameId, { requestKey: key, operationFingerprint: key, scope: "image", reserveMicroUsd: mockCharge });
        expect(result.acquired).toBe(true);
      }
      if (stopping) return { ...base, claimed: true, pending: true };
      await occupyTurn(gameId, world.behavior === "healthy" ? mockProviderMs : cronIntervalMs);
      if (world.behavior === "provider-error") throw Error("Synthetic provider failure");
      if (world.behavior === "healthy") {
        const receipt = `${gameId}:${key}`;
        await budget.settle(gameId, key, { providerNamespace: "mock", providerRequestId: receipt, usageId: receipt,
          model: "mock", rawUsage: { requests: 1 }, amountMicroUsd: mockCharge, costBasis: "provider-billed" });
        world.receipts.push(receipt);
        if (world.receipts.length === hidesPerWorld) {
          world.finishedAt = Date.now();
          await db.game.update({ where: { id: gameId }, data: { status: "READY", readyAt: new Date(world.finishedAt) } });
        }
      }
      return { ...base, claimed: true, pending: world.finishedAt === null };
    } finally {
      await db.generationJob.update({ where: { id: jobId }, data: { status: world.finishedAt === null ? "QUEUED" : "DONE", updatedAt: new Date() } });
      pending.delete(gameId);
    }
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const dispatched = new Request(input, init);
    expect(new URL(dispatched.url)).toEqual(new URL(origin + "/api/jobs/worker"));
    const { gameId } = await dispatched.clone().json() as { gameId: string };
    submitted.push(gameId);
    return workerRequest.run(gameId, () => worker(dispatched));
  }));
  const healthy = worlds.filter(world => world.behavior === "healthy");
  try {
    for (let minute = 0; minute <= 95 && healthy.some(world => world.finishedAt === null); minute++) {
      vi.setSystemTime(startedAt + minute * cronIntervalMs);
      const completed = [...pending.values()].filter(turn => turn.dueAt <= Date.now());
      for (const turn of completed) turn.release();
      await Promise.all(completed.map(turn => background.get(turn.gameId)));
      for (const turn of completed) background.delete(turn.gameId);
      if (healthy.every(world => world.finishedAt !== null)) break;
      submitted = [];
      expect((await cron(request("/api/jobs/tick"))).ok).toBe(true);
      const callbacks = fixture.after.splice(0);
      expect(new Set(submitted).size).toBe(submitted.length);
      expect(callbacks.map(task => task.gameId).sort()).toEqual([...submitted].sort());
      // Replay an accepted dispatch before either callback can claim the game.
      const replayedGame = publish && behaviors.length > 1 && minute === 0 ? healthy[0]!.id : null;
      if (replayedGame) {
        expect(submitted).toContain(replayedGame);
        const reply = await workerRequest.run(replayedGame, () => worker(request("/api/jobs/worker", { gameId: replayedGame })));
        expect(reply.status).toBe(202);
        const replay = fixture.after.shift();
        expect(replay?.gameId).toBe(replayedGame);
        callbacks.push(replay!);
      }
      for (const gameId of submitted) {
        ended.delete(gameId);
        const turns = callbacks.filter(task => task.gameId === gameId).map(task => task.run());
        background.set(gameId, Promise.all(turns).then(() => { ended.add(gameId); }));
      }
      // Wait for actual DB operations without advancing the synthetic clock.
      const allStarted = () => submitted.every(gameId => pending.has(gameId) || ended.has(gameId));
      const readyBy = performance.now() + 20_000;
      while (!allStarted() && performance.now() < readyBy) await wait(2);
      expect(allStarted()).toBe(true);
      if (healthyErrors.length) throw healthyErrors[0];
      if (replayedGame) {
        expect(await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + replayedGame } })).toMatchObject({ attempts: 1 });
        const audit = await boardWizardBudgetOf(fixture.container!).audit(boardWizardWorldId(replayedGame));
        expect(audit.pendingRequestKeys).toHaveLength(1);
      }
    }
    expect(healthy.map(world => ({ complete: world.finishedAt !== null, renders: world.receipts.length })))
      .toEqual(healthy.map(() => ({ complete: true, renders: hidesPerWorld })));
    expect(peakWorkerCount).toBe(behaviors.length);
    for (const world of worlds.filter(world => world.behavior !== "healthy")) {
      expect(world.finishedAt).toBeNull();
      if (!publish) {
        expect(world.started).toBeGreaterThan(1);
        continue;
      }
      const job = await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + world.id } });
      if (world.behavior === "no-progress") {
        expect(job).toMatchObject({ status: "FAILED", currentStep: LOCAL_PATCH_RECOVERY_EXHAUSTED, attempts: world.started });
        expect(job.noProgressClaims).toBeGreaterThanOrEqual(5);
        expect(forbidLoopPurchase).not.toHaveBeenCalled();
        expect(await stalled!.budget.audit(stalled!.worldId)).toEqual(stalled!.budgetBefore);
      } else {
        expect(failedProviderCalls).toBe(1);
        expect(job).toMatchObject({ status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE, attempts: 1 });
        const audit = await boardWizardBudgetOf(fixture.container!).audit(boardWizardWorldId(world.id));
        expect(audit.unknownRequestKeys).toHaveLength(1);
      }
    }
    expect(providerFailures.mock.calls).toEqual(publish ? [] :
      worlds.filter(world => world.behavior === "provider-error").flatMap(world =>
        Array.from({ length: world.started }, () => ["[generation/worker] turn failed", { recovery: false }]),
      ),
    );
    for (const world of healthy) {
      expect(world.receipts).toHaveLength(hidesPerWorld);
      expect(new Set(world.receipts).size).toBe(hidesPerWorld);
      const audit = publish
        ? await boardWizardBudgetOf(fixture.container!).audit(boardWizardWorldId(world.id))
        : await budget.audit(world.id);
      if (publish) {
        const game = await db.game.findUniqueOrThrow({ where: { id: world.id } });
        expect(["READY", "DELIVERED"]).toContain(game.status);
        expect(parseGameConfig(game.configJson!).scenes.flatMap(scene => scene.targets)).toHaveLength(hidesPerWorld);
        expect(await db.targetVariantAsset.count({ where: { variant: "A", status: "GENERATED",
          attempts: 1, targetInstance: { gameScene: { gameId: world.id } } } })).toBe(hidesPerWorld);
        const job = await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + world.id } });
        expect(job).toMatchObject({ status: "DONE", attempts: world.started });
        expect(audit.committedMicroUsd).toBeLessThanOrEqual(audit.capMicroUsd);
      } else expect(audit.committedMicroUsd).toBe(hidesPerWorld * mockCharge);
      expect(audit.pendingRequestKeys).toEqual([]);
    }
    const metrics = healthy.map(world => ({ minutes: (world.finishedAt! - startedAt) / cronIntervalMs, turns: world.started }));
    console.info("[generation-isolation] simulated elapsed minutes and turns", { scenario: label, workers: peakWorkerCount, healthy: metrics });
    return metrics;
  } finally {
    providerFailures.mockRestore();
    stopping = true;
    for (const turn of pending.values()) turn.release();
    await Promise.allSettled(background.values());
    await db.order.deleteMany();
    await db.game.deleteMany();
    await db.childProfile.deleteMany();
    await db.asset.deleteMany();
    await db.user.deleteMany();
    await db.fileBlob.deleteMany();
    await db.auditLog.deleteMany();
    await db.worldBudgetLedger.deleteMany();
    fixture.testers.length = 0;
  }
}

describe("generation isolation with a synthetic provider clock", () => {
  it("gives each healthy world the same completion time and turns with one, two, three and five worlds", async () => {
    const report = console.info;
    vi.spyOn(console, "info").mockImplementation((message, metrics) => {
      if (message === "[generation-isolation] simulated elapsed minutes and turns") report(message, metrics);
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(epoch);
    const baseline = (await benchmark("one", ["healthy"]))[0]!;
    for (const [label, worlds] of [
      ["two", ["healthy", "healthy"]],
      ["three", ["healthy", "healthy", "healthy"]],
      ["five", ["healthy", "no-progress", "provider-error", "healthy", "healthy"]],
    ] as const) {
      const results = await benchmark(label, worlds);
      for (const result of results) {
        expect(result.turns).toBe(baseline.turns);
        expect(Math.abs(result.minutes - baseline.minutes) / baseline.minutes).toBeLessThanOrEqual(0.1);
      }
    }
    expect(baseline).toEqual({ minutes: 81, turns: hidesPerWorld });
  }, 120_000);

  it("publishes all 27 persisted v6 appearances through the real compiler under five-world load", async () => {
    const report = console.info;
    vi.spyOn(console, "info").mockImplementation((message, metrics) => {
      if (message === "[generation-isolation] simulated elapsed minutes and turns") report(message, metrics);
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(epoch);
    const baseline = (await benchmark("publish-one", ["healthy"], true))[0]!;
    expect(baseline).toEqual({ minutes: 81, turns: hidesPerWorld });
    const loaded = await benchmark("publish-five", ["healthy", "no-progress", "provider-error", "healthy", "healthy"], true);
    for (const result of loaded) {
      expect(result.turns).toBe(baseline.turns);
      expect(Math.abs(result.minutes - baseline.minutes) / baseline.minutes).toBeLessThanOrEqual(0.1);
    }
  }, 480_000);

  it("backs off and parks repeated worker exceptions before an engine claim", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(epoch);
    const gameId = "game-exception-before-claim";
    await seedStalledLocalPatchGame(fixture.container!, db, gameId);
    fixture.slice.mockClear();
    fixture.slice.mockRejectedValue(Error("Synthetic pre-claim exception"));
    const run = async (minute: number) => {
      vi.setSystemTime(epoch + minute * cronIntervalMs);
      const response = await workerRequest.run(gameId, () => worker(request("/api/jobs/worker", { gameId })));
      expect(response.status).toBe(202);
      const task = fixture.after.shift();
      expect(task?.gameId).toBe(gameId);
      await task!.run();
      return db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
    };
    expect(await run(0)).toMatchObject({ status: "QUEUED", noProgressClaims: 1,
      nextEligibleAt: new Date(epoch + cronIntervalMs) });
    expect(await run(0)).toMatchObject({ status: "QUEUED", noProgressClaims: 1 });
    for (const minute of [5, 10, 15]) await run(minute);
    expect(await run(20)).toMatchObject({ status: "FAILED", currentStep: LOCAL_PATCH_RECOVERY_EXHAUSTED,
      attempts: 0, noProgressClaims: 5, nextEligibleAt: null });
    await run(25);
    expect(fixture.slice).toHaveBeenCalledTimes(5);
  });
});

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST as tick } from "./tick/route";
import { POST as worker } from "./worker/route";

const f = vi.hoisted(() => ({
  tasks: [] as (() => Promise<void>)[], build: vi.fn(), owns: vi.fn(), owner: vi.fn(),
  allowed: vi.fn(), claim: vi.fn(), release: vi.fn(), run: vi.fn(), direct: vi.fn(), schedule: vi.fn(), heartbeat: vi.fn(),
}));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(),
  after: (task: () => Promise<void>) => f.tasks.push(task),
}));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "production", CRON_SECRET: "synthetic-cron" }) }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/server/session", () => ({ currentUser: f.owner, draftTokenFromCookie: async () => null, isAdminEmail: () => false }));
vi.mock("@/services/container", () => ({ getContainer: f.build }));
vi.mock("@/services/generation/queue", () => ({
  canOfferProductionWorkerTurn: f.allowed, runScheduledGeneration: f.run, tickGeneration: f.direct, scheduledGenerationGames: f.schedule,
}));
vi.mock("@/services/generation/worker-turn-limit", () => ({ claimProductionWorkerTurn: f.claim, releaseProductionWorkerTurn: f.release }));
vi.mock("@/services/jobs-heartbeat.service", () => ({ recordCronHeartbeat: f.heartbeat }));

const origin = "https://production-fixture.example.invalid";
const header = { authorization: "Bearer synthetic-cron" };
const web = { appUrl: origin, db: { game: { findUnique: f.owns } }, storage: { id: "db" } };
const runtime = { ...web, db: {} };
const request = (path: string, cron = false, body?: object) => new Request(origin + path, {
  method: "POST", headers: cron ? header : {}, ...(body && { body: JSON.stringify(body) }),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("VERCEL", "1");
  f.tasks.length = 0;
  f.build.mockImplementation(scope => scope === "production-worker" ? runtime : web);
  f.owns.mockResolvedValue({ ownerId: "synthetic-owner", draftToken: null });
  f.owner.mockResolvedValue({ id: "synthetic-owner" });
  f.allowed.mockResolvedValue(true);
  f.claim.mockResolvedValue("synthetic-turn");
  f.release.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

it.each([true, false])("offers a named production game through the worker after authorization (cron=%s)", async cron => {
  const send = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const dispatch = new Request(input, init);
    expect(dispatch.url).toBe(origin + "/api/jobs/worker");
    expect(dispatch.headers.get("authorization")).toBe(header.authorization);
    return worker(dispatch);
  });
  vi.stubGlobal("fetch", send);
  try {
    const response = await tick(request("/api/jobs/tick?gameId=synthetic-game", cron));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ pending: true, accepted: true });
    expect(f.build).toHaveBeenCalledWith("production-worker");
    expect(f.claim).toHaveBeenCalledWith(runtime.db, "synthetic-game", expect.any(Number));
    expect(f.direct).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
    expect(f.tasks).toHaveLength(1);
    await f.tasks[0]!();
    expect(f.run).toHaveBeenCalledWith(runtime, "synthetic-game", 30_000, expect.any(Number), false);
    expect(f.release).toHaveBeenCalledWith(runtime.db, "synthetic-turn");
  } finally { vi.unstubAllGlobals(); }
});

it("does not turn a different owner's game into authenticated worker traffic", async () => {
  f.owner.mockResolvedValue({ id: "different-user" });
  expect((await tick(request("/api/jobs/tick?gameId=synthetic-game"))).status).toBe(403);
  expect(f.tasks).toHaveLength(0);
  expect(f.claim).not.toHaveBeenCalled();
  expect(f.direct).not.toHaveBeenCalled();
});

it("reports all waiting turns with an honest heartbeat and runs no generation", async () => {
  f.schedule.mockResolvedValue(["synthetic-normal", "synthetic-already-waiting"]);
  f.claim.mockResolvedValue(null);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => worker(new Request(input, init)));
  try {
    const response = await tick(request("/api/jobs/tick", true));
    expect(await response.json()).toEqual({ eligible: 2, accepted: 0, waiting: 2, failed: 0 });
    expect(response.status).toBe(200);
    expect(f.heartbeat).toHaveBeenCalledWith(web.db, expect.any(Number), undefined);
    expect(f.tasks).toHaveLength(0);
    expect(f.run).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it("counts only explicit worker acknowledgements and reads queued acknowledgements from the previous deployment", async () => {
  f.schedule.mockResolvedValue(["synthetic-empty", "synthetic-old-worker", "synthetic-skipped"]);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { gameId } = await new Request(input, init).json();
    if (gameId === "synthetic-empty") return new Response(null, { status: 202 });
    if (gameId === "synthetic-old-worker") return Response.json({ accepted: true, queued: true }, { status: 202 });
    return Response.json({ accepted: false, skipped: "not-runnable" }, { status: 202 });
  });
  try {
    const response = await tick(request("/api/jobs/tick", true));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ eligible: 3, accepted: 0, waiting: 1, skipped: 1, failed: 1 });
    expect(f.heartbeat).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it("uses the same capacity gate for recovery and releases its slot on a worker error", async () => {
  f.run.mockRejectedValue(Error("synthetic worker exception"));
  const input = { gameId: "synthetic-recovery", recovery: true };
  expect((await worker(request("/api/jobs/worker", false, input))).status).toBe(403);
  expect(f.allowed).not.toHaveBeenCalled();
  expect((await worker(request("/api/jobs/worker", true, input))).status).toBe(202);
  expect(f.allowed).toHaveBeenCalledWith(runtime, input.gameId, true);
  expect(f.claim).toHaveBeenCalledWith(runtime.db, input.gameId, expect.any(Number));
  await f.tasks[0]!();
  expect(f.run).toHaveBeenCalledWith(runtime, input.gameId, 30_000, expect.any(Number), true);
  expect(f.release).toHaveBeenCalledWith(runtime.db, "synthetic-turn");
});

it("skips work that lost paid eligibility before it can occupy the wait queue", async () => {
  f.allowed.mockResolvedValue(false);
  const response = await worker(request("/api/jobs/worker", true, { gameId: "synthetic-refunded" }));
  expect(await response.json()).toEqual({ accepted: false, skipped: "not-runnable" });
  expect(f.claim).not.toHaveBeenCalled();
  expect(f.tasks).toHaveLength(0);
});

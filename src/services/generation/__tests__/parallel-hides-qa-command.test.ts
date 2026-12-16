import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runParallelHidesQa } from "../../../../scripts/parallel-hides-qa";

const fake = vi.hoisted(() => ({
  project: "find-me-qa", db: { $disconnect: vi.fn(async () => {}) }, enrolled: vi.fn(async () => true),
  stopped: vi.fn(async () => {}), status: vi.fn(async () => ({ stopped: false, pending: 0, unknown: 0, overruns: 0 })),
}));

vi.mock("node:fs", async original => ({
  ...await original<typeof import("node:fs")>(),
  readFileSync: () => JSON.stringify({ projectName: fake.project }),
}));
vi.mock("@prisma/client", () => ({ PrismaClient: class { constructor() { return fake.db; } } }));
vi.mock("../parallel-hide-release", () => ({ hasParallelHides: fake.enrolled }));
vi.mock("../parallel-hide-purchase-budget", () => ({ setParallelPilotStopped: fake.stopped }));
vi.mock("../parallel-hide-status", () => ({ readParallelPilotStatus: fake.status }));

const gameId = "game_01234567890123456789";
const databaseUrl = "postgresql://127.0.0.1/fixture?schema=qa_parallel_pilot";

beforeEach(() => {
  fake.project = "find-me-qa";
  vi.clearAllMocks();
  fake.enrolled.mockResolvedValue(true);
  vi.stubEnv("APP_ENV", "qa");
  vi.stubEnv("PAYMENT_PROVIDER", "mock");
  vi.stubEnv("DATABASE_URL", databaseUrl);
  vi.stubEnv("LOCAL_PATCH_PARALLEL_PILOT_GAME_ID", gameId);
});
afterEach(() => vi.unstubAllEnvs());

it("resumes the enrolled game and returns its post-resume status", async () => {
  await expect(runParallelHidesQa(["resume", gameId])).resolves.toEqual({
    stopped: false, pending: 0, unknown: 0, overruns: 0,
  });
  expect(fake.stopped).toHaveBeenCalledExactlyOnceWith({ db: fake.db }, gameId, false);
  expect(fake.status).toHaveBeenCalledExactlyOnceWith({ db: fake.db }, gameId);
  expect(fake.db.$disconnect).toHaveBeenCalledTimes(1);
});

it.each([
  ["APP_ENV", "production"],
  ["PAYMENT_PROVIDER", "payplus"],
  ["DATABASE_URL", "postgresql://127.0.0.1/fixture?schema=qa"],
  ["DATABASE_URL", databaseUrl + "&schema=qa_parallel_pilot"],
  ["LOCAL_PATCH_PARALLEL_PILOT_GAME_ID", "game_98765432109876543210"],
])("refuses resume with the wrong %s configuration", async (key, value) => {
  vi.stubEnv(key, value);
  await expect(runParallelHidesQa(["resume", gameId])).rejects.toThrow("isolated QA project");
  expect(fake.enrolled).not.toHaveBeenCalled();
  expect(fake.stopped).not.toHaveBeenCalled();
});

it("refuses resume in another linked project or without enrollment", async () => {
  fake.project = "fixture-other-project";
  await expect(runParallelHidesQa(["resume", gameId])).rejects.toThrow("isolated QA project");
  expect(fake.enrolled).not.toHaveBeenCalled();

  fake.project = "find-me-qa";
  fake.enrolled.mockResolvedValue(false);
  await expect(runParallelHidesQa(["resume", gameId])).rejects.toThrow("not enrolled");
  expect(fake.stopped).not.toHaveBeenCalled();
});

import { afterEach, expect, it, vi } from "vitest";

const constructors = vi.hoisted(() => vi.fn());
vi.mock("@prisma/client", () => ({ PrismaClient: class {
  constructor(options: unknown) { constructors(options); }
} }));

afterEach(() => {
  const scope = globalThis as Record<string, unknown>;
  delete scope.__findmePrisma;
  delete scope.__findmeWorkerPrisma;
  delete scope.__findmeScreeningPrisma;
  vi.unstubAllEnvs();
  vi.resetModules();
  constructors.mockClear();
});

it.each([null, "6"])("keeps the web pool's configured/default size (%s) and lazily isolates the worker", async limit => {
  const url = new URL("postgresql://production-fixture.example.invalid:6543/fixture?schema=synthetic&pgbouncer=true");
  if (limit) url.searchParams.set("connection_limit", limit);
  vi.stubEnv("DATABASE_URL", url.toString());
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("QA_WIZARD_MOCK", undefined);
  const { prisma, productionWorkerPrisma } = await import("../prisma");
  const captured = (call: number) => new URL(constructors.mock.calls[call]![0].datasources.db.url).searchParams;
  expect(constructors).toHaveBeenCalledTimes(1);
  expect(captured(0).get("connection_limit")).toBe(limit);
  const worker = productionWorkerPrisma();
  expect(worker).not.toBe(prisma);
  expect(productionWorkerPrisma()).toBe(worker);
  expect(constructors).toHaveBeenCalledTimes(2);
  expect(captured(1).get("connection_limit")).toBe("1");
  expect(captured(1).get("schema")).toBe("synthetic");
  expect(captured(1).get("pgbouncer")).toBe("true");
});

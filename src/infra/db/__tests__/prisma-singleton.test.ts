import { afterEach, expect, it, vi } from "vitest";

const clients = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@prisma/client", () => ({ PrismaClient: clients.create }));

const runtime = globalThis as typeof globalThis & { __findmePrisma?: unknown };
const previous = runtime.__findmePrisma;

afterEach(() => {
  if (previous === undefined) delete runtime.__findmePrisma;
  else runtime.__findmePrisma = previous;
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("reuses one Prisma pool when production modules load again in the same runtime", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("QA_WIZARD_MOCK", "off");
  delete runtime.__findmePrisma;

  const first = await import("../prisma");
  vi.resetModules();
  const second = await import("../prisma");

  expect(second.prisma).toBe(first.prisma);
  expect(clients.create).toHaveBeenCalledTimes(1);
});

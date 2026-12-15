import { beforeEach, expect, it, vi } from "vitest";
import type { Container } from "../../container";
import { alertGenerationCapacity } from "../capacity-alert";

const f = vi.hoisted(() => ({
  spend: vi.fn(),
  settings: { GENERATION_PROVIDER: "openai", GENERATION_DAILY_CENTS: 15_000 },
}));
vi.mock("@/lib/env", () => ({ env: () => f.settings }));
vi.mock("../daily-generation-spend", () => ({ dailyGenerationSpend: f.spend }));

beforeEach(() => {
  f.spend.mockReset();
  f.settings.GENERATION_PROVIDER = "openai";
});

function fixture() {
  let recorded = false;
  const findUnique = vi.fn(async () => recorded ? { id: "previous" } : null);
  const upsert = vi.fn(async () => { recorded = true; });
  const send = vi.fn(async () => ({ id: "mock-team-mail" }));
  const c = { db: { auditLog: { findUnique, upsert } }, email: { send },
    alertEmails: ["alerts@example.test"] } as unknown as Container;
  const options = { deadlineAt: Date.now() + 60_000, now: new Date("2026-12-14T18:00:00Z") };
  return { c, options, send, upsert };
}

it("measures the reservations-aware daily tally and alerts once when it reaches 80 percent", async () => {
  const { c, options, send, upsert } = fixture();
  f.spend.mockResolvedValueOnce({ totalCents: 11_999, reservationsMicroUsd: 1_000_000 })
    .mockResolvedValue({ totalCents: 12_000, reservationsMicroUsd: 1_000_000 });

  await alertGenerationCapacity(c, options);
  expect(send).not.toHaveBeenCalled();
  await alertGenerationCapacity(c, options);
  await alertGenerationCapacity(c, options);
  expect(f.spend).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: "alerts@example.test",
    idempotencyKey: expect.any(String) }), { deadlineAt: options.deadlineAt });
  expect(upsert).toHaveBeenCalledTimes(1);
});

it("leaves the alert eligible for a retry with the same email key after a transport failure", async () => {
  const { c, options, send, upsert } = fixture();
  f.spend.mockResolvedValue({ totalCents: 15_000 });
  send.mockRejectedValueOnce(new Error("mock failure"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await alertGenerationCapacity(c, options);
    expect(upsert).not.toHaveBeenCalled();
    await alertGenerationCapacity(c, options);
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    expect(upsert).toHaveBeenCalledTimes(1);
  } finally { warn.mockRestore(); }
});

it("skips the notice and accounting reads with mock providers", async () => {
  const { c, options, send } = fixture();
  f.settings.GENERATION_PROVIDER = "mock";
  await alertGenerationCapacity(c, options);
  expect(f.spend).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

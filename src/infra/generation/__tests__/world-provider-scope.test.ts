import { afterEach, expect, it, vi } from "vitest";
import { runWithWorldProviderScope, WorldImagePacer } from "../world-provider-scope";

afterEach(() => vi.useRealTimers());

it("paces repeated requests in one world without holding another world's request", async () => {
  vi.useFakeTimers({ now: 0 });
  const pacer = new WorldImagePacer(1);
  await runWithWorldProviderScope("world_busy", () => pacer.take(120_000));
  let repeated = false;
  const retry = runWithWorldProviderScope("world_busy", () => pacer.take(120_000))
    .then(() => { repeated = true; });

  await runWithWorldProviderScope("world_healthy", () => pacer.take(120_000));
  expect(Date.now()).toBe(0);
  expect(repeated).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  await retry;
  expect(repeated).toBe(true);
});

it("refuses a local pacing wait that would outlive the worker's allowed time", async () => {
  vi.useFakeTimers({ now: 0 });
  const pacer = new WorldImagePacer(1);
  await runWithWorldProviderScope("world_busy", () => pacer.take(120_000));
  await expect(runWithWorldProviderScope("world_busy", () => pacer.take(5_000))).rejects.toThrow(/deadline/);
  expect(Date.now()).toBe(0);
});

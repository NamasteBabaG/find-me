// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchPayPlusSettlement } from "./watch-settlement";

const fetchStatus = vi.fn<typeof fetch>();
let visibility: DocumentVisibilityState;
let stop: (() => void) | undefined;

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchStatus);
  fetchStatus.mockReset().mockImplementation(async () => Response.json({ paid: false }));
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("watchPayPlusSettlement", () => {
  it("progresses exactly once on server settlement even without any iframe return", async () => {
    fetchStatus
      .mockResolvedValueOnce(Response.json({ paid: false }))
      .mockResolvedValueOnce(Response.json({ paid: true }));
    const onPaid = vi.fn();
    stop = watchPayPlusSettlement("synthetic-game", "synthetic-order", onPaid);
    expect(fetchStatus).toHaveBeenCalledExactlyOnceWith(
      "/api/games/synthetic-game/status?checkout=synthetic-order",
      { cache: "no-store", signal: expect.any(AbortSignal) },
    );
    await vi.advanceTimersByTimeAsync(2499);
    expect(onPaid).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onPaid).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchStatus).toHaveBeenCalledTimes(2);
  });

  it("pauses an in-flight read while hidden and reads immediately when visible again", async () => {
    fetchStatus.mockImplementationOnce(async (_path, request) => new Promise<Response>(resolve => {
      request?.signal?.addEventListener("abort", () => resolve(Response.json({ paid: true })), { once: true });
    }));
    const onPaid = vi.fn();
    stop = watchPayPlusSettlement("synthetic", "one", onPaid);
    const signal = fetchStatus.mock.calls[0]?.[1]?.signal;
    setVisibility("hidden");
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchStatus).toHaveBeenCalledTimes(1);
    expect(onPaid).not.toHaveBeenCalled();
    setVisibility("visible");
    expect(fetchStatus).toHaveBeenCalledTimes(2);
  });

  it("backs off after pending or failed reads and caps the delay at 15 seconds", async () => {
    fetchStatus.mockRejectedValueOnce(new TypeError("temporary read failure"));
    const onPaid = vi.fn();
    stop = watchPayPlusSettlement("synthetic", "one", onPaid);
    for (const [index, delay] of [2500, 5000, 10_000, 15_000, 15_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetchStatus).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchStatus).toHaveBeenCalledTimes(index + 2);
    }
    expect(onPaid).not.toHaveBeenCalled();
  });
});

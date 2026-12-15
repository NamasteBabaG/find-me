import { afterEach, describe, expect, it, vi } from "vitest";
import { withAssetDatabaseRead as lane } from "../asset-read-lane";

function deferred() {
  let finish!: () => void;
  const work = new Promise<void>(resolve => { finish = resolve; });
  return { work, finish };
}

const outcome = <T>(work: Promise<T>) => work.then(() => "ok", () => "retry");

afterEach(() => vi.useRealTimers());

describe("Postgres asset admission", () => {
  it("fails an unresponsive read and its waiter before the preload ceiling, and retains the slot until settlement", async () => {
    vi.useFakeTimers();
    const slow = deferred();
    let cancelled = false;
    const first = outcome(lane(async signal => {
      signal.addEventListener("abort", () => { cancelled = true; });
      return slow.work;
    }));
    const read = vi.fn(async () => "another game");
    const waiting = outcome(lane(read));
    const settled = vi.fn();
    void first.then(settled);
    void waiting.then(settled);
    await vi.advanceTimersByTimeAsync(4_000);
    const beforeSettlement = { cancelled, responses: settled.mock.calls.slice(), reads: read.mock.calls.length };
    const whileStalled = outcome(lane(read));
    const stalledResponse = vi.fn();
    void whileStalled.then(stalledResponse);
    await vi.advanceTimersByTimeAsync(1);
    const quickRejection = stalledResponse.mock.calls.slice();
    slow.finish();
    await Promise.all([first, waiting, whileStalled]);
    expect(beforeSettlement).toEqual({ cancelled: true, responses: [["retry"], ["retry"]], reads: 0 });
    expect(quickRejection).toEqual([["retry"]]);
    expect(read).not.toHaveBeenCalled();
    await expect(lane(read)).resolves.toBe("another game");
  });

  it("removes an aborted waiter and admits no more than 32 waiting requests", async () => {
    vi.useFakeTimers();
    const blocker = deferred(), active = lane(() => blocker.work), controller = new AbortController();
    const abandoned = vi.fn(async () => undefined), cancelled = outcome(lane(abandoned, controller.signal));
    const queued = Array.from({ length: 31 }, () => outcome(lane(async () => undefined)));
    const overflowRead = vi.fn(async () => undefined), overflow = outcome(lane(overflowRead));
    controller.abort();
    const replacement = outcome(lane(async () => undefined));
    blocker.finish();
    await active;
    expect(await overflow).toBe("retry");
    expect(await cancelled).toBe("retry");
    expect(await replacement).toBe("ok");
    expect(await Promise.all(queued)).toEqual(Array(31).fill("ok"));
    expect(overflowRead).not.toHaveBeenCalled();
    expect(abandoned).not.toHaveBeenCalled();
  });

  it("drops an expired waiter before it reaches the database", async () => {
    vi.useFakeTimers();
    const ahead = Array.from({ length: 5 }, () => outcome(lane(() => new Promise<void>(resolve => setTimeout(resolve, 3_000)))));
    const read = vi.fn(async () => undefined), waiting = outcome(lane(read));
    await vi.advanceTimersByTimeAsync(15_000);
    await Promise.all(ahead);
    expect(await waiting).toBe("retry");
    expect(read).not.toHaveBeenCalled();
  });

  it("serves 27 images at 500 ms each within the 20-second client deadline", async () => {
    vi.useFakeTimers();
    const started = Date.now(), completion: number[] = [];
    const loads = Array.from({ length: 27 }, () => lane(async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 500));
      completion.push(Date.now() - started);
    }));
    await vi.advanceTimersByTimeAsync(13_500);
    await Promise.all(loads);
    expect(completion).toHaveLength(27);
    expect(completion[26]).toBe(13_500);
  });
});

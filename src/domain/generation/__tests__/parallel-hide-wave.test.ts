import { expect, it } from "vitest";
import { parallelHideWave, runParallelHideWave } from "../parallel-hide-wave";

const board = (sceneId: string) => Array.from({ length: 3 }, (_, index) => ({ sceneId, hideId: `${sceneId}-${index}` }));

it("fills the configured capacity from complete boards before using another board", () => {
  const a = board("a"), b = board("b"), c = board("c");
  const interleaved = a.flatMap((item, index) => [item, b[index]!, c[index]!]);
  expect(parallelHideWave(interleaved, 6)).toEqual([...a, ...b]);
  expect(parallelHideWave(interleaved, 3)).toEqual(a);
  expect(parallelHideWave([...a, ...b, ...c], 6, true)).toEqual([a[0], b[0], c[0], a[1], b[1], c[1]]);
});

it("rejects duplicate hide admissions before starting any paint", async () => {
  const [hide] = board("a");
  let calls = 0;
  await expect(runParallelHideWave([hide!, hide!], async item => { calls++; return item; }, () => undefined)).rejects.toThrow("repeated hide");
  expect(calls).toBe(0);
});

it("keeps out-of-order completions bound to their own hide and reports a repeated failure class", async () => {
  const work = board("a");
  const completions = new Map<string, (value: { hideId: string; failure?: "head" }) => void>();
  const pending = runParallelHideWave(work,
    hide => new Promise<{ hideId: string; failure?: "head" }>(resolve => completions.set(hide.hideId, resolve)),
    outcome => outcome.failure,
  );
  completions.get("a-2")!({ hideId: "a-2", failure: "head" });
  completions.get("a-0")!({ hideId: "a-0" });
  completions.get("a-1")!({ hideId: "a-1", failure: "head" });
  expect(await pending).toEqual({ settled: [
    { status: "fulfilled", value: { hideId: "a-0" } },
    { status: "fulfilled", value: { hideId: "a-1", failure: "head" } },
    { status: "fulfilled", value: { hideId: "a-2", failure: "head" } },
  ], systemicFailure: "head" });
});

it("drains the other paints after a failure and rejects a result carrying another hide id", async () => {
  const work = board("a"), completed: string[] = [];
  const result = await runParallelHideWave(work, async hide => {
    if (hide.hideId === "a-0") throw Error("early provider failure");
    await Promise.resolve();
    completed.push(hide.hideId);
    return { hideId: hide.hideId === "a-1" ? "a-2" : hide.hideId };
  }, () => undefined);
  expect(completed).toEqual(["a-1", "a-2"]);
  expect(result.settled.map(item => item.status)).toEqual(["rejected", "rejected", "fulfilled"]);
  expect(result.systemicFailure).toBeUndefined();
});

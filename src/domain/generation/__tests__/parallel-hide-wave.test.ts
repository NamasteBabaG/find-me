import { expect, it } from "vitest";
import { nextParallelDiversityDecision, parallelHideWave, runParallelHideWave } from "../parallel-hide-wave";
import { subjectCollectionRefusal, type SubjectAppearance } from "../subject-policy";

const board = (sceneId: string) => Array.from({ length: 3 }, (_, index) => ({ sceneId, hideId: `${sceneId}-${index}` }));

it("waits for all three answers and chooses the same diversity repair in either completion order", () => {
  const ordered = ["a", "b", "c"];
  const same: SubjectAppearance = { head: "frontal", expression: "neutral", engagement: "acting", portraitCopy: false };
  const other: SubjectAppearance = { ...same, portraitCopy: true };
  const play = (delivery: string[]) => {
    const accepted = Array.from({ length: 8 }, (_, index) => ({ hideId: `existing-${index}`, appearance: same }));
    const arrived = new Map<string, SubjectAppearance>();
    const decided = new Set<string>();
    const repair: string[] = [];
    for (const hideId of delivery) {
      arrived.set(hideId, hideId === "c" ? other : same);
      for (;;) {
        const next = nextParallelDiversityDecision([ordered], id => decided.has(id) ? "decided" : arrived.has(id) ? "answered" : "waiting");
        if (!next) break;
        expect(arrived.size).toBe(3);
        const candidate = { hideId: next, appearance: arrived.get(next)! };
        if (subjectCollectionRefusal(candidate, accepted, 27)) repair.push(next);
        else accepted.push(candidate);
        decided.add(next);
      }
    }
    return { repair, decided: [...decided] };
  };
  expect(play(ordered)).toEqual({ repair: ["b"], decided: ordered });
  expect(play([...ordered].reverse())).toEqual(play(ordered));
});

it("awards the ninth matching appearance to the earlier board when the two boards answer in either order", () => {
  const orders = [["a-1", "a-2", "a-3"], ["b-1", "b-2", "b-3"]];
  const same: SubjectAppearance = { head: "frontal", expression: "neutral", engagement: "acting", portraitCopy: false };
  const other: SubjectAppearance = { ...same, portraitCopy: true };
  const play = (delivery: string[]) => {
    const accepted = Array.from({ length: 8 }, (_, index) => ({ hideId: `existing-${index}`, appearance: same }));
    const arrived = new Set<string>(), decided = new Set<string>(), repairs: string[] = [];
    for (const hideId of delivery) {
      arrived.add(hideId);
      for (;;) {
        const next = nextParallelDiversityDecision(orders, id => decided.has(id) ? "decided" : arrived.has(id) ? "answered" : "waiting");
        if (!next) break;
        const candidate = { hideId: next, appearance: next.endsWith("-1") ? same : other };
        if (subjectCollectionRefusal(candidate, accepted, 27)) repairs.push(next);
        else accepted.push(candidate);
        decided.add(next);
      }
    }
    return { repairs, decided: [...decided] };
  };
  expect(play(orders.flat())).toEqual({ repairs: ["b-1"], decided: orders.flat() });
  expect(play(orders.flat().reverse())).toEqual(play(orders.flat()));
});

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

import { parallelHideWave, runParallelHideWave } from "../src/domain/generation/parallel-hide-wave";
const identitySeconds = 240;
const finalizeSeconds = 150;
const paintSeconds = 55;
const reviewSeconds = 14;
const worldCeiling = 4_000_000;
const priorSettled = 100_000;
const cover = 400_000;
const settledPerHide = 120_000;
const scenarios = [
  { mode: "serial", cap: 1, spread: false },
  { mode: "3 by board", cap: 3, spread: false },
  { mode: "6 by board", cap: 6, spread: false },
  { mode: "6 spread", cap: 6, spread: true },
  { mode: "9 spread", cap: 9, spread: true },
  { mode: "all that fit by board", cap: 27, spread: false },
];
async function test() {
  for (const scenario of scenarios) {
    let remaining = Array.from({ length: 27 }, (_, i) => {
      const sceneId = "board-" + (scenario.spread ? i % 9 : Math.floor(i / 3));
      const appearance = scenario.spread ? Math.floor(i / 9) : i % 3;
      return { sceneId, hideId: sceneId + "-hide-" + appearance };
    });
    let settled = priorSettled;
    let secondsWithoutCron = identitySeconds, secondsOneWavePerCron = identitySeconds;
    const admissions: number[] = [];
    while (remaining.length) {
      const fitting = Math.min(scenario.cap, Math.floor((worldCeiling - settled) / cover));
      if (fitting <= 0) throw Error("synthetic budget failed to admit the next request");
      const wave = parallelHideWave(remaining, fitting, scenario.spread);
      const done = await runParallelHideWave(wave, async ({ hideId }) => ({ hideId }), () => undefined);
      if (!done.settled.every(result => result.status === "fulfilled")) throw Error("synthetic work failed");
      const ids = new Set(wave.map(hide => hide.hideId));
      remaining = remaining.filter(hide => !ids.has(hide.hideId));
      admissions.push(wave.length);
      settled += wave.length * settledPerHide;
      secondsWithoutCron += paintSeconds + reviewSeconds;
      secondsOneWavePerCron += remaining.length ? 60 * Math.ceil((paintSeconds + reviewSeconds) / 60) : paintSeconds + reviewSeconds;
    }
    console.log(JSON.stringify({ ...scenario, admissions, withoutCronMinutes: (secondsWithoutCron + finalizeSeconds) / 60,
      withOneWavePerCronMinutes: (secondsOneWavePerCron + finalizeSeconds) / 60, settled, mockCompletedHides: 27 }));
  }
}
void test();

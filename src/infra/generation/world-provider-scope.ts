import { AsyncLocalStorage } from "node:async_hooks";

const activeWorld = new AsyncLocalStorage<string>();

export function runWithWorldProviderScope<T>(gameId: string, work: () => T): T {
  return activeWorld.run(gameId, work);
}

/** Local pacing applies per world even when one function instance serves several requests. */
export class WorldImagePacer {
  private readonly starts = new Map<string | undefined, number[]>();

  constructor(private readonly perMinute: number) {}

  async take(deadlineAt: number): Promise<void> {
    const world = activeWorld.getStore();
    for (;;) {
      const now = Date.now();
      if (now >= deadlineAt) throw Error("Image provider pacing reached the request deadline");
      for (const [key, times] of this.starts) {
        if (times.at(-1)! <= now - 60_000) this.starts.delete(key);
      }
      const times = (this.starts.get(world) ?? []).filter(time => time > now - 60_000);
      if (times.length < this.perMinute) {
        this.starts.set(world, [...times, now]);
        return;
      }
      const wait = times[0]! + 60_000 - now;
      if (now + wait >= deadlineAt) throw Error("Image provider pacing reached the request deadline");
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
}

import { describe, expect, it } from "vitest";
import { afterplay } from "../afterplay";
import { frame, memoryPairs, questions, shuffledDeck } from "../afterplay-rounds";
import { emptyProgress } from "../progress";
import { afterplayFixture } from "./afterplay-fixture";

function shelf(slug = "test") {
  const { config, world, progress } = afterplayFixture("example", slug);
  return afterplay(config, world, progress)!.shelf!;
}

describe("extra games at the end of one world", () => {
  it.each([10, 11, 12, 13])("v%i counts all the hides, without requiring any discoveries", (version) => {
    const { config, world, progress } = afterplayFixture("a", "sample", version);
    const check = () => afterplay(config, world, progress);
    expect(afterplay(config, world, emptyProgress("a"))).toEqual({ completed: 0, shelf: null });
    expect(check()?.shelf?.boards).toHaveLength(9);
    expect(check()?.completed).toBe(9);
    const last = progress.scenes[config.scenes[8]!.slug]!;
    last.sceneVersion = version - 1;
    expect(check()).toEqual({ completed: 8, shelf: null });
    last.sceneVersion = version;
    last.foundTargetIds = ["hide-1", "hide-1", "hide-2", "unknown"];
    last.completed = true;
    last.bonusFound = true;
    expect(check()).toEqual({ completed: 8, shelf: null });
    expect(afterplay(config, world, emptyProgress("another"))).toBeNull();
  });

  it("reads the saved variant and rejects broken or colliding layers", () => {
    const { config, world, progress } = afterplayFixture();
    const s = config.scenes[0]!,
      t = s.targets[0]!;
    const get = () => afterplay(config, world, progress)?.shelf;
    if (t.sprite.kind !== "image") throw Error("fixture must include an image");
    t.spriteByVariant = { B: { ...t.sprite, url: "/api/assets/alternative" } };
    progress.scenes[s.slug]!.lastVariants[t.id] = "B";
    expect(get()?.boards[0]?.spots[0]?.layer?.url).toBe("/api/assets/alternative");
    t.spriteByVariant.B = s.targets[1]!.sprite;
    expect(get()).toBeNull();
    t.spriteByVariant.B = { ...t.sprite, url: "" };
    expect(get()).toBeNull();
    s.version = 7;
    expect(get()).toBeUndefined();
  });

  it("counts neither other worlds nor duplicate nodes", () => {
    const a = afterplayFixture(),
      b = afterplayFixture("sample-game", "second");
    a.config.worlds!.push(b.world);
    a.config.scenes.push(...b.config.scenes);
    expect(afterplay(a.config, b.world, a.progress)).toEqual({ completed: 0, shelf: null });
    expect(afterplay(a.config, a.world, a.progress)?.completed).toBe(9);
    a.world.nodes[8] = a.world.nodes[0]!;
    expect(afterplay(a.config, a.world, a.progress)).toBeNull();
  });

  it("covers all three hides or three different boards and keeps the crop inside the picture", () => {
    const { boards } = shelf();
    const b = boards[8]!;
    expect(new Set(questions(boards, b).map((q) => q.spot.id)).size).toBe(3);
    expect(new Set(questions(boards, null).map((q) => q.board.id)).size).toBe(3);
    for (const spot of b.spots) {
      const box = frame(b, spot, 2.7);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.w).toBeLessThanOrEqual(1);
      expect(box.y + box.h).toBeLessThanOrEqual(1);
    }
  });
});

describe("40-card memory deck", () => {
  it.each([1, 2, 3])("balances %i world(s) over rounds, with exactly two copies of each image", (n) => {
    const worlds = ["A", "B", "C"].slice(0, n).map((id) => shelf(id));
    const totals = new Map<string, number>();
    for (let turn = 0; turn < 9; turn++) {
      const pairs = memoryPairs(worlds, turn);
      const cards = shuffledDeck(pairs);
      expect(cards).toHaveLength(40);
      expect(new Set(pairs.map((x) => x.id)).size).toBe(20);
      expect(new Set(pairs.map((x) => x.board)).size).toBe(Math.min(20, 9 * n));
      for (const x of pairs) {
        expect(cards.filter((c) => c.id === x.id)).toHaveLength(2);
        totals.set(x.world, 1 + (totals.get(x.world) ?? 0));
      }
      const counts = worlds.map((s) => pairs.filter((x) => x.world === s.id).length);
      expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    }
    expect(new Set(totals.values()).size).toBe(1);
  });

  it("never fills missing material with copies or silently falls back to one board", () => {
    const one = shelf();
    expect(() => memoryPairs([one, one])).toThrow();
    expect(() => memoryPairs([{ ...one, boards: one.boards.slice(0, 1) }])).toThrow();
  });
});

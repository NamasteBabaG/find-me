import { describe, it, expect } from "vitest";
import { revealCard, settleCards, startMemory, type MemoryRound } from "../memory-play";

const ids = Array.from({ length: 20 }, (_, i) => "image" + i);
const deal = [...ids, ...ids];
function pair(s: MemoryRound, a: number, b: number, two = true) {
  return settleCards(revealCard(revealCard(s, deal, a), deal, b), deal, two);
}

describe("clearing pairs without moving the rest of the deal", () => {
  it("credits just one point for two cards, blocks replay of a won card, keeps and passes turns", () => {
    const first = pair(startMemory(), 4, 24);
    expect(first.won).toEqual([["image4"], []]);
    expect(first.player).toBe(0);
    expect(revealCard(first, deal, 24)).toBe(first);
    expect(revealCard(first, deal, 4)).toBe(first);
    const switched = pair(first, 1, 3);
    expect(switched.won).toBe(first.won);
    expect(switched.player).toBe(1);
    const second = pair(switched, 1, 21);
    expect(second.won).toEqual([["image4"], ["image1"]]);
    expect(second.player).toBe(1);
    expect(pair(second, 2, 3).player).toBe(0);
  });
  it("never counts a double tap or a third flip while two cards are visible", () => {
    const one = revealCard(startMemory(), deal, 2);
    expect(revealCard(one, deal, 2)).toBe(one);
    expect(settleCards(one, deal, true)).toBe(one);
    const two = revealCard(one, deal, 3);
    expect(revealCard(two, deal, 22)).toBe(two);
    expect(revealCard(two, deal, 40)).toBe(two);
    expect(settleCards(two, deal, false)).toEqual(startMemory());
  });
  it("solo play keeps all twenty pairs and never switches players", () => {
    let s = startMemory();
    for (let i = 0; i < 20; i++) s = pair(s, i, i + 20, false);
    expect(s.won[0]).toEqual([...ids].reverse());
    expect(s.won[1]).toHaveLength(0);
    expect(deal).toEqual([...ids, ...ids]);
    expect(startMemory().won).toEqual([[], []]);
  });
  it("supports a tie after the twentieth pair", () => {
    let s = startMemory();
    for (let i = 0; i < 10; i++) s = pair(s, i, i + 20);
    s = pair(s, 11, 12);
    for (let i = 10; i < 20; i++) s = pair(s, i, i + 20);
    expect(s.won.map((row) => row.length)).toEqual([10, 10]);
    expect(new Set(s.won.flat()).size).toBe(20);
  });
});

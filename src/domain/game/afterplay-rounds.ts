import { BOARDS_PER_WORLD, MISSIONS_PER_BOARD } from "../package";
import type { ArtRect } from "./config";
import type { Activity, Picture, PictureSpot, Shelf } from "./afterplay";
export const ACTIVITIES: readonly Activity[] = ["quiz", "pair", "boards", "hunt", "memory"];
export function shuffleItems<T>(items: readonly T[], random = Math.random): T[] {
  const rows = [...items];
  for (let i = rows.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [rows[i], rows[j]] = [rows[j]!, rows[i]!];
  }
  return rows;
}
export type Question = { board: Picture; spot: PictureSpot; choices: PictureSpot[] };
/** One board gives all three of its hides. A tour draws one hide from each of three different boards. */
export function questions(boards: Picture[], choice: Picture | null, random = Math.random): Question[] {
  const shuffled = <T>(a: T[]) => shuffleItems(a, random);
  return choice
    ? shuffled(choice.spots).map((spot) => ({ board: choice, spot, choices: shuffled(choice.spots) }))
    : shuffled(boards)
        .slice(0, 3)
        .map((board) => ({ board, spot: shuffled(board.spots)[0]!, choices: shuffled(board.spots) }));
}

export function frame(b: Picture, spot: PictureSpot, factor: number, aspect = 1.45): ArtRect {
  const a = spot.area;
  const ratio = (aspect * b.height) / b.width;
  const h = Math.min(1, 1 / ratio, Math.max(a.h, a.w / ratio, 0.076) * factor),
    w = h * ratio;
  const x = Math.min(1 - w, Math.max(0, a.x + a.w / 2 - w / 2));
  const y = Math.min(1 - h, Math.max(0, a.y + a.h / 2 - h / 2));
  return { x, y, w, h };
}

export interface MemoryItem {
  id: string;
  world: string;
  board: Picture;
  spot: PictureSpot;
}
export const PAIR_COUNT = 20;
function cycle<T>(rows: T[], n: number) {
  return rows.slice(n % rows.length).concat(rows.slice(0, n % rows.length));
}

/** Cover each board before reusing one. Rotate the worlds receiving a remainder and the first stop. */
export function memoryPairs(shelves: Shelf[], turn = 0): MemoryItem[] {
  if (
    !shelves.length ||
    new Set(shelves.map((s) => s.id)).size !== shelves.length ||
    shelves.some(
      (s) =>
        s.boards.length !== BOARDS_PER_WORLD ||
        new Set(s.boards.map((b) => b.id)).size !== BOARDS_PER_WORLD ||
        s.boards.some(
          (b) =>
            b.spots.length !== MISSIONS_PER_BOARD || new Set(b.spots.map((t) => t.id)).size !== MISSIONS_PER_BOARD,
        ),
    )
  ) {
    throw new Error("incomplete collection");
  }
  const pool = cycle(shelves, turn),
    items: MemoryItem[] = [];
  for (let i = 0; i < PAIR_COUNT; i++) {
    const s = pool[i % pool.length]!,
      visit = Math.floor(i / pool.length);
    const b = s.boards[(visit + turn * 2) % s.boards.length]!;
    const spot = b.spots[(Math.floor(visit / s.boards.length) + turn + s.boards.indexOf(b)) % b.spots.length]!;
    items.push({ id: JSON.stringify([s.id, b.id, spot.id]), world: s.id, board: b, spot });
  }
  return items;
}
export function shuffledDeck<T>(pairs: T[], random = Math.random) {
  return shuffleItems([...pairs, ...pairs], random);
}

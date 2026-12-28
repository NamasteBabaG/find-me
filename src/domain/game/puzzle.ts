import type { ArtRect } from "./config";
import type { Picture } from "./afterplay";
import { shuffleItems } from "./afterplay-rounds";

export const PUZZLE_SIZES = [12, 24] as const;
export type PuzzleSize = (typeof PUZZLE_SIZES)[number];
const GRID: Record<PuzzleSize, readonly [cols: number, rows: number]> = { 12: [4, 3], 24: [6, 4] };

export interface PuzzlePiece {
  id: number;
  /** The outline as an SVG path, in picture pixels. The screen and the printed page both cut along it. */
  path: string;
  /** What the outline covers, tabs included. */
  box: ArtRect;
  /** The place of the piece without its tabs. */
  cell: ArtRect;
}
export interface Puzzle {
  cols: number;
  rows: number;
  width: number;
  height: number;
  pieces: PuzzlePiece[];
}

type Point = readonly [number, number];
// One side of a round tab, from the edge to its top: along the edge, then away from it.
// The unit is the width of the tab. The neck is wide, so that scissors can follow it.
const HALF_TAB: readonly (readonly [Point, Point, Point])[] = [
  [[-0.46, 0], [-0.24, 0.04], [-0.28, 0.25]],
  [[-0.31, 0.42], [-0.5, 0.44], [-0.5, 0.68]],
  [[-0.5, 0.95], [-0.28, 1.1], [0, 1.1]],
];
const TAB_START = -0.72;
const TAB_REACH = 1.1;
const TAB_WIDTH = 0.27;
const TAB_PLACES = [0.5, 0.46, 0.54, 0.43, 0.57];

const overlap = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c));

/** The child in picture pixels. The upper part holds the face, so a cut through it costs more. */
function children(board: Picture) {
  return board.spots.flatMap(({ area: a }) => {
    const x = a.x * board.width, y = a.y * board.height, w = a.w * board.width, h = a.h * board.height;
    return [{ x, y, w, h: h * 0.45, cost: 6 }, { x, y: y + h * 0.45, w, h: h * 0.55, cost: 1 }];
  });
}

/** A fixed number per picture, so that pictures differ and the same picture never changes. */
function seedOf(text: string) {
  let n = 7;
  for (const c of text) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return n;
}

function cheapest<T>(options: readonly T[], cost: (option: T) => number): T {
  let best = options[0] as T, low = Infinity;
  for (const option of options) {
    const n = cost(option);
    if (n < low - 1e-6) { best = option; low = n; }
  }
  return best;
}

/**
 * Cuts one picture into pieces that fit together. The same picture always gives the same pieces.
 * All the pieces are the same size without their tabs. The tabs move a little to stay off the child
 * where they can. In each row the tabs point one way, and the same in each column, so a piece never
 * has tabs on two opposite sides and the printed sheet can hold every piece.
 */
export function cutPuzzle(board: Picture, size: PuzzleSize): Puzzle {
  const [cols, rows] = GRID[size];
  const { width, height } = board;
  const kids = children(board);
  const seed = seedOf(board.id);
  const cuts = (count: number, length: number) => Array.from({ length: count + 1 }, (_, i) => (i * length) / count);
  const xs = cuts(cols, width), ys = cuts(rows, height);
  const tab = TAB_WIDTH * Math.min(width / cols, height / rows);

  // An edge runs along one axis at a fixed place on the other. A tab leaves it by `way`.
  const tabCost = (vertical: boolean, at: number, middle: number, way: number) => {
    const from = Math.min(at, at + way * TAB_REACH * tab), to = from + TAB_REACH * tab;
    return kids.reduce((sum, k) => {
      const [across, side, along, length] = vertical ? [k.x, k.w, k.y, k.h] : [k.y, k.h, k.x, k.w];
      return sum + k.cost * overlap(from, to, across, across + side)
        * overlap(middle - tab / 2, middle + tab / 2, along, along + length);
    }, 0);
  };
  const line = (vertical: boolean, lane: number) => {
    const across = vertical ? xs : ys, along = vertical ? ys : xs;
    const start = along[lane]!, length = along[lane + 1]! - start;
    const plan = (way: number) => across.slice(1, -1).map((at, i) => {
      const turn = (seed + lane * 3 + i * 2 + (vertical ? 0 : 1)) % TAB_PLACES.length;
      const places = [...TAB_PLACES.slice(turn), ...TAB_PLACES.slice(0, turn)].map((p) => start + p * length);
      const middle = cheapest(places, (m) => tabCost(vertical, at, m, way));
      return { at, middle, way, cost: tabCost(vertical, at, middle, way) };
    });
    const first = (seed + lane + (vertical ? 0 : 1)) % 2 ? 1 : -1;
    return cheapest([plan(first), plan(-first)], (edges) => edges.reduce((sum, e) => sum + e.cost, 0));
  };
  const upright = Array.from({ length: rows }, (_, row) => line(true, row));
  const level = Array.from({ length: cols }, (_, col) => line(false, col));

  const pieces: PuzzlePiece[] = [];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const x = xs[col]!, y = ys[row]!, right = xs[col + 1]!, bottom = ys[row + 1]!;
      const box = { x, y, right, bottom };
      const n = (v: number) => String(Math.round(v * 100) / 100);
      let path = `M${n(x)} ${n(y)}`;
      // `forward` is the direction of travel around the piece, clockwise from the top left.
      const side = (vertical: boolean, edge: { at: number; middle: number; way: number } | undefined, forward: 1 | -1, end: Point) => {
        if (edge) {
          const at = ([u, v]: Point) => {
            const along = edge.middle + forward * u * tab, across = edge.at + edge.way * v * tab;
            const [px, py] = vertical ? [across, along] : [along, across];
            return `${n(px)} ${n(py)}`;
          };
          const curve = (points: readonly Point[]) => { path += `C${points.map(at).join(" ")}`; };
          path += `L${at([TAB_START, 0])}`;
          for (const part of HALF_TAB) curve(part);
          const mirror = ([u, v]: Point): Point => [-u, v];
          for (let i = HALF_TAB.length - 1; i >= 0; i--) {
            const [a, b] = HALF_TAB[i]!;
            curve([mirror(b), mirror(a), i ? mirror(HALF_TAB[i - 1]![2]) : [-TAB_START, 0]]);
          }
          const tip = edge.at + edge.way * TAB_REACH * tab;
          if (vertical) { box.x = Math.min(box.x, tip); box.right = Math.max(box.right, tip); }
          else { box.y = Math.min(box.y, tip); box.bottom = Math.max(box.bottom, tip); }
        }
        path += `L${n(end[0])} ${n(end[1])}`;
      };
      side(false, level[col]![row - 1], 1, [right, y]);
      side(true, upright[row]![col], 1, [right, bottom]);
      side(false, level[col]![row], -1, [x, bottom]);
      side(true, upright[row]![col - 1], -1, [x, y]);
      pieces.push({
        id: row * cols + col,
        path: path + "Z",
        cell: { x, y, w: right - x, h: bottom - y },
        box: { x: box.x, y: box.y, w: box.right - box.x, h: box.bottom - box.y },
      });
    }
  return { cols, rows, width, height, pieces };
}

export interface PlacedPiece {
  piece: PuzzlePiece;
  /** The top left of the box, in the units of the area. */
  x: number;
  y: number;
}
/** Pieces per row and rows on one sheet. Every puzzle takes two sheets. */
const SHEET: Record<PuzzleSize, readonly [across: number, down: number]> = { 12: [3, 2], 24: [4, 3] };
export const SHEETS_PER_PUZZLE = 2;

/** The order of the pieces, away from their places in the picture. The same picture keeps its order. */
export function mixPieces(puzzle: Puzzle, seed: string): PuzzlePiece[] {
  let n = seedOf(seed) || 1;
  return shuffleItems(puzzle.pieces, () => {
    n = (Math.imul(n, 1103515245) + 12345) >>> 0;
    return n / 2 ** 32;
  });
}

const ORDERS = 40;

/**
 * Spreads the pieces over two sheets, in straight rows and columns with room for scissors, at most
 * `most` wide when put together. Of a few mixed orders it takes the first that needs no shrinking.
 */
export function puzzleSheets(
  puzzle: Puzzle,
  seed: string,
  area: { width: number; height: number; gap: number; most: number },
): { scale: number; sheets: PlacedPiece[][] } {
  const [across, down] = SHEET[puzzle.pieces.length as PuzzleSize];
  const { w, h } = puzzle.pieces[0]!.cell;
  const perSheet = across * down;
  const before = ({ box, cell }: PuzzlePiece) => ({ x: cell.x - box.x, y: cell.y - box.y });
  const after = ({ box, cell }: PuzzlePiece) => ({ x: box.x + box.w - cell.x - w, y: box.y + box.h - cell.y - h });
  const plan = (order: PuzzlePiece[]) => {
    const at = (sheet: number, col: number, row: number) => order[sheet * perSheet + row * across + col]!;
    // One step for the whole puzzle: the widest pair of tabs that meet decides it.
    const need = { left: 0, right: 0, top: 0, bottom: 0, x: 0, y: 0 };
    for (let sheet = 0; sheet < SHEETS_PER_PUZZLE; sheet++)
      for (let row = 0; row < down; row++)
        for (let col = 0; col < across; col++) {
          const start = before(at(sheet, col, row)), end = after(at(sheet, col, row));
          if (col === 0) need.left = Math.max(need.left, start.x);
          else need.x = Math.max(need.x, after(at(sheet, col - 1, row)).x + start.x);
          if (row === 0) need.top = Math.max(need.top, start.y);
          else need.y = Math.max(need.y, after(at(sheet, col, row - 1)).y + start.y);
          if (col === across - 1) need.right = Math.max(need.right, end.x);
          if (row === down - 1) need.bottom = Math.max(need.bottom, end.y);
        }
    const wide = need.left + across * w + (across - 1) * need.x + need.right;
    const tall = need.top + down * h + (down - 1) * need.y + need.bottom;
    const scale = Math.min(
      area.most / puzzle.width,
      (area.width - area.gap * (across - 1)) / wide,
      (area.height - area.gap * (down - 1)) / tall,
    );
    return { order, need, wide, tall, scale };
  };
  let best = plan(mixPieces(puzzle, seed));
  for (let i = 1; i < ORDERS && best.scale < area.most / puzzle.width; i++) {
    const next = plan(mixPieces(puzzle, seed + i));
    if (next.scale > best.scale) best = next;
  }
  if (best.scale < area.most / puzzle.width) {
    // A piece has at most one vertical tab. Put upward tabs first and downward
    // tabs last so the gap between rows never needs to fit two facing tabs.
    const direction = (p: PuzzlePiece) => Math.sign(after(p).y - before(p).y);
    const aligned = plan([...best.order].sort((a, b) => direction(a) - direction(b)));
    if (aligned.scale > best.scale) best = aligned;
  }
  const { order, need, wide, tall, scale } = best;
  // What is left over widens the gaps and the margins evenly.
  const gapX = Math.max(area.gap, (area.width - wide * scale) / (across + 1));
  const gapY = Math.max(area.gap, (area.height - tall * scale) / (down + 1));
  const left = (area.width - wide * scale - gapX * (across - 1)) / 2 + need.left * scale;
  const top = (area.height - tall * scale - gapY * (down - 1)) / 2 + need.top * scale;
  const sheets = Array.from({ length: SHEETS_PER_PUZZLE }, (_, sheet) =>
    order.slice(sheet * perSheet, (sheet + 1) * perSheet).map((piece, i) => {
      const start = before(piece);
      return {
        piece,
        x: left + (i % across) * ((w + need.x) * scale + gapX) - start.x * scale,
        y: top + Math.floor(i / across) * ((h + need.y) * scale + gapY) - start.y * scale,
      };
    }),
  );
  return { scale, sheets };
}

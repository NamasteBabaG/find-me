import { describe, expect, it } from "vitest";
import type { Picture } from "../afterplay";
import { cutPuzzle, PUZZLE_SIZES, puzzleSheets, SHEETS_PER_PUZZLE } from "../puzzle";

const board = (id: string, spots: [number, number][] = [[0.12, 0.1], [0.47, 0.4], [0.8, 0.7]], width = 3840, height = 2160): Picture => ({
  id, title: id, base: "", thumb: "", width, height,
  spots: spots.map(([x, y], i) => ({ id: String(i), clue: "", area: { x, y, w: 0.05, h: 0.16 } })),
});
const boards = [board("dinos"), board("moon", [[0.225, 0.25], [0.48, 0.55], [0.73, 0.2]]), board("ice", undefined, 3344, 1882)];
const AREA = { width: 281, height: 172, gap: 5, most: 250 };

describe("a picture cut into a puzzle", () => {
  it.each(PUZZLE_SIZES)("gives %i pieces whose places cover the whole picture once", (size) => {
    for (const b of boards) {
      const { pieces, cols, rows } = cutPuzzle(b, size);
      expect(pieces).toHaveLength(size);
      expect(cols * rows).toBe(size);
      expect(pieces.reduce((sum, p) => sum + p.cell.w * p.cell.h, 0)).toBeCloseTo(b.width * b.height, 0);
      for (const { box } of pieces) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(b.width);
        expect(box.y + box.h).toBeLessThanOrEqual(b.height);
      }
    }
  });

  it.each(PUZZLE_SIZES)("draws both sides of every seam of %i pieces from the same points", (size) => {
    for (const b of boards) {
      const { pieces } = cutPuzzle(b, size);
      // Every point inside the picture belongs to at least two pieces, or a gap would open between them.
      const seen = new Map<string, number>();
      for (const { path } of pieces)
        for (const point of new Set(path.match(/-?[\d.]+ -?[\d.]+/g)))
          seen.set(point, (seen.get(point) ?? 0) + 1);
      for (const [point, n] of seen) {
        const [x, y] = point.split(" ").map(Number) as [number, number];
        if (x > 0 && y > 0 && x < b.width && y < b.height) expect(n, point).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it("is the same every time, and differs between pictures", () => {
    const paths = (b: Picture) => cutPuzzle(b, 12).pieces.map((p) => p.path).join();
    expect(paths(boards[0]!)).toBe(paths(boards[0]!));
    expect(paths(boards[0]!)).not.toBe(paths(boards[1]!));
  });

  it.each(PUZZLE_SIZES)("makes all %i pieces the same size", (size) => {
    for (const b of boards)
      for (const { cell } of cutPuzzle(b, size).pieces) {
        expect(cell.w).toBeCloseTo(cutPuzzle(b, size).pieces[0]!.cell.w);
        expect(cell.h).toBeCloseTo(cutPuzzle(b, size).pieces[0]!.cell.h);
      }
  });

  it("turns a tab away from a face beside the cut", () => {
    // One face just left of the first cut, then the same face just right of it.
    for (const x of [0.2, 0.26]) {
      const [piece, next] = cutPuzzle(board("face", [[x, 0.14]]), 12).pieces;
      const pointsRight = piece!.box.w > piece!.cell.w;
      expect(pointsRight).toBe(x < 0.25);
      expect(next!.box.x < next!.cell.x).toBe(x > 0.25);
    }
  });
});

describe("the printed sheets", () => {
  it("keeps a 25 cm assembly when all random layouts of 24 pieces would require shrinking", () => {
    const b = board("synth12");
    const puzzle = cutPuzzle(b, 24);
    const { scale, sheets } = puzzleSheets(puzzle, b.id, AREA);
    expect(scale * b.width).toBeCloseTo(250);
    expect(new Set(sheets.flat().map(({ piece }) => piece.id)).size).toBe(24);
    for (const sheet of sheets) {
      expect(sheet).toHaveLength(12);
      for (const [i, a] of sheet.entries()) {
        const below = sheet[i + 4];
        if (below) expect(below.y - a.y - a.piece.box.h * scale).toBeGreaterThanOrEqual(AREA.gap - 0.001);
      }
    }
  });

  it.each(PUZZLE_SIZES)("holds all %i pieces once, inside the page and apart for scissors", (size) => {
    for (const b of boards) {
      const puzzle = cutPuzzle(b, size);
      const { scale, sheets } = puzzleSheets(puzzle, b.id, AREA);
      expect(sheets).toHaveLength(SHEETS_PER_PUZZLE);
      expect(new Set(sheets.flat().map((s) => s.piece.id)).size).toBe(size);
      // The finished puzzle is the same size for every picture, 25 cm wide.
      expect(scale * b.width).toBeCloseTo(AREA.most);
      // Straight rows and columns: the bodies share their left and top lines.
      for (const sheet of sheets) {
        const lines = (at: (s: (typeof sheet)[number]) => number) => new Set(sheet.map((s) => at(s).toFixed(3))).size;
        expect(lines((s) => s.x + (s.piece.cell.x - s.piece.box.x) * scale)).toBe(size === 12 ? 3 : 4);
        expect(lines((s) => s.y + (s.piece.cell.y - s.piece.box.y) * scale)).toBe(size === 12 ? 2 : 3);
      }
      for (const sheet of sheets)
        for (const [i, a] of sheet.entries()) {
          const w = a.piece.box.w * scale, h = a.piece.box.h * scale;
          expect(a.x).toBeGreaterThanOrEqual(-0.001);
          expect(a.y).toBeGreaterThanOrEqual(-0.001);
          expect(a.x + w).toBeLessThanOrEqual(AREA.width + 0.001);
          expect(a.y + h).toBeLessThanOrEqual(AREA.height + 0.001);
          for (const c of sheet.slice(i + 1)) {
            const apartX = Math.max(c.x - a.x - w, a.x - c.x - c.piece.box.w * scale);
            const apartY = Math.max(c.y - a.y - h, a.y - c.y - c.piece.box.h * scale);
            expect(Math.max(apartX, apartY)).toBeGreaterThanOrEqual(AREA.gap - 0.001);
          }
        }
    }
  });
});

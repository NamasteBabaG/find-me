import { PDFDocument } from "pdf-lib";
import { hasOriginalHides, type Picture } from "@/domain/game/afterplay";
import { cutPuzzle, puzzleSheets, SHEETS_PER_PUZZLE, type PuzzleSize } from "@/domain/game/puzzle";
import type { AfterCopy } from "@/i18n/dictionaries/afterplay";
import { canvas, composePicture, loadPicture } from "./pictures";

// A4 on its side at 300 dots per inch. Everything below is in millimetres.
const PAGE = { width: 297, height: 210 };
const DOT = 300 / 25.4;
const MARGIN = 8;
const HEADER = 22;
const PIECES = { width: PAGE.width - 2 * MARGIN, height: PAGE.height - 2 * MARGIN - HEADER, gap: 5, most: 250 };

/** Two sheets for each picture, with the pieces already apart, so that only the cutting is left. */
export async function puzzleFile(
  boards: Picture[],
  size: PuzzleSize,
  t: AfterCopy,
  lang: "he" | "en",
  signal: AbortSignal,
  onPage?: (done: number) => void,
) {
  if (!boards.length || !boards.every(hasOriginalHides)) throw Error("Missing saved character layers");
  const out = await PDFDocument.create();
  out.setTitle(t.puzzle);
  out.setAuthor("Find Me");
  const eyes = await loadPicture("/og/logo.png", signal);
  await document.fonts.ready;
  const ctx = canvas(PAGE.width * DOT, PAGE.height * DOT),
    page = ctx.canvas;
  ctx.imageSmoothingQuality = "high";
  const rtl = lang === "he";
  for (const board of boards) {
    const puzzle = cutPuzzle(board, size);
    const { scale, sheets } = puzzleSheets(puzzle, board.id, PIECES);
    const art = await composePicture(board, scale * board.width * DOT, signal, true);
    const small = { width: (18 * board.width) / board.height, height: 18 };
    for (const [n, sheet] of sheets.entries()) {
      signal.throwIfAborted();
      ctx.setTransform(DOT, 0, 0, DOT, 0, 0);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, PAGE.width, PAGE.height);
      const place = (x: number, width: number) => (rtl ? PAGE.width - x - width : x);
      ctx.drawImage(eyes, place(MARGIN, 14), MARGIN + 2, 14, 14);
      ctx.drawImage(art, place(PAGE.width - MARGIN - small.width, small.width), MARGIN, small.width, small.height);
      ctx.fillStyle = "#172848";
      ctx.textBaseline = "middle";
      ctx.direction = rtl ? "rtl" : "ltr";
      ctx.textAlign = "start";
      const left = MARGIN + 18,
        room = PAGE.width - MARGIN * 2 - 18 - small.width - 6,
        start = rtl ? PAGE.width - left : left;
      ctx.font = "bold 6.5px system-ui, sans-serif";
      ctx.fillText(board.title, start, MARGIN + 5.5, room);
      ctx.font = "4.4px system-ui, sans-serif";
      ctx.fillText(
        `${t.puzzleCut} · ${t.puzzleSheet.replace("{page}", String(n + 1)).replace("{pages}", String(SHEETS_PER_PUZZLE))}`,
        start,
        MARGIN + 13.5,
        room,
      );
      for (const { piece, x, y } of sheet) {
        const shape = new Path2D(piece.path);
        ctx.setTransform(
          DOT * scale, 0, 0, DOT * scale,
          DOT * (MARGIN + x - piece.box.x * scale),
          DOT * (MARGIN + HEADER + y - piece.box.y * scale),
        );
        ctx.save();
        ctx.clip(shape);
        ctx.drawImage(art, 0, 0, board.width, board.height);
        ctx.restore();
        ctx.strokeStyle = "#172848";
        ctx.lineJoin = "round";
        ctx.lineWidth = 0.35 / scale;
        ctx.stroke(shape);
      }
      const jpeg = await new Promise<Blob>((resolve, reject) =>
        page.toBlob((b) => (b ? resolve(b) : reject(Error())), "image/jpeg", 0.91),
      );
      const image = await out.embedJpg(await jpeg.arrayBuffer());
      out.addPage([841.89, 595.28]).drawImage(image, { x: 0, y: 0, width: 841.89, height: 595.28 });
      onPage?.(out.getPageCount());
    }
    art.width = 0;
  }
  signal.throwIfAborted();
  page.width = 0;
  return new Blob([new Uint8Array(await out.save())], { type: "application/pdf" });
}

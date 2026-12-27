import { PDFDocument } from "pdf-lib";
import { hasOriginalHides, type Shelf } from "@/domain/game/afterplay";
import { frame, memoryPairs, shuffleItems } from "@/domain/game/afterplay-rounds";
import { canvas, composePicture, loadPicture, makeCards, square } from "./pictures";
import type { AfterCopy } from "@/i18n/dictionaries/afterplay";

export interface PrintOrder {
  kind: "boards" | "hunt" | "memory";
  shelves: Shelf[];
  turn: number;
}
/** A4 at 300 dots per inch. The layout below is written on a 2480 by 1754 grid and scaled up to it. */
const PAPER = { long: 3508, short: 2480 };
const GRID = { long: 2480, short: 1754 };
const DENSITY = PAPER.long / GRID.long;

export type Scope = "one" | "world" | "all";
export async function printFile(
  order: PrintOrder,
  t: AfterCopy,
  lang: "he" | "en",
  options: {
    index: number;
    scope: Scope;
    backs: boolean;
    signal: AbortSignal;
    onPage?: (done: number) => void;
  },
) {
  const { shelves, kind } = order,
    { index, scope, backs, signal, onPage } = options;
  const source = shelves[0]!;
  const out = await PDFDocument.create();
  out.setTitle(t[kind]);
  out.setAuthor("Find Me");
  const eyes = await loadPicture("/og/logo.png", signal);
  await document.fonts.ready;
  const ctx = canvas(1, 1),
    p = ctx.canvas;
  let sheetWidth = 0,
    sheetHeight = 0;
  const page = (wide = false) => {
    sheetWidth = wide ? GRID.long : GRID.short;
    sheetHeight = wide ? GRID.short : GRID.long;
    // Resizing clears the canvas and its settings, so the scale is set again for each page.
    p.width = wide ? PAPER.long : PAPER.short;
    p.height = wide ? PAPER.short : PAPER.long;
    ctx.setTransform(p.width / sheetWidth, 0, 0, p.height / sheetHeight, 0, 0);
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, sheetWidth, sheetHeight);
    ctx.textBaseline = "middle";
    ctx.direction = lang === "he" ? "rtl" : "ltr";
    ctx.textAlign = "center";
    ctx.strokeStyle = "#8196ac";
    ctx.lineWidth = 2;
  };
  const text = (v: string, x: number, y: number, size = 42, m = sheetWidth - 200) => {
    ctx.fillStyle = "#172848";
    ctx.font = "bold " + size + "px system-ui, sans-serif";
    ctx.fillText(v, x, y, m);
  };
  const save = async () => {
    signal.throwIfAborted();
    const jpeg = await new Promise<Blob>((resolve, reject) =>
      p.toBlob((b) => (b ? resolve(b) : reject(Error())), "image/jpeg", 0.91),
    );
    const image = await out.embedJpg(await jpeg.arrayBuffer());
    const [width, height] = p.width > p.height ? [841.89, 595.28] : [595.28, 841.89];
    out.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
    onPage?.(out.getPageCount());
  };
  if (kind === "boards") {
    const boards =
      scope === "one"
        ? [source.boards[index]!]
        : scope === "world"
          ? source.boards
          : shelves.flatMap((w) => w.boards);
    if (!boards.length || !boards.every(hasOriginalHides)) throw Error("Missing saved character layers");
    for (const b of boards) {
      const art = await composePicture(b, Math.round(2304 * DENSITY), signal, true);
      page(true);
      const scale = Math.min((sheetWidth - 176) / art.width, (sheetHeight - 287) / art.height);
      const width = scale * art.width,
        height = scale * art.height;
      ctx.drawImage(art, (sheetWidth - width) / 2, (sheetHeight - height) / 2, width, height);
      ctx.drawImage(eyes, 85, 45, 72, 72);
      text(b.title, 502, 87, 51, 620);
      text(t.mark, sheetWidth / 2, 87, 58, 840);
      text("☆   ☆   ☆", 2020, 87, 70, 540);
      text(t.paint, sheetWidth / 2, sheetHeight - 76);
      await save();
      art.width = 0;
    }
  } else if (kind === "hunt") {
    page();
    text(t.hunt, sheetWidth / 2, 122, 79);
    text(t.huntGuide, sheetWidth / 2, 229, 45);
    for (let i = 0; i < 4; i++) {
      const b = source.boards[i * 2]!,
        s = b.spots[i % 3]!;
      const art = await composePicture(b, b.width, signal, true);
      const image = square(art, frame(b, s, 2.35, 1), 568 * DENSITY);
      const x = 83 + (lang === "he" ? 1 - (i % 2) : i % 2) * 794,
        y = 337 + Math.floor(i / 2) * 1010;
      ctx.setLineDash([16, 9]);
      ctx.strokeRect(x, y, 794, 1010);
      text(i + 1 + " · " + t.steps[i]!, x + 397, y + 95, 43, 696);
      ctx.drawImage(image, x + 113, y + 167, 568, 568);
      text(t.riddles[i]!, x + 397, y + 838, 39, 723);
      art.width = 0;
      image.width = 0;
    }
    await save();
  } else {
    const pairs = await makeCards(memoryPairs(shelves, order.turn), signal);
    const rowHeight = 411,
      colWidth = 396,
      x0 = 85,
      y0 = 306;
    for (let half = 0; half < 2; half++) {
      const group = pairs.slice(half * 10, half * 10 + 10),
        cards = shuffleItems([...group, ...group]);
      page();
      text(t.memory, sheetWidth / 2, 123, 76);
      text(t.memoryShort, sheetWidth / 2, 226, 43);
      for (const [n, f] of cards.entries()) {
        signal.throwIfAborted();
        const x = x0 + (n % 4) * colWidth,
          y = y0 + Math.floor(n / 4) * rowHeight;
        const tile = new Image();
        tile.src = f.url;
        await tile.decode();
        ctx.setLineDash([13, 9]);
        ctx.strokeRect(x, y, colWidth, rowHeight);
        ctx.drawImage(tile, x + 31, y + 16, 334, 334);
        text(f.label, x + 198, y + 378, 30, 340);
      }
      await save();
      if (backs) {
        page();
        text(t.backs, sheetWidth / 2, 123, 66);
        text(t.duplex, sheetWidth / 2, 226, 42);
        for (let j = 0; j < 20; j++) {
          const x = sheetWidth - x0 - ((j % 4) + 1) * colWidth,
            y = y0 + Math.floor(j / 4) * rowHeight;
          ctx.fillStyle = "#ecf8fe";
          ctx.fillRect(x + 24, y + 24, colWidth - 48, rowHeight - 48);
          ctx.drawImage(eyes, x + 115, y + 122, 166, 166);
        }
        await save();
      }
    }
  }
  signal.throwIfAborted();
  p.width = 0;
  return new Blob([new Uint8Array(await out.save())], { type: "application/pdf" });
}

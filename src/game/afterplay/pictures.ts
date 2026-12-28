import { pictureLayers, type Picture } from "@/domain/game/afterplay";
import type { ArtRect } from "@/domain/game/config";
import { frame, type MemoryItem } from "@/domain/game/afterplay-rounds";

export interface CardFace {
  id: string;
  label: string;
  url: string;
}
export function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.round(w);
  c.height = Math.round(h);
  const ctx = c.getContext("2d");
  if (!ctx) throw Error("canvas unavailable");
  ctx.imageSmoothingQuality = "high";
  return ctx;
}
export async function loadPicture(url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const target = new URL(url, location.origin);
  if (target.origin !== location.origin || !["https:", "http:"].includes(target.protocol))
    throw Error("invalid picture");
  const img = new Image();
  const clear = () => img.removeAttribute("src");
  signal.addEventListener("abort", clear, { once: true });
  try {
    img.src = target.href;
    await img.decode();
    signal.throwIfAborted();
    if (!img.naturalWidth || !img.naturalHeight) throw Error("unavailable picture");
    return img;
  } finally {
    signal.removeEventListener("abort", clear);
  }
}
/** A full-size painting takes about 33 MB once decoded. A bitmap can be released right after it is
 * drawn; an image element stays in the browser's cache, and nine of them are too much for a phone. */
async function loadPainting(url: string, signal: AbortSignal) {
  const target = new URL(url, location.origin);
  if (target.origin !== location.origin) throw Error("invalid picture");
  const res = await fetch(target, { signal });
  if (!res.ok) throw Error("unavailable picture");
  const bitmap = await createImageBitmap(await res.blob());
  if (signal.aborted) bitmap.close();
  signal.throwIfAborted();
  return bitmap;
}
/** Paper needs the full-size painting; the screen games keep the light copy. */
export async function composePicture(b: Picture, width: number, signal: AbortSignal, paper = false) {
  const w = Math.min(width, b.width),
    h = Math.round((w * b.height) / b.width);
  const ctx = canvas(w, h),
    base = paper && b.print ? await loadPainting(b.print, signal) : await loadPicture(b.base, signal);
  const [baseWidth, baseHeight] =
    "naturalWidth" in base ? [base.naturalWidth, base.naturalHeight] : [base.width, base.height];
  if (Math.abs((baseWidth * b.height) / b.width - baseHeight) > 1) throw Error("version mismatch");
  ctx.drawImage(base, 0, 0, w, h);
  if ("close" in base) base.close();
  for (const behind of [true, false]) {
    for (const s of pictureLayers(b, behind)) {
      const r = s.rect;
      const image = await loadPicture(s.url, signal);
      if (s.clip) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(s.clip.x * w, s.clip.y * h, s.clip.w * w, s.clip.h * h);
        ctx.clip();
      }
      ctx.drawImage(image, r.x * w, r.y * h, r.w * w, r.h * h);
      if (s.clip) ctx.restore();
    }
    if (behind && b.front) ctx.drawImage(await loadPicture(b.front, signal), 0, 0, w, h);
  }
  return ctx.canvas;
}
export function square(source: HTMLCanvasElement, a: ArtRect, side: number) {
  const ctx = canvas(side, side);
  ctx.drawImage(
    source,
    a.x * source.width,
    a.y * source.height,
    a.w * source.width,
    a.h * source.height,
    0,
    0,
    side,
    side,
  );
  return ctx.canvas;
}
export async function makeCards(items: MemoryItem[], signal: AbortSignal) {
  const faces = new Map<string, CardFace>();
  for (const board of new Set(items.map((m) => m.board))) {
    const art = await composePicture(board, 2400, signal);
    for (const m of items.filter((v) => v.board === board)) {
      const tile = square(art, frame(board, m.spot, 1.8, 1), 480);
      faces.set(m.id, {
        id: m.id,
        label: board.title + " " + (board.spots.indexOf(m.spot) + 1),
        url: tile.toDataURL("image/jpeg", 0.91),
      });
      tile.width = 0;
    }
    art.width = 0;
  }
  return items.map((m) => faces.get(m.id)!);
}

/**
 * paint-width/v1: how many hides ONE world may paint at the same time.
 *
 * The width is pinned per game when its draft is created and never inferred
 * later: an existing or in-flight game has no pin and keeps width 1. The pin is
 * a ceiling, not a promise. Every slice shares a fixed number of provider slots
 * fairly between the worlds that are currently generating, and a world that
 * just met provider overload paints one hide at a time until a clean slice.
 */
export const PAINT_WIDTH_VERSION = "paint-width/v1" as const;
/** The only widths a draft can be pinned to. */
export const PAINT_WIDTHS = [1, 3] as const;
export type PaintWidth = (typeof PAINT_WIDTHS)[number];
/** Paint slots shared by all generating worlds (the QA worker already runs at most three worlds). */
export const PAINT_SLOTS = 3;
export const MAX_PAINT_WIDTH = 3;
/** Three enrolled worlds can each use their full pinned width. Legacy worlds retain their original pool. */
export const PLAYER_ART_PAINT_SLOTS = 3 * MAX_PAINT_WIDTH;

export function paintWidthReceipt(gameId: string, width: PaintWidth) {
  return { version: PAINT_WIDTH_VERSION, gameId, width };
}

/**
 * Fair share of the shared slots. `worlds` is in priority order (oldest waiting
 * first). Every world paints at least one hide, as it always could; the slots
 * left over go round-robin to worlds still below their own pinned width.
 * One world takes all three; two take 2+1; three or more take one each.
 */
export function fairPaintShares(worlds: readonly { readonly id: string; readonly cap: number }[], slots = PAINT_SLOTS): Map<string, number> {
  if (!Number.isSafeInteger(slots) || slots < 1) throw Error("PAINT_WIDTH: slots must be a positive integer");
  const ids = new Set<string>();
  for (const world of worlds) {
    if (!world.id || ids.has(world.id) || !Number.isSafeInteger(world.cap) || world.cap < 1) throw Error("PAINT_WIDTH: invalid competing world");
    ids.add(world.id);
  }
  const shares = new Map(worlds.map(world => [world.id, 1]));
  let left = slots - worlds.length;
  while (left > 0) {
    let gave = false;
    for (const world of worlds) {
      if (left <= 0) break;
      const share = shares.get(world.id)!;
      if (share >= world.cap) continue;
      shares.set(world.id, share + 1); left--; gave = true;
    }
    if (!gave) break;
  }
  return shares;
}

/** A provider refusal for load (rate limit or capacity), never quota, credentials or a content refusal. */
export function providerOverloaded(text: string | null | undefined): boolean {
  if (!text) return false;
  if (/insufficient_quota|invalid_api_key|content_policy|moderation_blocked/i.test(text)) return false;
  return /\b(429|503)\b|rate[ _-]?limit|too many requests|server_is_overloaded|engine_overloaded|overloaded/i.test(text);
}

/** Written as the job's lastError when a wide slice yields on overload; read back by the next slice. */
export const PAINT_OVERLOAD_MARKER = "local-patch:provider-overload/v1";
export const PAINT_OVERLOAD_MAX_BACKOFF_MS = 300_000;
export function paintOverloadNote(streak: number, detail: string) {
  if (!Number.isSafeInteger(streak) || streak < 1) throw Error("PAINT_WIDTH: overload streak must be positive");
  return `${PAINT_OVERLOAD_MARKER} n=${streak}: ${detail}`.slice(0, 500);
}
/** How many consecutive slices ended on overload, from the previous slice's note; 0 for anything else. */
export function paintOverloadStreak(lastError: string | null | undefined): number {
  const match = lastError?.startsWith(PAINT_OVERLOAD_MARKER) ? /^\S+ n=(\d{1,3}):/.exec(lastError) : null;
  const streak = match ? Number(match[1]) : 0;
  return Number.isSafeInteger(streak) && streak > 0 ? streak : 0;
}
/** Exponential, capped: 30 s, 60 s, 120 s, 240 s, then 300 s. Never a park. */
export function paintOverloadBackoffMs(streak: number): number {
  if (!Number.isSafeInteger(streak) || streak < 1) throw Error("PAINT_WIDTH: overload streak must be positive");
  return Math.min(PAINT_OVERLOAD_MAX_BACKOFF_MS, 30_000 * 2 ** Math.min(10, streak - 1));
}

/** The width this slice may use: its fair share, narrowed to one after overload (a single probe). */
export function slicePaintWidth(share: number, overloadStreak: number): number {
  if (!Number.isSafeInteger(share) || share < 1) throw Error("PAINT_WIDTH: share must be positive");
  return overloadStreak > 0 ? 1 : share;
}

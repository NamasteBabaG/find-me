// A paint attempt owns its geometry and review. A send ticket owns exactly
// one reservation. Only a proven non-send may advance the latter.
export function paintSendNumber(base: string, key: unknown): number | null {
  if (key === base) return 1;
  if (typeof key !== "string" || !key.startsWith(base + ":send:")) return null;
  const suffix = key.slice(base.length + 6), n = Number(suffix);
  return Number.isSafeInteger(n) && n >= 2 && String(n) === suffix ? n : null;
}

export function paintSendKey(base: string, n: number) {
  if (!Number.isSafeInteger(n) || n < 1) throw Error("Invalid parallel send number");
  return n === 1 ? base : base + ":send:" + n;
}

/** Review and repairs must address the paid reply, never a cancelled predecessor. */
export function paidPaintKey(base: string, receipt: Record<string, unknown>) {
  const paint = receipt.parallelPaint as { requestKey?: unknown; hideId?: unknown; attempt?: unknown } | undefined;
  if (!paint) return base;
  if (!paintSendNumber(base, paint.requestKey) || !base.startsWith(paint.hideId + ":")
    || !base.endsWith(":render:" + paint.attempt)) throw Error("Parallel receipt differs from the requested paint");
  return paint.requestKey as string;
}

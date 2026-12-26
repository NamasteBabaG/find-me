import type { PatchRectangle } from "./local-patch-return-region";

/** Keep the legacy 192 px window for v12 primaries and every spare that
 * already fits. Only a selected spare may need the extra head margin that
 * prevented a review from being built. Never extend past the source. */
export function sourceNeighborReviewContext(crop: PatchRectangle, source: { width: number; height: number },
  heads: readonly PatchRectangle[], sceneVersion: number, reviewContext?: "fit-source-heads/v1", selectedSpare = false): PatchRectangle {
  const padding = sceneVersion === 13 || reviewContext === "fit-source-heads/v1" || (sceneVersion === 12 && selectedSpare)
    ? Math.max(192, ...heads.flatMap(head => [
    crop.left - head.left, crop.top - head.top,
    head.left + head.width - crop.left - crop.width, head.top + head.height - crop.top - crop.height,
  ])) : 192;
  const left = Math.max(0, crop.left - padding), top = Math.max(0, crop.top - padding);
  return { left, top, width: Math.min(source.width, crop.left + crop.width + padding) - left,
    height: Math.min(source.height, crop.top + crop.height + padding) - top };
}

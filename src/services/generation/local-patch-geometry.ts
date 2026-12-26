import {
  LOCAL_PATCH_BOARD, cropOf, maskForHide,
  type LocalPatchHide,
} from "../../domain/scene/local-patch-hides";
import { hitBoxFromAlpha, type PatchGeometry } from "./patch";
import { changedWithin, LOCAL_PATCH_RETURN_GUARD, SEAM_LIMITS } from "./local-patch-seam";
import { isLocalPatchStrictVersion } from "../../domain/scene/local-patch-catalog";
import { assertSourceFigureAuthority, type SourceFigureAuthority } from "../../domain/generation/source-figure-return";
import { sha256Bytes } from "./fixed-sprite";
import { retainedWindowMeasurementBounds, retainedWindowCanonicalHash, type RetainedWindowAuthority } from '../../domain/generation/retained-window';
import { RETAINED_WINDOW_AUTHORITIES, assertRetainedWindowManifest, RETAINED_KINGDOM_TAIL_WINDOWS,
  assertRetainedKingdomTailManifest, kingdomGenerationWindows, KINGDOM_GENERATION_WINDOWS_SHA256,
  KINGDOM_GENERATION_WINDOWS_V2_SHA256 } from '../../../content/detectives/retained-window-v1';
import { JOURNEY_SOURCE_HEAD_AUTHORITIES } from '../../../content/detectives/journey-source-head-v2';
import { JOURNEY_SUNBURST_TAIL_AUTHORITIES } from '../../../content/detectives/journey-sunburst-tail-v1';
import { assertJourneySunburstTailManifest } from '../../domain/generation/journey-sunburst-tail';
import { assertJourneyHeadManifest, journeyHeadHash, type JourneyHeadAuthority } from '../../domain/generation/journey-source-head';
import { GIZA_FOOTWEAR_AUTHORING } from "../../../content/detectives/giza-footwear-return-v1";

/**
 * Where a finished hide is drawn, where the child in it can be tapped, and where
 * her head is.
 *
 * The same three numbers the slot-patch engine records, arrived at differently.
 * There, the child is a cut-out and her own alpha says where she is. Here she is
 * painted INTO a rectangle of the world, and the rectangle comes back opaque -
 * so the footprint has to be measured from what changed.
 *
 * Two rules keep that honest:
 *
 *  - Only inside the pose's mask box, the one part the painter was allowed to
 *    fill. Across the whole crop the difference measures re-encoding and
 *    repainted scenery too, and a tap contract drawn around those would make a
 *    repainted sky tappable.
 *  - The box is the FLOOR, never the ceiling. A measurement can tighten the tap
 *    area onto the child; when it finds nothing coherent the declared box stands,
 *    because a hide the player cannot tap is worse than one whose tap area is a
 *    little generous - and on a children's game generous is the right direction.
 *
 * `hitBoxFromAlpha` does the measuring, the same function and the same head rule
 * the slot-patch engine uses. One definition of "where can this be tapped",
 * two ways of producing the mask it reads.
 */

/** Below this share of the mask box, the difference found nothing to trust. */
export const LOCAL_PATCH_MIN_MEASURED_FRACTION = 0.1;
/** A measured box thinner than this share of the mask box is a sliver, not a child. */
export const LOCAL_PATCH_MIN_MEASURED_SIDE = 0.25;

export type LocalPatchGeometry = {
  readonly geometry: PatchGeometry;
  /** How much of the mask box the render actually changed, 0..1. */
  readonly measuredFraction: number;
  /**
   * `measured` - the tap area is the painted child's own bounding box.
   * `declared` - the difference was too little or too thin to trust, so the tap
   * area is the box the painter was given. Recorded because "we measured her"
   * and "we fell back to the rectangle we asked for" are different facts, and a
   * board full of the second is a board where the painter is not filling its
   * masks.
   */
  readonly basis: "measured" | "declared";
};

/**
 * @param boardPng the board as it stood BEFORE this hide was painted
 * @param patchPng the rendered crop, at the crop's own size
 */
export async function localPatchGeometry(input: {
  readonly contentVersion?: number;
  readonly hide: LocalPatchHide;
  readonly boardPng: Buffer;
  readonly patchPng: Buffer;
  readonly board?: { readonly width: number; readonly height: number };
  /** Closed public permission; historical geometry remains byte-identical. */
  readonly sourceFigure?: SourceFigureAuthority;
  readonly retainedWindow?: RetainedWindowAuthority;
  /** The unchanged SOURCE body remains tappable, not just its newly drawn face. */
  readonly journeyHead?: JourneyHeadAuthority;
  readonly gizaFootwear?: true;
}): Promise<LocalPatchGeometry> {
  const { hide } = input;
  const art = input.board ?? LOCAL_PATCH_BOARD;
  const crop = cropOf(hide);
  const requested = maskForHide(hide);
  // v8's preserved head can be above the hinted mask. Measuring only that
  // mask made the repaired face visible but untappable. Search a bounded
  // vertical head allowance, not the entire repainted context. This remains
  // a difference-based, deliberately generous tap region, not face detection.
  const left = Math.max(SEAM_LIMITS.bandPx, requested.left - 24);
  const top = Math.max(SEAM_LIMITS.bandPx, requested.top - LOCAL_PATCH_RETURN_GUARD + SEAM_LIMITS.bandPx);
  const right = Math.min(crop.width - SEAM_LIMITS.bandPx, requested.left + requested.width + 24);
  const bottom = Math.min(crop.height - SEAM_LIMITS.bandPx, requested.top + requested.height + 24);
  let box = isLocalPatchStrictVersion(input.contentVersion)
    ? { left, top, width: right - left, height: bottom - top } : requested;
  if (input.gizaFootwear) {
    const { hideId, sceneVersion, returned } = GIZA_FOOTWEAR_AUTHORING;
    if (hide.id !== hideId || input.contentVersion !== sceneVersion || input.sourceFigure || input.retainedWindow || input.journeyHead)
      throw Error("Giza footwear geometry requires its authored primary hide");
    box = { ...box, height: returned.top + returned.height - box.top };
  }
  if (input.sourceFigure) {
    const a = input.sourceFigure; assertSourceFigureAuthority(a);
    if (hide.id !== a.hideId || input.contentVersion !== a.sceneVersion || hide.pose !== a.pose
      || JSON.stringify(crop) !== JSON.stringify(a.crop) || JSON.stringify(requested) !== JSON.stringify(a.child)
      || art.width !== a.source.width || art.height !== a.source.height || sha256Bytes(input.boardPng) !== a.sourcePngSha256)
      throw Error("SOURCE_FIGURE: geometry source differs from the closed permission");
    box = a.measurementBounds;
  }
  if (input.retainedWindow) {
    const a = input.retainedWindow, same = (x: unknown, y: unknown) => retainedWindowCanonicalHash(x) === retainedWindowCanonicalHash(y);
    assertRetainedWindowManifest();
    const originalPermission=RETAINED_WINDOW_AUTHORITIES.some(known=>same(known,a));
    if (!originalPermission) assertRetainedKingdomTailManifest();
    const tailPermission = !originalPermission && RETAINED_KINGDOM_TAIL_WINDOWS.some(w => same(w.authority,a));
    const planned = !originalPermission && !tailPermission && kingdomGenerationWindows(a.sourceErase
      ? KINGDOM_GENERATION_WINDOWS_V2_SHA256 : KINGDOM_GENERATION_WINDOWS_SHA256).some(w => same(w.authority,a));
    if (input.sourceFigure || input.contentVersion !== 13 || hide.id !== a.hideId || !same(crop, a.crop) || !same(requested, a.parentChild)
      || art.width !== a.source.width || art.height !== a.source.height
      || !(originalPermission || tailPermission || planned))
      throw Error('RETAINED_WINDOW: target geometry differs from the public permission');
    // The service verifies encoded public SOURCE and independently reproduces
    // these pixels/geometry on publication. Do not measure the entire crop.
    box = retainedWindowMeasurementBounds(a);
  }
  if (input.journeyHead) {
    const a = input.journeyHead, same = (x: unknown, y: unknown) => journeyHeadHash(x) === journeyHeadHash(y);
    assertJourneyHeadManifest();
    const legacyPermission = JOURNEY_SOURCE_HEAD_AUTHORITIES.some(known => same(known, a));
    if (!legacyPermission) assertJourneySunburstTailManifest();
    if (input.sourceFigure || input.retainedWindow || input.contentVersion !== 13 || hide.id !== a.hideId || hide.pose !== a.pose
      || !same(crop, a.crop) || !same(requested, a.child) || art.width !== a.source.width || art.height !== a.source.height
      || sha256Bytes(input.boardPng) !== a.sourcePngSha256
      || !legacyPermission && !JOURNEY_SUNBURST_TAIL_AUTHORITIES.some(known => same(known, a)))
      throw Error('JOURNEY_HEAD: full SOURCE-body geometry differs from public permission');
  }

  const rect = { x: crop.left / art.width, y: crop.top / art.height, w: crop.width / art.width, h: crop.height / art.height };
  const declared = {
    hitRect: { x: (crop.left + box.left) / art.width, y: (crop.top + box.top) / art.height, w: box.width / art.width, h: box.height / art.height },
    anchor: { x: (crop.left + box.left + box.width / 2) / art.width, y: (crop.top + box.top) / art.height },
  };

  const change = await changedWithin(input.boardPng, crop, input.patchPng, box);
  const measuredFraction = change.changed / (box.width * box.height);
  if (input.journeyHead || measuredFraction < LOCAL_PATCH_MIN_MEASURED_FRACTION) {
    return { geometry: { rect, ...declared }, measuredFraction, basis: "declared" };
  }

  const measured = hitBoxFromAlpha(change.alpha, change.width, change.height);
  if (measured.hitRect.w < box.width * LOCAL_PATCH_MIN_MEASURED_SIDE || measured.hitRect.h < box.height * LOCAL_PATCH_MIN_MEASURED_SIDE) {
    return { geometry: { rect, ...declared }, measuredFraction, basis: "declared" };
  }

  // Mask-box pixels to board pixels to art fractions, in that order. The box
  // already sits inside the crop, so nothing here can leave the board.
  const originX = crop.left + box.left, originY = crop.top + box.top;
  return {
    geometry: {
      rect,
      hitRect: {
        x: (originX + measured.hitRect.x) / art.width, y: (originY + measured.hitRect.y) / art.height,
        w: measured.hitRect.w / art.width, h: measured.hitRect.h / art.height,
      },
      anchor: { x: (originX + measured.anchor.x) / art.width, y: (originY + measured.anchor.y) / art.height },
    },
    measuredFraction,
    basis: "measured",
  };
}

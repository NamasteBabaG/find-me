import { localPatchFixedScenerySha256, type LocalPatchFixedScenery } from "../../src/domain/scene/local-patch-foreground";
import { cropOf, maskForHide, type LocalPatchHide } from "../../src/domain/scene/local-patch-hides";
import { sourcePlacementSha256 as hash } from "../../src/domain/scene/source-placement-release";
import { spareProfileSchema, type SpareRelease } from "../../src/domain/scene/spare-placement";

export const TOKYO_SPARE_WINDOW = "tokyo-spare-window/v1";
export const TOKYO_SPARE_HIDE = "tokyo-detectives-hide-3";
export const TOKYO_SPARE_PARENT_SHA256 = "db9e05950e6425ed9838fca76de5725c74975a79ec59e3d81e2343dd2ded4da6";
export const TOKYO_SPARE_WINDOW_SHA256 = "dd1f1102c8cea767cc7fe291d16801323841523c9db6846c4d880570337ad68a";

const crop = { left: 1340, top: 1392, width: 512, height: 768 };
const child = { left: 289, top: 356, width: 186, height: 372 };
export const TOKYO_SPARE_WINDOW_RETURN = Object.freeze({ left: 253, top: 320, width: 258, height: 444 });

export function correctedTokyoSpare(parent: SpareRelease): SpareRelease | null {
  const original = parent.profile;
  if (parent.sha256 !== TOKYO_SPARE_PARENT_SHA256 || hash(original) !== parent.sha256 ||
      original.version !== "spare-placement/v2" || original.sceneVersion !== 13 ||
      original.hideId !== TOKYO_SPARE_HIDE || original.boardId !== "tokyo" ||
      original.replacement.pose !== "crouching" || original.replacement.left !== crop.left ||
      original.replacement.top !== crop.top) return null;
  const profile = spareProfileSchema.parse({
    ...original,
    replacement: {
      ...original.replacement,
      mask: child,
      returnRect: TOKYO_SPARE_WINDOW_RETURN,
      placement: {
        ...original.replacement.placement,
        occlusion: original.replacement.placement.occlusion + " The crouching child is in front of the toy-car table. Keep the board's left table leg, tabletop edge, track, cars, and floor tiles and their patterns continuous everywhere visible around the child. Keep the existing blue-shirt boy's knee and the original hands exactly where they are. Keep the complete shoes, their contact shadow, and both arms inside the opaque window.",
      },
    },
    supportPoint: { x: 1722 / 3840, y: 2120 / 2160 },
  });
  if (hash(profile) !== TOKYO_SPARE_WINDOW_SHA256) throw Error("TOKYO_SPARE_WINDOW: authored projection changed");
  return { profile, sha256: TOKYO_SPARE_WINDOW_SHA256 };
}

// The upper-left neighbor contour enters from the crop edge and clears the
// child and its 20 px extension. The table leg sits behind the child, outside
// the opaque return; the original right hand is entirely outside the return.
const protectedScenery: LocalPatchFixedScenery = {
  hideId: TOKYO_SPARE_HIDE,
  regions: [
    {
      what: "The navy-shirt boy's original arm and trouser knee along the left edge of the toy-car table",
      role: "fixed",
      polygons: [[[0, 232], [398, 232], [398, 324], [289, 324], [264, 332],
        [262, 350], [257, 376], [240, 414], [0, 444]]],
    },
  ],
};
export const TOKYO_SPARE_PROTECTED_SHA256 = localPatchFixedScenerySha256(protectedScenery);

export function tokyoSpareFixedScenery(hide: LocalPatchHide): LocalPatchFixedScenery | null {
  if (!/^tokyo-detectives-hide-[123]$/.test(hide.id) || hide.pose !== "crouching" || hide.left !== crop.left || hide.top !== crop.top ||
      hash(cropOf(hide)) !== hash(crop) || hash(maskForHide(hide)) !== hash(child) ||
      !hide.returnRect || hash(hide.returnRect) !== hash(TOKYO_SPARE_WINDOW_RETURN)) return null;
  return hide.id === TOKYO_SPARE_HIDE ? protectedScenery : { ...protectedScenery, hideId: hide.id };
}

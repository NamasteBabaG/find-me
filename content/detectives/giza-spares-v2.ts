import giza from "../spares/journey-v13/giza.json";
import type { LocalPatchFixedScenery } from "../../src/domain/scene/local-patch-foreground";
import { cropOf, maskForHide, type LocalPatchHide } from "../../src/domain/scene/local-patch-hides";
import { sourcePlacementSha256 as hash } from "../../src/domain/scene/source-placement-release";
import { spareProfileSchema, type SpareRelease } from "../../src/domain/scene/spare-placement";

// All three missions share one physical place. Keep the original mission,
// difficulty, source and replaced crop in each separately signed profile.
const crop = { left: 0, top: 250, width: 512, height: 768 };
const mask = { left: 40, top: 326, width: 106, height: 168 };
const returnRect = { left: 4, top: 290, width: 194, height: 240 };
const neighbors = [
  { sourceId: "green-shirt-traveler", head: { left: 0, top: 433, width: 42, height: 67 } },
  { sourceId: "traveler-behind-camel", head: { left: 52, top: 411, width: 42, height: 52 } },
  { sourceId: "orange-shirt-boy", head: { left: 467, top: 606, width: 70, height: 68 } },
];

const expected = [
  "3752f5d91682fd6cf1e1d548d04fbefd98f56d5ca5874d1e665eeb1d44a55551",
  "44c78724d8deacb9df40846a52eb9b899563cbc0249a969601daa11e0e138316",
  "54604d8a17215ae7fabec762d40ad6403a9487fd0297c5140570f60ef5ca3b3d",
];
function camelPathSpares(): readonly SpareRelease[] {
  if (giza.records.length !== expected.length) throw Error("GIZA_SPARES: missing mission");
  return giza.records.map((record, index) => {
    const original = spareProfileSchema.parse(record);
    const profile = spareProfileSchema.parse({
      ...original, placementId: "giza-v13-camel-path-" + original.targetId + "-v2",
      replacement: {
        ...original.replacement, left: crop.left, top: crop.top, pose: "kneeling", mask, returnRect,
        hint: { en: "Look on the sandy path by the camel.", he: "חפשו בשביל החולי ליד הגמל." },
        placement: {
          ...original.replacement.placement, standingHeightPx: 265,
          support: "Kneel on the sand, sitting back on the heels with both shoes tucked in. Hold a small smooth stone close to the chest in both hands. Smile with both eyes visible. Keep hair, elbows, knees, shoes and the short contact shadow well inside the window.",
          occlusion: "Add one child in front of the travelers and just left of the camel's front leg. Keep their existing legs and shoes behind the kneeling child, hidden only where the child's silhouette actually covers them. Keep all visible parts continuous. Leave the camel's leg, its outline and the canopy and finial below untouched.",
          comparators: "Match the depth of the green-shirt traveler. The child would stand about 265 pixels tall at this depth and is kneeling low on the sand.",
        },
      },
      standingHeight: 265 / 2160, visibleFraction: mask.height / 265,
      supportPoint: { x: 93 / 3840, y: 744 / 2160 }, neighbors,
    });
    const sha256 = hash(profile);
    if (sha256 !== expected[index]) throw Error("GIZA_SPARES: revised mission changed");
    return { profile, sha256 };
  });
}
export const GIZA_SPARES_V2 = camelPathSpares();

// Restore the outside strips from the board. The center must stay open for
// natural occlusion of background legs by the child, even at a 20 px overrun.
export function gizaSpareFixedScenery(hide: LocalPatchHide): LocalPatchFixedScenery | null {
  if (!GIZA_SPARES_V2.some(row => row.profile.hideId === hide.id) || hide.pose !== "kneeling" ||
      hash(cropOf(hide)) !== hash(crop) || hash(maskForHide(hide)) !== hash(mask) ||
      !hide.returnRect || hash(hide.returnRect) !== hash(returnRect)) return null;
  return { hideId: hide.id, regions: [
    { what: "The original camel leg along the right side of the path", role: "fixed",
      polygons: [[[183, 260], [512, 260], [512, 540], [167, 540], [167, 448], [183, 418]]] },
    { what: "The travelers behind the child at the left edge and above the hair", role: "fixed",
      polygons: [[[0, 260], [183, 260], [183, 305], [19, 305], [19, 515], [0, 515]]] },
    { what: "The cart canopy and its top finial below the path", role: "fixed",
      polygons: [[[0, 515], [183, 515], [183, 560], [0, 560]]] },
  ] };
}

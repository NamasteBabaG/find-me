import original from "../../spares/kingdom-v13/sweetworkshop.json";
import type { LocalPatchFixedScenery } from "../../../src/domain/scene/local-patch-foreground";
import { assertPlaceable, cropOf, maskForHide, LocalPatchBoardSchema, type LocalPatchBoard, type LocalPatchHide } from "../../../src/domain/scene/local-patch-hides";
import { prepareSourceNeighborContract } from "../../../src/domain/scene/local-patch-source-neighbors";
import { sourcePlacementSha256 as hash, sourcePlacementContractSchema, type SourcePlacementHideContract } from "../../../src/domain/scene/source-placement-release";
import { spareProfileSchema, type SpareRelease } from "../../../src/domain/scene/spare-placement";

const primary = {
  boardId: "sweetworkshop", hideId: "sweetworkshop-detectives-hide-2",
  source: original.records[1]!.sourceSha256,
  crop: { left: 732, top: 1114, width: 512, height: 768 },
  parent: { left: 6, top: 284, width: 482, height: 386 },
  mask: { left: 204, top: 314, width: 199, height: 254 },
  returnRect: { left: 6, top: 280, width: 504, height: 464 },
  support: "Replace the entire baker in the pink headband, including the apron and purple sash down to the front tray. Lean over the cake and reach naturally to its top. Keep both hands whole above the tray.",
};
// All coordinates below are relative to the painted cutout. The center of
// the guide is clear, while the editable source reaches the old apron hem.
const primaryScenery: LocalPatchFixedScenery = { hideId: primary.hideId, regions: [
  { role: "fixed", what: "The neighboring yellow headscarf baker, hands and icing bags",
    polygons: [[[0,0],[184,0],[184,530],[166,554],[149,604],[0,622]]] },
  { role: "fixed", what: "The cake, trays, pastries and doughnuts in front of the child",
    polygons: [[[0,628],[143,607],[159,600],[186,602],[198,624],[210,632],[218,632],[225,628],[233,640],[272,636],
      [392,677],[388,696],[458,697],[488,712],[512,712],[512,768],[0,768]]] },
  { role: "fixed", what: "Brass finial and post at the right",
    polygons: [[[512,529],[468,534],[454,551],[462,588],[472,697],[512,716]]] },
] };
export const SWEET_BAKER = { ...primary, sha256: hash({ primary, primaryScenery }) };

export function sweetBakerPlacement(board: LocalPatchBoard, entry: SourcePlacementHideContract) {
  const old = board.hides.find(h => h.id === primary.hideId);
  if (!old || board.board !== primary.boardId || entry.hideId !== primary.hideId || entry.sceneVersion !== 13 ||
      entry.source.sha256 !== primary.source || !entry.sourceNeighbors || hash(cropOf(old)) !== hash(primary.crop) ||
      hash(old.returnRect) !== hash(primary.parent) || hash(entry.effective.returnRect) !== hash(primary.parent))
    throw Error("SWEET_BAKER: incompatible source");
  const context = { boardId: board.board, hideId: old.id, source: entry.source, crop: primary.crop, returnRect: primary.returnRect };
  const neighbors = prepareSourceNeighborContract({ ...entry.sourceNeighbors.contract, ...context }, context);
  if (!neighbors.ok) throw Error("SWEET_BAKER: neighbor crosses the new window");
  const updated = LocalPatchBoardSchema.parse({ ...board, hides: board.hides.map(h => h !== old ? h :
    { ...h, mask: primary.mask, returnRect: primary.returnRect, placement: { ...h.placement, support: primary.support } }) });
  assertPlaceable(updated, entry.source);
  const contract = sourcePlacementContractSchema.parse({ ...entry,
    effective: { crop: primary.crop, child: primary.mask, returnRect: primary.returnRect },
    sourceNeighbors: { contract: neighbors.contract, contractSha256: neighbors.contractSha256 } });
  return { board: updated, contract };
}

const crop = { left: 2200, top: 560, width: 512, height: 768 };
const mask = { left: 217, top: 436, width: 112, height: 179 };
const returnRect = { left: 185, top: 178, width: 310, height: 473 };
const spareRegions: LocalPatchFixedScenery["regions"] = [
  { role: "fixed", what: "The reaching fingers, hands and flour to the left", polygons: [[[0,0],[196,0],[196,768],[0,768]]] },
  { role: "fixed", what: "The blue cap and the boy on the right", polygons: [[[350,0],[512,0],[512,768],[350,768]]] },
  { role: "fixed", what: "The children behind the ribbons and the brass posts", polygons: [[[0,0],[512,0],[512,415],[0,415]]] },
  { role: "fixed", what: "The spilled flour, rail and brass post below", polygons: [[[0,638],[512,638],[512,768],[0,768]]] },
];
const expected = [
  "de760f06b2edd818c14675cddfe932ef382818a6aed472020bd69043a4c05766",
  "41ef5cca207084837fb141f80be1658d431f0c1b4c824a8498e616becf2b740e",
  "1ef71533771667e808b12a64002f34a4ac260188ed500cf35ba6fdfed962522e",
];
export const SWEET_SPARES_V2: readonly SpareRelease[] = original.records.map((record, index) => {
  const old = spareProfileSchema.parse(record);
  const profile = spareProfileSchema.parse({ ...old, placementId: "sweetworkshop-v13-flour-floor-" + old.targetId + "-v2",
    replacement: { ...old.replacement, left: crop.left, top: crop.top, mask, returnRect, placement: {
      ...old.replacement.placement, standingHeightPx: 346,
      support: "Crouch low on the flour, knees tucked together and hands in the lap. Keep the feet above the front rail. The blue-capped boy's reaching forearm must be fully hidden behind the child or visibly whole and joined. A cut forearm at the right join is a glaring neighborsIntact and pictureWhole failure.",
      occlusion: "Add the child in front of the dough and tipped jar. Only the dough, jar and fingertips touching the dough can be occluded. Preserve the two bakers, their reaching arms and exposed hands, the rail and spilled flour.",
    } }, standingHeight: 346 / 1882, visibleFraction: mask.height / 346,
    supportPoint: { x: 2473 / 3344, y: 1175 / 1882 },
    neighbors: [...old.neighbors, { sourceId: "upper-blue-cap", head: { left: 2568, top: 750, width: 108, height: 116 } }],
  });
  const sha256 = hash(profile);
  if (sha256 !== expected[index]) throw Error("SWEET_SPARES: revised mission changed");
  return { profile, sha256 };
});

export function sweetFixedScenery(hide: LocalPatchHide): LocalPatchFixedScenery | null {
  if (!hide.returnRect || !hide.id.startsWith("sweetworkshop-detectives-")) return null;
  const exact = (p: Pick<typeof primary, "mask" | "crop" | "returnRect">) =>
    hash(cropOf(hide)) === hash(p.crop) && hash(maskForHide(hide)) === hash(p.mask) && hash(hide.returnRect) === hash(p.returnRect);
  if (hide.id === primary.hideId && exact(primary)) return primaryScenery;
  return exact({ crop, mask, returnRect }) && SWEET_SPARES_V2.some(x => x.profile.hideId === hide.id)
    ? { hideId: hide.id, regions: spareRegions } : null;
}

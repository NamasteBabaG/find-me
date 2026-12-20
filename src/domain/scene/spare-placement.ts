import { z } from "zod";
import { PlacementContractSchema, SlotSchema } from "./schema";
import { AdventureCatalogSchema, contains, overlaps, type AdventureCatalog } from "../adventure/content";
import { assertPlaceable, cropOf, LocalPatchBoardSchema, LocalPatchHideSchema, maskForHide, type LocalPatchBoard } from "./local-patch-hides";
import { localPatchReturnRegion, rectanglesIntersect } from "./local-patch-return-region";
import { prepareSourceNeighborContract, SOURCE_NEIGHBOR_CONTRACT_VERSION, sourceNeighborContractSchema } from "./local-patch-source-neighbors";
import { detectiveSourcePlacementHideContractSchema, sourcePlacementSha256 as hash, type SourcePlacementHideContract } from "./source-placement-release";

export const spareProfileSchema = z.object({
  version: z.literal("spare-placement/v1"), placementId: z.string().regex(/^[a-z0-9-]+$/),
  boardId: z.string(), hideId: z.string(), targetId: z.enum(["hide-1","hide-3"]), difficulty: z.enum(["easy","hard"]),
  sourceSha256: z.string().regex(/^[0-9a-f]{64}$/), originalCrop: sourceNeighborContractSchema.shape.crop,
  replacement: LocalPatchHideSchema.omit({id:true,targetId:true}).required(),
  ...PlacementContractSchema.omit({comparators:true}).shape, hintRadius: SlotSchema.shape.hintZone.shape.r,
  occlusionMode: z.literal("open"), neighbors: sourceNeighborContractSchema.shape.neighbors,
}).strict().refine(p => p.targetId === "hide-1" ? p.difficulty === "easy" : p.difficulty === "hard",
  "A replacement retains the difficulty of its original mission");
export type SpareProfile = z.infer<typeof spareProfileSchema>;
export type SpareRelease = { profile: SpareProfile; sha256: string };

// Only slot metadata. The sprite's measured geometry and targetGeometry
// remain authoritative for actual taps, hint centres, head and zoom.
export function spareSlot(p: SpareProfile) {
  const { standingHeight, visibleFraction, supportPoint, replacement } = p;
  const { support, occlusion, lighting, comparators } = replacement.placement;
  const x = supportPoint.x, y = supportPoint.y - standingHeight * visibleFraction / 2;
  return SlotSchema.parse({ id:p.placementId, x, y, scale:standingHeight, hintText:replacement.hint,
    hintZone:{ x,y,r:p.hintRadius }, placement:{ pose:replacement.pose, support, occlusion, instructions:lighting,
      contract:{ standingHeight, visibleFraction, supportPoint, comparators } } });
}

export function sparePlacement(parent: LocalPatchBoard, original: SourcePlacementHideContract, release: SpareRelease) {
  const p = spareProfileSchema.parse(release.profile), source = original.source;
  const primary = parent.hides.find(h => h.id === p.hideId);
  if (hash(p) !== release.sha256 || parent.board !== p.boardId || !primary || primary.targetId !== p.targetId
    || original.sceneVersion !== 13 || original.hideId !== p.hideId || original.boardId !== p.boardId
    || source.sha256 !== p.sourceSha256 || source.art !== parent.art || hash(cropOf(primary)) !== hash(p.originalCrop)
    || hash(original.effective.crop) !== hash(p.originalCrop)) throw Error("SPARE: parent placement differs");
  const hide = LocalPatchHideSchema.parse({ id: primary.id, targetId: primary.targetId, ...p.replacement });
  spareSlot(p);
  const crop = cropOf(hide), child = maskForHide(hide), returnRect = hide.returnRect!;
  const returned = localPatchReturnRegion(crop, child, returnRect).region;
  if (parent.hides.some(h => rectanglesIntersect(returned,
    localPatchReturnRegion(cropOf(h), maskForHide(h), h.returnRect).region))) throw Error("SPARE: overlapping return");
  if (Math.abs(p.standingHeight * source.height - hide.placement!.standingHeightPx) > 1
    || Math.abs(p.supportPoint.y * source.height - (crop.top + child.top + child.height)) > 1
    || Math.abs(p.supportPoint.x * source.width - (crop.left + child.left + child.width / 2)) > 1
    || p.visibleFraction < 0.85 || hide.placement!.standingHeightPx < 0.9 * primary.placement!.standingHeightPx
    || p.difficulty === "hard" && hide.placement!.standingHeightPx > primary.placement!.standingHeightPx)
    throw Error("SPARE: invalid support, visibility or size for the mission");
  const board = LocalPatchBoardSchema.parse({ ...parent, hides: parent.hides.map(h => h === primary ? hide : h) });
  assertPlaceable(board, source);
  const context = { boardId: p.boardId, hideId: p.hideId, source, crop, returnRect };
  const check = prepareSourceNeighborContract({ ...context, version: SOURCE_NEIGHBOR_CONTRACT_VERSION, neighbors: p.neighbors }, context);
  if (!check.ok) throw Error("SPARE: invalid source neighbors " + JSON.stringify(check));
  const contract = detectiveSourcePlacementHideContractSchema.parse({ ...original, effective: {crop, child, returnRect},
    sourceNeighbors: { contract: check.contract, contractSha256: check.contractSha256 } });
  return { board, contract, hide };
}

export function spareAdventure(catalog: AdventureCatalog, release: SpareRelease): AdventureCatalog {
  const p = release.profile, parent = catalog.boards.find(b => b.boardSlug === p.boardId);
  if (hash(p) !== release.sha256 || parent?.status !== "ready" || parent.sceneVersion !== 13
    || parent.art.sha256 !== p.sourceSha256)
    throw Error("SPARE: unsupported postcard or source");
  const zone = (crop: typeof p.originalCrop) => ({ x: crop.left / parent.art.width, y: crop.top / parent.art.height,
    w: crop.width / parent.art.width, h: crop.height / parent.art.height });
  const before = hash(zone(p.originalCrop));
  const after = zone({ ...p.originalCrop, left:p.replacement.left, top:p.replacement.top });
  // Sydney's third mission is also the postcard. Every possible shipping hit
  // must remain inside that exact postcard, with no change of target or crop.
  const cutsPostcard = parent.postcard.targetId === p.targetId
    ? !contains(parent.postcard.crop, after)
    : overlaps(after,parent.postcard.crop);
  if (cutsPostcard || parent.discoveries.some(d=>overlaps(after,d.hitRect)))
    throw Error("SPARE: replacement overlaps a postcard or discovery");
  if (parent.personalZones.filter(z => hash(z) === before).length !== 1) throw Error("SPARE: missing original personal zone");
  return AdventureCatalogSchema.parse({ ...catalog, boards: catalog.boards.map(b => b !== parent ? b : { ...parent,
    personalZones: parent.personalZones.map(z => hash(z) === before ? after : z) }) });
}

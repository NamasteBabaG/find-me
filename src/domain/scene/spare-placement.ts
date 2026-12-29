import { z } from "zod";
import listenerTall from "../../../content/time-travel/listener-tall-spares.json";
import tallTimeTravel from "../../../content/time-travel/v1/tall-spares.json";
import { PlacementContractSchema, SlotSchema } from "./schema";
import { AdventureCatalogSchema, contains, overlaps, type AdventureCatalog } from "../adventure/content";
import { assertPlaceable, cropOf, LocalPatchBoardSchema, LocalPatchHideSchema, LOW_POSES, maskForHide, type LocalPatchBoard } from "./local-patch-hides";
import { localPatchReturnRegion, rectanglesIntersect } from "./local-patch-return-region";
import { prepareSourceNeighborContract, SOURCE_NEIGHBOR_CONTRACT_VERSION, sourceNeighborContractSchema } from "./local-patch-source-neighbors";
import { sourcePlacementContractSchema, sourcePlacementSha256 as hash, type SourcePlacementHideContract } from "./source-placement-release";

const spareFields = {
  placementId: z.string().regex(/^[a-z0-9-]+$/),
  boardId: z.string(), hideId: z.string(),
  sourceSha256: z.string().regex(/^[0-9a-f]{64}$/), originalCrop: sourceNeighborContractSchema.shape.crop,
  replacement: LocalPatchHideSchema.omit({id:true,targetId:true}).required(),
  ...PlacementContractSchema.omit({comparators:true}).shape, hintRadius: SlotSchema.shape.hintZone.shape.r,
  occlusionMode: z.literal("open"), neighbors: sourceNeighborContractSchema.shape.neighbors,
};
const targetDifficulty = { "hide-1": "easy", "hide-2": "medium", "hide-3": "hard" } as const;
export const spareProfileSchema = z.discriminatedUnion("version", [
  z.strictObject({ version: z.literal("spare-placement/v1"), ...spareFields,
    targetId: z.enum(["hide-1", "hide-3"]), difficulty: z.enum(["easy", "hard"]) }),
  z.strictObject({ version: z.literal("spare-placement/v2"), sceneVersion: z.union([z.literal(12), z.literal(13)]), ...spareFields,
    targetId: z.enum(["hide-1", "hide-2", "hide-3"]), difficulty: z.enum(["easy", "medium", "hard"]) }),
]).refine(p => targetDifficulty[p.targetId] === p.difficulty, "A replacement retains the difficulty of its original mission");
export type SpareProfile = z.infer<typeof spareProfileSchema>;
export type SpareRelease = { profile: SpareProfile; sha256: string };
export const spareSceneVersion = (profile: SpareProfile) => profile.version === "spare-placement/v2" ? profile.sceneVersion : 13;

// The base decoder stays at .25. Only the exact reviewed v2 replacements
// in the separate Time Travel catalog may use the larger standing height.
const tallSlot = SlotSchema.extend({ scale: z.number().min(0.015).max(0.33) });
const tallProfiles: Readonly<Record<string, string>> = { ...tallTimeTravel, ...listenerTall };

// Only slot metadata. The sprite's measured geometry and targetGeometry
// remain authoritative for actual taps, hint centres, head and zoom.
export function spareSlot(p: SpareProfile) {
  const { standingHeight, visibleFraction, supportPoint, replacement } = p;
  const { support, occlusion, lighting, comparators } = replacement.placement;
  const x = supportPoint.x, y = supportPoint.y - standingHeight * visibleFraction / 2;
  const pose = p.version === "spare-placement/v1" ? replacement.pose
    : replacement.pose === "walking" ? "standing"
    : replacement.pose === "kneeling" ? "crouching"
    : replacement.pose === "sitting-cross-legged" ? "seated" : replacement.pose;
  const schema = standingHeight > 0.25 && p.version === "spare-placement/v2" &&
    tallProfiles[p.placementId] === hash(p) ? tallSlot : SlotSchema;
  return schema.parse({ id:p.placementId, x, y, scale:standingHeight, hintText:replacement.hint,
    hintZone:{ x,y,r:p.hintRadius }, placement:{ pose, support, occlusion, instructions:lighting,
      contract:{ standingHeight, visibleFraction, supportPoint, comparators } } });
}

export function sparePlacement(parent: LocalPatchBoard, original: SourcePlacementHideContract, release: SpareRelease) {
  const p = spareProfileSchema.parse(release.profile), source = original.source;
  const primary = parent.hides.find(h => h.id === p.hideId);
  if (hash(p) !== release.sha256 || parent.board !== p.boardId || !primary || primary.targetId !== p.targetId
    || original.sceneVersion !== spareSceneVersion(p) || original.hideId !== p.hideId || original.boardId !== p.boardId
    || source.sha256 !== p.sourceSha256 || source.art !== parent.art || hash(cropOf(primary)) !== hash(p.originalCrop)
    || hash(original.effective.crop) !== hash(p.originalCrop)) throw Error("SPARE: parent placement differs");
  const hide = LocalPatchHideSchema.parse({ id: primary.id, targetId: primary.targetId, ...p.replacement });
  spareSlot(p);
  const crop = cropOf(hide), child = maskForHide(hide), returnRect = hide.returnRect!;
  const returned = localPatchReturnRegion(crop, child, returnRect).region;
  if (parent.hides.some(h => rectanglesIntersect(returned,
    localPatchReturnRegion(cropOf(h), maskForHide(h), h.returnRect).region))) throw Error("SPARE: overlapping return");
  const heights = parent.hides.map(item => item.placement?.standingHeightPx).filter((height): height is number => height !== undefined);
  const spareHeight = hide.placement!.standingHeightPx;
  if (p.version === "spare-placement/v2" && (heights.length !== 3 ||
    spareHeight < 0.9 * Math.min(...heights) || spareHeight > 1.1 * Math.max(...heights)))
    throw Error("SPARE: authored replacement size is outside this board's range");
  if (Math.abs(p.standingHeight * source.height - spareHeight) > 1
    || Math.abs(p.supportPoint.y * source.height - (crop.top + child.top + child.height)) > 1
    || Math.abs(p.supportPoint.x * source.width - (crop.left + child.left + child.width / 2)) > 1
    || p.visibleFraction < 0.85 && (p.version === "spare-placement/v1" || !LOW_POSES.includes(hide.pose))
    || p.version === "spare-placement/v1" && (
      hide.placement!.standingHeightPx < 0.9 * primary.placement!.standingHeightPx
      || p.difficulty === "hard" && hide.placement!.standingHeightPx > primary.placement!.standingHeightPx))
    throw Error("SPARE: invalid support, visibility or size for the mission");
  const board = LocalPatchBoardSchema.parse({ ...parent, hides: parent.hides.map(h => h === primary ? hide : h) });
  assertPlaceable(board, source);
  const context = { boardId: p.boardId, hideId: p.hideId, source, crop, returnRect };
  const check = prepareSourceNeighborContract({ ...context, version: SOURCE_NEIGHBOR_CONTRACT_VERSION, neighbors: p.neighbors }, context);
  if (!check.ok) throw Error("SPARE: invalid source neighbors " + JSON.stringify(check));
  const contract = sourcePlacementContractSchema.parse({ ...original, effective: {crop, child, returnRect},
    sourceNeighbors: { contract: check.contract, contractSha256: check.contractSha256 } });
  return { board, contract, hide };
}

export function spareAdventure(catalog: AdventureCatalog, release: SpareRelease): AdventureCatalog {
  const p = release.profile, parent = catalog.boards.find(b => b.boardSlug === p.boardId);
  if (hash(p) !== release.sha256 || parent?.status !== "ready" || parent.sceneVersion !== spareSceneVersion(p)
    || parent.art.sha256 !== p.sourceSha256)
    throw Error("SPARE: unsupported postcard or source");
  const zone = (crop: typeof p.originalCrop) => ({ x: crop.left / parent.art.width, y: crop.top / parent.art.height,
    w: crop.width / parent.art.width, h: crop.height / parent.art.height });
  const before = hash(zone(p.originalCrop));
  const after = zone({ ...p.originalCrop, left:p.replacement.left, top:p.replacement.top });
  // Sydney's third mission is also the postcard. Every possible shipping hit
  // must remain inside that exact postcard, with no change of target or crop.
  const postcard = parent.postcard.crop;
  const wholeBoardPostcard = p.version === "spare-placement/v2" && p.sceneVersion === 12 &&
    postcard.x === 0 && postcard.y === 0 && postcard.w === 1 && postcard.h === 1;
  const followsTarget = p.version === "spare-placement/v2" && parent.postcard.targetId === p.targetId &&
    !wholeBoardPostcard && !contains(postcard, after);
  const moveCrop = (prior: number, span: number, start: number, length: number) =>
    Math.max(0, Math.min(1 - span, Math.min(start, Math.max(prior, start + length - span))));
  const newPostcard = followsTarget ? {
    x: moveCrop(postcard.x, postcard.w, after.x, after.w),
    y: moveCrop(postcard.y, postcard.h, after.y, after.h),
    w: postcard.w, h: postcard.h,
  } : postcard;
  const cutsPostcard = wholeBoardPostcard || parent.postcard.targetId === p.targetId
    ? !contains(newPostcard, after)
    : overlaps(after, postcard);
  if (cutsPostcard || parent.discoveries.some(d=>overlaps(after,d.hitRect)))
    throw Error("SPARE: replacement overlaps a postcard or discovery");
  if (parent.personalZones.filter(z => hash(z) === before).length !== 1) throw Error("SPARE: missing original personal zone");
  return AdventureCatalogSchema.parse({ ...catalog, boards: catalog.boards.map(b => b !== parent ? b : { ...parent,
    postcard: followsTarget ? { ...parent.postcard, crop: newPostcard } : parent.postcard,
    personalZones: parent.personalZones.map(z => hash(z) === before ? after : z) }) });
}

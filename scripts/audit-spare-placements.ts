import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { detectivePlacementFamily } from "../content/detectives/family-releases";
import { detectiveFamilyForBoard } from "../content/detectives/families";
import { spareRelease } from "../content/detectives/spare-release";
import { SOURCE_BODY_REPAIR_MANIFEST } from "../content/detectives/source-body-repair";
import { JOURNEY_WINDOW_BODY_MANIFEST, JOURNEY_WINDOW_MANIFEST } from "../content/detectives/journey-window-release-v1";
import { assertPlaceable, cropOf, LocalPatchBoardSchema, maskForHide } from "../src/domain/scene/local-patch-hides";
import { spareAdventure, sparePlacement, spareSlot } from "../src/domain/scene/spare-placement";
import { contractPx, occlusionMode } from "../src/services/generation/patch";
import { sceneBySlug } from "../src/services/scene-catalog.service";

// Exhaustive for this release: one optional replacement across both supported
// v13 primary-window configurations. Each frame is an independent appearance.
export function spareCombinations(release = spareRelease()) {
  if (!release) throw Error("No registered spare release");
  const p = release.profile, family = detectivePlacementFamily("journey");
  const { board, source } = family.base.find(e => e.board.board === p.boardId)!;
  const entry = family.manifest.inventory.find(e => e.hideId === p.hideId)!;
  const slot = spareSlot(p), scene = sceneBySlug(p.boardId,13);
  const measurements = contractPx(slot,source);
  if (scene.art.sha256 !== source.sha256 || !scene.targets.some(t => t.id === p.targetId && t.difficulty === (p.difficulty === "hard" ? 3 : 1))
    || measurements?.standing !== p.replacement.placement.standingHeightPx || occlusionMode(slot) !== p.occlusionMode)
    throw Error("SPARE: wrong source, difficulty, scale or foreground");
  const catalog = detectiveFamilyForBoard(p.boardId).adventure;
  const alternateCatalog = spareAdventure(catalog,release);
  return [false,true].flatMap(windows => {
    const bodies = windows ? JOURNEY_WINDOW_BODY_MANIFEST : SOURCE_BODY_REPAIR_MANIFEST;
    const primary = LocalPatchBoardSchema.parse({ ...board, hides: board.hides.map(hide => {
      const base = family.manifest.inventory.find(e => e.hideId === hide.id)!.effective;
      const body = bodies.entries.find(b => b.hideId === hide.id);
      const changed = windows ? JOURNEY_WINDOW_MANIFEST.entries.find(w => w.hideId === hide.id) : null;
      return { ...hide, mask:base.child, returnRect:changed?.returned ?? body?.returnRect ?? base.returnRect };
    }) });
    const original = primary.hides.find(h => h.id === p.hideId)!;
    const alternate = sparePlacement(primary,{...entry,effective:{...entry.effective,returnRect:original.returnRect!}},release);
    return [false,true].map(replaced => {
      const layout = replaced ? alternate.board : primary;
      assertPlaceable(layout, source);
      if (layout.hides.length !== 3 || layout.hides.some((h,i) => h.targetId !== primary.hides[i]?.targetId))
        throw Error("SPARE: mission inventory changed");
      return { layout, source, slot, measurements, profile:p, catalog:replaced ? alternateCatalog : catalog,
        replaced, windows, key:[p.boardId,"v13",windows?"windows":"base",replaced?"spare":"primary"].join("-") };
    });
  });
}

export async function auditSparePlacements(out:string, release = spareRelease()) {
  const all = spareCombinations(release);
  mkdirSync(out,{recursive:true});
  const bytes = readFileSync(all[0]!.source.art);
  const metadata = await sharp(bytes).metadata();
  if (createHash("sha256").update(bytes).digest("hex") !== all[0]!.source.sha256
    || metadata.width !== all[0]!.source.width || metadata.height !== all[0]!.source.height)
    throw Error("SPARE: shipped artwork differs");
  for (const {layout,key,replaced,profile,measurements} of all) {
    const tiles = await Promise.all(layout.hides.map(async hide => {
      const crop = cropOf(hide), mask = maskForHide(hide);
      const box = (r:typeof mask,color:string) => '<rect x="'+r.left+'" y="'+r.top+'" width="'+r.width+'" height="'+r.height+'" fill="none" stroke="'+color+'" stroke-width="3"/>';
      const marks = replaced && hide.id === profile.hideId ? profile.neighbors.map(({head}) =>
        box({...head,left:head.left-crop.left,top:head.top-crop.top},"#f64bbc")).join("") : "";
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="768">'+box(mask,"#00ffff")+box(hide.returnRect!,"#ffac00")+marks+'</svg>';
      return sharp(bytes).extract(crop).composite([{input:Buffer.from(svg)}]).png().toBuffer();
    }));
    await sharp({create:{width:1536,height:768,channels:3,background:"white"}})
      .composite(tiles.map((input,i)=>({input,left:i*512,top:0}))).png().toFile(path.join(out,key+".png"));
    console.log(key, "3 independent appearances", replaced ? { ...measurements, mode:profile.occlusionMode } : "original");
  }
}

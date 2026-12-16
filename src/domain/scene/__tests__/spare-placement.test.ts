import { describe, expect, it } from "vitest";
import { spareCombinations } from "../../../../scripts/audit-spare-placements";
import { spareRelease } from "../../../../content/detectives/spare-release";
import { detectivePlacementFamily } from "../../../../content/detectives/family-releases";
import { sourcePlacementSha256 } from "../source-placement-release";
import { spareAdventure, sparePlacement } from "../spare-placement";
import { cropOf, maskForHide } from "../local-patch-hides";
import { targetGeometry } from "../../../game/engine/target-geometry";
import type { SceneConfig, TargetConfig } from "../../game/config";
import { localPatchGeometry } from "../../../services/generation/local-patch-geometry";
import sharp from "sharp";

describe("Paris spare on immutable Detective v13 art", () => {
  it("exhausts the four legal layouts, retaining both siblings and the original postcard target", () => {
    const all = spareCombinations();
    expect(new Set(all.map(x=>x.key)).size).toBe(4);
    for (const row of all.filter(r=>r.replaced)) {
      const original = all.find(r=>!r.replaced && r.windows===row.windows)!;
      expect(row.layout.hides.slice(1)).toEqual(original.layout.hides.slice(1));
      expect(row.layout.hides[0]!.targetId).toBe("hide-1");
      expect(row.slot.hintText).toEqual(row.profile.replacement.hint);
      const before = original.catalog.boards.find(b=>b.boardSlug==="paris")!;
      const after = row.catalog.boards.find(b=>b.boardSlug==="paris")!;
      if (before.status!=="ready" || after.status!=="ready") throw Error("Missing detective adventure");
      expect(after.postcard).toEqual(before.postcard);
      expect(after.personalZones.slice(1)).toEqual(before.personalZones.slice(1));
      expect(after.personalZones[0]!.x).toBe(row.profile.replacement.left/row.source.width);
      const changed = structuredClone(original.catalog);
      const moved = changed.boards.find(b=>b.boardSlug==="paris")!;
      if (moved.status!=="ready") throw Error("Missing postcard");
      moved.postcard.crop = after.personalZones[0]!;
      expect(()=>spareAdventure(changed,spareRelease()!)).toThrow(/postcard/);
    }
  });
  it("rejects mixed source, missing translations, changed supports, a cut neighbor and sibling collisions", () => {
    const family=detectivePlacementFamily("journey"), release=spareRelease()!;
    const parent=family.base.find(b=>b.board.board==="paris")!.board;
    const entry=family.manifest.inventory.find(e=>e.hideId===release.profile.hideId)!;
    for(const mutate of [
      (p:typeof release.profile)=>{p.sourceSha256="f".repeat(64);},
      (p:typeof release.profile)=>{p.replacement.hint.he="";},
      (p:typeof release.profile)=>{p.supportPoint.y=.1;},
      (p:typeof release.profile)=>{p.neighbors[0]!.head.left=p.replacement.left+p.replacement.returnRect.left-1;},
      (p:typeof release.profile)=>{
        p.replacement.left=parent.hides[1]!.left; p.replacement.top=parent.hides[1]!.top;
      },
    ]){
      const profile=structuredClone(release.profile);mutate(profile);
      expect(()=>sparePlacement(parent,entry,{profile,sha256:sourcePlacementSha256(profile)})).toThrow();
    }
  });
  it("derives both variants' tap, hint and head zoom from the measured replacement, never the old slot", async () => {
    const {source,layout,slot,profile}=spareCombinations().find(x=>x.replaced)!;
    const hide=layout.hides[0]!, mask=maskForHide(hide), crop=cropOf(hide);
    const boardPng=await sharp(source.art).png().toBuffer();
    const png=await sharp({create:{width:mask.width,height:mask.height,channels:3,background:"#345674"}}).png().toBuffer();
    const patchPng=await sharp(boardPng).extract(crop).composite([{input:png,left:mask.left,top:mask.top}]).png().toBuffer();
    const {geometry}=await localPatchGeometry({hide,boardPng,patchPng,board:source,contentVersion:13});
    for(const locale of ["he","en"] as const){
      const placed={...slot,hintText:slot.hintText[locale]};
      const target={id:hide.targetId,slots:[placed,placed],sprite:{kind:"image",url:"/synthetic",width:512,height:768,...geometry}} as unknown as TargetConfig;
      for(const variant of ["A","B"] as const){
        const g=targetGeometry({art:source} as unknown as SceneConfig,target,variant);
        expect(g.isPatch).toBe(true);
        expect(g.head).toEqual(geometry.anchor);
        expect(g.hintZone).toEqual({...g.center,r:profile.hintRadius});
        expect(g.hitRect.x0).toBeGreaterThan((profile.originalCrop.left+profile.originalCrop.width)/source.width);
        expect(g.slot.hintText).toBe(profile.replacement.hint[locale]);
      }
    }
  },30000);
});

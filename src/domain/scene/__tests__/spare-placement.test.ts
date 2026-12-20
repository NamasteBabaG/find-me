import { describe, expect, it } from "vitest";
import { spareCombinations } from "../../../../scripts/audit-spare-placements";
import { QA_SPARES, QA_SPARES_SHA256, registeredSpares, spareRelease } from "../../../../content/detectives/spare-release";
import { detectivePlacementFamily } from "../../../../content/detectives/family-releases";
import { sourcePlacementSha256 } from "../source-placement-release";
import { spareAdventure, sparePlacement } from "../spare-placement";
import { cropOf, maskForHide } from "../local-patch-hides";
import { guidedFrameGeometry } from "../../generation/guided-frame-recovery";
import { placementGuideEditableRect } from "../../generation/placement-guide";
import { contains } from "../../adventure/content";
import { rectanglesIntersect } from "../local-patch-return-region";
import { sceneBySlug } from "../../../services/scene-catalog.service";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { targetGeometry } from "../../../game/engine/target-geometry";
import type { SceneConfig, TargetConfig } from "../../game/config";
import { localPatchGeometry } from "../../../services/generation/local-patch-geometry";
import sharp from "sharp";

it("pins the three QA boards independently of the earlier Paris-only profile", () => {
  expect(registeredSpares(QA_SPARES_SHA256)).toEqual(QA_SPARES);
  expect(QA_SPARES.map(s => s.profile.hideId)).toEqual([
    "paris-detectives-hide-1","sydney-detectives-hide-3","giza-detectives-hide-1",
  ]);
  expect(registeredSpares(spareRelease()!.sha256)).toEqual([spareRelease()]);
  expect(() => registeredSpares("f".repeat(64))).toThrow();
});

describe.each(QA_SPARES)("spare on immutable $profile.boardId Detective v13 art", release => {
  it("exhausts the four legal layouts, retaining both siblings and the original postcard target", () => {
    const all = spareCombinations(release);
    expect(new Set(all.map(x=>x.key)).size).toBe(4);
    for (const row of all.filter(r=>r.replaced)) {
      const original = all.find(r=>!r.replaced && r.windows===row.windows)!;
      const index = original.layout.hides.findIndex(h => h.id === release.profile.hideId);
      expect(row.layout.hides.filter((_, i) => i !== index)).toEqual(original.layout.hides.filter((_, i) => i !== index));
      expect(row.layout.hides[index]!.targetId).toBe(release.profile.targetId);
      expect(row.slot.hintText).toEqual(row.profile.replacement.hint);
      const before = original.catalog.boards.find(b=>b.boardSlug===release.profile.boardId)!;
      const after = row.catalog.boards.find(b=>b.boardSlug===release.profile.boardId)!;
      if (before.status!=="ready" || after.status!=="ready") throw Error("Missing detective adventure");
      expect(after.postcard).toEqual(before.postcard);
      expect(after.discoveries).toEqual(before.discoveries);
      if (release.profile.boardId === "sydney") {
        expect(after.postcard.targetId).toBe(release.profile.targetId);
        expect(contains(after.postcard.crop,after.personalZones[index]!)).toBe(true);
      }
      expect(after.personalZones.filter((_, i) => i !== index)).toEqual(before.personalZones.filter((_, i) => i !== index));
      expect(after.personalZones[index]!.x).toBe(row.profile.replacement.left/row.source.width);
      const changed = structuredClone(original.catalog);
      const moved = changed.boards.find(b=>b.boardSlug===release.profile.boardId)!;
      if (moved.status!=="ready") throw Error("Missing postcard");
      moved.postcard.crop = after.personalZones[release.profile.targetId === "hide-3" ? 0 : index]!;
      expect(()=>spareAdventure(changed,release)).toThrow(/postcard/);
    }
  });
  it("fits the guided target and leaves other registered heads outside the new whole-child frame", () => {
    const p=release.profile, {mask,returnRect,left,top}=p.replacement;
    const actual=sceneBySlug(p.boardId,13).targets.find(t=>t.id===p.targetId)!;
    expect(actual.difficulty).toBe(p.difficulty==="hard"?3:1);
    if(p.difficulty==="hard") expect(p.hintRadius).toBe(actual.slots[0]!.hintZone.r);
    const editable=placementGuideEditableRect(mask,returnRect);
    const target=guidedFrameGeometry(mask,returnRect).target;
    const absolute={...target,left:left+target.left,top:top+target.top};
    const touched=p.neighbors.filter(n=>rectanglesIntersect(n.head,absolute));
    expect(touched).toEqual([p.neighbors[0]]);
    expect(target.height).toBeGreaterThanOrEqual(p.replacement.placement.standingHeightPx*.9);
    expect(editable.width).toBeGreaterThanOrEqual(target.width);
    expect(editable.height).toBeGreaterThanOrEqual(target.height);
  });
  it("rejects mixed source, missing translations, changed supports, a cut neighbor and sibling collisions", () => {
    const family=detectivePlacementFamily("journey");
    const parent=family.base.find(b=>b.board.board===release.profile.boardId)!.board;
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
    const {source,layout,slot,profile}=spareCombinations(release).find(x=>x.replaced)!;
    const hide=layout.hides.find(h => h.id === profile.hideId)!, mask=maskForHide(hide), crop=cropOf(hide);
    expect(createHash("sha256").update(readFileSync(source.art)).digest("hex")).toBe(profile.sourceSha256);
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
        expect(g.center.x).toBeGreaterThan(crop.left/source.width);
        expect(g.center.x).toBeLessThan((crop.left+crop.width)/source.width);
        expect(g.center.y).toBeGreaterThan(crop.top/source.height);
        expect(g.center.y).toBeLessThan((crop.top+crop.height)/source.height);
        const old = profile.originalCrop;
        expect(g.hitRect.x0 > (old.left+old.width)/source.width || g.hitRect.x1 < old.left/source.width ||
          g.hitRect.y0 > (old.top+old.height)/source.height || g.hitRect.y1 < old.top/source.height).toBe(true);
        expect(g.slot.hintText).toBe(profile.replacement.hint[locale]);
      }
    }
  },30000);
});

import { createHash } from "node:crypto";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { chooseSpareRoute, decide, FINISH_INDEPENDENT_WORK } from "@/domain/generation/planner/decide";
import type { VerifiedRest26 } from "@/domain/generation/planner/route-inventory26";
import { spareSlot } from "@/domain/scene/spare-placement";
import { localPatchBoardsForVersion } from "@/domain/scene/local-patch-catalog";
import { SlotSchema } from "@/domain/scene/schema";
import { foregroundRecord, matchesForegroundReceipt, occludeLocalPatch } from "../local-patch-foreground";
import { timeTravelPin, timeTravelPlacements } from "../time-travel-placement";

const verdict = (remaining: VerifiedRest26[]) => decide({ mode:"VERIFIED_WORLD", active:true, now:1,
  completion:FINISH_INDEPENDENT_WORK, remaining, pendingReviews:0,
  ledger:{ pendingRequestKeys:[], held:false, overCapMicroUsd:0, conflictRequestKeys:[], overrunRequestKeys:[] } });
const image = (value: number) => sharp(Buffer.alloc(512*768*3,value),{raw:{width:512,height:768,channels:3}}).png().toBuffer();
const marks = ["hide-1","hide-2","hide-3"] as const;

for (const level of ["explorers","detectives"] as const) describe("isolated placement release / " + level, () => {
  const pin = timeTravelPin(level), family = timeTravelPlacements(pin);
  const primary = family.project([]);
  function choices(target: typeof marks[number]) {
    return family.spares.filter(s => s.profile.targetId === target).map(s=>({hideId:s.profile.hideId,sha256:s.sha256}));
  }
  it("keeps the old catalogs separate and refuses a wrong pin, a stale receipt and a double claim", () => {
    expect(localPatchBoardsForVersion(pin.sceneVersion).some(b=>b.board.startsWith("time-"))).toBe(false);
    const other = timeTravelPin(level === "explorers" ? "detectives" : "explorers");
    expect(()=>timeTravelPlacements({...pin,sha256:other.sha256})).toThrow(/invalid placement pin/);
    expect(()=>family.project([{...choices("hide-1")[0]!,sha256:"0".repeat(64)}])).toThrow(/wrong spare/);
    expect(()=>family.project([choices("hide-1")[0]!,choices("hide-2")[0]!])).toThrow(/duplicate board/);
    expect(()=>family.project([{hideId:"foreign",sha256:"0".repeat(64)}])).toThrow(/unknown spare/);
  });
  it("binds the measured heights to exactly the reviewed profiles and retains the ordinary ceiling", () => {
    const tall = family.spares.filter(r => r.profile.standingHeight > 0.25);
    expect(tall).toHaveLength(level === "explorers" ? 15 : 3);
    for (const {profile} of tall) {
      const slot=spareSlot(profile);
      expect(slot.scale).toBeLessThanOrEqual(0.33);
      expect(Math.round(2160*slot.scale)).toBe(profile.replacement.placement.standingHeightPx);
      expect(SlotSchema.safeParse(slot).success).toBe(false);
      expect(()=>spareSlot({...profile,boardId:"other"})).toThrow();
      expect(()=>spareSlot({...profile,standingHeight:0.331})).toThrow();
    }
  });
  it("replays a clean world and reaches publication without a spare", () => {
    expect(primary.rows).toHaveLength(27);
    const pending = primary.rows.map(r=>({hideId:r.hide.id,rest:null}));
    expect(verdict(pending).runnable).toHaveLength(27);
    for(const r of primary.rows) {
      expect(r.isSpare).toBe(false);
      expect(r.contract.base).toEqual(r.contract.effective);
      expect(r.contract.sourceNeighbors?.contract.hideId).toBe(r.hide.id);
      pending.shift();
      expect(verdict(pending).kind).toBe(pending.length ? "RUN" : "DONE");
    }
  });
  it.each(marks)("replays two refusals then the single spare on each board for %s", target => {
    const chosen=choices(target);
    expect(chosen).toHaveLength(9);
    const result=family.project(chosen);
    expect(result.adventure.boards.filter(b=>b.status==="ready")).toHaveLength(9);
    expect(result.rows.filter(r=>r.isSpare)).toHaveLength(9);
    for(const [i,row] of result.rows.entries()){
      const old=primary.rows[i]!;
      const differentGeometry=JSON.stringify(row.contract.effective)!==JSON.stringify(old.contract.effective);
      const route={enabled:true,authorized:true,differentGeometry,compatible:true,alreadySelected:false,approved:false};
      expect(chooseSpareRoute({...route,refused:1})).toBe(false);
      expect(chooseSpareRoute({...route,refused:2})).toBe(row.hide.targetId===target);
      expect(chooseSpareRoute({...route,refused:2,alreadySelected:true})).toBe(false);
      expect(row.hide.id).toBe(old.hide.id);
      expect(row.placementSha256!==old.placementSha256).toBe(row.isSpare);
      expect(row.contract.sourceNeighbors?.contract.hideId).toBe(row.hide.id);
      if(row.isSpare) expect(row.foreground()?.scenery?.hideId ?? row.hide.id).toBe(row.hide.id);
    }
    expect(family.project([]).rows.map(r=>r.placementSha256)).toEqual(primary.rows.map(r=>r.placementSha256));
  },90000);
  it("never publishes an all-rejected world or strands its independent work",()=>{
    const rows=family.project(choices("hide-1")).rows;
    const rejected:VerifiedRest26[]=rows.map(r=>({hideId:r.hide.id,rest:"spent",routeProof:{
      version:pin.sceneVersion,attempts:r.isSpare?3:2,historical:false,qualityRejected:true,noReviewOwed:true,
      noRepairLeft:true,spare:r.isSpare?"USED":"NOT_GRANTED",twoPaint:true}}));
    expect(verdict([...rejected.slice(0,-1),{hideId:rows.at(-1)!.hide.id,rest:null}]).kind).toBe("RUN");
    const end=verdict(rejected);
    expect(end.kind).toBe("NO_PATH");
    expect(end.alternatives).toHaveLength(27);
  });
  it("restores neighbour pixels at all 36 positions and rejects missing or stale evidence",async()=>{
    const [patch,board]=await Promise.all([image(0),image(255)]);
    let restored=0;
    const positions=[...primary.rows,...family.project(choices("hide-1")).rows.filter(r=>r.isSpare)];
    expect(positions).toHaveLength(36);
    for(const row of positions){
      const applied=row.foreground();
      if(!applied)continue;
      const {png,restoredPixels}=await occludeLocalPatch(patch,board,applied);
      const result=await sharp(png).extractChannel(0).raw().toBuffer();
      expect(result.equals(Buffer.from(applied.alpha))).toBe(true);
      const digest=createHash("sha256").update(png).digest("hex");
      const receipt={foreground:foregroundRecord(applied,restoredPixels,digest)};
      expect(matchesForegroundReceipt(receipt,row.hide,applied,digest)).toBe(true);
      expect(matchesForegroundReceipt({},row.hide,applied,digest)).toBe(false);
      expect(matchesForegroundReceipt(receipt,row.hide,applied,"0".repeat(64))).toBe(false);
      restored++;
    }
    expect(restored).toBe(level==="explorers"?29:33);
  },150000);
});

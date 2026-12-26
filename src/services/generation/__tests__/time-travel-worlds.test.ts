import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { attachAdventureBook } from "@/domain/adventure/compose";
import { contains } from "@/domain/adventure/content";
import { composeGame, composeScene, composeWorld } from "@/domain/game/compose";
import { GameConfigSchema, SpriteRefSchema } from "@/domain/game/config";
import { afterplay, hasOriginalHides } from "@/domain/game/afterplay";
import { adoptFinds, emptyProgress } from "@/domain/game/progress";
import { chooseSpareRoute, decide, FINISH_INDEPENDENT_WORK } from "@/domain/generation/planner/decide";
import type { VerifiedRest26 } from "@/domain/generation/planner/route-inventory26";
import { auditWorldBudget } from "@/domain/generation/world-budget";
import { spareSlot } from "@/domain/scene/spare-placement";
import { sourcePlacementSha256 as hash } from "@/domain/scene/source-placement-release";
import { boardSlugs } from "@/domain/world";
import { timeTravelPin, timeTravelPlacements } from "../time-travel-placement";
import { localPatchGeometry } from "../local-patch-geometry";
import { composeBoundedLocalPatch } from "../local-patch-seam";
import { foregroundRecord, matchesForegroundReceipt, occludeLocalPatch } from "../local-patch-foreground";

// This adapter is confined to the test suite. The inactive world has no
// payment / identity grant and deliberately cannot enter a live queue.
type Family = ReturnType<typeof timeTravelPlacements>;
type Choice = Parameters<Family["project"]>[0][number];
type Row = ReturnType<Family["project"]>["rows"][number];
type Paint = Awaited<ReturnType<typeof draw>>;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const network = vi.fn(async () => { throw Error("offline only"); });
beforeAll(()=>vi.stubGlobal("fetch", network));
afterAll(()=>{vi.unstubAllGlobals();expect(network).not.toHaveBeenCalled();});

// A synthetic high-contrast mark within the envelope, on the real board
// crop. No user data, model, disk output or pretend "visual approval".
async function draw(row: Row, board: Buffer) {
  const {crop, child, returnRect} = row.contract.effective;
  const base = await sharp(board).extract(crop).png().toBuffer();
  const mark = await sharp({create:{width:child.width,height:child.height,channels:3,background:"#ff00e1"}}).png().toBuffer();
  const raw = await sharp(base).composite([{input:mark,left:child.left,top:child.top}]).png().toBuffer();
  const applied = row.foreground();
  const paint = applied ? await occludeLocalPatch(raw,base,applied) : {png:raw,restoredPixels:0};
  // The outer crop is exactly the 512 x 768 region of this board. Run the
  // normal return/feathering code in crop coordinates, then measure on the board.
  const output = await composeBoundedLocalPatch(base, {...crop,left:0,top:0},paint.png,child,{returnRect});
  if (!output.usable) throw Error("synthetic seam refused for "+row.hide.id);
  const imageSha256 = digest(output.candidate);
  const measured = await localPatchGeometry({ contentVersion:row.contract.sceneVersion,hide:row.hide,
    boardPng:board, patchPng:output.candidate, board:row.contract.source });
  const foreground = applied ? foregroundRecord(applied,paint.restoredPixels,imageSha256) : undefined;
  return { imageSha256, foreground, placementSha256:row.placementSha256,
    geometry:measured.geometry, basis:measured.basis };
}

// Exercise all 72 physical positions, repeating each shared spare in its
// three distinct mission bindings for 108 separate geometry checks.
async function measure(family:Family) {
  const paints = new Map<string,Paint>();
  const normal = family.project([]);
  const alternatives = [1,2,3].map(n=>family.project(family.spares.filter(s=>s.profile.targetId==="hide-"+n)
    .map(s=>({hideId:s.profile.hideId,sha256:s.sha256}))));
  for (const slug of boardSlugs(family.world)) {
    const originals = normal.rows.filter(row=>row.boardId===slug);
    const source=originals[0]!.contract.source;
    const board=await readFile(join(process.cwd(),"content/time-travel/v1",source.art));
    expect(digest(board)).toBe(source.sha256);
    for (const row of originals) paints.set(row.placementSha256,await draw(row,board));
    for(const alt of alternatives){
      const row=alt.rows.find(r=>r.boardId===slug && r.isSpare)!;
      paints.set(row.placementSha256,await draw(row,board));
    }
  }
  return paints;
}

type Outcome = "pass" | "reject" | "spare";
type Receipt = { hideId:string; placementSha256:string; imageSha256:string; attempt:number; accepted:boolean };
type State = { choices:Choice[]; receipts:Receipt[] };

// Each turn starts from the previous turn's JSON, with no in-memory choice.
// The fake provider charges nothing. The real planner sees an empty ledger.
function runTurns(family:Family, paints:Map<string,Paint>, outcome:Outcome) {
  const ledger = auditWorldBudget({worldId:"synthetic-time-world",requests:[]},6_000_000);
  let state:State={choices:[],receipts:[]};
  const boards=boardSlugs(family.world);
  const planned = new Map(boards.map((b,i)=>[b,"hide-"+(1+i%3)]));
  for(let turn=0;turn<90;turn++){
    state=JSON.parse(JSON.stringify(state));
    const {rows}=family.project(state.choices);
    const rest: VerifiedRest26[]=[];
    for(const r of rows){
      const hideId=r.hide.id;
      const history=state.receipts.filter(rec=>rec.hideId===hideId);
      if(history.some(rec=>rec.accepted))continue;
      const spent = history.length >= (r.isSpare?3:2);
      rest.push({hideId,rest:spent?"spent":null,...(spent?{routeProof:{version:r.contract.sceneVersion,
        attempts:history.length,historical:false,qualityRejected:true,noReviewOwed:true,noRepairLeft:true,
        spare:r.isSpare?"USED":"NOT_GRANTED",twoPaint:true}}:{})});
    }
    const step=decide({mode:"VERIFIED_WORLD",active:true,now:turn,completion:FINISH_INDEPENDENT_WORK,
      remaining:rest,pendingReviews:0,ledger});
    if(step.kind!=="RUN") return {state,step};
    const hideId=step.runnable[0]!;
    const r=rows.find(item=>item.hide.id===hideId)!;
    const attempt=state.receipts.filter(item=>item.hideId===hideId).length+1;
    if(attempt>3 || (attempt===3)!==r.isSpare) throw Error("attempt/placement mismatch "+hideId);
    const paint=paints.get(r.placementSha256)!;
    const accepted=outcome==="pass" || (outcome==="spare" && (r.isSpare || planned.get(r.boardId)!==r.hide.targetId));
    state.receipts.push({hideId,attempt,accepted,imageSha256:paint.imageSha256,placementSha256:r.placementSha256});
    if(!accepted && attempt===2){
      const candidate=family.spares.find(s=>s.profile.hideId===hideId)!;
      const occupied=rows.some(item=>item.boardId===r.boardId&&item.isSpare);
      const different=hash(candidate.profile.originalCrop)!==hash({
        ...candidate.profile.originalCrop,left:candidate.profile.replacement.left,top:candidate.profile.replacement.top});
      if(chooseSpareRoute({enabled:true,authorized:true,refused:attempt,differentGeometry:different,
        compatible:!occupied,alreadySelected:occupied,approved:false})){
        state.choices.push({hideId,sha256:candidate.sha256});
      }
    }
  }
  throw Error("no terminal decision in 90 turns");
}

// Compose only synthetic game assets, after independently looking up the
// recorded window and verifying the foreground for the exact selected paint.
function assemble(family:Family,paints:Map<string,Paint>,state:State,locale:"he"|"en") {
  const selected=family.project(state.choices);
  const accepted=state.receipts.filter(r=>r.accepted);
  if(accepted.length!==27||new Set(accepted.map(r=>r.hideId)).size!==27) throw Error("incomplete world");
  const child={name:"Example",avatarUrl:"/api/assets/synthetic-avatar"};
  const world=composeWorld(family.world,child,locale);
  const scenes=family.scenes.map(scene=>{
    if(scene.active || scene.artStatus!=="draft") throw Error("fixture expects inactive content");
    const rows=selected.rows.filter(r=>r.boardId===scene.slug);
    const sprites=rows.map(r=>{
      const proof=accepted.find(rec=>rec.hideId===r.hide.id);
      const paint=paints.get(r.placementSha256)!;
      if(!proof || proof.placementSha256!==r.placementSha256 || proof.imageSha256!==paint.imageSha256 ||
        (proof.attempt===3)!==r.isSpare ||
        !matchesForegroundReceipt(paint,r.hide,r.foreground(),paint.imageSha256))
        throw Error("bad binding "+r.hide.id);
      const sprite=SpriteRefSchema.parse({kind:"image",url:"/api/assets/synthetic-"+paint.imageSha256,
        width:512,height:768,...paint.geometry});
      return { targetId:r.hide.targetId,sprite,spriteByVariant:{A:sprite,B:sprite} };
    });
    // Exercise the final-scene reader on a fixture copy only. The actual
    // artistic status must remain draft until a separate visual decision.
    const composed=composeScene({...scene,artStatus:"final"},child,sprites,locale);
    for(const t of composed.targets){
      const row=rows.find(r=>r.hide.targetId===t.id)!;
      if(!row.isSpare)continue;
      const release=family.spares.find(s=>s.profile.hideId===row.hide.id)!;
      const {x,y,scale,hintZone}=spareSlot(release.profile);
      for(const slot of t.slots) Object.assign(slot,{x,y,scale,hintZone,hintText:release.profile.replacement.hint![locale]});
    }
    return {...composed,worldSlug:world.slug,playMode:"find-any" as const,
      appearancesPerBoard:3 as const,findsRequiredToAdvance:3 as const};
  });
  const config=GameConfigSchema.parse(composeGame({gameId:"synthetic-time-"+scenes[0]!.version,locale,
    child,styleVersion:"test-only",scenes,worlds:[world],packageTier:"ONE_WORLD",now:new Date(0)}));
  return attachAdventureBook(config,selected.adventure,boardSlugs(world));
}

function verifyPlay(config:ReturnType<typeof assemble>) {
  const world=config.worlds![0]!,book=config.adventure!;
  expect(book.boards.map(b=>b.boardSlug)).toEqual(boardSlugs(world));
  expect(book.boards.flatMap(b=>b.discoveries)).toHaveLength(54);
  const finds=config.scenes.flatMap(s=>s.targets.map(t=>({
    boardSlug:s.slug,targetId:t.id,variant:t.id==="hide-2"?"B" as const:"A" as const
  })));
  const empty=emptyProgress(config.gameId);
  const before=adoptFinds(empty,config,finds.slice(0,-1)).progress;
  expect(afterplay(config,world,before)).toEqual({completed:8,shelf:null});
  const final=adoptFinds(before,config,finds).progress;
  const shelf=afterplay(config,world,final)?.shelf;
  expect(shelf?.boards).toHaveLength(9);
  expect(shelf?.boards.every(hasOriginalHides)).toBe(true);
  expect(adoptFinds(final,config,finds).changed).toBe(false);
  for(const scene of config.scenes) for(const target of scene.targets) {
    const sprite=target.sprite;
    if(sprite.kind!=="image"||!sprite.hitRect||!sprite.rect)throw Error("missing tap");
    expect(contains(sprite.rect,sprite.hitRect)).toBe(true);
    expect(shelf?.boards.find(b=>b.id===scene.slug)?.spots.find(s=>s.id===target.id)?.clue).toBe(target.slots[0].hintText);
  }
}

for(const level of ["explorers","detectives"] as const) describe("time travel replay "+level,()=>{
  const family=timeTravelPlacements(timeTravelPin(level));
  let paints:Map<string,Paint>;
  beforeAll(async()=>{paints=await measure(family);},300_000);
  it("measures every primary and every spare mission and keeps the map unavailable",()=>{
    expect(paints.size).toBe(54);
    expect([...paints.values()].filter(p=>p.basis!=="measured")).toHaveLength(0);
    expect(family.world).toMatchObject({active:false,purchasable:false,slug:"time-travel"});
    expect(family.scenes.every(s=>!s.active && s.artStatus==="draft")).toBe(true);
  });
  it.each(["pass","spare","reject"] as const)("runs all nine boards with %s decisions",outcome=>{
    const {step,state}=runTurns(family,paints,outcome);
    expect(state.choices).toHaveLength(outcome==="pass"?0:9);
    expect(state.receipts).toHaveLength(outcome==="pass"?27:outcome==="spare"?45:63);
    expect(new Set(state.receipts.map(r=>r.hideId+"-"+r.attempt)).size).toBe(state.receipts.length);
    if(outcome==="reject"){
      expect(step.kind).toBe("NO_PATH");
      expect(step.alternatives.every(a=>a.complete)).toBe(true);
      expect(step.alternatives).toHaveLength(27);
      expect(()=>assemble(family,paints,state,"he")).toThrow("incomplete world");
      return;
    }
    expect(step.kind).toBe("DONE");
    for (const locale of ["he","en"] as const) {
      const config=assemble(family,paints,state,locale);
      verifyPlay(config);
      expect(hash(assemble(family,paints,JSON.parse(JSON.stringify(state)),locale))).toEqual(hash(config));
    }
    expect(()=>assemble(family,paints,{...state,receipts:state.receipts.slice(0,-1)},"he")).toThrow("incomplete world");
    const bad=structuredClone(state);
    bad.receipts.find(r=>r.accepted)!.imageSha256="f".repeat(64);
    expect(()=>assemble(family,paints,bad,"he")).toThrow("bad binding");
    if(outcome==="spare")expect(()=>assemble(family,paints,{...state,choices:[]},"he")).toThrow("bad binding");
  },90_000);
});

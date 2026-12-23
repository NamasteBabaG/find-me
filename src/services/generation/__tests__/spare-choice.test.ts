import { describe, expect, it } from "vitest";
import { QA_SPARES } from "../../../../content/detectives/spare-release";
import type { SpareFailure } from "../../../domain/generation/spare-choice";
import { sourcePlacementCanonical as canonical, sourcePlacementSha256 as hash } from "../../../domain/scene/source-placement-release";
import { AUTHORED_BOARD_SPARES } from "../board-spare-release";
import { readSpareChoice, spareProvenUnavailable, SPARE_CHOICE, SPARE_FIRST, type SpareChoice } from "../spare-choice";

const gameId = "synthetic-spare";
const release = QA_SPARES.find(r => r.profile.boardId === "sydney")!;
const { hideId, placementId, replacement } = release.profile;
it("keeps an unclaimed authored spare available when a grant produced no proof", async () => {
  const authored = AUTHORED_BOARD_SPARES.filter(entry => entry.profile.boardId === "sweetworkshop" &&
    entry.profile.version === "spare-placement/v2" && entry.profile.sceneVersion === 13);
  expect(authored).toHaveLength(3);
  const db = { auditLog: { findMany: async () => [] } } as unknown as Parameters<typeof spareProvenUnavailable>[0];
  expect(await spareProvenUnavailable(db, gameId, authored[0]!.profile.hideId, authored)).toBe(false);
  expect(await spareProvenUnavailable(db, gameId, authored[0]!.profile.hideId, [])).toBe(true);
});

const failure = (attempt:1|2): SpareFailure => ({
  rowId:"synthetic-row", hideId, attempt, edge:"placement", kind:"neighbor-ground",
  identitySha256:hash("synthetic-sheet"), contractSha256:hash("primary"),
  imageSha256:hash(["image",attempt]), receiptSha256:hash(["receipt",attempt]),
  renderRequestKey:[hideId,"standing","render",attempt].join(":"), renderFingerprint:hash(["paint",attempt]),
  reviewRequestKey:["synthetic","judge",attempt].join(":"), reviewFingerprint:hash(["review",attempt]),
});
function snapshot() {
  const first=failure(1), second=failure(2);
  const body = { first, second, gameId, placementId, releaseSha256:release.sha256,
    requestKey:[hideId,replacement.pose,"render",3].join(":") };
  const choice:SpareChoice={...body,choiceSha256:hash(body)};
  const rows=[SPARE_FIRST,SPARE_CHOICE].map(action=>({
    id:"aud_spare_"+hash([gameId,action,release.sha256,hideId]),actorType:"SYSTEM",actorId:null,
    entityType:"Game",entityId:gameId,action,metaJson:canonical(action===SPARE_FIRST?first:choice),
  }));
  const reopen=()=>{
    const db={auditLog:{findUnique:async ({where}:{where:{id:string}})=>rows.find(r=>r.id===where.id)??null}};
    return readSpareChoice(db as unknown as Parameters<typeof readSpareChoice>[0],gameId,release);
  };
  return {rows,body,choice,reopen};
}
describe("immutable spare decision after a restart",()=>{
  it("retains the same third key, position and receipts",async()=>{
    const {reopen,choice}=snapshot();
    expect(await reopen()).toEqual(choice);
    expect(await reopen()).toEqual(choice);
  });
  it("fails closed on a missing first receipt, foreign actor, deleted record or changed digest",async()=>{
    for (const change of ["missing","actor","deleted","foreign","digest"]) {
      const {reopen,rows,choice}=snapshot();
      if(change==="missing") rows.shift();
      if(change==="actor") rows[1]!.actorType="OPERATOR";
      if(change==="deleted") rows[0]!.metaJson="";
      if(change==="foreign") rows[1]!.entityId="another-game";
      if(change==="digest") rows[1]!.metaJson=canonical({...choice,choiceSha256:hash("changed")});
      await expect(reopen()).rejects.toThrow(/SPARE/);
    }
  });
  it("reopens a stored single-edge seam pair unchanged and a repeated edge within wider seam refusals",async()=>{
    const {body:b}=snapshot();
    for (const [first,second,valid] of [
      [{edge:"top",kind:"crown"},{edge:"left",kind:"seam"},true], // recorded before wider refusals existed
      [{edge:"top",kind:"seam",edges:["top","left"]},{edge:"left",kind:"seam",edges:["left","right"]},true],
      [{edge:"top",kind:"seam",edges:["top","bottom"]},{edge:"left",kind:"seam",edges:["left","right"]},false],
    ] as const) {
      const {reopen,rows}=snapshot(), body={...b,first:{...b.first,...first},second:{...b.second,...second}};
      rows[0]!.metaJson=canonical(body.first);
      rows[1]!.metaJson=canonical({...body,choiceSha256:hash(body)});
      if(valid) expect(await reopen()).toMatchObject({first:body.first,second:body.second});
      else await expect(reopen()).rejects.toThrow(/SPARE/);
    }
  });
  it("rejects rehashed mixed evidence, duplicate pixels, another mission and a fourth paint",async()=>{
    const {body:b}=snapshot();
    for (const change of [
      {first:{...b.first,imageSha256:hash("other")}},
      {second:{...b.second,identitySha256:hash("other")}},
      {second:{...b.second,imageSha256:b.first.imageSha256}},
      {second:{...b.second,reviewRequestKey:b.first.reviewRequestKey}},
      {second:{...b.second,kind:"ground"}},
      {placementId:"other-mission"}, {requestKey:hideId+":standing:render:4"},
    ]) {
      const {reopen,rows}=snapshot(), body={...b,...change};
      rows[1]!.metaJson=canonical({...body,choiceSha256:hash(body)});
      await expect(reopen()).rejects.toThrow(/SPARE/);
    }
  });
});

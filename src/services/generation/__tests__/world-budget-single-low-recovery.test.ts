import { describe, expect, it } from "vitest";
import { WorldBudget, type WorldAutomaticReviewRecoveryV5Input } from "../world-budget";
import { CasWorldBudgetRepository, type AtomicWorldBudgetStore, type VersionedWorldBudgetSnapshot } from "../../../infra/db/world-budget-repository";
import { localPatchBudgetReadyForPublication } from "../local-patch-interruption-recovery";
function repository() {
  const rows = new Map<string, VersionedWorldBudgetSnapshot>();
  const store: AtomicWorldBudgetStore = {
    read: async id => structuredClone(rows.get(id) ?? null),
    insertIfAbsent: async (id, snapshot) => { if (rows.has(id)) return false; rows.set(id, { revision: 0, snapshot: structuredClone(snapshot) }); return true; },
    compareAndSwap: async (id, revision, snapshot) => {
      if (rows.get(id)?.revision !== revision) return false;
      rows.set(id, { revision: revision + 1, snapshot: structuredClone(snapshot) }); return true;
    },
  };
  return { rows, repository: new CasWorldBudgetRepository(store) };
}
const input=(n=1):WorldAutomaticReviewRecoveryV5Input=>({requestKey:"self-repair:board:amazon:"+n.toString(16).padStart(64,"0"),operationFingerprint:n.toString(16).padStart(64,"0"),scope:"judge",reserveMicroUsd:210_553,
 approvalId:"single-low-"+n,unknownReasons:["no usable response"],policyId:"single-sol-low-transport-recovery/v1",grantSha256:"a".repeat(64),variantId:"synthetic-row-"+n,imageSha256:n.toString(16).padStart(64,"0"),authorizationSha256:"b".repeat(64),authorizedAt:"2026-10-23T00:00:00.000Z"});
async function fixture(){const r=repository(),budget=new WorldBudget(r.repository,{authorizeAutomaticReviewRecoveryV5:async()=>true});const i=input();await budget.reserve("world",i);await budget.markUnknown("world",i.requestKey,"no usable response");return{...r,budget,i};}
describe("LOW no-answer accounting",()=>{
 it("records Flex then Default once, keeps both reserves and cannot buy an unbounded chain", async () => {
   const { repository: store } = repository();
   const budget = new WorldBudget(store, { authorizeAutomaticReviewRecoveryV5: async () => true });
   const interrupt = async (n: number) => {
     const one = { ...input(n), variantId: input().variantId, imageSha256: input().imageSha256,
       policyId: n === 1 ? "single-sol-medium-transport-recovery/v1" as const : "single-sol-medium-default-after-flex/v1" as const,
       unknownReasons: [`synthetic: background response resp_${n} ended failed (server_is_overloaded) without a charge that can be stated`] };
     await budget.reserve("world", one);
     await budget.markUnknown("world", one.requestKey, one.unknownReasons[0]!);
     return one;
   };
   const first = await interrupt(1);
   await expect(budget.authorizeAutomaticReviewRecoveryV5("world", { ...first, policyId: "single-sol-medium-default-after-flex/v1" })).rejects.toThrow();
   await budget.authorizeAutomaticReviewRecoveryV5("world", first);
   const second = await interrupt(2);
   await expect(budget.authorizeAutomaticReviewRecoveryV5("world", { ...second, grantSha256: "4".repeat(64) })).rejects.toThrow();
   await budget.authorizeAutomaticReviewRecoveryV5("world", second);
   await budget.authorizeAutomaticReviewRecoveryV5("world", second);
   expect(await budget.audit("world")).toMatchObject({ reservedMicroUsd: 421106, held: false });
   await expect(budget.authorizeAutomaticReviewRecoveryV5("world", await interrupt(3))).rejects.toThrow();
   expect(await budget.audit("world")).toMatchObject({ reservedMicroUsd: 631659, held: true });
 });
 it("keeps all six reservations, accepts only an overload beyond five and cannot repeat a recovery on one image", async () => {
   const f = await fixture();
   await f.budget.authorizeAutomaticReviewRecoveryV5("world", f.i);
   for (let n = 2; n <= 5; n++) {
     const next = input(n);
     await f.budget.reserve("world", next);
     await f.budget.markUnknown("world", next.requestKey, next.unknownReasons[0]!);
     await f.budget.authorizeAutomaticReviewRecoveryV5("world", next);
   }
   const next = { ...input(6), policyId: "single-sol-medium-overload/v1" as const,
     unknownReasons: ["synthetic: background response resp_six ended failed (server_is_overloaded) without a charge that can be stated"] };
   await f.budget.reserve("world", next);
   await f.budget.markUnknown("world", next.requestKey, next.unknownReasons[0]!);
   await expect(f.budget.authorizeAutomaticReviewRecoveryV5("world", { ...next, unknownReasons: ["timeout"] })).rejects.toThrow();
   await expect(f.budget.authorizeAutomaticReviewRecoveryV5("world", { ...next, variantId: f.i.variantId, imageSha256: f.i.imageSha256 })).rejects.toThrow();
   await f.budget.authorizeAutomaticReviewRecoveryV5("world", next);
   await f.budget.authorizeAutomaticReviewRecoveryV5("world", next);
   expect(await f.budget.audit("world")).toMatchObject({ held: false, reservedMicroUsd: 6 * 210553 });
   expect((await f.budget.audit("world")).unknownRequestKeys).toHaveLength(6);
 });
 it("retains all five historical reserves and permits only one separately authorized MEDIUM continuation",async()=>{
   const f=await fixture();
   await f.budget.authorizeAutomaticReviewRecoveryV5("world",f.i);
   for(let n=2;n<=5;n++){
     const next=input(n);await f.budget.reserve("world",next);
     await f.budget.markUnknown("world",next.requestKey,"no usable response");
     await f.budget.authorizeAutomaticReviewRecoveryV5("world",next);
   }
   const extra={...input(6),policyId:"single-sol-medium-transport-recovery/v1" as const,completionGrantSha256:"c".repeat(64)};
   await f.budget.reserve("world",extra);await f.budget.markUnknown("world",extra.requestKey,"no usable response");
   const before=f.rows.get("world")!.snapshot.requests;
   await expect(new WorldBudget(f.repository).authorizeAutomaticReviewRecoveryV5("world",extra)).rejects.toMatchObject({code:"invalid_input"});
   await f.budget.authorizeAutomaticReviewRecoveryV5("world",extra);
   expect(f.rows.get("world")!.snapshot.requests).toEqual(before);
   expect(await f.budget.audit("world")).toMatchObject({reservedMicroUsd:6*210_553,held:false});
   const seventh={...extra,...input(7),policyId:extra.policyId};
   await f.budget.reserve("world",seventh);await f.budget.markUnknown("world",seventh.requestKey,"no usable response");
   await expect(f.budget.authorizeAutomaticReviewRecoveryV5("world",seventh)).rejects.toMatchObject({code:"invalid_snapshot"});
 });
 it("preserves the exact dynamic reservation and idempotent approval; publication needs the explicit callback",async()=>{const f=await fixture(),before=await f.budget.readRequest("world",f.i.requestKey);expect(await f.budget.authorizeAutomaticReviewRecoveryV5("world",f.i)).toMatchObject({acquired:true});expect(await f.budget.authorizeAutomaticReviewRecoveryV5("world",f.i)).toMatchObject({acquired:false});expect(await f.budget.readRequest("world",f.i.requestKey)).toEqual(before);expect(await f.budget.audit("world")).toMatchObject({held:false,reservedMicroUsd:210_553,settledMicroUsd:0});expect(await localPatchBudgetReadyForPublication(f.budget,"world",13,{reviewRecoveryV3:true})).toBe(false);expect(await localPatchBudgetReadyForPublication(f.budget,"world",13,{reviewRecoveryV3:true,singleLowContinuation:async()=>true})).toBe(true);expect(await localPatchBudgetReadyForPublication(f.budget,"world",12,{reviewRecoveryV3:true})).toBe(false);expect(await localPatchBudgetReadyForPublication(f.budget,"world",12,{reviewRecoveryV3:true,singleLowContinuation:async()=>true})).toBe(true);expect(await localPatchBudgetReadyForPublication(f.budget,"world",11,{singleLowContinuation:async()=>true})).toBe(false);});
 it("requires the trusted resolver and exact unknown-reason history",async()=>{const f=await fixture();await expect(new WorldBudget(f.repository).authorizeAutomaticReviewRecoveryV5("world",f.i)).rejects.toMatchObject({code:"invalid_input"});await expect(f.budget.authorizeAutomaticReviewRecoveryV5("world",{...f.i,unknownReasons:["changed"]})).rejects.toMatchObject({code:"key_conflict"});});
 it.each([0,250_001,210_552])("never lowers or exceeds the captured reserve (%s)",async n=>{const f=await fixture();await expect(f.budget.authorizeAutomaticReviewRecoveryV5("world",{...f.i,reserveMicroUsd:n})).rejects.toBeInstanceOf(Error);expect((await f.budget.audit("world")).held).toBe(true);});
 it("allows one unanswered retry per image and five per world",async()=>{const f=await fixture();await f.budget.authorizeAutomaticReviewRecoveryV5("world",f.i);for(let n=2;n<=6;n++){const i=input(n);await f.budget.reserve("world",i);await f.budget.markUnknown("world",i.requestKey,"no usable response");if(n===6)await expect(f.budget.authorizeAutomaticReviewRecoveryV5("world",i)).rejects.toMatchObject({code:"invalid_snapshot"});else await f.budget.authorizeAutomaticReviewRecoveryV5("world",i);}const g=await fixture();await g.budget.authorizeAutomaticReviewRecoveryV5("world",g.i);const second={...input(2),variantId:g.i.variantId,imageSha256:g.i.imageSha256};await g.budget.reserve("world",second);await g.budget.markUnknown("world",second.requestKey,"no usable response");await expect(g.budget.authorizeAutomaticReviewRecoveryV5("world",second)).rejects.toMatchObject({code:"invalid_snapshot"});});
 it("accounts for explicit MEDIUM transport within the same five/image bounds, preserving all LOW records",async()=>{const f=await fixture();await f.budget.authorizeAutomaticReviewRecoveryV5("world",f.i);const medium={...input(2),policyId:"single-sol-medium-transport-recovery/v1" as const};await f.budget.reserve("world",medium);await f.budget.markUnknown("world",medium.requestKey,"no usable response");await f.budget.authorizeAutomaticReviewRecoveryV5("world",medium);expect(await f.budget.readContinuationApproval("world",medium.requestKey)).toMatchObject({policyId:medium.policyId,reserveMicroUsd:210553});expect(await f.budget.readContinuationApproval("world",f.i.requestKey)).toMatchObject({policyId:"single-sol-low-transport-recovery/v1"});expect(await f.budget.audit("world")).toMatchObject({reservedMicroUsd:421106,held:false});const twice={...input(3),variantId:medium.variantId,imageSha256:medium.imageSha256};await f.budget.reserve("world",twice);await f.budget.markUnknown("world",twice.requestKey,"no usable response");await expect(f.budget.authorizeAutomaticReviewRecoveryV5("world",twice)).rejects.toMatchObject({code:"invalid_snapshot"});});

});

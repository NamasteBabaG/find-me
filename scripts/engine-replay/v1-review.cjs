// Synthetic V1 characterization. Invoked only by run.cjs in a clean child environment.
'use strict'
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const rev = require('./contract.json').basisCommit
assert.equal(process.env.FINDME_REPLAY_BASIS, rev)
const fromRoot = createRequire(require('node:path').join(process.cwd(), 'package.json'))
fromRoot('tsx/cjs')
let netCalls = 0
function deny(){netCalls++;throw Error('External calls disabled')}
global.fetch = deny
const load=rel=>fromRoot("./src/"+rel+".ts")
const {localPatchRestOf,localPatchRestDecision}=load("domain/scene/local-patch-progress")
const {localPatchEvidenceRecovery}=load("services/generation/local-patch-review-recovery")
const {readSingleVisualReview,SINGLE_MEDIUM_VISUAL_REVIEW_VERSION:single}=load("domain/generation/single-visual-review")
const {locatedWindowFailure,repeatWindowStopped,REPEAT_WINDOW_STOP_VERSION}=load("domain/generation/repeat-window-stop")
const {TARGET_HEAD_RETURN_VERSION:hv}=load("domain/generation/target-head-return")
const {bodySeamSelectionIndex}=load("domain/generation/source-body-seam")
const {readImageResponse,boundedImageBase64}=load("infra/generation/openai-image-response")
const {retainedVerificationTimeout}=load("domain/generation/publication-window")
const {purchaseOnce}=load("services/generation/paid-operation")
const {auditWorldBudget}=load("domain/generation/world-budget")
const good = []
function mark(k){ good.push(k) }
const dig=x=>String(x).repeat(64)
const geometry={left:45,top:40,width:260,height:440}
const face={left:105,top:120,width:85,height:105}
const env={version:single,assessment:{},continuity:{},doubt:false,doubtReason:null}
const receipt=n=>{
  const image=dig(n), authoredReturn={local:geometry}
  const head={version:hv,rawHead:face,shippingHead:face,rawCrown:'pass',shippingCrown:'pass',observation:"Synthetic boundary evidence"}
  const raw=JSON.stringify({...env,head})
  const headEvidence={version:hv,gameId:"W",hideId:"P",sourceRequestKey:"img-"+n,sourceFingerprint:dig(3),sourcePayloadSha256:dig(4),normalizedRawSha256:dig(5),shippingSha256:image,geometrySha256:dig(6),identitySha256:dig(7),returned:geometry,feather:12}
  const q={requestKey:"check-"+n,fingerprint:dig(8),raw,headEvidence,policy:{model:"gpt-6.1-sol",effort:"medium"},wireFault:null}
  return JSON.stringify({judgedSha256:image,reviewState:"board-review-complete",qualityDisposition:{state:"retry"},wireFault:null,
    verdict:{verdict:'fail',boundaryIntegrity:{left:{status:'fail'}},severeSeam:'fail',pictureWhole:'fail'},
    authoredReturn,boardReview:{dual:{imageSha256:image,authoredReturn,single,quality:q}}})
}
function decisions(){
  const first=locatedWindowFailure(receipt(1)),second=locatedWindowFailure(receipt(2))
  assert.equal(first?.edge,'left');assert.equal(second?.kind,'seam')
  // The domain decision receives already verified facts. No storage or verification service is simulated.
  const facts=[first,second].map((f,i)=>({...f,version:REPEAT_WINDOW_STOP_VERSION,authorizationSha256:dig(9),rowId:"slot-P",hideId:"P",attempt:i+1,previousReceiptSha256:i?first.receiptSha256:null}))
  const row={id:"slot-P",status:"FAILED",attempts:2,judgeJson:receipt(2)}
  const windowStopped=repeatWindowStopped(row,facts,dig(9))
  assert.equal(windowStopped,true);mark("paris.two_distinct_same_edge_stop")
  assert.equal(repeatWindowStopped(row,[facts[0],facts[0]],dig(9)),false);mark("paris.duplicate_does_not_count_twice")
  assert.equal(repeatWindowStopped(row,[{...facts[0],edge:"right"},facts[1]],dig(9)),false);mark("paris.different_edges_do_not_trigger_same_stop")
  // These two examples are artificial envelope faults, not the historical Sydney response.
  assert.ok(readSingleVisualReview(JSON.stringify(env)));mark("sydney.outer_only_valid")
  assert.equal(readSingleVisualReview(JSON.stringify({...env,extra:1})),null);mark("sydney.example_extra_property")
  assert.equal(readSingleVisualReview(JSON.stringify({...env,doubt:true})),null);mark("sydney.example_reason_missing")
  const sydney=localPatchEvidenceRecovery({status:"FAILED",lastError:"quality-unresolved: synthetic",judgeJson:JSON.stringify({
    judgedSha256:dig("a"),reviewState:"board-review-complete",wireFault:"schema",verdict:null,
    boardReview:{dual:{single,quality:{wireFault:null,finishReason:"stop"}},evidenceReviewAttempt:1}
  })},1000)
  assert.equal(sydney?.exhausted,true);assert.equal(sydney?.retry,false);mark("sydney.no_new_question_under_single_policy")
  const factsBase={reviewOwed:false,repairSpent:false,evidence:null}
  const pair=[localPatchRestOf({...factsBase,hideId:"P",windowStopped}),localPatchRestOf({...factsBase,hideId:"S",evidence:sydney})]
  assert.deepEqual(pair.map(v=>v.rest),["window","evidence"])
  assert.equal(localPatchRestDecision(pair)?.action,"park");mark("world.last_two_park")
  assert.equal(localPatchRestDecision([...pair,{hideId:"X",rest:null}]),null);mark("world.runnable_third_can_continue")
  assert.equal(localPatchRestDecision([pair[0],{hideId:"S",rest:"waiting"}])?.action,"wait");mark("world.waiting_defers_park")
  const two=[{attempt:2,cost:5},{attempt:3,cost:14}]
  assert.throws(()=>bodySeamSelectionIndex(two,null));mark("giza.no_missing_proof_no_selection")
  assert.equal(two[bodySeamSelectionIndex(two,null,{attempt:1,authorizationSha256:dig("b")})].attempt,2);mark("giza.two_real_candidates_ranked")
  assert.throws(()=>bodySeamSelectionIndex(two,2,{attempt:1,authorizationSha256:dig("b")}));mark("giza.no_three_way_choice_reuse")
  assert.equal(retainedVerificationTimeout(41000,0),null)
  assert.equal(retainedVerificationTimeout(62000,0),50000)
  assert.equal(retainedVerificationTimeout(240000,0),120000);mark("publish.defer_or_bound_remaining_time")
}
async function billing(){
  // Fake storage and a deterministic vendor. Each scenario gets an empty world.
  function setup(stage){
    let row=null, kept=null, calls=0, fail=stage
    function crashIf(where){if(fail===where){fail=null;throw Error("synthetic-"+where)}}
    const ledger={
      readRequest:async()=>row,
      reserve:async(w,r)=>{if(row)return {acquired:false};row={...r,origin:'reserved',state:"pending",unknownReasons:[],conflicts:[]};return {acquired:true}},
      settle:async(w,k,evidence)=>{crashIf("settle");row={...row,state:"settled",evidence}},
      markUnknown:async(w,k,reason)=>{row={...row,state:'unknown',unknownReasons:[reason]}}
    }
    const store={get:async()=>kept,put:async(w,k,v)=>{crashIf("retain");kept=v}}
    const deps={ledger,store}
    const input={worldId:"W",requestKey:"illustration-1",scope:"image",operationFingerprint:dig("a"),reserveMicroUsd:150000,
      buy:async()=>{calls++;crashIf("dispatch");return {bytes:Buffer.from("synthetic"),evidence:{providerNamespace:"fixture",providerRequestId:"unit-1",usageId:"example-usage",rawUsage:{total:1},model:"synthetic",amountMicroUsd:48000,costBasis:"provider-billed"}}}}
    return {run:(overrides={})=>purchaseOnce(deps,{...input,...overrides}),count:()=>calls,read:()=>row}
  }
  const a=setup("retain");await assert.rejects(a.run(),/synthetic-retain/)
  assert.equal((await a.run()).kind,"in-progress");assert.equal(a.count(),1);mark("purchase.lost_before_retain_no_second_send")
  const b=setup("settle");await assert.rejects(b.run(),/synthetic-settle/)
  const recovered=await b.run();assert.equal(recovered.kind,"bought");assert.equal(recovered.replayed,true)
  assert.equal(b.count(),1);mark("purchase.retained_before_settlement_reused")
  const c=setup("dispatch");assert.equal((await c.run()).kind,"unresolved");assert.equal((await c.run()).kind,"unresolved")
  assert.equal(c.count(),1);mark("purchase.ambiguous_dispatch_held")
  const d=setup();await Promise.all([d.run(),d.run()]);assert.equal(d.count(),1);mark("purchase.two_workers_one_fake_dispatch")
  assert.equal((await d.run({operationFingerprint:dig("d")})).kind,"unresolved");assert.equal(d.count(),1);mark("purchase.changed_fingerprint_rejected")
  const snapshot={worldId:"W",requests:[c.read(),{...a.read(),requestKey:"illustration-2"},{...b.read(),requestKey:"illustration-3"}]}
  const audit=auditWorldBudget(snapshot,6000000)
  assert.equal(audit.reservedMicroUsd,300000);assert.equal(audit.committedMicroUsd,348000)
  assert.equal(audit.pendingRequestKeys.length,1);assert.equal(audit.unknownRequestKeys.length,1)
  mark("budget.pending_and_unknown_included_exactly_once")
}
async function transport(){
 const raw='{"data":[]}',bytes=new TextEncoder().encode(raw)
 const cases=[
 ["valid",new Response(raw),null],["split",new Response(new ReadableStream({start(c){for(const n of bytes)c.enqueue(Uint8Array.of(n));c.close()}})),null],
 ["large",new Response(JSON.stringify({data:[{b64_json:"AAAA".repeat(2097152)}]})),null],
 ["empty",new Response(""),"empty"],["malformed",new Response("{"),"invalid-json"],
 ["encoding",new Response(Uint8Array.of(195,40)),"invalid-utf8"],
 ["disconnect",new Response(new ReadableStream({pull(c){c.error(Object.assign(new Error("synthetic"),{cause:{code:"ECONNRESET"}}))}})),"disconnect"],
 ["length",new Response(raw,{headers:{"content-length":"99"}}),"length-mismatch"],
 ["deadline",new Response(raw),"deadline"],
 ["html",new Response("<html>demo</html>"),"html"]
 ]
 for(const [label,response,expected] of cases){
   assert.equal(response.status,200)
   const signal=label==="deadline"?AbortSignal.abort(new DOMException("synthetic","TimeoutError")):new AbortController().signal
   const result=await readImageResponse(response,{signal,started:performance.now(),maxBytes:16*1024*1024,timeoutMs:1000})
   assert.equal(result.ok?null:result.failure.fault,expected)
   if(label==="large")assert.equal(boundedImageBase64(result.value.data[0].b64_json,9*1024*1024),true)
   mark("http200."+label)
 }
}
;(async()=>{decisions();await billing();await transport();assert.equal(netCalls,0)
  console.log(JSON.stringify({revision:rev.slice(0,8),node:process.version,mode:"synthetic-in-memory",networkAttempts:netCalls,passed:good.length,checks:good},null,2))
})().catch(e=>{console.error("Check after",good.at(-1)||"start","failed",e.code||e.name, String(e.message).slice(0,125),String(e.stack).match(/review\.cjs:\d+/)?.[0]||'');process.exitCode=1})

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
// Unit-level transport probes, no network. Call private TS method solely on this synthetic adapter instance.
async function check(){
  const {OpenAiAvatarProvider}=load("infra/generation/openai")
  const {OpenAiBackgroundReviews}=load("infra/generation/openai-background-review")
  const {readImageResponse}=load("infra/generation/openai-image-response")
  const out=[]
  for(const [label,raw] of [["empty",""],["truncated","{\"data\":["],["html","<html>fixture</html>"]]){
    const fake=()=>new Response(raw,{status:200,headers:{"content-type":"application/json"}})
    let avatarCalls=0,judgeCalls=0
    const avatar=new OpenAiAvatarProvider("synthetic",{model:"gpt-image-2",quality:"medium",perMinute:30})
    let reason
    global.fetch=async()=>{avatarCalls++;return fake()}
    try{
      await avatar.call({images:[],prompt:"fixture",label:"local-test",size:"1024x1024",maxAttempts:1})
    }catch(e){ reason=e.name }finally{global.fetch=deny}
    assert.equal(reason,"SyntaxError");assert.equal(avatarCalls,1)
    const client=new OpenAiBackgroundReviews("synthetic",async()=>{judgeCalls++;return fake()})
    await assert.rejects(client.create({background:true,store:false}),/BACKGROUND_REVIEW/)
    assert.equal(judgeCalls,1)
    const r=await readImageResponse(fake(),{signal:new AbortController().signal,started:performance.now(),timeoutMs:1000,maxBytes:16384})
    assert.equal(r.ok,false)
    out.push({label,avatarError:reason,avatarCalls,backgroundRejected:true,judgeCalls,patchReader:r.failure.fault})
  }
  assert.deepEqual(out.map(s=>s.patchReader),["empty","invalid-json","html"])
  assert.equal(netCalls,0)
  return {node:process.version,cases:out,networkAttempts:netCalls}
}
check().then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e.name,String(e.message).split("\n")[0].slice(0,125));process.exitCode=1})

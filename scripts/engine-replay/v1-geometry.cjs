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
async function geometric(){
  const sharp=fromRoot("sharp")
  const {JOURNEY_WINDOW_BODY_MANIFEST:manifest}=fromRoot("./content/detectives/journey-window-release-v1.ts")
  const {composeBoundedLocalPatch}=load("services/generation/local-patch-seam")
  const {sourceBodyAlpha}=load("domain/scene/source-body-repair")
  const {applySourceBodyPixels}=load("services/generation/source-body-repair-compose")
  const g=manifest.entries.find(e=>e.hideId==="paris-detectives-hide-1")
  assert.equal(g.returnRect.left,g.parentReturnRect.left)
  const w=1100,h=1480, data=Buffer.alloc(w*h*3)
  for(let i=0;i<data.length;i++)data[i]=(i*31+(i>>10)*23+(i>>3))&255
  const png=await sharp(data,{raw:{width:w,height:h,channels:3}}).png().toBuffer()
  const src=await sharp(png).extract(g.crop).png().toBuffer()
  const patch=await applySourceBodyPixels(png,src,g)
  const joined=await composeBoundedLocalPatch(png,g.crop,patch.png,g.child,{requireAligned:true,returnRect:g.returnRect})
  const result=await sharp(joined.candidate).removeAlpha().raw().toBuffer()
  assert.equal(result.equals(data),true)
  assert.equal(patch.proof.outsideChangedPixels,0)
  const alpha=sourceBodyAlpha(g)
  const c=g.crop,r=g.returnRect
  const relative={x:r.left/c.width,y:r.top/c.height,w:r.width/c.width,h:r.height/c.height}
  const edited=await applySourceBodyPixels(png,await sharp({create:{width:c.width,height:c.height,channels:3,background:"#123456"}}).png().toBuffer(),g)
  const initial=await sharp(src).ensureAlpha().raw().toBuffer()
  const after=await sharp(edited.png).ensureAlpha().raw().toBuffer()
  let editable=0,changedOutside=0,changedInside=0
  for(let i=0;i<alpha.length;i++){
    if(alpha[i])editable++
    if(initial.readUInt32BE(i*4)!==after.readUInt32BE(i*4)){
      if(alpha[i])changedInside++;else changedOutside++
    }
  }
  assert.equal(changedOutside,0);assert.ok(changedInside>0)
  // Compare the exact same synthetic source-body pixels in four return windows.
  // Measure what actually changes, without treating a zero delta as a visual improvement.
  let reference
  const windows=[]
  for (const [left,right] of [[123,349],[111,349],[99,349],[111,337]]) {
    const window={...r,left,width:right-left}
    const out=await composeBoundedLocalPatch(png,g.crop,edited.png,g.child,{returnRect:window})
    const raw=await sharp(out.candidate).removeAlpha().raw().toBuffer()
    reference??=raw
    let delta=0, outside=0, fromSource=0
    for (let px=0;px<w*h;px++) {
      const i=3*px
      if (raw.readUIntBE(i,3)!==reference.readUIntBE(i,3)) delta++
      if (raw.readUIntBE(i,3)===data.readUIntBE(i,3)) continue
      fromSource++
      const x=px%w-c.left,y=Math.floor(px/w)-c.top
      if (x<left || x>=right || y<r.top || y>=r.top+r.height) outside++
    }
    assert.equal(outside,0)
    windows.push({left,right,clearance:g.child.left-left,fromSource,delta,outside,usable:out.usable})
  }
  assert.deepEqual(windows.slice(0,3).map(x=>x.delta),[0,0,0])
  assert.ok(windows[3].delta>0)
  return {windows,source:"catalog-v13-synthetic-pixels",crop:c,target:g.child,old:g.parentReturnRect,returned:r,relative,editable,changedInside,changedOutside,unchangedMatches:true}
}
geometric().then(x=>console.log(JSON.stringify({...x,networkAttempts:netCalls},null,2))).catch(e=>{console.error(String(e.message).split("\n")[0].slice(0,120));process.exitCode=1})

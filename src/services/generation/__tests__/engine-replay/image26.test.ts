import { placementReferences26, type SelectionApproval } from '../../decision-replay/placement26';
import { progressIdentity26, recoverIdentity26, type Recovery26 } from '../../decision-replay/identity-loss26';
import type { InitialLoss, InvestigatedLoss } from '@/domain/generation/planner/identity-loss26';
import { normalizeBoardWizardIdentity } from '../../board-wizard-identity';
import { buyLocalPatch, LOCAL_PATCH_PHOTO_REFERENCE_MODE, LOCAL_PATCH_SUNBURST_IMAGE_POLICY } from '@/infra/generation/openai-local-patch';
import { duplicates } from '@/domain/generation/planner/evidence';
import { beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { CROP26, IDENTITY26, IMAGE26, identity26Route, kingdomRelease26, usage26, type Image26Scope } from '@/domain/generation/planner/image26';
import type { WorldBudgetRequest } from '@/domain/generation/world-budget';
import type { CharacterInput } from '@/infra/generation/types';
import { prepare26 } from '@/infra/generation/decision-replay/identity26';
import { acquireIdentity26, type Identity26Boundary } from '../../decision-replay/identity26';
import type { RetainedPurchase } from '../../paid-operation';

let atlas: Buffer, input: CharacterInput, s: Image26Scope;
beforeAll(async () => {
  atlas = await sharp({ create: { width: 1024, height: 1024, background: '#549ED0', channels: 3 } }).png().toBuffer();
  const original = await sharp({ create: { width: 320, height: 270, background: '#ffcc99', channels: 3 } }).png().toBuffer();
  const hash = createHash('sha256').update(atlas).digest('hex');
  s = { source: 'synthetic', trial: 'authorized-copy', worldId: 'synthetic-1', epoch: 9, world: 'journey', level: 'detectives',
    version: 13, verified: true, permitted: true, modelAvailable: true, identityPin: IDENTITY26.version, identityModel: IMAGE26,
    artworkPin: IMAGE26, catalog: 'c'.repeat(64), atlas: hash, prior: null };
  input = { originalPhoto: original, styleRef: atlas, mimeType: 'image/png', childName: 'fixture-never-send-this',
    ageYears: 8, crop: { x: 0, y: 0, w: .7, h: .83 }, qaStyleContract: { version: IDENTITY26.style,
      catalogSha256: s.catalog, atlasSha256: s.atlas } };
});
const usage = { input_tokens: 103, output_tokens: 11, total_tokens: 114, input_tokens_details: { text_tokens: 3, image_tokens: 100 } };
const times = { checkAt: 90, deadline: 180 };
const reply = (replace = {}) => new Response(JSON.stringify({ model: IMAGE26, usage, data: [{ b64_json: atlas.toString('base64') }],
  ...replace }), { headers: { 'x-request-id': 'req-test-receipt' } });
function setup(answer = () => reply()) {
  let receipt: RetainedPurchase | null = null, request: WorldBudgetRequest | null = null, issued = false, binding = '';
  const calls: string[] = [];
  const deps: Identity26Boundary = {
    client: { kind: 'offline', async edit(endpoint, data) {
      if (endpoint !== '/v1/images/edits') throw Error('endpoint');
      calls.push(data); return answer();
    } },
    now: () => 1, current: async () => true, markUnknownIfPending: async () => {},
    gate: { prepare: async i => { binding = i.operationFingerprint; },
      read: async i => !binding ? 'ABSENT' : binding !== i.operationFingerprint ? 'MISMATCH' : issued ? 'ISSUED' : 'PREPARED',
      issue: async () => { if (issued) return false; return issued = true; }, close: async () => false },
    store: { put: async (_w, _k, r) => { receipt = r; }, get: async () => receipt },
    ledger: { readRequest: async () => request, reserve: async (_w, i) => {
      if (request) return { acquired: false };
      request = { ...i, state: 'pending', origin: 'reserved', unknownReasons: [], conflicts: [] };
      return { acquired: true };
    }, settle: async (_w, _k, evidence) => { request = { ...request!, evidence, state: 'settled' }; },
    markUnknown: async (_w, _k, reason) => { request = { ...request!, state: 'unknown', unknownReasons: [reason] }; } },
  };
  return { deps, calls, row: () => request };
}
describe('isolated 2.6 character acquisition', () => {
  it.each(['journey','kingdom'] as const)('pins three source inputs, current sheet and ledger in %s', async world => {
    const h = setup(), ctx = { ...s, world, kingdomRelease: kingdomRelease26(world, s.level) };
    const first = await acquireIdentity26(h.deps, ctx, input, times);
    expect(first.kind).toBe('CANDIDATE');
    if (first.kind !== 'CANDIDATE') throw Error('missing candidate');
    expect(first.character.costCents).toBe(.1145);
    expect(first.character.model).toBe(IMAGE26);
    expect((await sharp(first.character.avatarPng).metadata()).width).toBe(first.character.avatarWidth);
    const data = JSON.parse(h.calls[0]!);
    expect(data).toMatchObject({ model: IMAGE26, quality: 'medium', complexity: 'high', output_format: 'png', store: false, n: 1 });
    expect(data.images).toHaveLength(3);
    expect(data.images[0]).not.toEqual(data.images[2]);
    expect(h.calls[0]).not.toContain(input.childName);
    expect(data.previous_request_id).toBeUndefined();
    expect(data.input_fidelity).toBeUndefined();
    expect(await acquireIdentity26(h.deps, ctx, input, times)).toMatchObject({ kind: 'CANDIDATE', replayed: true });
    expect(await acquireIdentity26(h.deps, ctx, { ...input, ageYears: 7 }, times)).toMatchObject({ kind: 'fault' });
    expect(h.calls).toHaveLength(1);
    expect(h.row()).toMatchObject({ state: 'settled', evidence: { amountMicroUsd: 1145, model: IMAGE26 } });
  });
  it('reuses an approved V1 reference without raw input or a generation call', async () => {
    const h = setup();
    const prior = { approved: true, owner: s.worldId, fingerprint: 'a'.repeat(64), originalModel: 'gpt-image-2', reachable: true };
    expect(await acquireIdentity26(h.deps, { ...s, prior, modelAvailable: false }, null, times)).toEqual({ kind: 'REUSE', source: prior.fingerprint });
    expect(identity26Route({ ...s, prior: { ...prior, owner: 'elsewhere' } })).toBe('FAULT');
    expect(identity26Route({ ...s, prior: { ...prior, reachable: false } })).toBe('FAULT');
    expect(h.calls).toHaveLength(0);
  });
  it.each([{ verified: false }, { modelAvailable: false }, { permitted: false }, { version: 12 },
    { artworkPin: 'gpt-image-2' }, { identityModel: 'gpt-image-2' }, { identityModel: 'gpt-image-2.6-flare' },
    { world: 'kingdom' as const }, { identityPin: 'old' }])('blocks incompatible dispatch %j', patch => {
    expect(identity26Route({ ...s, ...patch })).toBe('STOP');
  });
  it('refuses a changed style atlas before dispatch', async () => {
    await expect(prepare26(s, { ...input, styleRef: input.originalPhoto })).rejects.toThrow('ATLAS');
  });
  it.each([() => reply({ model: 'gpt-image-2' }), () => reply({ usage: null }),
    () => reply({ usage: { ...usage, input_tokens: 123 } }), () => new Response('{'), () => new Response('', { status: 503 })])
  ('retains exposure across malformed or disputed replies', async answer => {
    const h = setup(answer);
    for (let n = 0; n < 2; n++) expect((await acquireIdentity26(h.deps, s, input, times)).kind).not.toBe('CANDIDATE');
    expect(h.calls).toHaveLength(1);
    expect(h.row()).toMatchObject({ state: 'unknown', reserveMicroUsd: 500000 });
  });
  it('ends an unpriced inquiry with one service action and leaves the hold intact', async () => {
    const h = setup(() => reply({ usage: null }));
    let clock = 1, closures = 0;
    h.deps.now = () => clock;
    h.deps.gate.close = async (_, digest) => { closures++; return digest?.length === 64; };
    expect(await acquireIdentity26(h.deps, s, input, times)).toMatchObject({ kind: 'wait', checkAt: 90 });
    clock = 180;
    expect(await acquireIdentity26(h.deps, s, input, times)).toEqual({ kind: 'service', reason: 'UNPRICED_RETAINED' });
    expect(h.calls).toHaveLength(1);
    expect(closures).toBe(1);
    expect(h.row()?.state).toBe('unknown');
  });
  it('binds a real usage record without inventing pixels or repurchasing after a restart', async () => {
    const h = setup(() => reply({ data: [] }));
    for (let i=0;i<2;i++) expect(await acquireIdentity26(h.deps,s,input,times)).toEqual({kind:'MISSING_PIXELS'});
    expect(h.row()).toMatchObject({ state:'settled', evidence:{amountMicroUsd:1145} });
    expect(h.calls).toHaveLength(1);
  });
  it('bounds a stalled request and a stalled body, even when the client ignores cancellation', async () => {
    for (const body of [false,true]) {
      const prepared=await prepare26(s,input);
      const controller=new AbortController();
      const call=prepared.send({kind:'offline',edit: async () => body ?
        new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([123])); } })) :
        new Promise<Response>(()=>{}) },controller.signal);
      setTimeout(()=>controller.abort(),25);
      await expect(call).rejects.toThrow(body ? 'BODY_INTERRUPTED' : 'TRANSPORT');
      await expect(prepared.send(setup().deps.client,new AbortController().signal)).rejects.toThrow('NO_GRANT');
    }
  });
  it('charges an unusable sheet once without making it a candidate', async () => {
    const h = setup(() => reply({ data: [{ b64_json: input.originalPhoto.toString('base64') }] }));
    expect(await acquireIdentity26(h.deps, s, input, times)).toMatchObject({kind: 'REJECTED_SHEET'});
    expect(h.row()?.state).toBe('settled');
    expect(h.calls).toHaveLength(1);
  });
  it('does not assume a cache discount, overflow or a partial bill', () => {
    expect(usage26(usage)?.amountMicroUsd).toBe(1145);
    expect(usage26({ ...usage, output_tokens: 1e16 })).toBeNull();
    expect(usage26({ ...usage, input_tokens_details: {} })).toBeNull();
  });
});

const secondReply = (status = {}, id = 'req-loss-test-2') => {
  const body = reply(status);
  body.headers.set('x-request-id', id);
  return body;
};
function testRecovery(firstAnswer = () => reply({data:[]}), secondAnswer = () => secondReply()) {
  const first=setup(firstAnswer), next=setup(secondAnswer);
  let clock=120, investigated=0;
  const forKey=(k:string)=>k==='offline-v2:identity:2' ? next.deps : first.deps;
  const state={ mutable:{} as Partial<InvestigatedLoss>, allow:true };
  const deps:Recovery26={
    ...first.deps, now:()=>clock, client:next.deps.client,
    gate:{ ...next.deps.gate, read:i=>forKey(i.requestKey).gate.read(i) },
    ledger:{ ...next.deps.ledger, readRequest:(w,k)=>forKey(k).ledger.readRequest(w,k) },
    store:{ ...next.deps.store, get:(w,k)=>forKey(k).store.get(w,k) },
    async investigation(p:InitialLoss) {
      investigated++;
      return {review:{...p,decision:'confirmed-unrecoverable',expires:300,permit:'scoped-recovery',
        settled:p.billed,reserved:150000,protected:5100000,ceiling:6000000,maximum:500000,
        replaceOnce:true,...state.mutable},checkAt:210,deadline:330};
    },
    async reserveReplacement(proof,g,i) {
      if (!state.allow || i.epoch!==proof.epoch || g.review.receipt!==proof.receipt) return false;
      return (await next.deps.ledger.reserve(i.worldId,i)).acquired ||
        next.row()?.operationFingerprint===i.operationFingerprint;
    },
  };
  return { deps,first,next,state,clock:(t:number)=>{clock=t;},lookups:()=>investigated,
    start:()=>acquireIdentity26(first.deps,s,input,times),
    recover:()=>recoverIdentity26(deps,s,input,times) };
}
describe('2.6 recovery on independent evidence',()=>{
  it('follows a known empty completion automatically on restart but never retries a refusal',async()=>{
    for (const refused of [false,true]) {
      const h=testRecovery(()=>reply(refused?{refusal:'no'}:{data:[]}));
      await h.start();
      const r=await progressIdentity26(h.deps,s,input,times);
      expect(r.kind).toBe(refused?'SAFETY_REFUSAL':'CANDIDATE');
      expect(h.lookups()).toBe(refused?0:1);
      expect(h.next.calls).toHaveLength(refused?0:1);
      expect(h.first.calls).toHaveLength(1);
    }
  });
  it('replays the single approved replacement and keeps both charges separate',async()=>{
    const h=testRecovery();
    expect(await h.start()).toEqual({kind:'MISSING_PIXELS'});
    expect(await h.recover()).toMatchObject({kind:'CANDIDATE',replayed:false});
    expect(await h.recover()).toMatchObject({kind:'CANDIDATE',replayed:true});
    expect(h.next.calls).toEqual(h.first.calls);
    expect(h.next.calls).toHaveLength(1);
    expect(h.next.row()?.operationFingerprint).not.toEqual(h.first.row()?.operationFingerprint);
    expect(h.first.row()).toMatchObject({state:'settled',evidence:{amountMicroUsd:1145,providerRequestId:'req-test-receipt'}});
    expect(h.next.row()).toMatchObject({state:'settled',evidence:{amountMicroUsd:1145,providerRequestId:'req-loss-test-2'}});
    h.state.mutable={decision:'refused'};
    expect(await h.recover()).toMatchObject({kind:'STOP'});
    expect(h.next.calls).toHaveLength(1);
  });
  it.each([ {decision:'unknown'},{decision:'refused'},{decision:'recovered'},{replaceOnce:false},
    {maximum:0},{maximum:500001},{ceiling:6000001},{reserved:600000},{protected:5450000},
    {world:'another'},{epoch:2},{operation:'other'},{receipt:'other'},{billed:1},{payload:'a'.repeat(64)},{expires:120}
  ] as const)('does not spend with an ineligible loss decision %j',async tweak=>{
    const h=testRecovery();
    h.state.mutable=tweak;
    await h.start();
    expect(['STOP','FAULT']).toContain((await h.recover()).kind);
    expect(h.next.calls).toHaveLength(0);
  });
  it('rechecks authority and accepts no stale first binding at dispatch',async()=>{
    const h=testRecovery();
    await h.start();
    h.state.allow=false;
    expect(await h.recover()).toEqual({kind:'STOP'});
    expect(await recoverIdentity26(h.deps,s,{...input,ageYears:9},times)).toEqual({kind:'FAULT'});
    expect(h.next.calls).toHaveLength(0);
    expect(h.next.row()).toBeNull();
  });
  it('holds an unverified receipt without using it to pay for a second sheet',async()=>{
    const h=testRecovery(()=>secondReply({data:[]},'invalid-format'));
    expect(await h.start()).toMatchObject({kind:'wait'});
    expect(h.first.row()?.state).toBe('unknown');
    expect(await h.recover()).toEqual({kind:'FAULT'});
    expect(h.next.calls).toHaveLength(0);
  });
  it('requires proof after losing a reply',async()=>{
    const h=testRecovery(()=>new Response('{'));
    await h.start();
    expect(h.first.row()?.state).toBe('unknown');
    expect(await h.recover()).toEqual({kind:'FAULT'});
    expect(h.next.calls).toHaveLength(0);
    expect(h.lookups()).toBe(0);
  });
  it.each([{refusal:'blocked'}, {data:[{refusal:'blocked'}]}, {status:'refused',data:[]},
    {status:'incomplete',data:[]}, {data:[{}]}, {data:[], warning:'unavailable'},
    {data:'invalid'}, {quality:'low'}, {size:'1x1'}])
    ('preserves a charge without treating %j as an empty completion',async patch=>{
      const h=testRecovery(()=>reply(patch));
      const r=await h.start();
      expect(['MISSING_PIXELS','SAFETY_REFUSAL']).toContain(r.kind);
      expect(h.first.row()?.state).toBe('settled');
      expect(await h.recover()).toEqual({kind:'STOP'});
      expect(h.lookups()).toBe(0);
      expect(h.next.calls).toHaveLength(0);
    });
  it('cannot obtain a third purchase after an empty second receipt',async()=>{
    const h=testRecovery(undefined,()=>secondReply({data:[]}));
    await h.start();
    for(let n=0;n<2;n++) expect(await h.recover()).toEqual({kind:'EXHAUSTED'});
    expect(h.next.calls).toHaveLength(1);
  });
  it('refuses a repeated provider receipt even with independent keys',async()=>{
    const h=testRecovery(undefined,()=>secondReply({},'req-test-receipt'));
    await h.start();
    expect(await h.recover()).toEqual({kind:'FAULT'});
    expect(h.next.calls).toHaveLength(1);
  });
  it('keeps a second lost response pending without freeing a hold or dispatching twice',async()=>{
    const h=testRecovery(undefined,()=>new Response('{"data"'));
    await h.start();
    expect(await h.recover()).toMatchObject({kind:'wait',checkAt:210});
    h.clock(225);
    expect(await h.recover()).toMatchObject({kind:'wait',checkAt:330});
    expect(h.next.row()).toMatchObject({state:'unknown',reserveMicroUsd:500000});
    expect(h.next.calls).toHaveLength(1);
  });
});

describe('image reply boundaries and transfer to the existing painter',()=>{
  it('rejects escaped duplicate amounts and partial HTTP bodies with no resubmission', async()=>{
    const body=await reply().text();
    const ambiguous=body.replace('"output_tokens":11','"output_\\u0074okens":12,"output_tokens":11');
    expect(duplicates(ambiguous)).toBe(true);
    for (const answer of [()=>new Response(ambiguous,{headers:{'x-request-id':'req-ambiguous'}}),
      ()=>new Response(body,{status:206,headers:{'x-request-id':'req-partial'}})]) {
      const h=setup(answer);
      for (let i=0;i<2;i++) expect((await acquireIdentity26(h.deps,s,input,times)).kind).toBe('wait');
      expect(h.row()?.state).toBe('unknown');
      expect(h.calls).toHaveLength(1);
    }
    const sample={data:[{image:'a'.repeat(4*1024*1024)},{image:'quoted "key": {braces}'}]};
    expect(duplicates(JSON.stringify(sample))).toBe(false);
  });
  it.each([['explorers',13],['detectives',12]] as const)('refuses the other family for %s before sending',async(level,version)=>{
    const h=setup();
    for(const world of ['journey','kingdom'] as const){
      const ctx={...s,world,level,version,kingdomRelease:kingdomRelease26(world,level)};
      expect((await acquireIdentity26(h.deps,ctx,input,times)).kind).toBe('STOP');
    }
    expect(h.calls).toHaveLength(0);
    expect(h.row()).toBeNull();
  });
  it.each(['journey','kingdom'] as const)('rejects a v8 seal on %s Explorers before creation or reuse', async world => {
    const h = setup(), family = { ...s, world, level: 'explorers' as const, version: 12 };
    expect(identity26Route(family)).toBe('CREATE');
    const wrong = { ...family, kingdomRelease: 'kingdom-generation/v8' };
    const prior = { approved: true, owner: s.worldId, fingerprint: 'b'.repeat(64), originalModel: IMAGE26, reachable: true };
    expect(await acquireIdentity26(h.deps, wrong, input, times)).toEqual({ kind: 'STOP' });
    expect(await acquireIdentity26(h.deps, { ...wrong, prior }, null, times)).toEqual({ kind: 'STOP' });
    expect(h.calls).toHaveLength(0);
    expect(h.row()).toBeNull();
  });
  it.each([['journey','explorers'],['journey','detectives'],['kingdom','explorers'],['kingdom','detectives']] as const)
    ('hands a synthetic sheet to the real wizard normalizer and the Sunburst painter for %s / %s', async(world,level)=>{
      const h=setup();
      const scope={...s,world,level,version:level==='explorers'?12:13,kingdomRelease:kingdomRelease26(world,level)};
      const result=await acquireIdentity26(h.deps,scope,input,times);
      if (result.kind!=='CANDIDATE') throw Error('missing test sheet');
      // This is an adapter compatibility check, not a likeness or publication decision.
      const portrait=await normalizeBoardWizardIdentity(result.character.sheetPng);
      expect(portrait.sourceSha256).toBe(createHash('sha256').update(result.character.sheetPng).digest('hex'));
      expect((await sharp(portrait.png).metadata()).width).toBe(512);
      const block=(width:number,height:number,background:string)=>sharp({create:{width,height,channels:4,background}}).png();
      const stylePng=await block(512,768,'#708090').toBuffer();
      const hole=await block(252,500,'#ffffff').toBuffer();
      const maskPng=await block(512,768,'#000000').composite([{input:hole,left:130,top:150,blend:'dest-out'}]).toBuffer();
      const painted=await block(768,1152,'#defabc').toBuffer();
      const sent:FormData[]=[];
      const painting=await buyLocalPatch('offline-placeholder',{
        worldId:s.worldId, requestKey:'offline-v2:placement:1', prompt:'Synthetic placement.',
        stylePng,identityPng:portrait.png,maskPng,referenceMode:LOCAL_PATCH_PHOTO_REFERENCE_MODE,
        subjectPhotoPng:input.originalPhoto,subjectQuality:'high',
      },{policy:LOCAL_PATCH_SUNBURST_IMAGE_POLICY,fetchOnce:async(_url,init)=>{
        sent.push(init?.body as FormData);
        return secondReply({data:[{b64_json:painted.toString('base64')}],quality:'high'},'req-synthetic-painter');
      }});
      expect(sent).toHaveLength(1);
      const form=sent[0]!;
      expect(form.get('model')).toBe(IMAGE26);
      expect(form.get('quality')).toBe('high');
      expect(form.get('complexity')).toBe('low');
      expect(form.getAll('image[]')).toHaveLength(3);
      expect(Buffer.from(await (form.get('mask') as Blob).arrayBuffer()).equals(maskPng)).toBe(true);
      expect(painting.rejected).toBeNull();
      expect(painting.evidence?.model).toBe(IMAGE26);
      expect(painting.png).not.toBeNull();
      expect(h.calls).toHaveLength(1);
    });
});

// This fixture contains only colored rectangles. The red border must never
// reach the wire, even if a renewed worker is reconstructing an old request.
const digest26 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const grant26 = { environment:'offline', project:'lab', endpoint:IDENTITY26.endpoint, model:IMAGE26,
  background:false,store:false,files:false,tools:false,data:'synthetic' as const,validFrom:0,
  validUntil:200,ownerApproval:'fixture',version:'crop-1',zdr:false,retirement:null };
const authority26 = async () => ({ credentialProject:'lab',grants:[grant26],now:10 });
const authClient = (deps: Identity26Boundary) => ({...deps.client,authority:authority26});
async function redBorder26() {
  const block = (width:number, background:string) => sharp({create:{width,height:width,channels:3,background}}).png();
  const center = await block(128,'#008800').toBuffer();
  const originalPhoto = await block(256,'#ee0022').composite([{input:center,top:64,left:64}]).toBuffer();
  const expected = await block(1024,'#008800').toBuffer();
  const crop = { x:.25,y:.25,w:.5,h:.5 };
  const selection = {worldId:s.worldId,epoch:s.epoch,...crop,sourceSha256:digest26(originalPhoto),
    normalizedSha256:digest26(expected),ageYears:8,safety:'pass' as const,completeFace:true as const,
    faces:1 as const,project:'lab',grantVersion:'crop-1'};
  const scope = {...s,identityPin:CROP26.version,selection};
  const frame = {...input,originalPhoto,crop,qaStyleContract:{...input.qaStyleContract!,version:CROP26.style}};
  return {scope,frame,expected};
}
describe('synthetic crop-only 2.6 authorization and acquisition',()=>{
  it.each(['journey','kingdom'] as const)('routes only the approved region and atlas for %s',async world=>{
    const f=await redBorder26();
    for (const level of ['explorers','detectives'] as const) {
      const scope={...f.scope,world,level,version:level==='explorers'?12:13,
        kingdomRelease:kingdomRelease26(world,level)};
      const h=setup(), deps={...h.deps,client:authClient(h.deps)};
      expect(await acquireIdentity26(deps,scope,f.frame,times)).toMatchObject({kind:'CANDIDATE',replayed:false});
      expect(await acquireIdentity26(deps,scope,f.frame,times)).toMatchObject({kind:'CANDIDATE',replayed:true});
      expect(h.calls).toHaveLength(1);
      const sent=JSON.parse(h.calls[0]!);
      expect(sent.images).toHaveLength(2);
      expect(sent.images.map((im:{image_url:string})=>digest26(Buffer.from(im.image_url.split(',')[1]!, 'base64'))))
        .toEqual([digest26(f.expected),digest26(atlas)]);
      expect(sent.model).toBe(IMAGE26);
      expect(sent.prompt).not.toMatch(/image 3|original photograph/i);
      expect(h.calls[0]!.includes(f.frame.originalPhoto.toString('base64'))).toBe(false);
      expect(h.calls[0]).not.toContain(input.childName);
      const changed={...scope,selection:{...scope.selection,grantVersion:'crop-2'}};
      expect(await acquireIdentity26(deps,changed,f.frame,times)).toMatchObject({kind:'fault'});
      expect(h.calls).toHaveLength(1);
    }
  });
  it('keeps the same approved crop through the wizard normalizer and actual painter adapter',async()=>{
    const {scope,frame,expected}=await redBorder26(), h=setup();
    const result=await acquireIdentity26({...h.deps,client:authClient(h.deps)},scope,frame,times);
    if (result.kind!=='CANDIDATE') throw Error('expected fixture sheet');
    const sheet=result.character.sheetPng;
    const current=async (binding:SelectionApproval)=>binding.operation===result.fingerprint &&
      binding.sheetSha256===digest26(sheet) && binding.selectionSha256===digest26(expected) &&
      binding.worldId===s.worldId && binding.epoch===s.epoch && binding.policy==='crop-1';
    const read=(candidate:Buffer,check=current)=>placementReferences26(scope,frame,candidate,result.fingerprint,check);
    expect((await read(expected)).kind).toBe('STOP');
    let valid=true;
    expect((await read(sheet,async()=>{const prior=valid;valid=false;return prior})).kind).toBe('STOP');
    expect((await read(sheet,async()=>{throw Error('read failed')})).kind).toBe('FAULT');
    const picked=await read(sheet);
    if (picked.kind!=='READY') throw Error('expected valid approval');
    expect(digest26(picked.references.subjectPhotoPng)).toBe(digest26(expected));
    const block=(width:number,height:number,background:string)=>sharp({create:{width,height,channels:4,background}}).png();
    const stylePng=await block(512,768,'#708090').toBuffer();
    const hole=await block(252,500,'#ffffff').toBuffer();
    const maskPng=await block(512,768,'#000000').composite([{input:hole,left:130,top:150,blend:'dest-out'}]).toBuffer();
    const painted=await block(768,1152,'#defabc').toBuffer();
    const sent:FormData[]=[];
    const out=await buyLocalPatch('offline-placeholder',{worldId:scope.worldId,
      requestKey:'offline-v2:placement:1',prompt:'Synthetic placement.',stylePng,maskPng,...picked.references},
      {policy:LOCAL_PATCH_SUNBURST_IMAGE_POLICY,fetchOnce:async(_url,init)=>{
        sent.push(init!.body as FormData);
        return secondReply({data:[{b64_json:painted.toString('base64')}],quality:'high'},'req-synthetic-painter');
      }});
    expect(out.rejected).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.get('model')).toBe(IMAGE26);
    const all=sent[0]!.getAll('image[]') as Blob[];
    expect(all).toHaveLength(3);
    const hashes=await Promise.all(all.map(async b=>digest26(Buffer.from(await b.arrayBuffer()))));
    expect(hashes).toContain(digest26(expected));
    expect(hashes).not.toContain(digest26(frame.originalPhoto));
  });
  it('never retries a crop with the full original, including after empty paid output',async()=>{
    const f=await redBorder26(), h=testRecovery();
    const first={...h.first.deps,client:authClient(h.first.deps)};
    const resumed={...h.deps,client:authClient(h.deps)};
    expect(await acquireIdentity26(first,f.scope,f.frame,times)).toEqual({kind:'MISSING_PIXELS'});
    expect(await progressIdentity26(h.deps,f.scope,f.frame,times)).toEqual({kind:'STOP'});
    expect(h.next.row()).toBeNull();
    expect(await progressIdentity26(resumed,f.scope,f.frame,times)).toMatchObject({kind:'CANDIDATE'});
    expect(await progressIdentity26(resumed,f.scope,f.frame,times)).toMatchObject({kind:'CANDIDATE',replayed:true});
    expect(h.next.calls).toEqual(h.first.calls);
    expect(h.next.calls).toHaveLength(1);
    expect(JSON.parse(h.next.calls[0]!).images).toHaveLength(2);
  });
  it('blocks missing, stale, unsafe or incomplete selection before any new reservation',async()=>{
    const f=await redBorder26(),h=setup(),r=f.scope.selection;
    const deps={...h.deps,client:authClient(h.deps)};
    for (const change of [{w:0},{w:1,h:1,x:0,y:0},{x:-.1},{x:.51},{h:NaN},{worldId:'stale'},{epoch:r.epoch+1},
      {ageYears:55},{grantVersion:''},{project:''},{safety:'unknown'},{faces:2},{completeFace:false}]) {
      const selection={...r,...change} as typeof r;
      expect(await acquireIdentity26(deps,{...f.scope,selection},f.frame,times)).toEqual({kind:'STOP'});
    }
    for(const scope of [{...f.scope,selection:undefined},{...s,selection:r}])
      expect(await acquireIdentity26(deps,scope,f.frame,times)).toEqual({kind:'STOP'});
    for (const changed of [{...f.frame,ageYears:9},{...f.frame,crop:null},{...f.frame,originalPhoto:atlas},
      {...f.frame,crop:{...f.frame.crop,x:.2}},{...f.frame,qaStyleContract:input.qaStyleContract}])
      expect(await acquireIdentity26(deps,f.scope,changed,times)).toEqual({kind:'FAULT',reason:'IDENTITY_INPUT_UNVERIFIED'});
    await expect(prepare26({...f.scope,selection:{...r,normalizedSha256:s.atlas}}, f.frame)).rejects.toThrow('SELECTION_CHANGED');
    expect(h.calls).toHaveLength(0);
    expect(h.row()).toBeNull();
  });
  it('requires the exact provider project, endpoint, contract and validity before reserving',async()=>{
    const f=await redBorder26(),h=setup();
    const base=await authority26();
    for (const response of [{...base,credentialProject:'another'}, {...base,grants:[]},
      {...base,grants:[grant26,grant26]}, {...base,now:200},
      ...[{model:'gpt-image-2'}, {version:'old'}, {endpoint:'/wrong'}, {tools:true},
        {files:true},{store:true},{background:true}].map(v=>({...base,grants:[{...grant26,...v}]}))]) {
      const deps={...h.deps,client:{...h.deps.client,authority:async()=>response}};
      expect(await acquireIdentity26(deps,f.scope,f.frame,times)).toEqual({kind:'STOP'});
    }
    expect(h.calls).toHaveLength(0);
    expect(h.row()).toBeNull();
  });
  it('rechecks expiry at handoff, never sends after revocation and never buys anew',async()=>{
    const f=await redBorder26(),h=setup();
    let reads=0;
    const deps={...h.deps,client:{...h.deps.client,authority:async()=>({...await authority26(),now:++reads===1?1:201})}};
    expect(await acquireIdentity26(deps,f.scope,f.frame,times)).toMatchObject({kind:'wait'});
    expect(h.row()?.state).toBe('unknown');
    expect(await acquireIdentity26({...deps,client:authClient(h.deps)},f.scope,f.frame,times)).toMatchObject({kind:'wait'});
    expect(h.calls).toHaveLength(0);
  });
});

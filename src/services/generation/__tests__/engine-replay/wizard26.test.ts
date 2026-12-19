import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CROP26, IDENTITY26, IMAGE26 } from '@/domain/generation/planner/image26';
import { progressWizard26, wizard26Scope, type Wizard26Facts } from '../../decision-replay/wizard26';
import { makeWizard26 } from './wizard26-fixture';

type Seed = Awaited<ReturnType<typeof makeWizard26>>;
const run = (h: Seed) => progressWizard26(h.deps, h.facts.game.id, h.times);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('new synthetic wizard orders through the guarded identity service', () => {
  it.each([['journey','explorers'], ['journey','detectives'], ['kingdom','explorers'], ['kingdom','detectives']] as const)
    ('binds the paid %s / %s route and replays one retained candidate', async (world, level) => {
      const h = await makeWizard26(world, level), g = h.facts.game;
      const scope = wizard26Scope(h.facts, g.id);
      expect(scope).toMatchObject({
        world, level, version: level === 'explorers' ? 12 : 13, identityPin: CROP26.version,
        worldId: g.id, verified: true, permitted: true, artworkPin: IMAGE26, identityModel: IMAGE26,
      });
      if (world === 'kingdom' && level === 'detectives') {
        expect(scope?.kingdomRelease).toBe('kingdom-generation/v8');
      } else {
        expect(h.facts.pin).not.toHaveProperty('kingdomRelease');
        expect(scope).not.toHaveProperty('kingdomRelease');
      }
      const result = await run(h);
      expect(result).toMatchObject({ kind: 'CANDIDATE', replayed: false });
      if (result.kind !== 'CANDIDATE') throw Error('missing candidate');
      expect(result.character.sheetPng.equals(h.sheet)).toBe(true);
      const request = JSON.parse(h.calls[0]!);
      expect(request).toMatchObject({ model: IMAGE26, store: false, n: 1, quality: 'medium', complexity: 'high' });
      expect(request.images.map((item: {image_url:string}) => sha(Buffer.from(item.image_url.split(',')[1]!, 'base64'))))
        .toEqual([sha(h.normalized), h.facts.pin.atlas]);
      expect(h.calls[0]).not.toContain(h.input.originalPhoto.toString('base64'));
      expect(h.calls[0]).not.toContain(g.ownerId);
      expect(h.calls[0]).not.toContain(g.orders[0]!.id);
      expect(await run(h)).toMatchObject({ kind: 'CANDIDATE', replayed: true, fingerprint: result.fingerprint });
      expect(h.calls).toHaveLength(1);
      expect((await h.ledger.audit(g.id)).committedMicroUsd).toBe(0);
      expect([...h.claims.values()].map(x => x.intent.worldId)).toEqual([g.id + ':board-wizard']);
      expect([...h.retained.values()].map(x => x.worldId)).toEqual([g.id + ':board-wizard']);
      expect(await h.ledger.audit(g.id + ':board-wizard')).toMatchObject({ settledMicroUsd: 1145, reservedMicroUsd: 0 });
    });

  const invalid: [string, (f: Wizard26Facts) => void][] = [
    ['redirect without webhook', f => { f.game.orders[0]!.events = []; }],
    ['duplicate webhook', f => { const events = f.game.orders[0]!.events; events.push(events[0]!); }],
    ['different order', f => { f.game.orders[0]!.events[0]!.orderId = 'other'; }],
    ['ambiguous sale', f => { f.game.orders.push(f.game.orders[0]!); }],
    ['unknown payment ID', f => { f.game.orders[0]!.providerPaymentId = null; }],
    ['other accounting provider', f => { f.game.orders[0]!.provider = 'payplus'; }],
    ['mismatched amount', f => { f.game.orders[0]!.amountAgorot++; }],
    ['mismatched currency', f => { f.game.orders[0]!.currency = 'USD'; }],
    ['ambiguous payload', f => {
      const e = f.game.orders[0]!.events[0]!;
      e.payloadJson = '{"kind":"FAILED",' + e.payloadJson.slice(1);
    }],
    ['refunded order', f => { f.game.orders[0]!.refundedAt = new Date(); }],
    ['foreign owner', f => { f.game.orders[0]!.userId = 'other'; }],
    ['foreign child', f => { f.game.childProfile!.ownerId = 'other'; }],
    ['deleted game', f => { f.game.deletedAt = new Date(); }],
    ['historical game', f => { f.game.searchLevel = null; }],
    ['wrong style', f => { f.game.styleVersion = 'collage-v1'; }],
    ['changed level', f => { f.game.searchLevel = 'explorers'; }],
    ['foreign world', f => { f.pin.world = 'kingdom'; f.pin.kingdomRelease = 'kingdom-generation/v8'; }],
    ['missing board', f => { f.game.scenes.pop(); }],
    ['duplicate board', f => { f.game.scenes[1]!.sceneSlug = f.game.scenes[0]!.sceneSlug; }],
    ['reordered board', f => { f.game.scenes.reverse(); }],
    ['foreign board owner', f => { f.game.scenes[4]!.gameId = 'other'; }],
    ['changed scene version', f => { f.game.scenes[4]!.sceneVersion = 12; }],
    ['foreign catalog', f => { f.pin.catalog = '0'.repeat(64); }],
    ['unexpected kingdom pin', f => { f.pin.kingdomRelease = 'kingdom-generation/v8'; }],
    ['not authorized', f => { f.permitted = false; }],
    ['unapproved changes', f => { f.pin.allowedChanges = [CROP26.version, 'new-model']; }],
    ['forbidden three-input model', f => { f.pin.identityPin = IDENTITY26.version; }],
    ['V1 identity', f => { f.pin.identityModel = 'gpt-image-2'; }],
    ['V1 painter', f => { f.pin.artworkPin = 'gpt-image-2'; }],
    ['model unavailable', f => { f.modelAvailable = false; }],
    ['no approved selection', f => { f.selection = null; }],
    ['stale authorization', f => { f.epoch++; }],
    ['unsafe age', f => { f.game.childProfile!.ageYears = 3; }],
    ['changed box', f => { f.game.childProfile!.photoCropJson = '{"x":0,"y":0,"w":1,"h":1}'; }],
    ['non-private source', f => { f.asset.visibility = 'GAME'; }],
    ['existing identity lost its approval', f => { f.game.childProfile!.identityAssetId = 'existing'; }],
  ];
  it.each(invalid)('stops before asset access or reservation for %s', async (_name, change) => {
    const h = await makeWizard26();
    change(h.facts);
    expect(await run(h)).toEqual({ kind: 'STOP' });
    expect(h.reads).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
    expect(h.claims.size).toBe(0);
    expect((await h.ledger.audit(h.facts.game.id + ':board-wizard')).committedMicroUsd).toBe(0);
  });

  it.each(['kingdom', 'journey'] as const)('rejects a Kingdom v8 release on %s Explorers, including reuse', async world => {
    const h = await makeWizard26(world, 'explorers');
    h.facts.pin.kingdomRelease = 'kingdom-generation/v8';
    expect(await run(h)).toEqual({ kind: 'STOP' });
    approve(h);
    expect(await run(h)).toEqual({ kind: 'STOP' });
    expect(h.reads).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
    expect(h.claims.size).toBe(0);
  });

  it.each([undefined, 'kingdom-generation/v9'])('rejects Kingdom Detectives release %s, including reuse', async release => {
    const h = await makeWizard26('kingdom');
    h.facts.pin.kingdomRelease = release;
    expect(await run(h)).toEqual({ kind: 'STOP' });
    approve(h);
    expect(await run(h)).toEqual({ kind: 'STOP' });
    expect(h.reads).toHaveLength(0);
  });

  it('accepts a failed checkout alongside one verified sale and races two workers safely', async () => {
    const h = await makeWizard26();
    const o = h.facts.game.orders[0]!;
    o.events.push({ orderId: o.id, provider: 'mock', providerEventId: 'failure', kind: 'FAILED', payloadJson: '{}' });
    await Promise.all([run(h), run(h)]);
    expect(await run(h)).toMatchObject({ kind: 'CANDIDATE', replayed: true });
    expect(h.calls).toHaveLength(1);
    expect(h.retained.size).toBe(1);
  });

  it('detects a reassigned payment across wakes even if the selected pixels are identical', async () => {
    const h = await makeWizard26();
    expect((await run(h)).kind).toBe('CANDIDATE');
    const o = h.facts.game.orders[0]!, e = o.events[0]!;
    h.facts.pin.paidEventId = e.providerEventId = 'replacement-event';
    e.payloadJson = JSON.stringify({ ...JSON.parse(e.payloadJson), eventId: e.providerEventId });
    expect(await run(h)).toEqual({ kind: 'fault', reason: 'BINDING_CHANGED' });
    expect(h.calls).toHaveLength(1);
  });

  it('does not hold funds if the wizard was cancelled during the first provider check', async () => {
    const h = await makeWizard26(), client = h.deps.client;
    h.deps.client = { ...client, async authority() {
      h.facts.game.status = 'CANCELLED';
      return client.authority!();
    } };
    expect(await run(h)).toEqual({ kind: 'STOP' });
    expect(h.calls).toHaveLength(0);
    expect(h.claims.size).toBe(0);
    expect((await h.ledger.audit(h.facts.game.id + ':board-wizard')).committedMicroUsd).toBe(0);
  });

  it.each(['cancel', 'epoch', 'refund', 'deadline', 'client'])('rechecks %s after the final provider grant', async change => {
    const h = await makeWizard26(), client = h.deps.client;
    let reads = 0;
    h.deps.client = { ...client, async authority() {
      const grant = await client.authority!();
      if (++reads === 2) {
        if (change === 'cancel') h.facts.game.status = 'CANCELLED';
        if (change === 'epoch') h.facts.epoch++;
        if (change === 'refund') h.facts.game.orders[0]!.refundedAt = new Date();
        if (change === 'deadline') h.deps.now = () => h.times.checkAt;
        if (change === 'client') h.deps.client = client;
      }
      return grant;
    } };
    expect(await run(h)).toEqual({ kind: 'STOP' });
    expect(reads).toBe(2);
    expect(h.calls).toHaveLength(0);
    expect(await h.ledger.audit(h.facts.game.id + ':board-wizard')).toMatchObject({ reservedMicroUsd: CROP26.holdMicroUsd, settledMicroUsd: 0 });
  });

  it('settles a late response while suppressing a cancelled candidate', async () => {
    const h = await makeWizard26(), client = h.deps.client;
    h.deps.client = { ...client, async edit(...args) {
      const response = await client.edit(...args);
      h.facts.game.status = 'CANCELLED';
      return response;
    } };
    expect(await run(h)).toEqual({ kind: 'STOP' });
    expect(await run(h)).toEqual({ kind: 'STOP' });
    expect(h.calls).toHaveLength(1);
    expect((await h.ledger.audit(h.facts.game.id + ':board-wizard')).settledMicroUsd).toBe(1145);
  });

  it('will not send another edit on an ambiguous response', async () => {
    const h = await makeWizard26();
    h.deps.client = { ...h.deps.client, async edit(_endpoint, body) {
      h.calls.push(body);
      return new Response('{');
    } };
    for (let n = 0; n < 2; n++) expect((await run(h)).kind).toBe('wait');
    expect(h.calls).toHaveLength(1);
    expect((await h.ledger.audit(h.facts.game.id + ':board-wizard')).reservedMicroUsd).toBe(CROP26.holdMicroUsd);
  });

  it.each([false, true])('requires both the pinned replacement permission (%s) and an independent loss grant', async allowed => {
    const h = await makeWizard26(), client = h.deps.client;
    if (allowed) h.facts.pin.allowedChanges = [CROP26.version, CROP26.replacement];
    h.deps.client = { ...client, async edit(...args) {
      const reply = await client.edit(...args);
      if (h.calls.length > 1) return reply;
      return new Response(JSON.stringify({ ...await reply.json(), data: [] }), { headers: reply.headers });
    } };
    // A complete receipt with zero images is never a grant on its own.
    expect((await run(h)).kind).toBe('STOP');
    expect(h.calls).toHaveLength(1);
    h.deps.investigation = async first => ({
      review: { ...first, decision: 'confirmed-unrecoverable', permit: 'synthetic-grant', expires: 170,
        settled: first.billed, reserved: 0, protected: 4_000_000, ceiling: 5_000_000,
        maximum: CROP26.holdMicroUsd, replaceOnce: true },
      checkAt: 140, deadline: 180,
    });
    h.deps.reserveReplacement = async (first, grant, i) => {
      if (first.epoch !== i.epoch || grant.review.operation !== first.operation ||
          !i.policy.startsWith(CROP26.replacement + ':')) return false;
      return (await h.ledger.reserve(i.worldId, { requestKey: i.requestKey, operationFingerprint: i.operationFingerprint,
        scope: i.scope, reserveMicroUsd: i.reserveMicroUsd })).acquired;
    };
    for (const replayed of [false, true]) {
      expect(await run(h)).toMatchObject(allowed ? { kind: 'CANDIDATE', replayed } : { kind: 'STOP' });
    }
    expect(h.calls).toHaveLength(allowed ? 2 : 1);
    expect((await h.ledger.audit(h.facts.game.id + ':board-wizard')).settledMicroUsd).toBe(allowed ? 2290 : 1145);
  });

  it('never falls back to another model or the full source after a bad crop or grant', async () => {
    const h = await makeWizard26();
    const asset = h.deps.readPrivateAsset;
    h.deps.readPrivateAsset = async () => h.normalized;
    expect((await run(h)).kind).toBe('FAULT');
    h.deps.readPrivateAsset = asset;
    h.deps.client = { ...h.deps.client, authority: undefined };
    expect((await run(h)).kind).toBe('STOP');
    expect(h.calls).toHaveLength(0);
    expect(h.claims.size).toBe(0);
  });

  it.each(['gpt-image-2', IMAGE26])('reuses approved %s without the raw source or a new grant', async model => {
    const h = await makeWizard26();
    const prior = approve(h, model);
    expect(await run(h)).toEqual({ kind: 'REUSE', source: prior.fingerprint });
    expect(h.reads).toEqual(['synthetic-sheet']);
    h.facts.prior = { ...prior, owner: 'other' };
    expect(await run(h)).toEqual({ kind: 'STOP' });
    h.facts.prior = { ...prior, approved: false };
    expect(await run(h)).toEqual({ kind: 'STOP' });
    h.facts.prior = { ...prior, orderId: 'other' };
    expect(await run(h)).toEqual({ kind: 'STOP' });
    h.facts.prior = { ...prior, catalog: 'd'.repeat(64) };
    expect(await run(h)).toEqual({ kind: 'STOP' });
    h.facts.prior = { ...prior, sheetSha256: 'b'.repeat(64) };
    expect((await run(h)).kind).toBe('FAULT');
    expect(h.claims.size).toBe(0);
    expect(h.calls).toHaveLength(0);
  });
});

function approve(h: Seed, originalModel = 'gpt-image-2') {
  const f = h.facts, child = f.game.childProfile!;
  f.asset.id = child.identityAssetId = 'synthetic-sheet';
  f.asset.type = 'IDENTITY_SHEET';
  f.modelAvailable = false;
  f.selection = null;
  f.pin.allowedChanges = [];
  child.originalPhotoAssetId = null;
  child.photoCropJson = null;
  h.deps.client = { ...h.deps.client, authority: undefined };
  return f.prior = { approved: true, reachable: true, owner: f.game.id, originalModel,
    fingerprint: 'a'.repeat(64), epoch: f.epoch, childProfileId: child.id, ageYears: 8,
    orderId: f.pin.orderId, catalog: f.pin.catalog, assetId: f.asset.id, sheetSha256: sha(h.sheet) };
}

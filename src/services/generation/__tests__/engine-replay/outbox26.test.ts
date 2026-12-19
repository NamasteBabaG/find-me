import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BoardFacts } from '@/domain/generation/planner/approval26';
import { catalog26, freezeNotice26, runOutbox26, type Dispatch26, type Frame26, type OutboxPort26,
  type Ready26, type Receipt26 } from '../../decision-replay/outbox26';
import { ready26 } from './outbox26-fixture';

function start(ready = ready26(), deadline = 43_200): Frame26 {
  return { ready, now: 0, notice: freezeNotice26(ready, 0, deadline)!, events: [] };
}
type Ledger = { attempts: Dispatch26[]; accepted: Receipt26[] };
function stub(frame = start(), ledger: Ledger = { attempts: [], accepted: [] }) {
  const controls = {
    beforeEffect: async () => {}, crash: false, timeout: false, unavailable: false,
    persist: () => {},
  };
  const port: OutboxPort26 = {
    kind: 'local-stub',
    async transact(key, work) {
      expect(key).toBe(frame.notice.key);
      const change = await work(structuredClone(frame));
      if (controls.crash && change.kind === 'TRACK') throw Error('INTERRUPTED_COMMIT');
      if (change.next) frame.notice = change.next;
      controls.persist();
      if (change.kind === 'SENDING') await controls.beforeEffect();
      return change;
    },
    async dispatch(message) {
      ledger.attempts.push(message);
      if (controls.unavailable) return null;
      let receipt = ledger.accepted.find(e => e.key === message.key);
      if (!receipt) {
        receipt = { ...message, providerId: 'stub-provider-1', kind: 'ACCEPTED' };
        ledger.accepted.push(receipt);
      }
      controls.persist(); // independent of the worker's receipt commit
      if (controls.timeout) throw Error('LOST_REPLY');
      return receipt;
    },
  };
  return { frame, ledger, controls, port, run: async () => (await runOutbox26(port, frame.notice.key)).kind };
}

describe('offline ready notice', () => {
  it.each(['journey', 'kingdom'] as const)('validates both actual %s catalogs and immutable slot assignments', world => {
    for (const level of ['explorers', 'detectives'] as const) {
      const c = catalog26(world, level), r = ready26(world, level);
      expect(c.boards).toHaveLength(9);
      expect(new Set(c.boards.flatMap(b => b.hides.map(h => h.position))).size).toBe(27);
      const n = freezeNotice26(r);
      expect(n?.phase).toBe('PENDING');
      expect(freezeNotice26({ ...r, boards: [...r.boards].reverse().map(b => ({ ...b, claims: [...b.claims].reverse() })),
        assets: [...r.assets].reverse() })).toEqual(n);
      expect(freezeNotice26({ ...r, world: world === 'journey' ? 'kingdom' : 'journey' })).toBeNull();
    }
  });

  it('rejects partial, duplicate, stale or invented approvals even with 27 rows', () => {
    const r = ready26(), first = r.boards[0]!, one = first.claims[0]!;
    const withFirst = (b: typeof first) => freezeNotice26({ ...r, boards: [b, ...r.boards.slice(1)] });
    expect(freezeNotice26({ ...r, boards: r.boards.slice(1) })).toBeNull();
    expect(freezeNotice26({ ...r, boards: [r.boards[1]!, ...r.boards.slice(1)] })).toBeNull();
    expect(withFirst({ ...first, claims: first.claims.slice(1) })).toBeNull();
    expect(withFirst({ ...first, claims: [one, one, first.claims[2]!] })).toBeNull();
    expect(withFirst({ ...first, snapshot: first.snapshot + ' ' })).toBeNull();
    const facts: BoardFacts = JSON.parse(first.snapshot), candidate = facts.candidates[0]!;
    const forged = (patch: Partial<BoardFacts>, position = one.position) => {
      const snapshot = JSON.stringify({ ...facts, ...patch });
      const seal = createHash('sha256').update(snapshot).digest('hex');
      return withFirst({ snapshot, claims: first.claims.map(c => ({ ...c, seal, position: c.slot === 0 ? position : c.position })) });
    };
    expect(forged({ paid: false })).toBeNull();
    expect(forged({ allowed: false })).toBeNull();
    expect(forged({ triples: [[...facts.triples[0]!].reverse()] })).toBeNull();
    expect(forged({ candidates: [{ ...candidate, raw: candidate.raw.replace('"face":"ok"', '"face":"fail"') },
      ...facts.candidates.slice(1)] })).toBeNull();
    expect(forged({ candidates: [{ ...candidate, current: { ...candidate.current, click: '0'.repeat(64) },
      reviewed: { ...candidate.reviewed, click: '0'.repeat(64) } }, ...facts.candidates.slice(1)] })).toBeNull();
    const position = 'unapproved-extra';
    expect(forged({ triples: [[position, ...facts.triples[0]!.slice(1)]], candidates: [
      { ...candidate, position, reviewed: { ...candidate.reviewed, position } }, ...facts.candidates.slice(1)] }, position)).toBeNull();
  });

  it('pins kingdom-generation/v8 exclusively to the kingdom detective release', () => {
    const explorers = ready26('kingdom', 'explorers');
    expect(explorers.release).toBeNull();
    expect(freezeNotice26({ ...explorers, release: 'kingdom-generation/v8' })).toBeNull();
    expect(freezeNotice26({ ...ready26('kingdom', 'detectives'), release: null })).toBeNull();
    expect(freezeNotice26({ ...ready26('journey', 'detectives'), release: 'kingdom-generation/v8' })).toBeNull();
  });

  it('needs the exact independently observed set of 27 reachable GAME assets', () => {
    const r = ready26(), first = r.assets[0]!, rest = r.assets.slice(1);
    expect(freezeNotice26({ ...r, assets: rest })).toBeNull();
    expect(freezeNotice26({ ...r, assets: [...rest, rest[0]!] })).toBeNull();
    for (const patch of [{ owner: 'foreign' }, { order: 'foreign' }, { epoch: 2 }, { access: 'PRIVATE' },
        { authorized: false }, { reachable: false }, { pixels: '0'.repeat(64) }]) {
      const changed = { ...first, ...patch } as typeof first;
      expect(freezeNotice26({ ...r, assets: [changed, ...rest] })).toBeNull();
    }
  });

  it('T12 reopens the persisted lease and independent stub after a lost receipt commit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-outbox26-')), file = join(dir, 'state.json');
    try {
      const a = stub();
      a.controls.persist = () => writeFileSync(file, JSON.stringify({ frame: a.frame, ledger: a.ledger }));
      a.controls.crash = true;
      expect(await a.run()).toBe('RECONCILE_DELIVERY');
      const restored = JSON.parse(readFileSync(file, 'utf8')) as { frame: Frame26; ledger: Ledger };
      const b = stub(restored.frame, restored.ledger);
      expect(b.frame.notice.phase).toBe('SENDING');
      expect(b.frame.notice.deliveredAt).toBeNull();
      expect(await b.run()).toBe('BUSY');
      b.frame.now = 60;
      expect(await b.run()).toBe('TRACK');
      expect(b.ledger.attempts).toHaveLength(2);
      expect(b.ledger.attempts[0]).toEqual(b.ledger.attempts[1]);
      expect(b.ledger.accepted).toHaveLength(1);
      const accepted = b.ledger.accepted[0]!, received = { ...accepted, kind: 'SERVER_RECEIVED' as const };
      b.frame.now = 70;
      b.frame.events = [received, received];
      expect(await b.run()).toBe('SERVER_RECEIVED');
      b.frame.now = 90;
      b.frame.events = [accepted, accepted];
      expect(await b.run()).toBe('SERVER_RECEIVED');
      expect(b.frame.notice).toMatchObject({ deliveredAt: 60, receivedAt: 70, followup: null });
      expect(b.ledger.attempts).toHaveLength(2);
    } finally {
      unlinkSync(file);
      rmdirSync(dir);
    }
  });

  it('checks the current payment, owner, link, recipient and payload between claim and effect', async () => {
    const other = 'a'.repeat(64);
    const withdraw: ((r: Ready26) => void)[] = [
      r => { r.cancelled = true; }, r => { r.deleted = true; }, r => { r.refunded = true; },
      r => { r.status = 'DELIVERED'; }, r => { r.permitted = false; }, r => { r.verified = false; },
      r => { r.ownerEpoch++; }, r => { r.authorizationEpoch++; }, r => { r.recipient = other; },
      r => { r.link.order = 'different'; }, r => { r.link.active = false; }, r => { r.link.revoked = true; },
      r => { r.link.expiresAt = 0; }, r => { r.link.verifiedTokenSha256 = other; },
      r => { r.link.tokenSha256 = r.link.verifiedTokenSha256 = other; },
      r => { r.link.id = 'different'; }, r => { r.configSha256 = other; },
    ];
    for (const change of withdraw) {
      const s = stub();
      s.controls.beforeEffect = async () => change(s.frame.ready!);
      expect(await s.run()).toBe('CANCELLED');
      expect(s.frame.notice).toMatchObject({ deliveredAt: null, attempts: 0, firstSent: null });
      s.frame.ready = ready26();
      expect(await s.run()).toBe('CANCELLED');
      expect(s.frame.notice.followup).toBeNull();
      expect(s.ledger.attempts).toHaveLength(0);
    }
  });

  it('requires the same 27 current capabilities at the last possible check', async () => {
    const s = stub();
    s.controls.beforeEffect = async () => { s.frame.ready!.assets[26]!.authorized = false; };
    expect(await s.run()).toBe('RECOVER_ASSETS');
    expect(s.frame.notice).toMatchObject({ attempts: 0, firstSent: null });
    expect(s.frame.notice.followup).toMatchObject({ owner: 'reconciler', action: 'RECOVER_ASSETS', checkAt: 60 });
    expect(s.ledger.attempts).toHaveLength(0);
    s.frame.ready = null;
    expect(await s.run()).toBe('CANCELLED');
    expect(s.ledger.attempts).toHaveLength(0);
  });

  it('prevents a paused claimant from overwriting the new owner after expiry', async () => {
    const slow = stub(), fast = stub(slow.frame, slow.ledger);
    const race: string[] = [];
    slow.controls.beforeEffect = async () => {
      race.push(await fast.run());
      fast.frame.now = 60;
      race.push(await fast.run());
    };
    expect(await slow.run()).toBe('BUSY');
    expect(race).toEqual(['BUSY', 'TRACK']);
    expect(slow.ledger.attempts).toHaveLength(1);
    expect(slow.frame.notice).toMatchObject({ phase: 'TRACK', deliveredAt: 60 });
  });

  it('reconciles an interrupted acceptance from a late event without a physical retry', async () => {
    const s = stub();
    s.controls.timeout = true;
    expect(await s.run()).toBe('RECONCILE_DELIVERY');
    expect(await s.run()).toBe('WAIT');
    s.frame.now = 20;
    s.frame.events = [s.ledger.accepted[0]!];
    expect(await s.run()).toBe('TRACK');
    s.frame.now = 80;
    expect(await s.run()).toBe('TRACK');
    expect(s.frame.notice.followup).toMatchObject({ action: 'TRACK', checkAt: 140 });
    s.frame.now = 81;
    s.frame.events = [{ ...s.ledger.accepted[0]!, providerId: 'stranger', kind: 'SERVER_RECEIVED' }];
    expect(await s.run()).toBe('FAULT');
    expect(s.frame.notice).toMatchObject({ phase: 'TRACK', deliveredAt: 20, receivedAt: null });
    expect(s.ledger.attempts).toHaveLength(1);
  });

  it('accounts for a late receipt after withdrawal without crediting or reactivating the game', async () => {
    const s = stub();
    s.controls.timeout = true;
    expect(await s.run()).toBe('RECONCILE_DELIVERY');
    s.frame.ready!.cancelled = true;
    expect(await s.run()).toBe('CANCELLED');
    expect(s.frame.notice.followup?.action).toBe('RECONCILE_DELIVERY');
    s.frame.now = 61;
    s.frame.ready!.cancelled = false;
    s.frame.events = [s.ledger.accepted[0]!];
    expect(await s.run()).toBe('CANCELLED');
    expect(s.frame.notice).toMatchObject({ providerId: 'stub-provider-1', deliveredAt: null, followup: null });
    expect(s.ledger.attempts).toHaveLength(1);
  });

  it('separates payment inquiry from a late accepted receipt and never dispatches while held', async () => {
    const s = stub();
    s.frame.ready!.refundUnknown = true;
    expect(await s.run()).toBe('RECONCILE_PAYMENT');
    expect(s.ledger.attempts).toHaveLength(0);
    s.frame.ready!.refundUnknown = false;
    s.frame.now = 60;
    s.controls.timeout = true;
    expect(await s.run()).toBe('RECONCILE_DELIVERY');
    s.frame.ready!.refundUnknown = true;
    s.frame.events = [s.ledger.accepted[0]!];
    expect(await s.run()).toBe('RECONCILE_PAYMENT');
    expect(s.frame.notice).toMatchObject({ phase: 'HELD', providerId: 'stub-provider-1', deliveredAt: null });
    s.frame.events = [];
    s.frame.ready!.refundUnknown = false;
    expect(await s.run()).toBe('TRACK');
    expect(s.ledger.attempts).toHaveLength(1);
  });

  it('observes the shorter product retry window, the service deadline and the attempt cap', async () => {
    for (const [deadline, expires] of [[100_000, 23 * 3600], [200, 200]] as const) {
      const s = stub(start(ready26(), deadline));
      s.controls.timeout = true;
      expect(await s.run()).toBe('RECONCILE_DELIVERY');
      s.frame.now = expires;
      expect(await s.run()).toBe('SERVICE');
      expect(s.frame.notice.followup).toMatchObject({ owner: 'support', action: 'SERVICE' });
      expect(await s.run()).toBe('SERVICE');
      expect(s.ledger.attempts).toHaveLength(1);
      s.frame.events = [{ ...s.ledger.accepted[0]!, kind: 'SERVER_RECEIVED' }];
      expect(await s.run()).toBe('SERVER_RECEIVED');
      expect(s.ledger.attempts).toHaveLength(1);
    }
    const s = stub();
    s.controls.unavailable = true;
    for (const now of [0, 60, 120, 180]) {
      s.frame.now = now;
      expect(await s.run()).toBe(now < 120 ? 'RECONCILE_DELIVERY' : 'SERVICE');
    }
    expect(s.ledger.attempts).toHaveLength(3);
    expect(s.frame.notice.deliveredAt).toBeNull();
  });

  it('fails closed on unexpected ports, unbound events, malformed clocks or a changed immutable body', async () => {
    const s = stub(), { key, payload } = s.frame.notice;
    expect((await runOutbox26({ ...s.port, kind: 'other' } as unknown as OutboxPort26, key)).kind).toBe('FAULT');
    s.frame.events = [{ key, payload, providerId: 'fake', kind: 'ACCEPTED' }];
    expect(await s.run()).toBe('FAULT');
    s.frame.events = [];
    s.frame.now = -1;
    expect(await s.run()).toBe('FAULT');
    s.frame.now = 0;
    s.frame.notice.payload = '1'.repeat(64);
    expect(await s.run()).toBe('CANCELLED');
    expect(s.ledger.attempts).toHaveLength(0);
  });

  it('does not treat a torn tracking row as permission to retry', async () => {
    const s = stub();
    expect(await s.run()).toBe('TRACK');
    const accepted = structuredClone(s.frame.notice);
    s.frame.now = 60;
    for (const patch of [
      { phase: 'UNKNOWN', deliveredAt: null, providerId: null },
      { phase: 'PENDING', deliveredAt: null, providerId: null, attempts: 0, firstSent: null },
      { phase: 'SENDING', deliveredAt: null, providerId: null, leaseUntil: 60 },
      { attempts: 0 }, { firstSent: 1 }, { followup: null }, { receivedAt: 10 },
    ] as const) {
      s.frame.notice = { ...accepted, ...patch };
      expect(await s.run()).toBe('FAULT');
    }
    expect(s.ledger.attempts).toHaveLength(1);
  });

  it('requires positive immutable owner and authorization epochs in the notice and current facts', async () => {
    for (const key of ['ownerEpoch', 'authorizationEpoch'] as const) {
      for (const invalid of [0, -1, 1.1, NaN, Number.MAX_SAFE_INTEGER + 1]) {
        const s = stub();
        s.frame.notice[key] = s.frame.ready![key] = invalid;
        expect(freezeNotice26(s.frame.ready!)).toBeNull();
        expect(await s.run()).toBe('FAULT');
        expect(s.ledger.attempts).toEqual([]);
      }
    }
  });

  it('cannot retry through a corrupt backoff or move the first acceptance before the first send', async () => {
    const s = stub();
    s.frame.now = 10;
    s.controls.timeout = true;
    expect(await s.run()).toBe('RECONCILE_DELIVERY');
    const unknown = structuredClone(s.frame.notice);
    for (const patch of [
      { attempts: 2 }, { attempts: 0 }, { firstSent: 11 }, { leaseUntil: 70 },
      { followup: { ...unknown.followup!, checkAt: 10 } },
      { followup: { ...unknown.followup!, action: 'SEND' } },
      { followup: { ...unknown.followup!, owner: 'sender' } },
    ] as const) {
      s.frame.notice = { ...unknown, ...patch };
      expect(await s.run()).toBe('FAULT');
    }
    s.frame.notice = unknown;
    s.frame.events = s.ledger.accepted;
    expect(await s.run()).toBe('TRACK');
    s.frame.notice.deliveredAt = 9;
    expect(await s.run()).toBe('FAULT');
    expect(s.ledger.attempts).toHaveLength(1);
  });

  it('persists a hold on conflicting duplicate payloads even after the event queue drains', async () => {
    const s = stub();
    s.controls.timeout = true;
    expect(await s.run()).toBe('RECONCILE_DELIVERY');
    const receipt = s.ledger.accepted[0]!;
    s.frame.events = [receipt, { ...receipt, payload: 'f'.repeat(64) }];
    expect(await s.run()).toBe('FAULT');
    expect(s.frame.notice).toMatchObject({ phase: 'SERVICE', deliveredAt: null, followup: { owner: 'support' } });
    s.frame.now = 60;
    s.frame.events = [];
    expect(await s.run()).toBe('SERVICE');
    expect(s.ledger.attempts).toHaveLength(1);
    s.frame.events = [receipt];
    expect(await s.run()).toBe('TRACK');
    expect(s.ledger.attempts).toHaveLength(1);
  });

  it('honors cancellation even if a conflicting receipt arrives in the same transaction', async () => {
    const s = stub();
    s.controls.timeout = true;
    expect(await s.run()).toBe('RECONCILE_DELIVERY');
    s.frame.ready!.cancelled = true;
    s.frame.events = [{ ...s.ledger.accepted[0]!, payload: 'f'.repeat(64) }];
    expect(await s.run()).toBe('CANCELLED');
    s.frame.ready!.cancelled = false;
    s.frame.events = [];
    s.frame.now = 60;
    expect(await s.run()).toBe('CANCELLED');
    expect(s.frame.notice.deliveredAt).toBeNull();
    expect(s.ledger.attempts).toHaveLength(1);
  });

  it('never reopens a completed dispatch callback with a stale frame after asset recovery', async () => {
    const s = stub(), transact = s.port.transact;
    let replay: (() => Promise<string>) | undefined;
    s.port.transact = async (key, work) => transact(key, async frame => {
      if (frame.notice.phase === 'SENDING') {
        const before = structuredClone(frame);
        replay = async () => (await work(before)).kind;
        frame.ready!.assets[0]!.reachable = false;
      }
      return work(frame);
    });
    expect(await s.run()).toBe('RECOVER_ASSETS');
    expect(await replay!()).toBe('FAULT');
    expect(s.ledger.attempts).toHaveLength(0);
    s.port.transact = transact;
    s.frame.now = 60;
    expect(await s.run()).toBe('TRACK');
    expect(s.ledger.attempts).toHaveLength(1);
  });

  it('retains a server receipt through a missing asset and a later release of the hold', async () => {
    const s = stub();
    s.controls.timeout = true;
    expect(await s.run()).toBe('RECONCILE_DELIVERY');
    s.frame.now = 15;
    s.frame.events = [{ ...s.ledger.accepted[0]!, kind: 'SERVER_RECEIVED' }];
    s.frame.ready!.assets[0]!.reachable = false;
    expect(await s.run()).toBe('RECOVER_ASSETS');
    expect(s.frame.notice).toMatchObject({ phase: 'HELD', deliveredAt: null, receivedAt: 15 });
    s.frame.ready!.assets[0]!.reachable = true;
    s.frame.now = 100;
    s.frame.events = [];
    expect(await s.run()).toBe('SERVER_RECEIVED');
    expect(await s.run()).toBe('SERVER_RECEIVED');
    expect(s.frame.notice).toMatchObject({ deliveredAt: 15, receivedAt: 15 });
    expect(s.ledger.attempts).toHaveLength(1);
  });

  it('rejects a retry whose lease expires exactly as the provider retention guard closes', async () => {
    const s = stub(start(ready26(), 100_000));
    s.controls.timeout = true;
    expect(await s.run()).toBe('RECONCILE_DELIVERY');
    s.frame.now = 23 * 3600 - 1;
    s.controls.beforeEffect = async () => { s.frame.now++; };
    expect(await s.run()).toBe('BUSY');
    expect(await s.run()).toBe('SERVICE');
    expect(s.ledger.attempts).toHaveLength(1);
  });
});

import { expect, it } from 'vitest';
import { decide, stillCurrent } from '@/domain/generation/planner/decide';
import type { Route, Snapshot } from '@/domain/generation/planner/model';
import { inspectReview } from '@/domain/generation/planner/evidence';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION as version } from '@/domain/generation/single-visual-review';
import { clone, fixture, ledger, replacement, route, timer } from './fixtures';
import { read, document } from './readers';
import { closed } from './selector';

const allow = { allow: true };
const one = (r: Route) => fixture(clone(), 'PARIS', 3, [r], allow);
it('keeps the historical unknowns unknown even if a clone is authorized', () => {
  expect(decide({ ...closed(), trial: 'AUTHORIZED_CLONE', authorized: true })).toMatchObject({
    kind: 'FAULT', reason: 'UNOBSERVED', actions: [] });
});
it('uses all nine real catalog boards independently for either synthetic world', () => {
  for (const map of ['journey', 'kingdom'] as const) {
    const s = clone(map);
    expect(decide({ ...s, now: 27_000 })).toMatchObject({ kind: 'DONE', alert: true, actions: [] });
    expect(decide({ ...s, boards: [...s.boards.slice(0, 8), s.boards[0]!] }).kind).toBe('FAULT');
  }
});
it.each(['CANCELLED', 'DELETED', 'REFUNDED'] as const)('blocks %s including already proposed commits', status => {
  const s = one(route('COMMIT')), p = decide(s).actions[0]!;
  expect(stillCurrent(p, { ...s, status })).toBe(false);
  expect(decide({ ...s, status })).toMatchObject({ kind: 'STOP', actions: [] });
});
it('requires payment and identity, never calls an absent privacy entry or an unavailable model', () => {
  const s = one(route('REVIEW'));
  for (const patch of [{ authorized: false }, { payment: 'MISSING' }, { identityReady: false },
    { privacy: false }, { modelAvailable: false }, { mode: 'production' }]) {
    const d = decide({ ...s, ...patch } as Snapshot);
    expect(['STOP', 'FAULT']).toContain(d.kind);
    expect(d.actions).toEqual([]);
  }
});
it('never infers an unlisted action or a fourth position from the budget', () => {
  const r = replacement('fourth', 'D');
  const s = fixture(clone(), 'PARIS', 3, [r], { allow: false });
  expect(decide(s).actions).toEqual([]);
  expect(decide(one(r)).kind).toBe('NO_PATH');
  expect(decide({ ...one(route('REVIEW')), revision: { ...s.revision, policy: 'unrecognized' } }).actions).toEqual([]);
});
it.each(['hint', 'click', 'spacing', 'difficulty', 'version', 'geometry', 'neighbors', 'ownership', 'reachable'] as const)(
  'rejects changed %s bindings and keeps approvals frozen', k => {
    const r = route('APPROVED', 'C', { asset: 'previous' });
    const s = fixture(clone(), 'PARIS', 3, [{ ...r, checks: { ...r.checks, [k]: false } }, route('REVIEW')],
      { ...allow, patch: { approval: 'previous' } });
    expect(decide(s)).toMatchObject({ kind: 'FAULT', reason: 'RECHECK_APPROVAL', actions: [] });
  });
it('uses the minimum complete union, even if both independent cheapest routes cost less locally', () => {
  let s = clone();
  for (const id of ['PARIS', 'SYDNEY']) {
    const reused = route('RECOMPOSE', 'C', { id: 'reuse', pixelsCover: true, changedPixels: true,
      tail: [{ key: 'shared-asset-check', max: 1_500 }, { key: id + '-review', max: 2_000 }] });
    s = fixture(s, id, 3, [route('REVIEW', 'C', { max: 3_000 }), reused], allow);
  }
  const d = decide({ ...s, budget: ledger(5_994_500) });
  expect(d.required).toEqual(5_500);
  expect(d.actions.map(a => a.action)).toEqual(['RECOMPOSE', 'RECOMPOSE']);
  expect(decide(s, 1)).toMatchObject({ kind: 'FAULT', reason: 'PLAN_LIMIT', actions: [] });
});
it('does not re-use a paid verdict on changed pixels or treat missing pixels as recovered', () => {
  expect(decide(one(route('RECOMPOSE', 'C', { pixelsCover: false, changedPixels: true }))).actions).toEqual([]);
  expect(decide(one(route('COMMIT', 'C', { changedPixels: true, proof: 'MINOR_AT_PLAY_AND_ZOOM' }))).actions).toEqual([]);
  expect(decide(one(route('RANK'))).actions).toEqual([]);
  expect(decide(one(route('RANK', 'C', { missingOutputProven: true }))).actions[0]?.action).toBe('RANK');
});
it('refuses conflicting prices, missing maximums and budget drift including accidental double counting', () => {
  const s = one(route('REVIEW'));
  for (const max of [NaN, 1.01, -10, 0, 6_000_001]) expect(decide(one(route('REVIEW', 'C', { max }))).kind).toBe('FAULT');
  const b = ledger(3_331_420, 100_000, 50_000);
  expect(decide({ ...s, budget: b }).exposure).toBe(3_481_420);
  expect(decide({ ...s, budget: { ...b, committedMicroUsd: 3_631_420 } }).kind).toBe('FAULT');
  const two = fixture(s, 'SYDNEY', 3, [route('REVIEW', 'C', { tail: [{ key: 'x', max: 1 }] })], allow);
  expect(decide(fixture(two, 'GIZA', 3, [route('REVIEW', 'C', { tail: [{ key: 'x', max: 2 }] })], allow)).reason).toBe('PRICE_CONFLICT');
});
it('never reissues an ambiguous dispatch or discards an unresolved hold at the next day', () => {
  const s = fixture(clone(), 'PARIS', 3, [replacement('new', 'C')], { ...allow, patch: { unresolvedDispatch: 'unknown' } });
  expect(decide(s)).toMatchObject({ kind: 'FAULT', reason: 'UNKNOWN_DISPATCH' });
  const frozen = { ...one(route('REVIEW')), budget: ledger(3_331_420, 150_000, 0, false) };
  expect(decide(frozen)).toMatchObject({ kind: 'FAULT', exposure: 3_481_420 });
  const held = { ...frozen, budgetInquiry: timer('ledger', 15) };
  expect(decide(held)).toMatchObject({ kind: 'WAIT', wakeAt: 15 });
  expect(decide({ ...held, now: 15 })).toMatchObject({ kind: 'FAULT', actions: [], exposure: 3_481_420 });
});
it('does not move a missed wake or lose provider capacity timers', () => {
  const s = one(route('POLL', 'C', { wake: timer('source', 10) }));
  expect(decide({ ...s, now: 50 }).actions[0]?.action).toBe('POLL');
  expect(decide({ ...s, now: 150 }).kind).toBe('FAULT');
  expect(decide({ ...one(route('REVIEW')), capacity: timer('model', 25) })).toMatchObject({ kind: 'WAIT', wakeAt: 25 });
  expect(decide({ ...one(route('COMMIT')), now: 43_200 }).actions).toHaveLength(0);
});
it('does not buy a judge while last-pair diagnostics can still rule out the other target', () => {
  const s = fixture(one(route('DECODE')), 'SYDNEY', 3, [route('ADJUDICATE')], allow);
  expect(decide(s).actions.map(a => a.action)).toEqual(['DECODE']);
});
it('rejects material defects, wrong identity, repeated questions and safety refusal', () => {
  for (const proof of ['MATERIAL', 'IDENTITY_MISMATCH', 'REFUSAL'] as const)
    expect(decide(one(route('ADJUDICATE', 'C', { proof }))).actions).toEqual([]);
  expect(decide(fixture(clone(), 'SYDNEY', 3, [route('ADJUDICATE')], { ...allow, patch: { adjudications: 1 } })).actions).toEqual([]);
});
it('keeps explicit faults, uncertainty, missing fields and refusals distinct', () => {
  const doc = document();
  const inspect = (change: object) => read(JSON.stringify({ ...doc, ...change }), true).code;
  expect(inspect({ unknown: 3 })).toBe('OUTER_INVALID');
  expect(inspect({ fixtureNote: 'different' })).toBe('OUTER_INVALID');
  expect(inspect({ doubt: true, fixtureNote: 'offline-v1' })).toBe('OUTER_INVALID');
  expect(inspect({ doubt: true, doubtReason: 'Could not identify the target.' })).toBe('INCONCLUSIVE');
  expect(inspect({ head: undefined })).toBe('VERDICT_INVALID');
  expect(inspect({ head: { ...doc.head, rawCrown: 'fail' } })).toBe('HARD_FAIL');
  const duplicate = JSON.stringify(doc).replace('"doubt":false', '"doubt":true,"doub\\u0074":false');
  expect(read(duplicate, true).code).toBe('DUPLICATE_FIELD');
  for (const status of ['UNOBSERVED', 'INCOMPLETE', 'TRANSPORT', 'REFUSAL'] as const)
    expect(inspectReview({ status }, version, false, () => { throw Error('Should not parse'); }).code).toEqual(status);
});

it('rejects changed release pins, unexpected worlds and unknown grant terms', () => {
  const s = one(route('REVIEW'));
  for (const k of ['world', 'catalog', 'difficulty', 'policy', 'decoder', 'engine', 'identity', 'price'])
    expect(decide({ ...s, revision: { ...s.revision, [k]: 'unknown' } })).toMatchObject({ kind: 'FAULT', actions: [] });
  expect(decide({ ...s, expected: [...s.expected].reverse() }).reason).toBe('UNKNOWN_CONTRACT');
  const drifted = fixture(s, 'PARIS', 3, [route('REVIEW', 'C', { max: 19_999 })], { allow: false });
  expect(decide(drifted).actions).toEqual([]);
});
it('keeps a free commit eligible under an unrelated hold, but never lends out a missing receipt', () => {
  const s = one(route('COMMIT'));
  const d = decide({ ...s, budget: ledger(3_000_000, 150_000, 0, false) });
  expect(d.actions.map(a => a.action)).toEqual(['COMMIT']);
  const wake = timer('pending', 1);
  const inconsistent = fixture(s, 'PARIS', 3, [route('POLL', 'C', { wake }), route('RECOVER')],
    { allow: true, patch: { unresolvedDispatch: wake.dependency } });
  expect(decide(inconsistent).reason).toBe('UNKNOWN_DISPATCH');
});
it('fails closed when a pending refund cannot cover even the cheapest plan', () => {
  const s = one(replacement('one', 'C'));
  const d = decide({ ...s, budget: ledger(5_900_000, 50_000), budgetInquiry: timer('ledger', 15) });
  expect(d).toMatchObject({ kind: 'NO_PATH', reason: 'UNFUNDED_COMPLETE_PATH', actions: [] });
});
it('cannot relocate an already approved asset by substituting a compatible-looking assignment', () => {
  const s = clone();
  const boards = s.boards.map(b => b.id !== 'PARIS' ? b : { ...b, triples: [['A', 'B', 'D']],
    slots: b.slots.map(x => x.index !== 3 ? x : { ...x, routes: [{ ...x.routes[0]!, position: 'D' }] }) });
  expect(decide({ ...s, boards })).toMatchObject({ kind: 'FAULT', reason: 'RECHECK_APPROVAL' });
});

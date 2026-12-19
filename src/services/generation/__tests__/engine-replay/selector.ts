import { strict as assert } from 'node:assert';
import { decide, stillCurrent } from '@/domain/generation/planner/decide';
import type { Snapshot } from '@/domain/generation/planner/model';
import { clone, contract, fixture, ledger, replacement, route, timer } from './fixtures';

const allow = { allow: true };
const wait = (id: string, time: number) => route('POLL', id, { wake: timer('request-' + id, time) });
const open = () => fixture(clone(), 'PARIS', 3, [route('COMMIT')], allow);

function conflict(extra: boolean) {
  const s = fixture(clone(), 'PARIS', 2, [replacement('bd', 'D', 5_000), ...(extra ? [replacement('be', 'E')] : [])],
    { allow: true, triples: ['ABC', 'ADE'] });
  return fixture(s, 'PARIS', 3, [replacement('cd', 'D')], allow);
}

export function closed(): Snapshot {
  const b = contract.reportedBaseline;
  const s = fixture(fixture(clone(), 'PARIS', 3, [], { allow: false, patch: { missing: b.actualParisCause } }),
    'SYDNEY', 3, [], { allow: false, patch: { missing: b.actualSydneyFailedField } });
  return { ...s, budget: ledger(b.settled, b.reservedTotal, 0, false), trial: 'CLOSED', authorized: false };
}

export const selectors = {
  P01() {
    const d = decide(closed());
    assert.equal(d.kind, 'STOP'); assert.equal(d.reason, 'EXPERIMENT_CLOSED'); assert.equal(d.actions.length, 0);
    return [d];
  },
  P02() {
    let s = fixture(clone(), 'PARIS', 1, [route('DECODE', 'A')], allow);
    s = fixture(s, 'PARIS', 2, [wait('B', 30)], allow);
    s = fixture(s, 'PARIS', 3, [route('REVIEW')], allow);
    const d = decide(s);
    assert.equal(d.kind, 'RUN'); assert.deepEqual(d.actions.map(a => a.action), ['DECODE', 'REVIEW']);
    assert.equal(d.timers[0]?.wakeAt, 30);
    return [d];
  },
  P03() {
    let s = fixture(clone(), 'PARIS', 1, [wait('A', 40)], allow);
    s = fixture(s, 'PARIS', 2, [wait('B', 12)], allow);
    const d = decide(s), after = decide({ ...s, now: 12 });
    assert.equal(d.kind, 'WAIT'); assert.equal(d.wakeAt, 12);
    assert.deepEqual(d.timers.map(t => [t.owner, t.deadline]), [['poller/request-B', 150], ['poller/request-A', 150]]);
    assert.equal(after.kind, 'RUN'); assert.deepEqual(after.actions.map(a => a.slot), ['PARIS/2']);
    assert.ok(after.timers.some(t => t.wakeAt === 40));
    return [d, after];
  },
  P04() {
    const old = replacement('repeat', 'C');
    const s = fixture(clone(), 'PARIS', 3, [old, replacement('new', 'D')], { allow: true,
      patch: { bannedRecipes: [old.recipe] }, triples: ['ABC', 'ABD'] });
    const d = decide(s);
    assert.equal(d.kind, 'RUN'); assert.equal(d.actions.length, 1);
    assert.deepEqual(d.selected.filter(c => c.slot.startsWith('PARIS/')).map(c => c.route.position), ['A', 'B', 'D']);
    assert.equal(d.excluded[0]?.why, 'REPEATED_GEOMETRY');
    for (const k of ['hint', 'click', 'neighbors', 'difficulty', 'geometry']) assert.ok(d.actions[0]!.recheck.includes(k));
    return [d];
  },
  P05() {
    const d = decide(conflict(true));
    assert.equal(d.kind, 'RUN'); assert.deepEqual(d.selected.filter(c => c.slot.startsWith('PARIS/')).map(c => c.route.position),
      ['A', 'E', 'D']);
    assert.equal(d.required, 300_000); assert.ok(d.excluded.some(e => e.route === 'bd' && e.why === 'NO_DISTINCT_COMPATIBLE_TRIPLE'));
    return [d];
  },
  P06() {
    const d = decide(conflict(false));
    assert.equal(d.kind, 'NO_PATH'); assert.equal(d.actions.length, 0); assert.equal(d.service?.action, 'OPEN_SERVICE_ONCE');
    assert.equal(d.excluded.filter(e => e.fact === 'D').length, 2);
    return [d];
  },
  P07() {
    const d = decide(fixture(clone(), 'PARIS', 3, [], { allow: false, patch: { missing: 'MISSING_RECEIPT' } }));
    assert.equal(d.kind, 'FAULT'); assert.equal(d.reason, 'MISSING_RECEIPT');
    assert.ok(d.service?.owner && d.service.checkAt < d.service.deadline);
    return [d];
  },
  P08() {
    const s = open(), d = decide(s), a = d.actions[0]!;
    assert.equal(a.action, 'COMMIT'); assert.ok(stillCurrent(a, s));
    for (const key of ['assetEpoch', 'orderEpoch', 'ownerEpoch', 'planEpoch', 'authorizationEpoch', 'ledgerEpoch']) {
      assert.ok(!stillCurrent(a, { ...s, revision: { ...s.revision, [key]: 2 } }));
    }
    assert.ok(!stillCurrent(a, { ...s, authorized: false }));
    const fresh = decide({ ...s, revision: { ...s.revision, orderEpoch: 2 } });
    assert.equal(fresh.actions[0]!.action, 'COMMIT'); assert.equal(fresh.actions[0]!.maxAdditional, 0);
    return [d, fresh];
  },
};

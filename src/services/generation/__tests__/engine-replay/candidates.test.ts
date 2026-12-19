import { expect, it } from 'vitest';
import { optionsFor, type Candidate, type Policy } from '@/domain/generation/planner/candidates';
import { decide } from '@/domain/generation/planner/decide';
import { clone, fixture, route, timer } from './fixtures';

const policy: Policy = { adjudication: false, minorAtPlayScale: false, maxReview: 20_000 };
const source: Candidate = { key: 'test', asset: 'retained', recipe: 'LEFT0', position: 'C', checks: route('COMMIT').checks,
  derived: false, state: { kind: 'REVIEWED', bound: true, verdict: 'MATERIAL', localizedSeam: true }, finishBy: 120 };
const plan = (c: Candidate, p: Policy) => {
  const { routes, missing, exhausted } = optionsFor(c, p);
  return decide(fixture(clone(), 'PARIS', 3, routes, { allow: true, patch: { missing, exhausted } }));
};

it('does not charge for wider but identical pixels or a recompose without source coverage', () => {
  const g = { recipe: 'LEFT1', from: source.asset, changedPixels: 0, covers: true, checks: source.checks };
  expect(plan(source, { ...policy, geometry: g }).kind).toBe('NO_PATH');
  expect(plan(source, { ...policy, geometry: { ...g, covers: false, changedPixels: 5 } }).kind).toBe('NO_PATH');
  expect(plan(source, { ...policy, geometry: { ...g, changedPixels: NaN } }).kind).toBe('FAULT');
  const usable = { ...policy, geometry: { ...g, changedPixels: 5 } };
  expect(plan(source, usable).actions[0]).toMatchObject({ action: 'RECOMPOSE', maxAdditional: 0, protectedTail: 20_000 });
  const wrong: Candidate = { ...source, state: { kind: 'REVIEWED', bound: true, verdict: 'IDENTITY_MISMATCH' } };
  expect(plan(wrong, usable).kind).toBe('NO_PATH');
});
it('preserves the original single-review policy until adjudication is explicitly granted', () => {
  for (const verdict of ['MINOR', 'NO_VERDICT', 'INCONCLUSIVE'] as const) {
    const c: Candidate = { ...source, state: { kind: 'REVIEWED', bound: true, verdict } };
    expect(plan(c, policy)).toMatchObject({ kind: 'NO_PATH', actions: [] });
    expect(plan(c, { ...policy, adjudication: true }).actions[0]?.action).toBe('ADJUDICATE');
  }
});
it('distinguishes an archived payment, an unread answer and a waiting response from new work', () => {
  for (const [kind, step] of [['RETAINED_UNLINKED', 'RECOVER'], ['RAW_UNREAD', 'DECODE'], ['UNREVIEWED', 'REVIEW']] as const)
    expect(plan({ ...source, state: { kind } }, policy).actions[0]?.action).toBe(step);
  expect(plan({ ...source, state: { kind: 'IN_FLIGHT', timer: timer('request', 40) } }, policy)).toMatchObject({ kind: 'WAIT', wakeAt: 40 });
  for (const kind of ['UNOBSERVED', 'REFUSAL', 'RECEIPT_MISSING'] as const)
    expect(plan({ ...source, state: { kind } }, policy)).toMatchObject({ kind: 'FAULT', actions: [] });
});

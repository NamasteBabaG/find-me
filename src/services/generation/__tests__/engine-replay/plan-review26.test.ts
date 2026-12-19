import { describe, expect, it } from 'vitest';
import { optionsFor } from '@/domain/generation/planner/candidates';
import type { Snapshot } from '@/domain/generation/planner/model';
import { grant } from '@/domain/generation/planner/paths';
import { reviewKey26, reviewRoutes26, reviewTarget26, type ReviewInput26 } from '@/domain/generation/planner/review-route26';
import { planReview26 } from '../../decision-replay/plan-review26';
import { cost, fixture, ledger, replacement, route, timer } from './fixtures';
import { reviewSeed26 } from './review-route26-fixture';

const pending = () => reviewSeed26([{ age: 'unknown', reason: 'uncertain' }], { adjudication: true });

describe('integrated review projection', () => {
  it('keeps all 26 existing approvals frozen, without mutating the snapshot or writing the proposed approval', () => {
    const input = reviewSeed26(), before = structuredClone(input);
    const frozen = input.snapshot.boards.flatMap(b => b.slots.flatMap(x => x.approval ? [x.approval] : []));
    const { review, decision } = planReview26(input);
    expect(frozen).toHaveLength(26);
    expect(decision.selected.filter(c => c.route.step === 'APPROVED').map(c => c.route.asset)).toEqual(frozen);
    expect(review.kind).toBe('SELECT');
    expect(decision).toMatchObject({ kind: 'RUN', actions: [{ slot: 'PARIS/3', action: 'COMMIT', maxAdditional: 0 }] });
    expect(input).toEqual(before);
    expect(planReview26(input)).toEqual({ review, decision });
  });
  it('blocks spending in Paris when a second, independently failed Sydney slot prevents the complete game', () => {
    const s = pending();
    const broken = route('COMMIT', 'C', { proof: 'MATERIAL', asset: 'sydney-rejected' });
    const snapshot = fixture(s.snapshot, 'SYDNEY', 3, [broken], { allow: false });
    expect(planReview26({ ...s, snapshot })).toMatchObject({ review: { kind: 'ADJUDICATE' },
      decision: { kind: 'NO_PATH', reason: 'SYDNEY_NO_COMPATIBLE_TRIPLE', actions: [],
        service: { action: 'OPEN_SERVICE_ONCE' } } });
    const absent = fixture(s.snapshot, 'SYDNEY', 3, [], { allow: false, patch: { missing: 'UNOBSERVED' } });
    expect(planReview26({ ...s, snapshot: absent }).decision).toMatchObject({ kind: 'FAULT', reason: 'UNOBSERVED', actions: [] });
  });
  it('protects the remaining mandatory Sydney review before permitting the Paris judge', () => {
    const s = pending();
    const both = fixture(s.snapshot, 'SYDNEY', 3, [route('REVIEW')], { allow: true });
    const project = (available: number) => planReview26({ ...s, snapshot: {
      ...both, budget: ledger(6_000_000 - available) } }).decision;
    expect(project(2 * cost.review - 1)).toMatchObject({ kind: 'NO_PATH', reason: 'UNFUNDED_COMPLETE_PATH',
      required: cost.review * 2, actions: [] });
    const funded = project(2 * cost.review);
    expect(funded.actions).toHaveLength(2);
    expect(funded.actions.find(a => a.slot === 'PARIS/3')).toMatchObject({
      action: 'ADJUDICATE', maxAdditional: cost.review, protectedTail: cost.review });
  });
  it('retains an unknown reservation once and waits for its owner, without a second dispatch', () => {
    const s = pending();
    const held = { ...s.snapshot, budget: ledger(3_331_420, 150_000, 0, false) };
    expect(planReview26({ ...s, snapshot: held }).decision).toMatchObject({
      kind: 'FAULT', reason: 'HOLD_REQUIRES_RECONCILIATION', actions: [] });
    const snapshot = { ...held, budgetInquiry: timer('review-funds', 15) };
    expect(planReview26({ ...s, snapshot }).decision).toMatchObject({
      kind: 'WAIT', reason: 'BUDGET_INQUIRY', exposure: 3_481_420, wakeAt: 15, actions: [] });
    expect(planReview26({ ...s, snapshot: { ...snapshot, now: 15 } }).decision)
      .toMatchObject({ kind: 'FAULT', reason: 'RECONCILE_NOW', actions: [] });
  });
  it('never adds a grant for a selected candidate or borrows another target’s permission', () => {
    for (const s of [pending(), reviewSeed26()]) {
      const unrelated = fixture({ ...s.snapshot, grants: [] }, 'SYDNEY', 3, [route('COMMIT')], { allow: true });
      const result = planReview26({ ...s, snapshot: unrelated });
      expect(result.review.observations[0]?.excluded).toBe('NO_EXACT_GRANT');
      expect(result.decision.actions).toEqual([]);
      expect(unrelated.grants).toHaveLength(1);
    }
  });
  it('separates missing, unsafe and interrupted evidence from an exhausted business decision', () => {
    const s = pending(), c = s.candidates[0]!, r = c.receipts[0]!;
    for (const [state, kind, reason] of [['UNOBSERVED', 'FAULT', 'UNOBSERVED'], ['REFUSAL', 'BLOCK', 'REFUSAL'],
      ['TRANSPORT', 'RECONCILE', 'RECONCILE_RESPONSE']] as const) {
      const input = { ...s, candidates: [{ ...c, receipts: [{ ...r, wire: { state } }] }] };
      expect(planReview26(input)).toMatchObject({ review: { kind },
        decision: { kind: 'FAULT', reason, actions: [], service: { action: 'DIAGNOSE_OR_ESCALATE' } } });
    }
    expect(planReview26({ ...s, complete: false }).decision)
      .toMatchObject({ kind: 'FAULT', reason: 'INCOMPLETE_INVENTORY', actions: [] });
    expect(planReview26(reviewSeed26([{ identity: 'fail' }, { anatomy: 'fail' }, { zoom: 'visible' }]))).toMatchObject({
      review: { kind: 'BUSINESS_DECISION' }, decision: { kind: 'NO_PATH', actions: [], service: { action: 'OPEN_SERVICE_ONCE' } } });
  });
  it('never projects missing evidence onto another target or silently drops it after expiry', () => {
    const s = pending();
    const snapshot = fixture(s.snapshot, 'PARIS', 3, [route('REVIEW')], { allow: true });
    expect(planReview26({ ...s, board: 'UNKNOWN', snapshot }).decision)
      .toMatchObject({ kind: 'FAULT', reason: 'UNBOUND_CONTEXT', actions: [] });
    expect(planReview26({ ...s, complete: false, snapshot: { ...snapshot, now: snapshot.deadline } }).decision)
      .toMatchObject({ kind: 'FAULT', reason: 'INCOMPLETE_INVENTORY', actions: [] });
  });
  it('fails closed on incomplete board or target lists before any action', () => {
    const s = pending();
    const withoutTargets = s.snapshot.boards.map(b => b.id === s.board ? { ...b, slots: null } : b);
    for (const boards of [undefined, withoutTargets]) {
      const snapshot = { ...s.snapshot, boards } as unknown as Snapshot;
      expect(planReview26({ ...s, snapshot }).decision).toMatchObject({ kind: 'FAULT', actions: [] });
    }
  });
});

// D is legal with A/E. Frozen siblings are A/B and require C. Authorize D
// independently and keep C's existing permission only when a second picture exists.
function conflict(second: boolean): ReviewInput26 {
  const s = reviewSeed26(second ? [{}, {}] : [{}]), original = s.candidates[0]!;
  const moved = { ...original, position: 'D' }, target = reviewTarget26(s, moved);
  const receipt = { ...original.receipts[0]!, target };
  const exact = optionsFor({ ...moved, key: reviewKey26(target, receipt.responseId),
    state: { kind: 'REVIEWED', bound: true, verdict: 'PASS' } }, s.policy).routes[0]!;
  const snapshot = fixture(s.snapshot, s.board, s.slot, [exact], { allow: true, triples: ['ABC', 'AED'] });
  const grants = snapshot.grants;
  expect(grants).toContain(grant(snapshot.revision.policy, 'PARIS/3', exact));
  return { ...s, snapshot: fixture(snapshot, s.board, s.slot, [], { allow: false }),
    candidates: [{ ...moved, receipts: [receipt] }, ...s.candidates.slice(1)] };
}
it('tries the next reviewed candidate when the local winner would displace another approved picture', () => {
  const s = conflict(true), before = structuredClone(s);
  expect(reviewRoutes26(s).selected).toBe('attempt-1');
  const { review, decision } = planReview26(s);
  expect(review.selected).toBe('attempt-2');
  expect(decision).toMatchObject({ kind: 'RUN', required: 0, actions: [{ input: 'image-2', action: 'COMMIT' }] });
  expect(decision.excluded.some(x => x.fact === 'D' && x.why === 'NO_DISTINCT_COMPATIBLE_TRIPLE')).toBe(true);
  expect(s).toEqual(before);
});
it('requires a legal ordered assignment even when every position is individually possible', () => {
  // Slot three may use C on BAC and the first two can use A,B on ABD.
  // No catalog assignment authorizes ABC, even though BAC has the same set.
  const s = reviewSeed26([{}]);
  const snapshot = fixture(s.snapshot, s.board, s.slot, [], { allow:false, triples:['BAC','ABD'] });
  expect(planReview26({ ...s, snapshot })).toMatchObject({
    review:{ kind:'SELECT' }, decision:{ kind:'NO_PATH',actions:[] },
  });
});
it('only considers a globally compatible replacement when it is independently granted and funded', () => {
  const s = conflict(false), other = replacement('new-picture', 'C');
  const withPaint = (allow: boolean) => ({ ...s, snapshot: fixture(s.snapshot, s.board, s.slot, [other], { allow }) });
  expect(planReview26(withPaint(false)).decision).toMatchObject({ kind: 'NO_PATH', actions: [] });
  expect(planReview26(withPaint(true))).toMatchObject({ review: { kind: 'ALTERNATIVE' },
    decision: { kind: 'RUN', actions: [{ action: 'PAINT', maxAdditional: cost.paint, protectedTail: cost.review }] } });
});

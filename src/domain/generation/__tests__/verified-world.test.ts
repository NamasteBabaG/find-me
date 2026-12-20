import { describe, expect, it } from 'vitest';
import { chooseSpareRoute, decide, diagnose, type VerifiedSlot, type VerifiedWorld } from '../planner/decide';

const slot: VerifiedSlot = { mode: 'VERIFIED_SLOT', active: true, action: 'REVIEW', hideId: 'sydney',
  now: 30_000, sent: false, approved: false, repeatedWindow: false };
const world: VerifiedWorld = { mode: 'VERIFIED_WORLD', active: true, now: slot.now,
  ledger: { pendingRequestKeys: [], conflictRequestKeys: [], overrunRequestKeys: [], held: false, overCapMicroUsd: 0 },
  pendingReviews: 0, remaining: [] };
const refusal = { enabled: true, authorized: true, refused: 2, compatible: true,
  differentGeometry: true, approved: false, alreadySelected: false };

describe('actual slot and world decisions from synthetic checkpoints, no provider side effects', () => {
  it.each(['NO_ACK', 'PARTIAL', 'TEMPORARY', 'TERMINAL', 'SAFETY', 'MISSING', 'NO_VERDICT', 'QUALITY'] as const)(
    'separates %s evidence from liability and permission on a new purchase', incident => {
      for (const charge of ['SETTLED','RESERVED','ZERO'] as const) {
        const issue = diagnose(incident, charge, false);
        expect(issue).toMatchObject({ incident, charge, mayProposePurchase: false });
        expect(decide({ ...slot, incident }).kind).toBe('FAULT');
      }
      expect(decide({ ...world, remaining: [
        { hideId: slot.hideId, rest: 'evidence', evidenceKind: incident }, { hideId: 'another', rest: null }
      ] })).toMatchObject({ kind: 'RUN', runnable: ['another'] });
    });
  it('19/27 keeps two GETs eligible even when the ledger is held, then moves the other hides', () => {
    const remaining = Array.from({ length: 8 }, (_, i) =>
      ({ hideId: 'slot-' + i, rest: i < 3 ? 'evidence' as const : null }));
    const held = { ...world.ledger, held: true, pendingRequestKeys: ['question-2','question-3'] };
    expect(decide({ ...world, remaining, ledger: held })).toMatchObject({
      kind: 'WAIT', owner: 'worker', checkAt: world.now + 60_000 });
    expect(decide({ ...world, remaining })).toMatchObject({
      kind: 'RUN', runnable: ['slot-3','slot-4','slot-5','slot-6','slot-7'] });
  });
  it('25/27 retries only a verified same-image question, never the unchanged Paris crop', () => {
    expect(decide({ ...slot, hideId: 'paris', action: 'PAINT', repeatedWindow: true }).kind).toBe('STOP');
    expect(decide({ ...slot, action: 'PAINT', evidence: 'same-pixels' }).kind).toBe('FAULT');
    expect(decide({ ...slot, evidence: 'same-pixels' }).kind).toBe('RUN');
    expect(decide({ ...world, remaining: [{ hideId: 'paris', rest: 'window' },
      { hideId: 'sydney', rest: null }] })).toMatchObject({ kind: 'RUN', runnable: ['sydney'] });
  });
  it('26/27 reports a proved exhaustion only on a pinned route with verified accounting', () => {
    const remaining = [{ hideId: 'sydney', rest: 'spent' as const }];
    expect(chooseSpareRoute({ ...refusal, enabled: false })).toBe(false);
    expect(decide({ ...world, remaining })).toMatchObject({ kind: 'NO_PATH', owner: 'order-service' });
    expect(decide({ ...world, remaining, ledger: { ...world.ledger, held: true } })).toMatchObject({
      kind: 'FAULT', owner: 'generation-operations' });
    expect(decide({ ...world, remaining: [{ hideId: 'sydney', rest: 'evidence' }] }).kind).toBe('FAULT');
    expect(chooseSpareRoute(refusal)).toBe(true);
    expect(decide({ ...slot, action: 'PAINT' }).kind).toBe('RUN');
  });
  it('never repurchases an accepted, disabled, or waiting slot', () => {
    expect(decide({ ...slot, active: false }).kind).toBe('STOP');
    expect(decide({ ...slot, approved: true }).kind).toBe('DONE');
    expect(decide({ ...slot, waitingUntil: 40_000 })).toMatchObject({ kind: 'WAIT', checkAt: 40_000 });
    expect(decide({ ...slot, sent: true }).kind).toBe('WAIT');
    expect(decide(world).kind).toBe('DONE');
    expect(decide({ ...world, active: false }).kind).toBe('STOP');
  });
});

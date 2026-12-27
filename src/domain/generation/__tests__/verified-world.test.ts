import { describe, expect, it } from 'vitest';
import { reviewedFailure26 } from '../planner/route-inventory26';
import { chooseSpareRoute, decide, diagnose, FINISH_INDEPENDENT_WORK, type VerifiedSlot, type VerifiedWorld } from '../planner/decide';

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
    const spent = { hideId: 'sydney', rest: 'spent' } as const;
    const routeProof = { version: 13, attempts: 2, historical: true, qualityRejected: true,
      noReviewOwed: true, noRepairLeft: true, spare: 'NOT_ENROLLED' } as const;
    const remaining = [{ ...spent, routeProof }];
    expect(decide({ ...world, remaining: [spent] })).toMatchObject({ kind: 'FAULT',
      alternatives: [{ complete: false }] });
    for (const change of [{ noRepairLeft: false }, { noReviewOwed: false }, { attempts: 1 },
      { qualityRejected: false }, { spare: 'UNVERIFIED' as const }, { spare: 'USED' as const }])
      expect(decide({ ...world, remaining: [{ ...spent, routeProof: { ...routeProof, ...change } }] }).kind).toBe('FAULT');
    const resolved = decide({ ...world, remaining });
    expect(resolved.alternatives[0]?.options.map(option => option.reason)).toEqual([
      'REVIEWED_REJECTION_NO_SAVED_PASS', 'NO_REMAINING_AUTHORIZED_TRANSFORM', 'NO_SPARE_IN_PINNED_RELEASE', 'NO_DISTINCT_REMAINING_RECIPE'
    ]);
    expect(resolved.alternatives[0]?.maxNewSpendMicroUsd).toBe(0);
    const used = { ...routeProof, historical: false, attempts: 3, spare: 'USED' as const };
    for (const version of [12, 13] as const)
      expect(decide({ ...world, remaining: [{ ...spent, routeProof: { ...used, version } }] }).kind)
        .toBe(version === 13 ? 'NO_PATH' : 'FAULT');
    const exhaustedExplorer = { ...spent, routeProof: { ...used, version: 12 as const, twoPaint: true as const } };
    const runningSibling = { hideId: "another", rest: null };
    expect(decide({ ...world, remaining: [exhaustedExplorer, runningSibling] })).toMatchObject({
      kind: "NO_PATH", reason: "NO_PATH SPARE_ALREADY_REJECTED " + exhaustedExplorer.hideId,
    });
    expect(decide({ ...world, remaining: [{ ...exhaustedExplorer,
      routeProof: { ...exhaustedExplorer.routeProof, noReviewOwed: false } }, runningSibling] }).kind).toBe("RUN");
    expect(chooseSpareRoute({ ...refusal, enabled: false })).toBe(false);
    expect(decide({ ...world, remaining })).toMatchObject({ kind: 'NO_PATH', owner: 'order-service' });
    expect(decide({ ...world, remaining, ledger: { ...world.ledger, held: true } })).toMatchObject({
      kind: 'FAULT', owner: 'generation-operations' });
    expect(decide({ ...world, remaining: [{ hideId: 'sydney', rest: 'evidence' }] }).kind).toBe('FAULT');
    expect(chooseSpareRoute(refusal)).toBe(true);
    expect(chooseSpareRoute({ ...refusal, refused: 1 })).toBe(false);
    expect(chooseSpareRoute({ ...refusal, interruptedFirst: true, refused: 1 })).toBe(true);
    expect(chooseSpareRoute({ ...refusal, interruptedFirst: true, refused: 1, authorized: false })).toBe(false);
    expect(chooseSpareRoute({ ...refusal, interruptedFirst: true, refused: 1, alreadySelected: true })).toBe(false);
    expect(decide({ ...slot, action: 'PAINT' }).kind).toBe('RUN');
  });
  describe.each([12, 13] as const)('independent work after a refused v%s spare', version => {
    const spare = { hideId: 'spent', rest: 'spent', routeProof: { version, attempts: 3, historical: false,
      qualityRejected: true, noReviewOwed: true, noRepairLeft: true, spare: 'USED', twoPaint: true } } as const;
    const sibling = { hideId: 'other', rest: null };
    const next = { ...world, completion: FINISH_INDEPENDENT_WORK, remaining: [spare, sibling] };
    it('after the review pass, dispatches only the independent sibling on a new draft', () => {
      expect(decide({ ...world, remaining: next.remaining }).kind).toBe('NO_PATH');
      for (const remaining of [next.remaining, [sibling, spare]])
        expect(decide({ ...next, remaining })).toMatchObject({ kind: 'RUN', runnable: ['other'] });
      for (const block of [{ held: true }, { overCapMicroUsd: 1 }, { conflictRequestKeys: ['conflict'] }, { overrunRequestKeys: ['over'] }])
        expect(decide({ ...next, ledger: { ...world.ledger, ...block } })).toMatchObject({ kind: 'FAULT', runnable: [] });
      expect(decide({ ...next, active: false }).kind).toBe('STOP');
    });
    it('after painting, collects the saved review and waits for the last receipt before parking', () => {
      expect(decide({ ...world, remaining: [spare], pendingReviews: 1 }).kind).toBe('NO_PATH');
      expect(decide({ ...next, remaining: [spare], pendingReviews: 1 })).toMatchObject({
        kind: 'RUN', reason: 'RUN REVIEW_SAVED_PIXELS', runnable: [] });
      expect(decide({ ...next, remaining: [spare, { ...sibling, rest: 'waiting' }] })).toMatchObject({
        kind: 'WAIT', checkAt: world.now + 60_000 });
      expect(decide({ ...next, remaining: [spare], ledger: { ...world.ledger, pendingRequestKeys: ['open'] } }).kind).toBe('WAIT');
      expect(decide({ ...next, remaining: [spare, { ...sibling, rest: 'evidence' }] }).kind).toBe('FAULT');
      expect(decide({ ...next, remaining: [spare] })).toMatchObject({
        kind: 'NO_PATH', reason: 'NO_PATH SPARE_ALREADY_REJECTED spent', alternatives: [{ complete: true }] });
    });
  });
  it('requires the reviewed pixels, rejected asset, geometry and slot before declaring a quality refusal', () => {
    const dual = { imageSha256: 'a'.repeat(64), geometrySha256: 'b'.repeat(64), hideId: 'sydney', sceneVersion: 13 };
    const receipt = { hide: 'sydney', reviewState: 'board-review-complete', boardReview: { dual },
      verdict: { verdict: 'fail' }, qualityDisposition: { state: 'retry' },
      judgedSha256: dual.imageSha256, geometrySha256: dual.geometrySha256 };
    const row = { assetId: 'a', status: 'FAILED', rejectedAssetIdsJson: '["a"]', judgeJson: JSON.stringify(receipt) };
    expect(reviewedFailure26(row, 'sydney', 13)).toBe(true);
    expect(reviewedFailure26(row, 'sydney', 12)).toBe(false);
    expect(reviewedFailure26(row, 'other', 13)).toBe(false);
    for (const change of [{ assetId: 'b' }, { judgeJson: '{' }, { status: 'APPROVED' }, { rejectedAssetIdsJson: '[]' }])
      expect(reviewedFailure26({ ...row, ...change }, 'sydney', 13)).toBe(false);
    for (const change of [{ wireFault: 'schema' }, { verdict: null }, { judgedSha256: 'b'.repeat(64) },
      { geometrySha256: 'a'.repeat(64) }, { boardReview: { dual: { ...dual, quality: { structuredFault: {} } } } }])
      expect(reviewedFailure26({ ...row, judgeJson: JSON.stringify({ ...receipt, ...change }) }, 'sydney', 13)).toBe(false);
  });
  it('binds the historical v12 review to its own guide, without accepting a missing Detective version', () => {
    const hash = 'a'.repeat(64), hideId = 'explorer-slot';
    const dual = { imageSha256: hash, geometrySha256: hash, hideId };
    const guide = { version: 'local-patch-placement-guide/v2', hideId, attempt: 2, sceneVersion: 12,
      sourceSha256: hash, geometrySha256: hash, reviewAuthorizationSha256: hash };
    const receipt = { hide: hideId, reviewState: 'board-review-complete', boardReview: { dual },
      placementGuide: guide, verdict: { verdict: 'fail' }, qualityDisposition: { state: 'retry' },
      judgedSha256: hash, geometrySha256: hash };
    const row = { assetId: 'a', status: 'FAILED', attempts: 2, rejectedAssetIdsJson: '["a"]',
      judgeJson: JSON.stringify(receipt) };
    expect(reviewedFailure26(row, hideId, 12)).toBe(true);
    expect(reviewedFailure26(row, hideId, 13)).toBe(false);
    expect(reviewedFailure26({ ...row, attempts: 3 }, hideId, 12)).toBe(false);
    for (const placementGuide of [null, {}, { ...guide, hideId: 'other' }, { ...guide, sceneVersion: 13 },
        { ...guide, attempt: 1 }, { ...guide, sourceSha256: 'missing' }])
      expect(reviewedFailure26({ ...row, judgeJson: JSON.stringify({ ...receipt, placementGuide }) }, hideId, 12)).toBe(false);
    for (const sceneVersion of [null, 12, 13])
      expect(reviewedFailure26({ ...row, judgeJson: JSON.stringify({ ...receipt,
        boardReview: { dual: { ...dual, sceneVersion } } }) }, hideId, 12)).toBe(false);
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

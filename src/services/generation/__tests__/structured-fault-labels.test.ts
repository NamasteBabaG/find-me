/**
 * A readable failure answer must stay readable when the judge names several
 * checks in one fault row. 21.12 Kingdom: one row carried
 * "childComplete, pictureWhole, neighborsIntact, severeSeam" (68 characters),
 * the 40-character label bound refused the whole paid answer, and the game
 * stopped. Every reader of that text must agree, and no reading may approve.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { crownTabQualityCut } from '@/domain/generation/crown-tab';
import { QUALITY_FAULT_CHECKS, namedFaultChecks } from '@/domain/generation/fault-labels';
import { legacyScaleRefusal, seamRefusal } from '@/domain/generation/source-body-seam';
import { structuredMediumFault, structuredMediumFormat, structuredMediumTarget, type StructuredMediumTarget } from '@/domain/generation/structured-medium-review';
import { SUBJECT_QUALITY_BUNDLE_VERSION } from '@/domain/generation/subject-quality-bundle';
import { readSubjectAnswerV2, SUBJECT_CHECKS_V2, SUBJECT_POLICY_V2 } from '@/domain/generation/subject-policy';
import { TARGET_HEAD_VISIBLE_VERSION } from '@/domain/generation/target-head-return';
import { structuredMediumPolicy } from '@/domain/generation/visual-review-policy';
import { SOURCE_NEIGHBOR_BUNDLE_VERSION, SOURCE_NEIGHBOR_GAMEPLAY_POLICY, SOURCE_NEIGHBOR_GAMEPLAY_READER,
  SOURCE_NEIGHBOR_POLICY, SOURCE_NEIGHBOR_READER } from '@/domain/scene/local-patch-source-neighbors';
import { CURRENT_QUALITY_READER, readQualityStage, type QualityStage } from '../local-patch-dual-evidence';
import { INTEGRATED_REQUIRED_CHECKS, localPatchQualityDisposition } from '../local-patch-judge';
import { subjectPlanOfHide } from '../subject-enrollment';
import { document } from './engine-replay/readers';
import { syntheticSydneyReview } from './structured-medium-fixture';
import { locatedDefects } from '@/domain/generation/subject-painter';
import { retainedWindowNeighborAlternateAllowed } from '@/domain/generation/retained-window';
import { CONTINUITY_READER_BOUNDED, type ContinuityReading } from '@/domain/scene/local-patch-body-continuity';
import { RETAINED_KINGDOM_TAIL_WINDOWS, RETAINED_WINDOW_NEIGHBOR_ALTERNATE } from '../../../../content/detectives/retained-window-v1';
import { retainedKingdomTailEligible, retainedNeighborAlternateEligible } from '../retained-window-recovery';
import { withAnatomy } from '../local-patch-dual-review';
import { withSubjectV2 } from '../local-patch-subject-review';

const sydney = syntheticSydneyReview('synthetic');
const head = sydney.proof.headEvidence, hideId = head.hideId;
const target = structuredMediumTarget(hideId, head, false);
const KINGDOM_LABEL = 'childComplete, pictureWhole, neighborsIntact, severeSeam';
const WHERE = 'At the lower join the child body ends at a straight edge and the stall post beside her is cut.';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function stage(raw: string): QualityStage {
  const policy = structuredMediumPolicy('flex', false);
  return { requestKey: 'synthetic', fingerprint: 'a'.repeat(64), attempt: 1, policy, model: policy.model, raw,
    finishReason: 'stop', wireFault: null, costMicroUsd: 20_000, reader: CURRENT_QUALITY_READER, headEvidence: head, subjectBundle: {
      version: SUBJECT_QUALITY_BUNDLE_VERSION, subjectPolicy: SUBJECT_POLICY_V2, photoSha256: '8'.repeat(64), planSha256: '9'.repeat(64) } };
}
type Fault = { check: string; where: string };
/** One structured answer whose quality verdict is changed and whose doubt is stated. */
function answer(change: Record<string, unknown>, faults: Fault[], doubt = false, subjectChange?: Record<string, unknown>) {
  const doc = document();
  const row = doc.assessment.quality.hides[0]!;
  const verdict = { ...row.verdict, ...change, faults };
  return JSON.stringify({ ...doc, doubt, doubtReason: doubt ? 'The join is hard to judge at this scale.' : null,
    assessment: { ...doc.assessment, quality: { hides: [{ ...row, verdict }] },
      subject: { ...doc.assessment.subject, ...subjectChange } } });
}
const failing = (names: readonly string[], status: 'fail' | 'unsure' = 'fail') =>
  ({ ...Object.fromEntries(names.map(n => [n, status])), verdict: status });
const read = (raw: string) => readQualityStage(stage(raw), hideId, 13);
const disposition = (raw: string) => localPatchQualityDisposition(read(raw), 13, { hideId, reader: CURRENT_QUALITY_READER });

describe('the provider wire stays byte-identical', () => {
  // Pinned on 0babc726 before the change: request fingerprints and saved paid answers still match.
  const binding = (gameplay: boolean) => ({ version: SOURCE_NEIGHBOR_BUNDLE_VERSION, candidateSha256: head.shippingSha256,
    contractSha256: 'a'.repeat(64), ...(gameplay ? { policy: SOURCE_NEIGHBOR_GAMEPLAY_POLICY, reader: SOURCE_NEIGHBOR_GAMEPLAY_READER }
      : { policy: SOURCE_NEIGHBOR_POLICY, reader: SOURCE_NEIGHBOR_READER }) }) as const;
  const targets: [string, StructuredMediumTarget, string][] = [
    ['plain', target, '81d9038553caedaee6ccb3ec5b9c84396ebdb2fa1b6cceed0591a505f519c23b'],
    ['crowd face-scale', { ...target, faceScale: true, crowd: true, headVersion: TARGET_HEAD_VISIBLE_VERSION },
      '37edd52eca6dc3c237a825769940b50e584133e421ae251bf8a985899035a9eb'],
    ['neighbors', { ...target, neighbors: { binding: binding(false), ids: ['source-child', 'other-person'] } },
      'aca75e9acc6b22d6722e8b21ae99eae396e5a8e100426dc2e10a385bf537870e'],
    ['gameplay neighbors', { ...target, neighbors: { binding: binding(true), ids: ['source-child'] } },
      '4e3a4d0620af7473a73eb2009eddd5993aac6efa774f1830d015807f7e7e8f00'],
    ['sydney', sydney.target, 'cb28a81294106d0fb24131732ad0ef7afe83bd3d93b37006bf70e8eab4723b5e'],
  ];
  it.each(targets)('%s', (_label, t, pinned) => {
    expect(sha(JSON.stringify(structuredMediumFormat(t)))).toBe(pinned);
  });
});

describe('several check names in one fault row', () => {
  it('reads the 21.12 Kingdom answer as a readable failure, one located fault per named check', () => {
    expect(KINGDOM_LABEL.length).toBeGreaterThan(40);
    const raw = answer(failing(['childComplete', 'pictureWhole', 'neighborsIntact', 'severeSeam']), [{ check: KINGDOM_LABEL, where: WHERE }], true);
    expect(structuredMediumFault(raw, target)).toBeNull();
    const v = read(raw)!;
    expect(v).not.toBeNull();
    expect(v.verdict).toBe('fail');
    for (const check of ['childComplete', 'pictureWhole', 'neighborsIntact', 'severeSeam'])
      expect(v.faults).toContainEqual({ check, where: WHERE });
    // The answer's own row is kept: nothing the judge wrote is removed.
    expect(v.faults).toContainEqual({ check: KINGDOM_LABEL, where: WHERE });
    expect(v.unclassified).toEqual([WHERE]);
    const d = disposition(raw);
    expect(d.state).toBe('retry');
    expect([...d.faults].sort()).toEqual(['childComplete', 'neighborsIntact', 'pictureWhole', 'severeSeam']);
  });
  it.each([
    ['commas', 'childComplete, pictureWhole, neighborsIntact, severeSeam'],
    ['semicolons', 'childComplete; pictureWhole; neighborsIntact; severeSeam'],
    ['slashes', 'childComplete/pictureWhole/neighborsIntact/severeSeam'],
    ['and', 'childComplete and pictureWhole and neighborsIntact and severeSeam'],
    ['whitespace', 'childComplete pictureWhole neighborsIntact severeSeam'],
  ])('splits a long label joined by %s', (_label, check) => {
    expect(check.length).toBeGreaterThan(40);
    expect(namedFaultChecks(check, QUALITY_FAULT_CHECKS)).toEqual(['childComplete', 'pictureWhole', 'neighborsIntact', 'severeSeam']);
    const raw = answer(failing(['childComplete', 'pictureWhole', 'neighborsIntact', 'severeSeam']), [{ check, where: WHERE }]);
    expect(structuredMediumFault(raw, target)).toBeNull();
    expect(disposition(raw).state).toBe('retry');
  });
  it('keeps an unknown or partly unknown long label a fault, never a shape error and never split', () => {
    for (const check of ['the left arm of the child near the stall post', 'childComplete, pictureWhole and the left arm'.padEnd(41, '.')]) {
      expect(namedFaultChecks(check, QUALITY_FAULT_CHECKS)).toBeNull();
      const raw = answer(failing(['pictureWhole']), [{ check, where: WHERE }]);
      expect(structuredMediumFault(raw, target)).toBeNull();
      const v = read(raw)!;
      expect(v.faults).toEqual([{ check, where: WHERE }]);
      expect(v.unclassified).toEqual([WHERE]);
      expect(v.verdict).not.toBe('pass');
      expect(disposition(raw).state).not.toBe('acceptable');
    }
  });
  it('reads a label of 40 characters or fewer exactly as before (monotonic)', () => {
    const check = 'childComplete, pictureWhole';
    const raw = answer(failing(['childComplete', 'pictureWhole']), [{ check, where: WHERE }]);
    const v = read(raw)!;
    expect(v.faults).toEqual([{ check, where: WHERE }]);
    expect(v.unclassified).toEqual([WHERE]);
  });
  it('keeps every minimum, enum and bound of the answer rows: an empty label, 601-character location or 17 rows stay refused everywhere', () => {
    const many = Array.from({ length: 17 }, () => ({ check: 'pictureWhole', where: WHERE }));
    for (const raw of [answer(failing(['pictureWhole']), [{ check: '', where: WHERE }]),
      answer(failing(['pictureWhole']), [{ check: 'pictureWhole', where: 'x'.repeat(601) }]),
      answer(failing(['pictureWhole']), many)]) {
      expect(structuredMediumFault(raw, target)?.code).toBe('shape');
      expect(read(raw)).toBeNull();
    }
  });
  it('counts the answer\'s own rows, not the rows a split derives', () => {
    const rows = [...Array.from({ length: 15 }, () => ({ check: 'pictureWhole', where: WHERE })), { check: KINGDOM_LABEL, where: WHERE + ' Again.' }];
    const raw = answer(failing(['childComplete', 'pictureWhole', 'neighborsIntact', 'severeSeam']), rows);
    expect(structuredMediumFault(raw, target)).toBeNull();
    const v = read(raw)!;
    expect(v.faults.length).toBeGreaterThan(16);
    expect(disposition(raw).state).toBe('retry');
  });
});

describe('hard safety rules', () => {
  it('never turns a fail, an unsure or a stated doubt into a pass or an acceptance', () => {
    const named = ['childComplete', 'pictureWhole', 'neighborsIntact', 'severeSeam'];
    for (const status of ['fail', 'unsure'] as const) for (const doubt of [false, true]) for (const claimed of ['pass', 'fail', 'unsure']) {
      const raw = answer({ ...failing(named, status), verdict: claimed }, [{ check: KINGDOM_LABEL, where: WHERE }], doubt);
      const v = read(raw);
      expect(v?.verdict).not.toBe('pass');
      expect(disposition(raw).state).not.toBe('acceptable');
    }
  });
  it('never makes an answer with a fault clean, even when every grade says pass', () => {
    for (const check of [KINGDOM_LABEL, 'severeSeam; severeSeam; severeSeam; severeSeam', 'an unnamed defect at the lower join of the window']) {
      const raw = answer({}, [{ check, where: WHERE }]);
      expect(structuredMediumFault(raw, target)).toBeNull();
      const v = read(raw)!;
      expect(v.verdict).not.toBe('pass');
      expect(v.faults.length).toBeGreaterThan(0);
      expect(disposition(raw).state).not.toBe('acceptable');
    }
  });
  it('opens no "all faults are check X" recovery for a split or unknown label', () => {
    // crown-tab: childComplete/pictureWhole/severeSeam only.
    const crown = answer(failing(['childComplete', 'pictureWhole', 'severeSeam']), [{ check: 'childComplete, pictureWhole, severeSeam, childComplete', where: WHERE }]);
    expect(crownTabQualityCut(read(crown))).toBe(false);
    // The same faults written one per row do open it: the split, not the evidence, is what is refused.
    const crownRows = answer(failing(['childComplete', 'pictureWhole', 'severeSeam']),
      ['childComplete', 'pictureWhole', 'severeSeam'].map(check => ({ check, where: WHERE })));
    expect(crownTabQualityCut(read(crownRows))).toBe(true);
    // source-body-seam / source-body-gap / player-scale: severeSeam and pictureWhole only.
    const seam = answer(failing(['pictureWhole', 'severeSeam']), [{ check: 'severeSeam / pictureWhole / severeSeam / pictureWhole', where: WHERE }]);
    expect(seamRefusal(read(seam) as unknown as Record<string, unknown>)).toBe(false);
    expect(legacyScaleRefusal(read(seam) as unknown as Record<string, unknown>)).toBe(false);
    const seamRows = answer(failing(['pictureWhole', 'severeSeam']), ['pictureWhole', 'severeSeam'].map(check => ({ check, where: WHERE })));
    expect(seamRefusal(read(seamRows) as unknown as Record<string, unknown>)).toBe(true);
  });
});

describe('the subject reader of the same text', () => {
  const plan = subjectPlanOfHide(document().assessment.subject.hideId, 13)!;
  const subject = (checks: Record<string, unknown>, faults: Fault[]) => {
    const doc = document().assessment.subject;
    return JSON.stringify({ ...doc, checks: { ...doc.checks, ...checks }, faults });
  };
  const failed = (status: string) => ({ status, observation: 'Controlled observation on synthetic pixels from a fixed example.' });
  const expected = { hideId: plan.hideId, ageYears: 8, plan };
  it('splits a long label of subject checks and keeps the row', () => {
    const check = 'photoLikeness, canonicalAgreement, faceVisible';
    expect(check.length).toBeGreaterThan(40);
    const raw = subject({ photoLikeness: failed('fail'), canonicalAgreement: failed('fail'), faceVisible: failed('fail') }, [{ check, where: WHERE }]);
    const r = readSubjectAnswerV2(raw, expected);
    if (!r.ok) throw Error('unreadable');
    expect(r.disposition).toBe('repair');
    for (const name of ['photoLikeness', 'canonicalAgreement', 'faceVisible']) expect(r.faults).toContainEqual({ check: name, where: WHERE });
    expect(r.faults).toContainEqual({ check, where: WHERE });
    expect(r.derived).toContain('unclassified-fault');
    // The whole structured answer passes the gate with the same subject row.
    const whole = answer({}, [], false, JSON.parse(raw));
    expect(structuredMediumFault(whole, target)).toBeNull();
  });
  it('never passes a long or unknown subject label beside all-pass checks', () => {
    for (const check of ['photoLikeness; perceivedAge; requiredWardrobe', 'the face is a slightly different child than the photo']) {
      const r = readSubjectAnswerV2(subject({}, [{ check, where: WHERE }]), expected);
      if (!r.ok) throw Error('unreadable');
      expect(r.disposition).not.toBe('pass');
      expect(r.derived).toContain('unclassified-fault');
    }
  });
  it('keeps the subject row bounds the gate keeps', () => {
    const long = subject({ photoLikeness: failed('fail') }, [{ check: 'photoLikeness', where: 'x'.repeat(801) }]);
    expect(readSubjectAnswerV2(long, expected).ok).toBe(false);
    expect(structuredMediumFault(answer({}, [], false, JSON.parse(long)), target)?.code).toBe('shape');
  });
});

describe('the known check names', () => {
  it('are exactly the verdict checks of the structured question and the integrated reader', () => {
    expect([...QUALITY_FAULT_CHECKS].sort()).toEqual([...new Set(INTEGRATED_REQUIRED_CHECKS)].sort());
    const keys = Object.keys(document().assessment.quality.hides[0]!.verdict)
      .filter(k => !['verdict', 'reason', 'faults', 'integrationEvidence', 'boundaryIntegrity'].includes(k));
    expect([...QUALITY_FAULT_CHECKS].sort()).toEqual(keys.sort());
    expect(SUBJECT_CHECKS_V2).toEqual(['photoLikeness', 'canonicalAgreement', 'faceVisible', 'perceivedAge', 'requiredWardrobe']);
  });
});

describe('review follow-up: shortcuts that read the disposition faults', () => {
  const tail = RETAINED_KINGDOM_TAIL_WINDOWS[0]!;
  const receipt = (raw: string) => ({ wireFault: null, reviewState: 'board-review-complete', verdict: read(raw),
    qualityDisposition: disposition(raw), selfRepair: { subjectContext: { intrinsic: false } } });
  it('keeps the Kingdom tail window closed for a split label, open for the same faults one per row', () => {
    const split = answer(failing(['severeSeam', 'childComplete']), [{ check: 'severeSeam, childComplete, severeSeam, childComplete', where: WHERE }]);
    const rows = answer(failing(['severeSeam', 'childComplete']), ['severeSeam', 'childComplete'].map(check => ({ check, where: WHERE })));
    expect(receipt(split).qualityDisposition).toMatchObject({ state: 'retry' });
    expect([...receipt(split).qualityDisposition.faults].sort()).toEqual(['childComplete', 'severeSeam']);
    expect(retainedKingdomTailEligible(receipt(split), 3, tail.authority.hideId, tail.sourceRequestKey)).toBe(false);
    expect(retainedKingdomTailEligible(receipt(rows), 3, tail.authority.hideId, tail.sourceRequestKey)).toBe(true);
  });
  it('keeps the neighbor alternate closed for a split label, open for the same faults one per row', () => {
    const a = RETAINED_WINDOW_NEIGHBOR_ALTERNATE;
    const old = (raw: string) => ({ ...receipt(raw), retainedWindow: { sourceRequestKey: a.failedSourceKey } });
    const split = answer(failing(['pictureWhole', 'neighborsIntact']), [{ check: 'pictureWhole and neighborsIntact and pictureWhole', where: WHERE }]);
    const rows = answer(failing(['pictureWhole', 'neighborsIntact']), ['pictureWhole', 'neighborsIntact'].map(check => ({ check, where: WHERE })));
    expect(old(split).qualityDisposition.state).toBe('retry');
    expect(retainedNeighborAlternateEligible(old(split), a.hideId)).toBe(false);
    expect(retainedNeighborAlternateEligible(old(rows), a.hideId)).toBe(true);
    const valid = { currentSourceKey: a.failedSourceKey, failedSourceKey: a.failedSourceKey, replacementSourceKey: a.replacementSourceKey,
      reviewState: 'board-review-complete', disposition: 'retry', verdict: 'fail', faults: ['pictureWhole', 'neighborsIntact'] };
    expect(retainedWindowNeighborAlternateAllowed(valid)).toBe(true);
    expect(retainedWindowNeighborAlternateAllowed({ ...valid, unclassified: [] })).toBe(true);
    for (const unclassified of [[WHERE], null, 'x']) expect(retainedWindowNeighborAlternateAllowed({ ...valid, unclassified })).toBe(false);
  });
});

describe('review follow-up: derived rows never count toward or crowd out the 16-row bound', () => {
  const WHERE2 = 'A second location: the stall post beside the child is cut at the window edge.';
  // 15 of the answer's own rows; the long label derives four more (19 in the verdict).
  const crowded = () => answer(failing(['childComplete', 'pictureWhole', 'neighborsIntact', 'severeSeam']),
    [...Array.from({ length: 14 }, () => ({ check: 'severeSeam', where: WHERE })), { check: KINGDOM_LABEL, where: WHERE2 }]);
  const verdicts = () => ({ [hideId]: read(crowded())! });
  const plan = subjectPlanOfHide(document().assessment.subject.hideId, 13)!;
  const subjectReading = (status: 'fail' | 'unsure') => {
    const doc = document().assessment.subject;
    const r = readSubjectAnswerV2(JSON.stringify({ ...doc, checks: { ...doc.checks, photoLikeness: { status,
      observation: 'Controlled observation on synthetic pixels from a fixed example.' } },
      faults: status === 'fail' ? [{ check: 'photoLikeness', where: 'The eyes are set wider than in the photo.' }] : [] }),
      { hideId: plan.hideId, ageYears: 8, plan });
    if (!r.ok) throw Error('unreadable');
    return r;
  };
  const anatomy: ContinuityReading = { ok: true, reader: CONTINUITY_READER_BOUNDED, crowd: false, people: [{ id: hideId + ':people',
    state: 'broken', visibleBody: true, headConnection: 'connected', headTrace: 'The head joins the neck and shoulders.',
    bodyTrace: 'The torso is cut at the waist by a hard edge.', occlusion: '', role: null,
    faults: [{ kind: 'hard-cut', where: 'ANATOMY hard cut at the waist of the child' }] }] };
  it('starts from a readable 19-row verdict', () => {
    expect(verdicts()[hideId]!.faults).toHaveLength(19);
  });
  it('keeps a located subject failure after the answer rows', () => {
    const v = withSubjectV2(verdicts(), hideId, subjectReading('fail'), null, CURRENT_QUALITY_READER, 13)[hideId]!;
    expect(v).not.toBeNull();
    expect(v.faults.some(f => f.where.startsWith('SUBJECT photoLikeness'))).toBe(true);
    expect(v.faults).toContainEqual({ check: KINGDOM_LABEL, where: WHERE2 });
    expect(v.verdict).toBe('fail');
  });
  it('re-reads an uncertain subject without becoming unreadable', () => {
    const v = withSubjectV2(verdicts(), hideId, subjectReading('unsure'), null, CURRENT_QUALITY_READER, 13)[hideId];
    expect(v).not.toBeNull();
    expect(v!.verdict).not.toBe('pass');
  });
  it('keeps a located anatomy failure and re-reads anatomy uncertainty without becoming unreadable', () => {
    const repaired = withAnatomy(verdicts(), hideId, 'repair', anatomy, CURRENT_QUALITY_READER, 13)[hideId]!;
    expect(repaired).not.toBeNull();
    expect(repaired.faults).toContainEqual({ check: 'pictureWhole', where: 'ANATOMY hard cut at the waist of the child' });
    const uncertain = withAnatomy(verdicts(), hideId, 'uncertain', anatomy, CURRENT_QUALITY_READER, 13)[hideId];
    expect(uncertain).not.toBeNull();
    expect(uncertain!.verdict).not.toBe('pass');
    expect(uncertain!.faults).toContainEqual({ check: KINGDOM_LABEL, where: WHERE2 });
  });
  it('quotes one shared location once to the painter', () => {
    const r = readSubjectAnswerV2(JSON.stringify({ ...document().assessment.subject,
      faults: [{ check: 'photoLikeness, canonicalAgreement, faceVisible', where: WHERE }, { check: 'faceVisible', where: WHERE2 }] }),
      { hideId: plan.hideId, ageYears: 8, plan });
    if (!r.ok) throw Error('unreadable');
    const lines = locatedDefects(r.faults, ['photoLikeness', 'canonicalAgreement', 'faceVisible']);
    expect(lines.filter(line => line.endsWith(WHERE))).toHaveLength(1);
    expect(lines).toHaveLength(2);
    // Distinct rows that merely share a location are quoted as before.
    expect(locatedDefects([{ check: 'photoLikeness', where: WHERE }, { check: 'faceVisible', where: WHERE }], ['photoLikeness', 'faceVisible'])).toHaveLength(2);
  });
});

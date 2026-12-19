/** Synthetic inner documents exercise the pinned readers. No source-neighbor photo, approval or live proof. */
import { inspectReview } from '@/domain/generation/planner/evidence';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION as version } from '@/domain/generation/single-visual-review';
import { singleMediumReviewPolicy } from '@/domain/generation/visual-review-policy';
import { SUBJECT_QUALITY_BUNDLE_VERSION as combined } from '@/domain/generation/subject-quality-bundle';
import { readSubjectAnswerV2, SUBJECT_POLICY_V2 as subjectPolicy } from '@/domain/generation/subject-policy';
import { localPatchRuntimeContinuityVerdict } from '@/domain/scene/local-patch-body-continuity';
import { readQualityStage, subjectStageRaw, readContinuityStage, CURRENT_QUALITY_READER } from '../../local-patch-dual-evidence';
import { DUAL_VISUAL_REVIEW_VERSION } from '../../visual-review-release';
import { localPatchHideEvidenceIds, localPatchQualityDisposition } from '../../local-patch-judge';
import { subjectPlanOfHide } from '../../subject-enrollment';
import { GOOD_V12_VERDICT, longAnswer } from '../local-patch-dual-fixtures';

import { TARGET_HEAD_RETURN_VERSION, type TargetHeadEvidence } from '@/domain/generation/target-head-return';

const defaultHide = 'sydney-detectives-hide-1';
const face = { left: 105, top: 120, width: 85, height: 105 };
const headEvidence: TargetHeadEvidence = {
  version: TARGET_HEAD_RETURN_VERSION, gameId: 'synthetic', hideId: defaultHide, sourceRequestKey: 'stub-image',
  sourceFingerprint: '3'.repeat(64), sourcePayloadSha256: '4'.repeat(64), normalizedRawSha256: '5'.repeat(64),
  shippingSha256: '1'.repeat(64), geometrySha256: '6'.repeat(64), identitySha256: '7'.repeat(64),
  returned: { left: 45, top: 40, width: 260, height: 440 }, feather: 12,
};
const observed = (status = 'pass') => ({ status, observation: 'Controlled observation on synthetic pixels from a fixed example.' });

export function document(hideId = defaultHide) {
  const plan = subjectPlanOfHide(hideId, 13)!;
  return { head: { version: TARGET_HEAD_RETURN_VERSION, rawHead: face, shippingHead: face,
      rawCrown: 'pass', shippingCrown: 'pass', observation: 'Synthetic boundary evidence' }, version, doubt: false, doubtReason: null, continuity: JSON.parse(longAnswer(hideId, 80, 90, 100)),
    assessment: { version: combined,
      quality: { hides: [{ hideId, evidenceIds: localPatchHideEvidenceIds(hideId), verdict: { ...GOOD_V12_VERDICT } }] },
      subject: { hideId, subjectPolicy, checks: { photoLikeness: observed(), canonicalAgreement: observed(), faceVisible: observed(),
        perceivedAge: { ...observed(), estimatedMinYears: 7, estimatedMaxYears: 9 },
        requiredWardrobe: observed(plan.warmHat ? 'pass' : 'not-required') },
        appearance: { head: 'three-quarter', expression: 'focused', engagement: 'acting', portraitCopy: false }, faults: [] } } };
}

export function read(raw: string, compat = false, hideId = defaultHide) {
  const plan = subjectPlanOfHide(hideId, 13)!;
  return inspectReview({ status: 'COMPLETE', raw }, version, compat, normalized => {
    const policy = singleMediumReviewPolicy();
    const base = { requestKey: 'synthetic-sydney', fingerprint: 'a'.repeat(64), attempt: 1, policy, model: policy.model,
      wireFault: null, finishReason: 'stop', costMicroUsd: 20_000,
      raw: normalized, headEvidence: { ...headEvidence, hideId } };
    const verdict = readQualityStage({ ...base, reader: CURRENT_QUALITY_READER,
      subjectBundle: { version: combined, photoSha256: 'b'.repeat(64), planSha256: 'c'.repeat(64), subjectPolicy } }, hideId, 13);
    const subject = readSubjectAnswerV2(subjectStageRaw({ ...base, combined }), { hideId, ageYears: 8, plan });
    const anatomy = readContinuityStage(base, hideId, DUAL_VISUAL_REVIEW_VERSION);
    const result = anatomy?.ok && localPatchRuntimeContinuityVerdict(anatomy).disposition;
    const disposition = localPatchQualityDisposition(verdict, 13, { hideId, reader: CURRENT_QUALITY_READER }).state;
    return { verdict: !verdict ? 'INVALID' : disposition === 'acceptable' && verdict.verdict === 'pass' ? 'VALID'
      : disposition === 'retry' && verdict.verdict === 'fail' ? 'HARD_FAIL' : 'INCONCLUSIVE',
      readSubject: !subject.ok ? 'INVALID' : subject.disposition === 'pass' ? 'VALID'
        : subject.disposition === 'repair' ? 'HARD_FAIL' : 'INCONCLUSIVE',
      readAnatomy: !result ? 'INVALID' : result === 'pass' ? 'VALID' : result === 'repair' ? 'HARD_FAIL' : 'INCONCLUSIVE' };
  });
}

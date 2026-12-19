import { prepareSourceNeighborContract, SOURCE_NEIGHBOR_ANSWER_VERSION, SOURCE_NEIGHBOR_BUNDLE_VERSION,
  SOURCE_NEIGHBOR_CONTRACT_VERSION, SOURCE_NEIGHBOR_POLICY, SOURCE_NEIGHBOR_READER } from '@/domain/scene/local-patch-source-neighbors';
import { TARGET_HEAD_RETURN_VERSION, type TargetHeadEvidence } from '@/domain/generation/target-head-return';
import { structuredMediumTarget } from '@/domain/generation/structured-medium-review';
import { SUBJECT_POLICY_V2 } from '@/domain/generation/subject-policy';
import { SUBJECT_QUALITY_BUNDLE_VERSION } from '@/domain/generation/subject-quality-bundle';
import { document } from './engine-replay/readers';

/** The real Sydney hide ID, invented rectangles and digests, no source image. */
export function syntheticSydneyReview(gameId: string, shippingSha256 = 'a'.repeat(64)) {
  const hideId = 'sydney-detectives-hide-1';
  const headEvidence: TargetHeadEvidence = { version: TARGET_HEAD_RETURN_VERSION, gameId, hideId, sourceRequestKey: 'fake-paint',
    sourceFingerprint: '3'.repeat(64), sourcePayloadSha256: '4'.repeat(64), normalizedRawSha256: '5'.repeat(64),
    shippingSha256, geometrySha256: 'b'.repeat(64), identitySha256: 'c'.repeat(64),
    returned: { left: 45, top: 40, width: 260, height: 440 }, feather: 12 };
  const context = { boardId: 'sydney', hideId, crop: { left: 0, top: 0, width: 512, height: 768 }, returnRect: headEvidence.returned,
    source: { art: 'public/scenes/synthetic.png', sha256: 'd'.repeat(64), width: 1024, height: 1024 } };
  const registered = [{ sourceId: 'source-child', head: { left: 100, top: 120, width: 85, height: 105 } },
    { sourceId: 'other-person', head: { left: 350, top: 150, width: 40, height: 60 } }];
  const result = prepareSourceNeighborContract({ ...context, version: SOURCE_NEIGHBOR_CONTRACT_VERSION, neighbors: registered }, context);
  if (!result.ok) throw Error('Invalid synthetic registration');
  const fields = { contractSha256: result.contractSha256, candidateSha256: headEvidence.shippingSha256 };
  const sourceNeighbors = { binding: { version: SOURCE_NEIGHBOR_BUNDLE_VERSION, policy: SOURCE_NEIGHBOR_POLICY,
    reader: SOURCE_NEIGHBOR_READER, ...fields }, contract: result.contract, manifestSha256: 'e'.repeat(64) } as const;
  const subjectBundle = { version: SUBJECT_QUALITY_BUNDLE_VERSION, subjectPolicy: SUBJECT_POLICY_V2,
    photoSha256: '8'.repeat(64), planSha256: '9'.repeat(64) } as const;
  const doc = document(hideId);
  const answer = { ...doc, assessment: { version: SOURCE_NEIGHBOR_BUNDLE_VERSION, assessment: doc.assessment,
    sourceNeighbors: { version: SOURCE_NEIGHBOR_ANSWER_VERSION, ...fields, neighbors: registered.map(({ sourceId, head }) => ({
      sourceId, status: 'pass', outcome: 'preserved', after: [{ ref: 'after-' + sourceId, rect: head }], remnants: 'none',
      occluder: null, observation: 'Unique synthetic mapping without fragments.' })) } } };
  return { target: structuredMediumTarget(hideId, headEvidence, false, sourceNeighbors), answer,
    proof: { headEvidence, sourceNeighbors, subjectBundle } };
}

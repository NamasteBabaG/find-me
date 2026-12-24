import { z } from 'zod';
import { CONTINUITY_FAULT_KINDS } from '../scene/local-patch-body-continuity';
import { SOURCE_NEIGHBOR_ANSWER_VERSION, SOURCE_NEIGHBOR_BUNDLE_VERSION, SOURCE_NEIGHBOR_GAMEPLAY_ANSWER,
  SOURCE_NEIGHBOR_GAMEPLAY_READER, SOURCE_NEIGHBOR_LIMITS, type SourceNeighborContract } from '../scene/local-patch-source-neighbors';
import { duplicates } from './planner/evidence';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from './single-visual-review';
import { sourceNeighborQualityBundleBindingSchema, type SourceNeighborQualityBundleBinding } from './source-neighbor-quality-bundle';
import { SUBJECT_ENGAGEMENTS_V2, SUBJECT_EXPRESSIONS_V2, SUBJECT_HEADS_V2, SUBJECT_POLICY_V2 } from './subject-policy';
import { SUBJECT_QUALITY_BUNDLE_VERSION } from './subject-quality-bundle';
import { TARGET_HEAD_RETURN_VERSION, TARGET_HEAD_VISIBLE_VERSION, type TargetHeadEvidence } from './target-head-return';
import { STRUCTURED_MEDIUM_REVIEW } from './visual-review-policy';
import { playerArtBoundary, playerArtDetailsSchema, playerArtFaceRendering, playerArtFault, playerArtFaultWithFinish } from './player-art-faults';

type Neighbors = { binding: SourceNeighborQualityBundleBinding; contract: SourceNeighborContract };
export type StructuredMediumTarget = Readonly<{
  version: typeof STRUCTURED_MEDIUM_REVIEW; hideId: string; headVersion: TargetHeadEvidence['version'];
  candidateSha256: string; faceScale: boolean; crowd: boolean; severity?: true; playerArtV2?: true; playerArtV3?: true;
  neighbors?: { binding: SourceNeighborQualityBundleBinding; ids: readonly string[] };
}>;
export type StructuredMediumFault = {
  code: 'empty' | 'syntax' | 'oversize' | 'duplicate' | 'shape' | 'ids' | 'contradiction' | 'wire' | 'unresolved' | 'no-verdict';
  path: string;
};
/** This suffix is the sole difference between the two questions. Removing it
 * must reproduce the first paid fingerprint AND the original body digest. */
export const SAME_PIXEL_REVIEW = 'one-unreadable/v1' as const;
export const SAME_PIXEL_DIRECTION = '\nSAME PIXELS one-unreadable/v1. The previous answer provided no verdict. Independently repeat every required inspection on these exact images. Return one complete JSON document including every verdict, observation and evidence ID. Keep all real defects and uncertainty.';

/** Only a complete, individually billed assistant message can reach this
 * classifier. A broken JSON envelope or a different binding never qualifies. */
export function noStructuredVerdict(raw: string | null, target: StructuredMediumTarget): boolean {
  if (typeof raw !== 'string' || raw.length > 80_000) return false;
  if (!raw.trim() || /^\s*\{\s*\}\s*$/.test(raw)) return true;
  try {
    const value = JSON.parse(raw);
    if (duplicates(raw)) return false;
    const parsed = document(target).safeParse(value);
    if (parsed.success || parsed.error.issues.length !== 1 || value.doubt !== false || value.doubtReason !== null) return false;
    const path = parsed.error.issues[0]!.path.join('.');
    const assessment = target.neighbors ? value.assessment.assessment : value.assessment;
    const prefix = target.neighbors ? 'assessment.assessment.' : 'assessment.';
    const row = assessment.quality.hides[0];
    if (path !== prefix + 'quality.hides.0.verdict.verdict' || Object.hasOwn(row.verdict, 'verdict') ||
        row.evidenceIds[0] !== target.hideId + ':before' || row.evidenceIds[1] !== target.hideId + ':after') return false;
    // Never manufacture a replacement score, or let a missing overall grade
    // erase a located failure or an explicit doubt in another section.
    const { reason: _reason, faults, integrationEvidence: _integration, boundaryIntegrity, faceRendering, ...grades } = row.verdict;
    const clean = (v: unknown) => !!v && typeof v === 'object' && 'status' in v && v.status === 'pass';
    if (target.playerArtV2 && value.continuity.artDetails.length ||
        target.playerArtV3 && faceRendering?.status !== 'illustrated') return false;
    const subject = assessment.subject, trace = value.continuity.cases[0];
    if (faults.length || !Object.values(grades).every(v => v === 'pass') || !Object.values(boundaryIntegrity).every(clean) ||
        subject.faults.length || subject.appearance.portraitCopy || !Object.entries(subject.checks).every(([k, v]) =>
          clean(v) || k === 'requiredWardrobe' && subject.checks.requiredWardrobe.status === 'not-required') ||
        value.head.rawCrown !== 'pass' || value.head.shippingCrown !== 'pass' || target.crowd || trace.state !== 'coherent' ||
        trace.headConnection !== 'connected' || trace.faults.length) return false;
    if (!target.neighbors) return true;
    const ids = new Set<string>(), refs = new Set<string>(), rectangles = new Set<string>();
    for (const n of value.assessment.sourceNeighbors.neighbors) {
      if (ids.has(n.sourceId) || n.status !== 'pass' || n.remnants !== 'none' || !['preserved', 'replaced-whole'].includes(n.outcome)
        || n.occluder !== null || n.after.length !== 1 || refs.has(n.after[0].ref)) return false;
      const rect = JSON.stringify(n.after[0].rect);
      if (rectangles.has(rect)) return false;
      ids.add(n.sourceId); refs.add(n.after[0].ref); rectangles.add(rect);
    }
    return true;
  } catch { return false; }
}

/** Only public hide/registration ids, versions and digest bindings are needed for the schema. */
export function structuredMediumTarget(hideId: string, head: TargetHeadEvidence, crowd: boolean,
    source?: Neighbors, severity?: true, playerArtV2?: true, playerArtV3?: true): StructuredMediumTarget {
  if (head.hideId !== hideId || source && (source.contract.hideId !== hideId || source.binding.candidateSha256 !== head.shippingSha256))
    throw Error('STRUCTURED_REVIEW: candidate binding changed');
  return { version: STRUCTURED_MEDIUM_REVIEW, hideId, headVersion: head.version, candidateSha256: head.shippingSha256,
    faceScale: !!head.faceScale, crowd, ...(severity ? { severity } : {}),
    ...(playerArtV2 ? { playerArtV2 } : {}), ...(playerArtV3 ? { playerArtV3 } : {}),
    ...(source ? { neighbors: { binding: source.binding, ids: source.contract.neighbors.map(n => n.sourceId) } } : {}) };
}

const status = z.enum(['pass', 'fail', 'unsure']);
const observation = (max: number) => z.string().trim().min(12).max(max);
const observed = z.strictObject({ status, observation: observation(800) });
const boundary = z.strictObject({ status, observation: observation(600) });
const rect = z.strictObject({ left: z.int().nonnegative(), top: z.int().nonnegative(), width: z.int().positive(), height: z.int().positive() });
const crown = z.enum(['pass', 'fail', 'uncertain']);
const face = z.strictObject({ newFace: rect, sourceFace: rect, observation: observation(600) });
// A label has no length bound here (fault-labels/v1): the quality and subject
// readers of this same text read a long label as a fault, so the gate must not
// refuse it. The `where` and row bounds stay identical to those readers'.
// One instance per use, as before, so the provider schema keeps its bytes.
const located = (max: number) => z.strictObject({ check: z.string().trim().min(1), where: z.string().trim().min(1).max(max) });
const verdict = z.strictObject({
  childPresent: status, childOnlyOnce: status, childComplete: status, pictureWhole: status, styleMatch: status,
  scaleRight: status, groundContact: status, faceLikeness: status, faceReadable: status, severeSeam: status,
  ageAppropriate: status, lightingMatch: status, neighborsIntact: status, verdict: status, reason: z.string().trim().min(1).max(400),
  faults: z.array(located(600)).max(16), integrationEvidence: z.strictObject({
    style: observation(600), lighting: observation(600), neighbors: observation(600) }),
  boundaryIntegrity: z.strictObject({ left: boundary, top: boundary, right: boundary, bottom: boundary }),
});
const anatomy = {
  state: z.enum(['coherent', 'absent', 'broken', 'unsure']), visibleBody: z.boolean(),
  headConnection: z.enum(['connected', 'naturally-occluded', 'missing', 'merged', 'none', 'unsure']),
  headTrace: observation(16_384), bodyTrace: observation(16_384), occlusion: z.string().max(16_384),
  faults: z.array(z.strictObject({ kind: z.enum(CONTINUITY_FAULT_KINDS), where: z.string().trim().min(8).max(16_384) })).max(32),
};
const id = (v: string) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
function neighborAnswer(n: NonNullable<StructuredMediumTarget['neighbors']>) {
  const { reader, candidateSha256, contractSha256 } = sourceNeighborQualityBundleBindingSchema.parse(n.binding);
  if (!n.ids.length || n.ids.length > SOURCE_NEIGHBOR_LIMITS.neighbors || !n.ids.every(id) ||
      new Set(n.ids).size !== n.ids.length) throw Error('STRUCTURED_REVIEW: invalid registration');
  const gameplay = reader === SOURCE_NEIGHBOR_GAMEPLAY_READER;
  return z.strictObject({
    version: z.enum([gameplay ? SOURCE_NEIGHBOR_GAMEPLAY_ANSWER : SOURCE_NEIGHBOR_ANSWER_VERSION]),
    candidateSha256: z.enum([candidateSha256]), contractSha256: z.enum([contractSha256]),
    neighbors: z.array(z.strictObject({
      sourceId: z.enum(n.ids), status,
      outcome: z.enum(['preserved', 'moved', 'removed-whole', 'replaced-whole', 'naturally-occluded', 'duplicated',
        'fragmented', 'unsure', ...(gameplay ? ['invalid-registration'] : [])]),
      after: z.array(z.strictObject({ ref: z.string().min(1).max(SOURCE_NEIGHBOR_LIMITS.ref), rect })).max(SOURCE_NEIGHBOR_LIMITS.afterPerNeighbor),
      remnants: z.enum(['none', 'present', 'unsure']), occluder: observation(SOURCE_NEIGHBOR_LIMITS.occluder).nullable(),
      observation: observation(SOURCE_NEIGHBOR_LIMITS.observation),
    })).length(n.ids.length),
  });
}

function document(t: StructuredMediumTarget) {
  if (t.version !== STRUCTURED_MEDIUM_REVIEW || !id(t.hideId) || typeof t.faceScale !== 'boolean' || typeof t.crowd !== 'boolean' ||
      !/^[a-f0-9]{64}$/.test(t.candidateSha256) || t.neighbors && t.neighbors.binding.candidateSha256 !== t.candidateSha256 ||
      ![TARGET_HEAD_RETURN_VERSION, TARGET_HEAD_VISIBLE_VERSION].includes(t.headVersion) ||
      t.playerArtV2 && !t.severity || t.playerArtV3 && !t.playerArtV2 ||
      t.faceScale && t.headVersion !== TARGET_HEAD_VISIBLE_VERSION) throw Error('STRUCTURED_REVIEW: invalid target');
  const hideId = z.enum([t.hideId]), evidence = z.enum([t.hideId + ':before', t.hideId + ':after']);
  const subject = z.strictObject({ hideId, subjectPolicy: z.enum([SUBJECT_POLICY_V2]),
    checks: z.strictObject({ photoLikeness: observed, canonicalAgreement: observed, faceVisible: observed,
      perceivedAge: observed.extend({ estimatedMinYears: z.int().min(1).max(18), estimatedMaxYears: z.int().min(1).max(18) }),
      requiredWardrobe: observed.extend({ status: z.enum(['pass', 'fail', 'unsure', 'not-required']) }) }),
    appearance: z.strictObject({ head: z.enum(SUBJECT_HEADS_V2), expression: z.enum(SUBJECT_EXPRESSIONS_V2),
      engagement: z.enum(SUBJECT_ENGAGEMENTS_V2), portraitCopy: z.boolean() }), faults: z.array(located(800)).max(16) });
  const qualityVerdict = t.severity ? verdict.extend({
    faults: z.array(t.playerArtV3 ? playerArtFaultWithFinish : playerArtFault).max(16),
    boundaryIntegrity: z.strictObject({ left: playerArtBoundary, top: playerArtBoundary, right: playerArtBoundary, bottom: playerArtBoundary }),
    ...(t.playerArtV3 ? { faceRendering: playerArtFaceRendering } : {}),
  }) : verdict;
  const quality = z.strictObject({ hides: z.array(z.strictObject({ hideId, evidenceIds: z.array(evidence).length(2), verdict: qualityVerdict })).length(1) });
  const bundle = z.strictObject({ version: z.enum([SUBJECT_QUALITY_BUNDLE_VERSION]), quality, subject });
  const assessment = t.neighbors ? z.strictObject({ version: z.enum([SOURCE_NEIGHBOR_BUNDLE_VERSION]),
    assessment: bundle, sourceNeighbors: neighborAnswer(t.neighbors) }) : bundle;
  const caseId = z.enum([t.hideId + ':people']);
  const trace = t.crowd ? z.strictObject({ id: caseId, unlisted: z.int().nonnegative(),
    people: z.array(z.strictObject({ ref: z.string(), role: z.enum(['target', 'bystander']), ...anatomy })).min(1).max(8) })
    : z.strictObject({ id: caseId, ...anatomy });
  const head = z.strictObject({ version: z.enum([t.headVersion]), rawHead: rect, shippingHead: rect,
    rawCrown: crown, shippingCrown: crown, observation: observation(600), ...(t.faceScale ? { face } : {}) });
  const continuity = z.strictObject({ cases: z.array(trace).length(1) });
  return z.strictObject({ version: z.enum([SINGLE_MEDIUM_VISUAL_REVIEW_VERSION]), assessment,
    continuity: t.playerArtV2 ? continuity.extend({ artDetails: playerArtDetailsSchema }) : continuity, head, doubt: z.boolean(), doubtReason: observation(400).nullable() });
}

/** A closed schema for the exact role set. Keep length/range predicates in the
 * local validators and use only structural constraints on the provider wire. */
export function structuredMediumFormat(target: StructuredMediumTarget) {
  const schema = z.toJSONSchema(document(target), { reused: 'ref', override: ({ jsonSchema }) => {
    for (const k of ['minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minItems', 'maxItems'])
      delete jsonSchema[k];
  } });
  delete schema.$schema;
  return { type: 'json_schema', strict: true, name: 'findme_single_medium_v1', schema } as const;
}

/** A readable shape grants nothing. Quality, head, subject, neighbor and anatomy
 * readers still decide the same immutable text, including every located defect. */
export function structuredMediumFault(raw: string | null, target: StructuredMediumTarget): StructuredMediumFault | null {
  if (typeof raw !== 'string' || !raw.trim()) return { code: 'empty', path: '' };
  if (raw.length > 80_000) return { code: 'oversize', path: '' };
  let value: unknown;
  try {
    value = JSON.parse(raw);
    if (duplicates(raw)) return { code: 'duplicate', path: '' };
  } catch { return { code: 'syntax', path: '' }; }
  const parsed = document(target).safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const named = issue.path.some(k => ['version', 'subjectPolicy', 'hideId', 'evidenceIds', 'id', 'sourceId',
      'candidateSha256', 'contractSha256'].includes(String(k)));
    return { code: named && issue.code === 'invalid_value' ? 'ids' : 'shape', path: issue.path.join('.') };
  }
  const { assessment, continuity, doubt, doubtReason } = parsed.data;
  if (target.playerArtV2) {
    const details = playerArtDetailsSchema.safeParse('artDetails' in continuity ? continuity.artDetails : undefined);
    if (!details.success) return { code: 'shape', path: 'continuity.artDetails' };
    const mapped = details.data.every(({ kind, neighbor }) => neighbor === null || kind === 'fabric-remnant' &&
      'sourceNeighbors' in assessment && assessment.sourceNeighbors.neighbors.some(source => source.sourceId === neighbor.sourceId &&
        source.after.some(part => part.ref === neighbor.afterRef)));
    if (!mapped || new Set(details.data.map(detail => detail.where)).size !== details.data.length)
      return { code: 'ids', path: 'continuity.artDetails' };
  }
  if (doubt !== (doubtReason !== null)) return { code: 'contradiction', path: 'doubtReason' };
  if ('sourceNeighbors' in assessment) {
    const ids = assessment.sourceNeighbors.neighbors.map(x => x.sourceId);
    if (new Set(ids).size !== ids.length) return { code: 'ids', path: 'assessment.sourceNeighbors.neighbors' };
  }
  const pair = 'quality' in assessment ? assessment : assessment.assessment;
  const row = pair.quality.hides[0]!;
  if (row.evidenceIds[0] !== target.hideId + ':before' || row.evidenceIds[1] !== target.hideId + ':after')
    return { code: 'ids', path: 'quality.hides.0.evidenceIds' };
  const { verdict: claimed, reason: _reason, faults, integrationEvidence: _integration,
    boundaryIntegrity, faceRendering: _faceRendering, ...grades } = { faceRendering: undefined, ...row.verdict };
  if (claimed !== 'pass' && !faults.length && Object.values(grades).every(v => v === 'pass') &&
      Object.values(boundaryIntegrity).every(v => v.status === 'pass')) return { code: 'contradiction', path: 'quality.hides.0.verdict.verdict' };
  return null;
}

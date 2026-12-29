import { DETECTIVE_SOURCE_PLACEMENT_RELEASE } from '../../../../content/detectives/source-placement-release';
import { JOURNEY_WINDOW_MANIFEST } from '../../../../content/detectives/journey-window-release-v1';
import { prepareSourceNeighborContract } from '@/domain/scene/local-patch-source-neighbors';
import { measureHeadRetention } from '@/domain/generation/head-retention';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from '@/domain/generation/single-visual-review';
import { singleMediumReviewPolicy, STRUCTURED_MEDIUM_REVIEW, structuredMediumPolicy } from '@/domain/generation/visual-review-policy';
import { structuredMediumFault, structuredMediumFormat, structuredMediumTarget, type StructuredMediumTarget } from '@/domain/generation/structured-medium-review';
import { SUBJECT_QUALITY_BUNDLE_VERSION } from '@/domain/generation/subject-quality-bundle';
import { SUBJECT_POLICY_V2 } from '@/domain/generation/subject-policy';
import { SIZE_EXPLORERS, TIME_RENDER, TIME_RENDER_EXPLORERS_V2, TIME_RENDER_STORYBOOK_V2 } from '@/domain/generation/time-render';
import { comparePlayerArtCandidates, gradePlayerArtSeam, PLAYER_ART_FINAL_CHOICE, PLAYER_ART_FINAL_CHOICE_V2, PLAYER_ART_FINAL_CHOICE_V3, PLAYER_ART_FINAL_FABRIC, PLAYER_ART_FAULT_SEVERITY,
  PLAYER_ART_FINAL_CHOICE_DIRECTION, PLAYER_ART_FINAL_CHOICE_V2_DIRECTION, PLAYER_ART_FINAL_CHOICE_V3_DIRECTION,
  PLAYER_ART_GAME_VIEW_DIRECTION, playerArtVisibleGrade } from '@/domain/generation/player-art-faults';
import { CONTINUITY_READER_BOUNDED, CONTINUITY_READER_CROWD, localPatchRuntimeContinuityVerdict } from '@/domain/scene/local-patch-body-continuity';
import { TARGET_HEAD_RETURN_VERSION, TARGET_HEAD_VISIBLE_VERSION } from '@/domain/generation/target-head-return';
import { SOURCE_NEIGHBOR_ANSWER_VERSION, SOURCE_NEIGHBOR_BUNDLE_VERSION, SOURCE_NEIGHBOR_POLICY, SOURCE_NEIGHBOR_READER,
  SOURCE_NEIGHBOR_GAMEPLAY_ANSWER, SOURCE_NEIGHBOR_GAMEPLAY_POLICY, SOURCE_NEIGHBOR_GAMEPLAY_READER } from '@/domain/scene/local-patch-source-neighbors';
import { OpenAiBackgroundReviews, solBackgroundReviewBody } from '@/infra/generation/openai-background-review';
import { CURRENT_QUALITY_READER, qualityStageRaw, readContinuityStage, readPlayerArtStageDetails, readQualityStage, styleReviewMatches, type QualityStage } from '../local-patch-dual-evidence';
import { backgroundPolicyOfIntent } from '../continuity-background';
import { readOpenOwnerArt, readOwnerArtQualityStage } from '../owner-art-choice';
import { localPatchQualityDisposition } from '../local-patch-judge';
import { readPlayerArtFinalQuality } from '../player-art-final-choice';
import { DUAL_VISUAL_REVIEW_VERSION, DUAL_VISUAL_REVIEW_V2 } from '../visual-review-release';
import { fitStructuredReview, prepareVisualReview, rebuildStructuredReview, visualReviewMaxCharge } from '../visual-review';
import { SAME_PIXEL_DIRECTION } from '@/domain/generation/structured-medium-review';
import { structuredRateLimitDirection } from '@/domain/generation/structured-review-capacity';
import { STRUCTURED_SERVER_DIRECTION } from '../structured-server-marker';
import { document } from './engine-replay/readers';
import { located390Verdict } from './local-patch-dual-fixtures';
import { syntheticSydneyReview } from './structured-medium-fixture';

const sydney = syntheticSydneyReview('synthetic');
const head = sydney.proof.headEvidence, hideId = head.hideId;
const target = structuredMediumTarget(hideId, head, false);
const valid = JSON.stringify(document());
function stage(raw: string): QualityStage {
  const policy = structuredMediumPolicy('flex', false);
  return { requestKey: 'synthetic', fingerprint: 'a'.repeat(64), attempt: 1, policy, model: policy.model, raw,
    finishReason: 'stop', wireFault: null, costMicroUsd: 20_000, reader: CURRENT_QUALITY_READER, headEvidence: head, subjectBundle: {
      version: SUBJECT_QUALITY_BUNDLE_VERSION, subjectPolicy: SUBJECT_POLICY_V2, photoSha256: '8'.repeat(64), planSha256: '9'.repeat(64) } };
}
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const png = Buffer.from('89504e470d0a1a0a0000000d494844520000008000000080', 'hex'); // Synthetic IHDR, no pixels.
const base = { role: 'scene-quality', effort: 'medium', combined: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, tier: 'flex',
  judge: 'gpt-6.1-sol', transport: 'responses-background', prompt: 'Synthetic review JSON', labels: ['synthetic'], images: [png] } as const;

describe('single MEDIUM strict QA review', () => {
  it.each([
    ['newyork-v12-1', false, 50_823],
    ['newyork-detectives-hide-1', true, 57_730],
    ['castlegate-v12-1', false, 51_002],
    ['castlegate-detectives-hide-1', true, 29_784],
  ] as const)('preserves the original billable bytes for %s, including the retry family', (id, crowd, tokens) => {
    // Replay the input bounds measured with synthetic production enrollment.
    const structured = { ...target, hideId: id, crowd, severity: true, playerArtV2: true, playerArtV3: true } as const;
    const first = prepareVisualReview({ ...base, structured });
    const initial = visualReviewMaxCharge(first);
    if (!initial.ok) throw Error('invalid fixture');
    const prompt = first.prompt + 'x'.repeat(tokens - initial.inputTokens);
    for (const suffix of ['', SAME_PIXEL_DIRECTION, STRUCTURED_SERVER_DIRECTION, structuredRateLimitDirection(2)]) {
      const original = prepareVisualReview({ ...first, prompt: prompt + suffix,
        tier: suffix === STRUCTURED_SERVER_DIRECTION ? 'default' : 'flex' });
      const rebuilt = rebuildStructuredReview(original);
      expect(rebuilt.question.fingerprint).toBe(original.fingerprint);
      expect(solBackgroundReviewBody(rebuilt.question)).toEqual(solBackgroundReviewBody(original));
      expect(rebuilt.bound).toMatchObject({ ok: true, inputTokens: tokens + Buffer.byteLength(suffix), outputTokens: 10_000 });
    }
  });
  for (const tier of ['flex', 'default'] as const) {
    it(`limits only the reply for the 60,184-token Mammoth request and its rebuild on ${tier}`, () => {
      const original = prepareVisualReview({ ...base, tier, structured: target });
      const price = visualReviewMaxCharge(original);
      if (!price.ok) throw Error('invalid fixture');
      const sized = (tokens: number) => prepareVisualReview({
        ...original, prompt: original.prompt + 'x'.repeat(tokens - price.inputTokens),
      });
      const exact = sized(60_000);
      expect(fitStructuredReview(exact).question).toBe(exact);
      for (const suffix of [SAME_PIXEL_DIRECTION, STRUCTURED_SERVER_DIRECTION, structuredRateLimitDirection(1),
        SAME_PIXEL_DIRECTION + structuredRateLimitDirection(11), STRUCTURED_SERVER_DIRECTION + structuredRateLimitDirection(11)]) {
        const retry = rebuildStructuredReview({ ...exact, prompt: exact.prompt + suffix,
          tier: suffix.startsWith(STRUCTURED_SERVER_DIRECTION) ? 'default' : tier });
        expect(retry.bound).toMatchObject({ ok: true, outputTokens: 8000 });
        const first = rebuildStructuredReview({ ...retry.question, prompt: exact.prompt, tier });
        expect(first.question.fingerprint).toBe(exact.fingerprint);
        expect(solBackgroundReviewBody(first.question)).toEqual(solBackgroundReviewBody(exact));
        expect(rebuildStructuredReview(retry.question).question.fingerprint).toBe(retry.question.fingerprint);
      }
      const blocked = sized(60_184);
      expect(visualReviewMaxCharge(blocked)).toMatchObject({ microUsd: 250_460 });
      const { question, bound } = fitStructuredReview(blocked);
      expect(bound).toMatchObject({ ok: true, inputTokens: 60_184, outputTokens: 8000, microUsd: 230_460 });
      expect(question.fingerprint).not.toBe(blocked.fingerprint);
      expect(fitStructuredReview(sized(60_184)).question.fingerprint).toBe(question.fingerprint);
      expect(fitStructuredReview(question).question).toBe(question);
      expect(backgroundPolicyOfIntent({ policyVersion: question.policy.version })).toEqual(question.policy);
      expect(solBackgroundReviewBody(question)).toEqual({ ...solBackgroundReviewBody(blocked), max_output_tokens: 8000 });
      expect(fitStructuredReview(sized(69_000)).bound).toMatchObject({ ok: true, microUsd: 252_500 });
      const existing = prepareVisualReview({ ...blocked, outputProfile: 'single-medium-6000/v1' });
      expect(fitStructuredReview(existing).question).toBe(existing);
      expect(rebuildStructuredReview(existing).question.fingerprint).toBe(existing.fingerprint);
    });
  }
  it('preserves the old request and fingerprint, accounts for the new schema in its own reservation and restores both policies', () => {
    const old = prepareVisualReview(base), fresh = prepareVisualReview({ ...base, structured: target });
    expect(old.fingerprint).toBe(sha(JSON.stringify({ policy: singleMediumReviewPolicy(), prompt: base.prompt, labels: base.labels, images: [sha(png)] })));
    expect(solBackgroundReviewBody(old).text).toEqual({ format: { type: 'json_object' } });
    const format = structuredMediumFormat(target);
    expect(solBackgroundReviewBody(fresh).text).toEqual({ format });
    expect(format).toMatchObject({ strict: true, type: 'json_schema', schema: { type: 'object', additionalProperties: false } });
    expect(JSON.stringify(format)).not.toMatch(/"(?:minimum|maximum|exclusiveMinimum|exclusiveMaximum|minLength|maxLength|minItems|maxItems|\$schema)":/);
    expect(fresh.fingerprint).not.toBe(old.fingerprint);
    expect(prepareVisualReview({ ...fresh, structured: { ...target, crowd: true } }).fingerprint).not.toBe(fresh.fingerprint);
    const a = visualReviewMaxCharge(old), b = visualReviewMaxCharge(fresh);
    if (!a.ok || !b.ok) throw Error('unbounded mock');
    expect(b.inputTokens - a.inputTokens).toBe(Buffer.byteLength(JSON.stringify({ format })));
    expect(b.microUsd).toBeGreaterThan(a.microUsd);
    for (const tier of ['flex', 'default'] as const) for (const bounded of [true, false]) {
      const q = prepareVisualReview({ ...base, tier, structured: target, ...(bounded ? { outputProfile: 'single-medium-6000/v1' as const } : {}) });
      expect(backgroundPolicyOfIntent({ policyVersion: q.policy.version })).toEqual(q.policy);
      expect(q.policy.maxOutputTokens).toBe(bounded ? 6000 : 10_000);
    }
    expect(backgroundPolicyOfIntent({ policyVersion: old.policy.version })).toEqual(old.policy);
    expect(() => solBackgroundReviewBody({ ...old, structured: target })).toThrow();
    expect(() => solBackgroundReviewBody({ ...fresh, structured: undefined })).toThrow();
    expect(() => structuredMediumTarget('another-hide', head, false)).toThrow();
  });
  it('re-reads retained evidence and keeps the product readers authoritative on located defects', () => {
    expect(structuredMediumFault(valid, target)).toBeNull();
    expect(readQualityStage(stage(valid), hideId, 13)?.verdict).toBe('pass');
    expect(readQualityStage({ ...stage(valid), headEvidence: undefined }, hideId, 13)).toBeNull();
    expect(readQualityStage({ ...stage(valid), structuredFault: { code: 'wire', path: 'response' } }, hideId, 13)).toBeNull();
    const bad = document();
    const raw = JSON.stringify({ ...bad, assessment: { ...bad.assessment, quality: { hides: [
      { ...bad.assessment.quality.hides[0], verdict: located390Verdict() }] } } });
    expect(structuredMediumFault(raw, target)).toBeNull();
    expect(readQualityStage(stage(raw), hideId, 13)?.verdict).toBe('fail');
    const fenced = '\x60\x60\x60json\n' + valid + '\n\x60\x60\x60';
    expect(readQualityStage({ ...stage(fenced), policy: singleMediumReviewPolicy() }, hideId, 13)?.verdict).toBe('pass');
    expect(readQualityStage(stage(fenced), hideId, 13)).toBeNull();
  });
  it.each([
    ['empty', ''], ['syntax', valid.slice(0, -1)], ['oversize', valid + 'x'.repeat(80_000)],
    ['duplicate', valid.replace('"doubt":false', '"dou\\u0062t":true,"doubt":false')],
    ['duplicate', valid.replace('"pictureWhole":"pass"', '"pictureWhole":"fail","pictureWhole":"pass"')],
    ['shape', JSON.stringify({ ...document(), 'untrusted-value': 'untrusted-value' })],
    ['shape', JSON.stringify({ ...document(), head: undefined })],
    ['ids', valid.replace(hideId, 'another-hide')], ['ids', valid.replace(':before', ':after')],
    ['ids', valid.replace(TARGET_HEAD_RETURN_VERSION, TARGET_HEAD_VISIBLE_VERSION)],
    ['contradiction', valid.replace('"verdict":"pass"', '"verdict":"fail"')],
    ['contradiction', valid.replace('"doubt":false', '"doubt":true')],
  ])('blocks %s without copying untrusted fields into diagnostics', (code, raw) => {
    const fault = structuredMediumFault(raw!, target);
    expect(fault?.code).toBe(code);
    expect(JSON.stringify(fault)).not.toContain('untrusted-value');
    expect(readQualityStage(stage(raw!), hideId, 13)).toBeNull();
  });
  it('requires exactly the head, face and crowd contracts that the question asked for', () => {
    const v2 = { ...target, faceScale: true, crowd: true, headVersion: TARGET_HEAD_VISIBLE_VERSION } as const;
    const doc = document();
    const { id, ...trace } = doc.continuity.cases[0];
    const raw = JSON.stringify({ ...doc, head: { ...doc.head, version: TARGET_HEAD_VISIBLE_VERSION, face: {
      newFace: doc.head.rawHead, sourceFace: doc.head.shippingHead, observation: 'Synthetic dimensions of two faces.' } },
      continuity: { cases: [{ id, unlisted: 0, people: [{ ref: 'person', role: 'target', ...trace }] }] } });
    expect(structuredMediumFault(raw, v2)).toBeNull();
    expect(structuredMediumFault(raw, { ...v2, faceScale: false })).not.toBeNull();
    expect(structuredMediumFault(raw, { ...v2, crowd: false })).not.toBeNull();
    expect(structuredMediumFault(valid, v2)).not.toBeNull();
  });
  it('reads the exact Sydney registration, rejects a different painting and preserves neighbor uncertainty or repair', () => {
    const raw = JSON.stringify(sydney.answer);
    const read = (answer: string) => readQualityStage({ ...stage(answer), ...sydney.proof }, hideId, 13);
    expect(read(raw)?.verdict).toBe('pass');
    expect(read(raw.replace(head.shippingSha256, '0'.repeat(64)))).toBeNull();
    expect(read(raw.replace('"remnants":"none"', '"remnants":"present"'))?.verdict).toBe('fail');
    expect(read(raw.replace('"remnants":"none"', '"remnants":"unsure"'))).toBeNull();
    expect(() => structuredMediumTarget(hideId, { ...head, shippingSha256: '0'.repeat(64) }, false, sydney.proof.sourceNeighbors)).toThrow();
    expect(() => structuredMediumFormat({ ...sydney.target, candidateSha256: '0'.repeat(64) })).toThrow();
  });
  it.each([false, true])('pins both source hashes, all registered people and gameplay=%s', gameplay => {
    const fields = { candidateSha256: head.shippingSha256, contractSha256: 'a'.repeat(64) };
    const binding = { version: SOURCE_NEIGHBOR_BUNDLE_VERSION, ...fields, ...(gameplay ?
      { policy: SOURCE_NEIGHBOR_GAMEPLAY_POLICY, reader: SOURCE_NEIGHBOR_GAMEPLAY_READER } as const :
      { policy: SOURCE_NEIGHBOR_POLICY, reader: SOURCE_NEIGHBOR_READER } as const) } as const;
    const ids = ['source-child', 'other-person'];
    const withNeighbors: StructuredMediumTarget = { ...target, neighbors: { binding, ids } };
    const doc = document();
    const neighbors = ids.map(sourceId => ({ sourceId, status: 'pass', outcome: 'removed-whole', after: [], remnants: 'none',
      occluder: null, observation: 'No fragments on the synthetic patch.' }));
    const raw = JSON.stringify({ ...doc, assessment: { version: SOURCE_NEIGHBOR_BUNDLE_VERSION, assessment: doc.assessment,
      sourceNeighbors: { version: gameplay ? SOURCE_NEIGHBOR_GAMEPLAY_ANSWER : SOURCE_NEIGHBOR_ANSWER_VERSION, ...fields, neighbors } } });
    expect(structuredMediumFault(raw, withNeighbors)).toBeNull();
    expect(structuredMediumFault(raw, target)).not.toBeNull();
    for (const changed of [raw.replace(ids[1]!, ids[0]!), raw.replace(fields.contractSha256, '8'.repeat(64)), raw.replace(fields.candidateSha256, '7'.repeat(64))])
      expect(structuredMediumFault(changed, withNeighbors)?.code).toBe('ids');
    const format = JSON.stringify(structuredMediumFormat(withNeighbors));
    expect(format.includes('invalid-registration')).toBe(gameplay);
    expect(format).toContain(fields.candidateSha256);
    expect(format).toContain(fields.contractSha256);
  });
});

describe('player-art-final-choice/v2 on complete retained documents', () => {
  const minor = 'Small detached fabric triangle on the sand beside the intact figure.';
  const sole = 'The edge of an intact planted shoe has a slight sole line.';
  const edge = 'The placing edge cuts through the lower leg, leaving it disconnected.';
  const mapped = { sourceId: 'source-child', afterRef: 'fabric-speck' };
  const fabric = { kind: 'fabric-remnant', severity: 'cosmetic', where: minor, neighbor: mapped };
  const paint = (attempt: 1 | 2 | 3) => {
    // Same defect structure and sizes as the three inspected paints. Geometry,
    // subjects, and descriptions are synthetic. A v2 judge always grades
    // actual visible anatomy as well as the incidental details.
    const doc = syntheticSydneyReview('synthetic').answer;
    const verdict = doc.assessment.assessment.quality.hides[0]!.verdict;
    const first = doc.assessment.sourceNeighbors.neighbors[0]!;
    if (attempt !== 3) Object.assign(first, { status: 'fail', outcome: 'fragmented', remnants: 'present', after: [
      { ref: 'complete', rect: { left: 80, top: 95, width: 170, height: 377 } },
      { ref: 'fabric-speck', rect: { left: 277, top: 320, width: 7, height: 10 } },
    ] });
    const fail = (check: string, where: string, severity = 'cosmetic', kind = 'incidental-prop-detail') =>
      ({ check, where, severity, kind });
    const boundaryIntegrity = Object.fromEntries(Object.entries(verdict.boundaryIntegrity).map(([key, observed]) =>
      [key, { ...observed, severity: 'none', kind: 'other' }]));
    const trace = doc.continuity.cases[0]!;
    Object.assign(verdict, { boundaryIntegrity, verdict: 'fail', pictureWhole: 'fail',
      ...(attempt !== 3 ? { neighborsIntact: 'fail' } : {}),
      faults: attempt !== 3 ? [fail('neighborsIntact', minor), fail('pictureWhole', minor)] : [
        fail('pictureWhole', edge, 'glaring', 'other'),
        fail('childComplete', edge, 'glaring', 'other'), fail('groundContact', edge, 'glaring', 'other')],
    });
    if (attempt === 1) trace.faults = [{ kind: 'other-anatomy', where: minor }];
    if (attempt === 2) {
      Object.assign(verdict, { childComplete: 'fail', groundContact: 'fail', severeSeam: 'fail',
        faults: [...verdict.faults, fail('childComplete', sole, 'noticeable'), fail('groundContact', sole, 'noticeable'),
          fail('severeSeam', sole, 'noticeable')] });
      boundaryIntegrity.bottom = { status: 'fail', observation: sole, severity: 'noticeable', kind: 'incidental-prop-detail' };
    }
    if (attempt === 3) {
      Object.assign(verdict, { childComplete: 'fail', groundContact: 'fail' });
      Object.assign(trace, { state: 'broken', faults: [{ kind: 'hard-cut', where: edge }] });
    }
    const artDetails = attempt === 1 ? [fabric] : attempt === 2 ? [fabric,
      { kind: 'footwear-edge', severity: 'noticeable', where: sole, neighbor: null }] : [];
    return { ...doc, continuity: { ...doc.continuity, artDetails } };
  };
  const stageOf = (doc: ReturnType<typeof paint>,
      context: typeof PLAYER_ART_FINAL_CHOICE | typeof PLAYER_ART_FINAL_CHOICE_V2 | typeof PLAYER_ART_FINAL_CHOICE_V3 = PLAYER_ART_FINAL_CHOICE_V2) =>
    ({ ...stage(JSON.stringify(doc)), ...sydney.proof, faultSeverity: PLAYER_ART_FAULT_SEVERITY, playerArtContext: context,
      playerArtSeam: gradePlayerArtSeam({ borderMeanDiff: 0, borderMaxDiff: 0, shift: { dx: 0, dy: 0 },
        changedFraction: .4349407, strayChangedFraction: 0, verdict: 'clean' })! } satisfies QualityStage);
  const continuityOf = (current: QualityStage) =>
    readContinuityStage({ ...current, reading: undefined, reader: CONTINUITY_READER_BOUNDED,
      playerArtContext: current.playerArtContext === PLAYER_ART_FINAL_CHOICE_V2 ? PLAYER_ART_FINAL_CHOICE_V2 : undefined },
      hideId, DUAL_VISUAL_REVIEW_VERSION, current);
  const structured = structuredMediumTarget(hideId, head, false, sydney.proof.sourceNeighbors, true, true);

  it('accepts a tiny fabric trace immediately, reserves a playable sole for the two-paint choice, and keeps a real cut out', () => {
    const first = stageOf(paint(1)), second = stageOf(paint(2)), spare = stageOf(paint(3));
    for (const current of [first, second, spare]) expect(structuredMediumFault(current.raw, structured)).toBeNull();
    expect(readQualityStage(first, hideId, 13)?.verdict).toBe('pass');
    expect(localPatchRuntimeContinuityVerdict(continuityOf(first)!).disposition).toBe('pass');
    expect(readQualityStage(second, hideId, 13)?.verdict).toBe('fail');
    expect(readQualityStage(second, hideId, 13, true)?.verdict).toBe('pass');
    expect(readQualityStage(spare, hideId, 13, true, true)?.verdict).toBe('fail');
    expect(localPatchRuntimeContinuityVerdict(continuityOf(spare)!).disposition).toBe('repair');
    expect(playerArtVisibleGrade(qualityStageRaw(first), hideId, readPlayerArtStageDetails(first, hideId))?.severity)
      .toBeLessThan(playerArtVisibleGrade(qualityStageRaw(second), hideId, readPlayerArtStageDetails(second, hideId))!.severity);
  });

  it('keeps v1 shape, refusal, and anatomy semantics when the same geometry predates the new evidence', () => {
    const fresh = paint(1);
    const { artDetails: _artDetails, ...historical } = fresh.continuity;
    historical.cases[0]!.state = 'broken';
    const current = stageOf({ ...fresh, continuity: historical } as ReturnType<typeof paint>, PLAYER_ART_FINAL_CHOICE);
    const oldTarget = structuredMediumTarget(hideId, head, false, sydney.proof.sourceNeighbors, true);
    expect(structuredMediumFault(current.raw, oldTarget)).toBeNull();
    expect(structuredMediumFault(current.raw, structured)).not.toBeNull();
    expect(structuredMediumFault(JSON.stringify(paint(1)), oldTarget)).not.toBeNull();
    expect(readQualityStage(current, hideId, 13, true, true)?.verdict).toBe('fail');
    expect(localPatchRuntimeContinuityVerdict(continuityOf(current)!).disposition).toBe('repair');
    const older = prepareVisualReview({ ...base, structured: oldTarget,
      prompt: base.prompt + PLAYER_ART_GAME_VIEW_DIRECTION + PLAYER_ART_FINAL_CHOICE_DIRECTION });
    const optIn = prepareVisualReview({ ...base, structured, prompt: base.prompt + PLAYER_ART_FINAL_CHOICE_V2_DIRECTION });
    const before = visualReviewMaxCharge(older), after = visualReviewMaxCharge(optIn);
    if (!before.ok || !after.ok) throw Error('Unbounded synthetic art question');
    expect(after.microUsd).toBeLessThanOrEqual(before.microUsd);
    expect(optIn.fingerprint).not.toBe(older.fingerprint);
    expect(JSON.stringify(solBackgroundReviewBody(older))).not.toContain('artDetails');
    expect(JSON.stringify(solBackgroundReviewBody(optIn))).toContain('artDetails');
  });

  it('reconciles a broken label only when its single anatomy finding is the same measured source chip', () => {
    const doc = paint(1);
    doc.continuity.cases[0]!.state = 'broken';
    const current = stageOf(doc);
    expect(localPatchRuntimeContinuityVerdict(continuityOf(current)!).disposition).toBe('pass');
    expect(readQualityStage(current, hideId, 13)?.verdict).toBe('pass');

    doc.continuity.cases[0]!.faults.push({ kind: 'hard-cut', where: edge });
    expect(localPatchRuntimeContinuityVerdict(continuityOf(stageOf(doc))!).disposition).toBe('repair');
  });

  it('keeps a large reported fabric remnant separate from a harmless source speck', () => {
    const doc = paint(1);
    const verdict = doc.assessment.assessment.quality.hides[0]!.verdict;
    Object.assign(verdict, { pictureWhole: 'pass', faults: [
      { check: 'neighborsIntact', where: minor, severity: 'cosmetic', kind: 'incidental-prop-detail' },
    ] });
    const after = doc.assessment.sourceNeighbors.neighbors[0]!.after;
    expect(after).toHaveLength(2);
    const speck = stageOf(doc);
    expect(readQualityStage(speck, hideId, 13, true, true)?.verdict).toBe('pass');

    // Only the dimensions and classification are carried over. No production
    // asset, identifying text, geometry coordinates or review payload is used.
    Object.assign(after[1]!.rect, { width: 73, height: 55 });
    const remnant = stageOf(doc);
    expect(structuredMediumFault(remnant.raw, structured)).toBeNull();
    expect(readQualityStage(remnant, hideId, 13, true, true))
      .toMatchObject({ verdict: 'fail', neighborsIntact: 'fail', faceLikeness: 'pass',
        faceReadable: 'pass', childComplete: 'pass', pictureWhole: 'pass' });
  });

  const finalFabricShot = () => {
    const doc = paint(1);
    doc.continuity.cases[0]!.faults = [];
    const verdict = doc.assessment.assessment.quality.hides[0]!.verdict;
    Object.assign(verdict, { pictureWhole: 'pass', neighborsIntact: 'pass', verdict: 'pass',
      faults: [{ check: 'pictureWhole', where: minor, severity: 'cosmetic', kind: 'incidental-prop-detail' }],
      faceRendering: { status: 'illustrated', observation: 'The complete face has clear painted lines and colour.' } });
    const after = doc.assessment.sourceNeighbors.neighbors[0]!.after;
    Object.assign(after[0]!.rect, { left: 62, width: 289, height: 354 });
    // The fabric crosses the bottom of the return by 29 pixels, inside the crop.
    Object.assign(after[1]!.rect, { left: 230, top: 454, width: 73, height: 55 });
    return doc;
  };
  const readFinalFabric = (doc: ReturnType<typeof finalFabricShot>) => {
    const quality = stageOf(doc, PLAYER_ART_FINAL_CHOICE_V3);
    const continuity = { ...quality, reading: undefined, reader: CONTINUITY_READER_BOUNDED, playerArtContext: PLAYER_ART_FINAL_CHOICE_V3 };
    return readPlayerArtFinalQuality({ quality, continuity, version: DUAL_VISUAL_REVIEW_VERSION }, hideId, 13, PLAYER_ART_FINAL_FABRIC);
  };

  function sleeveShot(attempt: 1 | 2) {
    const id = JOURNEY_WINDOW_MANIFEST.entries[2].hideId;
    const entry = DETECTIVE_SOURCE_PLACEMENT_RELEASE.inventory.find(row => row.hideId === id)!;
    const context = { boardId: entry.boardId, hideId: id, source: entry.source,
      crop: entry.effective.crop, returnRect: JOURNEY_WINDOW_MANIFEST.entries[2].returned };
    const prepared = prepareSourceNeighborContract({ ...entry.sourceNeighbors!.contract, ...context }, context);
    if (!prepared.ok) throw Error('Synthetic sleeve contract');
    const doc = finalFabricShot();
    const child = document(id);
    const face = attempt === 1 ? { left: 178, top: 202, width: 94, height: 100 }
      : { left: 169, top: 179, width: 92, height: 105 };
    Object.assign(doc.head, { rawHead: face, shippingHead: face, version: TARGET_HEAD_VISIBLE_VERSION });
    const check = doc.assessment.assessment.quality.hides[0]!;
    Object.assign(check, { hideId: id, evidenceIds: child.assessment.quality.hides[0]!.evidenceIds });
    Object.assign(check.verdict, { faults: [{ check: 'neighborsIntact', where: minor, severity: 'cosmetic', kind: 'incidental-prop-detail' }] });
    doc.assessment.assessment.subject = child.assessment.subject;
    doc.continuity.cases = child.continuity.cases;
    const sourceId = 'source-purple-hoop-child';
    const mark = { left: 2519, top: 987 + attempt, width: 7, height: 11 - attempt };
    doc.continuity.artDetails = [{ ...fabric, neighbor: { ...mapped, sourceId } }];
    const source = doc.assessment.sourceNeighbors;
    source.contractSha256 = prepared.contractSha256;
    source.neighbors = prepared.contract.neighbors.map((n, i) => ({
      ...source.neighbors[n.sourceId === sourceId ? 0 : 1]!, sourceId: n.sourceId,
      after: n.sourceId === sourceId ? [{ ref: mapped.afterRef, rect: mark }] : [{ ref: 'neighbor-' + i, rect: n.head }],
    }));
    const returned = context.returnRect;
    const pixels = { data: new Uint8Array(512 * 768 * 4), width: 512, height: 768, channels: 4 };
    const proof = () => {
      const base = stageOf(doc, PLAYER_ART_FINAL_CHOICE_V3);
      const quality = { ...base, sourceNeighbors: { ...base.sourceNeighbors, contract: prepared.contract,
        binding: { ...base.sourceNeighbors.binding, contractSha256: prepared.contractSha256 } },
        headEvidence: { ...head, version: TARGET_HEAD_VISIBLE_VERSION, hideId: id, returned,
          retention: measureHeadRetention(pixels, pixels, returned) } } satisfies QualityStage;
      return { quality, version: DUAL_VISUAL_REVIEW_VERSION, continuity: { ...quality, reading: undefined,
        reader: CONTINUITY_READER_BOUNDED, playerArtContext: PLAYER_ART_FINAL_CHOICE_V3 } } as const;
    };
    const read = () => readPlayerArtFinalQuality(proof(), id, 13, PLAYER_ART_FINAL_FABRIC);
    return { read, doc, contract: prepared.contract, source, mark };
  }

  it.each([1, 2] as const)('admits only the mapped cosmetic sleeve on Giza primary %i at final choice', attempt => {
    const { read } = sleeveShot(attempt);
    expect(read()).toMatchObject({ normal: { verdict: 'fail', neighborsIntact: 'fail' }, playable: { verdict: 'pass' },
      fabric: { width: 7, height: 11 - attempt, replacedSleeve: true } });
  });

  it.each(['bystander', 'extra-fragment', 'too-long', 'too-large', 'noticeable', 'overlap', 'wrong-head',
    'wrong-sha', 'unsure-crown', 'broken', 'wrong-child', 'wrong-ref', 'outside-sleeve', 'doubt'])(
    'rejects %s on a single reported Giza sleeve', kind => {
      const { read, doc, contract, source, mark } = sleeveShot(2);
      const first = source.neighbors.find(n => n.sourceId === 'source-purple-hoop-child')!;
      const other = source.neighbors.find(n => n !== first)!;
      const verdict = doc.assessment.assessment.quality.hides[0]!.verdict;
      if (kind === 'bystander') {
        Object.assign(other, { ...first, sourceId: other.sourceId });
        doc.continuity.artDetails[0]!.neighbor!.sourceId = other.sourceId;
        Object.assign(first, { status: 'pass', outcome: 'removed-whole', after: [], remnants: 'none' });
      }
      if (kind === 'extra-fragment') first.after.push({ ref: 'second', rect: { ...mark, left: mark.left - 10 } });
      if (kind === 'too-long') Object.assign(mark, { width: 13, height: 5 });
      if (kind === 'too-large') Object.assign(mark, { width: 11, height: 9 });
      if (kind === 'noticeable') {
        Object.assign(doc.continuity.artDetails[0]!, { severity: 'noticeable' });
        Object.assign(verdict.faults[0]!, { severity: 'noticeable' });
      }
      if (kind === 'overlap') other.after[0]!.rect = { ...mark };
      if (kind === 'wrong-head') Object.assign(doc.head.rawHead, { top: 325 });
      if (kind === 'wrong-sha') contract.source = { ...contract.source, sha256: '0'.repeat(64) };
      if (kind === 'unsure-crown') doc.head.rawCrown = 'unsure';
      if (kind === 'broken') Object.assign(doc.continuity.cases[0], { state: 'broken', faults: [{ kind: 'hard-cut', where: edge }] });
      if (kind === 'wrong-child') Object.assign(verdict, { faceLikeness: 'fail' });
      if (kind === 'wrong-ref') first.after[0]!.ref = 'unmapped';
      if (kind === 'outside-sleeve') mark.left -= 40;
      if (kind === 'doubt') doc.doubt = true;
      expect(read()).toBeNull();
    });

  it('admits exact mapped fabric as a final choice while preserving the original refusal', () => {
    const doc = finalFabricShot();
    const staged = stageOf(doc, PLAYER_ART_FINAL_CHOICE_V3);
    expect(readQualityStage(staged, hideId, 13, true, true)).toMatchObject({ verdict: 'fail', neighborsIntact: 'fail' });
    const selected = readFinalFabric(doc);
    expect(selected?.fabric).toMatchObject({ width: 73, height: 55, annotation: { severity: 'cosmetic' } });
    expect(selected?.normal).toMatchObject({ verdict: 'fail', neighborsIntact: 'fail' });
    expect(selected?.playable).toMatchObject({ verdict: 'pass', neighborsIntact: 'pass' });
  });

  it.each(['extra-person', 'loose-hand', 'cut-body', 'photographic', 'unreadable', 'wrong-child', 'doubt', 'glaring',
    'off-crop', 'off-return', 'hits-neighbor', 'two-details'] as const)(
    'does not use the final fabric decision to publish %s', kind => {
      const doc = finalFabricShot();
      const verdict = doc.assessment.assessment.quality.hides[0]!.verdict;
      const mapped = doc.assessment.sourceNeighbors.neighbors[0]!;
      const trace = doc.continuity.cases[0]!;
      if (kind === 'extra-person') Object.assign(mapped.after[1]!.rect, { width: 140, height: 275 });
      if (kind === 'off-crop') mapped.after[1]!.rect.left = 500;
      if (kind === 'off-return') mapped.after[1]!.rect.top = 486;
      if (kind === 'hits-neighbor') Object.assign(doc.assessment.sourceNeighbors.neighbors[1]!.after[0]!.rect,
        { left: 260, top: 450, width: 60, height: 70 });
      if (kind === 'two-details') doc.continuity.artDetails.push({ kind: 'prop-edge', severity: 'cosmetic',
        where: 'A second visible detail is unrelated to the registered apron.', neighbor: null });
      if (kind === 'loose-hand') Object.assign(trace, { state: 'broken', faults: [{ kind: 'disconnected-limb', where: minor }] });
      if (kind === 'cut-body') Object.assign(verdict, { childComplete: 'fail', pictureWhole: 'fail', severeSeam: 'fail' });
      if (kind === 'photographic' || kind === 'unreadable') Object.assign(verdict, {
        faceRendering: { status: kind, observation: 'The target face does not meet the required illustration check.' },
      });
      if (kind === 'wrong-child') Object.assign(verdict, { faceLikeness: 'fail' });
      if (kind === 'doubt') doc.doubt = true;
      if (kind === 'glaring') Object.assign(verdict, { faults: [
        { check: 'pictureWhole', where: minor, severity: 'glaring', kind: 'incidental-prop-detail' },
      ] });
      expect(readFinalFabric(doc)).toBeNull();
    });

  it('keeps legacy generic shading behind the original style check', () => {
    const doc = paint(1);
    const verdict = doc.assessment.assessment.quality.hides[0]!.verdict;
    const shading = "A small area of the jacket has flatter shading than the surrounding illustrated cloth.";
    const prior = [...verdict.faults];
    Object.assign(verdict, { styleMatch: "fail",
      faults: [...prior, { check: "styleMatch", where: shading, severity: "cosmetic", kind: "micro-texture-or-registration" }] });
    expect(readQualityStage(stageOf(doc), hideId, 13)?.verdict).toBe("fail");
    Object.assign(verdict, {
      faults: [...prior, { check: "styleMatch", where: shading, severity: "glaring", kind: "other" }],
    });
    const final = readQualityStage(stageOf(doc), hideId, 13, true, true);
    expect(final).toMatchObject({ verdict: "fail", styleMatch: "fail", faceLikeness: "pass", childComplete: "pass" });
  });

  const finishReview = (check: 'styleMatch' | 'lightingMatch', kind: string) => {
    const clean = syntheticSydneyReview('synthetic').answer;
    const doc: ReturnType<typeof paint> = { ...clean, continuity: { ...clean.continuity, artDetails: [] } };
    const verdict = doc.assessment.assessment.quality.hides[0]!.verdict;
    const where = 'The painted child has distinctly flatter shading than the surrounding illustrated figures.';
    const boundaryIntegrity = Object.fromEntries(Object.entries(verdict.boundaryIntegrity).map(([edge, reading]) =>
      [edge, { ...reading, severity: 'none', kind: 'other' }]));
    Object.assign(verdict, { [check]: 'fail', boundaryIntegrity, verdict: 'fail',
      faceRendering: { status: 'illustrated', observation: 'The returned face has clearly drawn contours and painted features.' },
      faults: [{ check, where, severity: 'glaring', kind }] });
    return { doc, verdict };
  };
  const withV3 = (doc: ReturnType<typeof paint>) => {
    const quality = stageOf(doc, PLAYER_ART_FINAL_CHOICE_V3);
    return { quality, continuity: { ...stage(quality.raw!), reading: undefined, reader: CONTINUITY_READER_BOUNDED,
      playerArtContext: PLAYER_ART_FINAL_CHOICE_V3 }, version: DUAL_VISUAL_REVIEW_VERSION } as const;
  };
  const finishTarget = structuredMediumTarget(hideId, head, false, sydney.proof.sourceNeighbors, true, true, true);

  describe('Time Travel storybook-v2', () => {
    const id = 'time-mammoth-detectives-hide-3';
    function sample(severity: 'cosmetic' | 'noticeable' | 'glaring', kind = 'shading', face = 'illustrated', marks = 1,
        overrides: Record<string, string> = {}) {
      const { doc, verdict } = finishReview('styleMatch', kind);
      Object.assign(verdict, {
        ...overrides, faceRendering: { status: face, observation: 'The face can be seen in the shipping illustration.' },
        faults: Array.from({ length: marks }, (_, i) => ({
          check: 'styleMatch', kind, severity,
          where: i ? 'The hair has finer detail than the illustrated crowd.' : 'The cheeks have more portrait-like shading.',
        })),
      });
      const raw = JSON.stringify({ ...doc, assessment: doc.assessment.assessment }).replaceAll(hideId, id);
      const proof = withV3(doc);
      const quality: QualityStage = { ...proof.quality, raw, sourceNeighbors: undefined,
        headEvidence: { ...head, hideId: id }, styleReview: TIME_RENDER_STORYBOOK_V2 };
      return { ...proof, quality, continuity: { ...proof.continuity, raw } };
    }

    it.each(['cosmetic', 'noticeable'] as const)('accepts a %s finish on paint one, preserving the paid note', severity => {
      const { quality } = sample(severity);
      const raw = quality.raw;
      const direct = readQualityStage(quality, id, 13);
      expect(direct).toMatchObject({ verdict: 'pass', styleMatch: 'pass' });
      expect(localPatchQualityDisposition(direct, 13, { hideId: id }).state).toBe('acceptable');
      expect(quality.raw).toBe(raw);
      expect(qualityStageRaw(quality)).toContain('portrait-like shading');
      expect(styleReviewMatches(quality, TIME_RENDER_STORYBOOK_V2)).toBe(true);
      expect(styleReviewMatches(quality, TIME_RENDER_EXPLORERS_V2)).toBe(false);
      if (!raw) throw Error('Missing synthetic verdict');
      const explorerId = id.replace('detectives', 'explorers');
      const explorer = { ...quality, styleReview: TIME_RENDER_EXPLORERS_V2,
        raw: raw.replaceAll(id, explorerId), headEvidence: { ...head, hideId: explorerId } };
      expect(styleReviewMatches(explorer, TIME_RENDER_EXPLORERS_V2)).toBe(true);
      expect(styleReviewMatches(explorer, TIME_RENDER_STORYBOOK_V2)).toBe(false);
      expect(readQualityStage(explorer, explorerId, 12)).toMatchObject({ verdict: 'pass', styleMatch: 'pass' });
      expect(readQualityStage(explorer, explorerId, 13)).toBeNull();
      expect(styleReviewMatches(quality, TIME_RENDER)).toBe(false);
      expect(styleReviewMatches(quality, undefined)).toBe(false);
      const legacy = { ...quality, styleReview: undefined };
      expect(styleReviewMatches(legacy, TIME_RENDER_STORYBOOK_V2)).toBe(false);
      if (severity === 'noticeable') expect(readQualityStage(legacy, id, 13)?.verdict).toBe('fail');
    });

    it.each(['A second coin appears above the wrist.', 'The coin masks the reaching fingers.'])(
      'requests an improvement for the crab prop but keeps a playable final choice: %s', where => {
        const { quality } = sample('cosmetic');
        const crab = 'time-turtle-island-explorers-hide-3';
        const answer = JSON.parse(quality.raw!.replaceAll(id, crab));
        const verdict = answer.assessment.quality.hides[0].verdict;
        Object.assign(verdict, { pictureWhole: 'fail', styleMatch: 'pass', reason: where,
          faults: [{ check: 'pictureWhole', kind: 'incidental-prop-detail', severity: 'noticeable', where }] });
        const stage = { ...quality, raw: JSON.stringify(answer), headEvidence: { ...head, hideId: crab },
          styleReview: SIZE_EXPLORERS };
        const first = readQualityStage(stage, crab, 12);
        expect(first).toMatchObject({ verdict: 'fail', pictureWhole: 'fail' });
        expect(localPatchQualityDisposition(first, 12, { hideId: crab }).state).not.toBe('acceptable');
        const final = readQualityStage(stage, crab, 12, true, true);
        expect(final).toMatchObject({ verdict: 'pass', pictureWhole: 'pass' });
        expect(localPatchQualityDisposition(final, 12, { hideId: crab }).state).toBe('acceptable');
        verdict.childComplete = 'fail';
        verdict.faults.push({ check: 'childComplete', where: 'The entire forearm is missing.', kind: 'other', severity: 'glaring' });
        expect(readQualityStage({ ...stage, raw: JSON.stringify(answer) }, crab, 12, true, true)?.verdict).toBe('fail');
      },
    );

    it.each(['edge note', 'lighting', 'edge fault', 'real seam'])('judges %s independently of a noticeable style note', which => {
      const { quality } = sample('noticeable', 'other');
      const doc = JSON.parse(quality.raw!);
      const verdict = doc.assessment.quality.hides[0].verdict;
      const where = 'The lower boundary beside the painted floor.';
      const broken = which === 'real seam';
      const lighting = which === 'lighting';
      if (!lighting) Object.assign(verdict.boundaryIntegrity.bottom, {
        status: which === 'edge note' ? 'pass' : 'fail', observation: where,
        severity: broken ? 'glaring' : 'cosmetic', kind: 'micro-texture-or-registration',
      });
      if (which !== 'edge note') {
        const check = lighting ? 'lightingMatch' : 'severeSeam';
        verdict[check] = 'fail';
        verdict.faults.push({ check, where, severity: broken ? 'glaring' : 'cosmetic',
          kind: lighting ? 'shading' : 'micro-texture-or-registration' });
      }
      const stage = { ...quality, raw: JSON.stringify(doc) };
      const read = readQualityStage(stage, id, 13);
      expect(read?.styleMatch).toBe('pass');
      expect(read?.verdict).toBe(broken ? 'fail' : 'pass');
      if (broken) {
        expect(read).toMatchObject({ severeSeam: 'fail' });
        expect(read?.faults.map(f => f.check)).toEqual(['severeSeam', 'pictureWhole']);
      }
      expect(qualityStageRaw(stage)).toContain('portrait-like shading');
      verdict.styleMatch = 'pass';
      verdict.faults.shift();
      if (verdict.faults.length === 0) verdict.verdict = 'pass';
      const withoutStyle = readQualityStage({ ...stage, raw: JSON.stringify(doc), styleReview: undefined }, id, 13);
      expect(read?.faults).toEqual(withoutStyle?.faults);
      expect(read?.verdict).toEqual(withoutStyle?.verdict);
    });

    it.each(['shading', 'other'])('ranks two glaring %s mismatches before a spare', kind => {
      const candidates = [sample('glaring', kind, 'illustrated', 2), sample('glaring', kind)].map((proof, i) => {
        const direct = readQualityStage(proof.quality, id, 13);
        expect(direct).toMatchObject({ verdict: 'fail', styleMatch: 'fail' });
        expect(localPatchQualityDisposition(direct, 13, { hideId: id })).toMatchObject({ state: 'retry', faults: ['styleMatch'] });
        const result = readPlayerArtFinalQuality(proof, id, 13, 'rank-primary-finish');
        expect(result?.disposition.state).toBe('acceptable');
        expect(result?.playable).toMatchObject({ verdict: 'pass', styleMatch: 'pass' });
        expect(readQualityStage(proof.quality, id, 13, true, 'rank-primary-finish')).toEqual(result!.playable);
        const visible = playerArtVisibleGrade(qualityStageRaw(proof.quality), id)!;
        return { shot: { attempt: i + 1 }, visible, finishOnly: result!.finishOnly, faults: visible.locations, seam: proof.quality.playerArtSeam! };
      });
      expect(candidates.sort(comparePlayerArtCandidates)[0]!.shot.attempt).toBe(2);
    });

    it('allows an isolated style doubt on a confirmed illustration, even without a named finish', () => {
      const plain = sample('noticeable', 'other');
      const unsure = sample('noticeable', 'other', 'illustrated', 0, { styleMatch: 'unsure', verdict: 'unsure' });
      for (const proof of [plain, unsure]) {
        expect(readQualityStage(proof.quality, id, 13)).toMatchObject({ verdict: 'pass', styleMatch: 'pass' });
        expect(readQualityStage({ ...proof.quality, styleReview: undefined }, id, 13)?.verdict).not.toBe('pass');
      }
    });

    it.each(['faceLikeness', 'faceReadable', 'childComplete', 'childOnlyOnce', 'scaleRight', 'ageAppropriate'])(
      'does not treat uncertain %s as style alone', check => {
      const proof = sample('noticeable', 'other', 'illustrated', 1, { [check]: 'unsure' });
      expect(readQualityStage(proof.quality, id, 13)?.styleMatch).toBe('fail');
      expect(readPlayerArtFinalQuality(proof, id, 13, 'rank-primary-finish')).toBeNull();
    });

    it('still offers a storybook picture with a visible seam to its owner, and never a photographic one', () => {
      const offered = (face: string) => {
        const proof = sample('glaring', 'other', face, 1, { severeSeam: 'fail' }), doc = JSON.parse(proof.quality.raw!);
        doc.assessment.quality.hides[0].verdict.faults.push({ check: 'severeSeam', severity: 'glaring', kind: 'other',
          where: 'The inserted picture ends in a visible straight line beside the bench.' });
        const raw = JSON.stringify(doc), quality = { ...proof.quality, raw };
        return readOpenOwnerArt({ ...proof, quality, continuity: { ...proof.continuity, raw }, subject: quality }, id, 13);
      };
      expect(offered('illustrated')).toMatchObject({ reason: 'seam', quality: { verdict: 'pass', styleMatch: 'pass' } });
      expect(offered('photographic')).toBeNull();
    });

    it.each(['photographic-face', 'three-dimensional-face'])('lets %s override a contradictory illustrated answer', kind => {
      const proof = sample('noticeable', kind);
      expect(readQualityStage(proof.quality, id, 13)?.verdict).toBe('fail');
      expect(readPlayerArtFinalQuality(proof, id, 13, 'rank-primary-finish')).toBeNull();
    });

    it.each(['photographic', 'three-dimensional', 'unreadable', 'unrendered', 'uncertain'])('never waives %s', face => {
      const proof = sample('noticeable', 'shading', face);
      expect(readQualityStage(proof.quality, id, 13)?.verdict).toBe('fail');
      expect(readPlayerArtFinalQuality(proof, id, 13, 'rank-primary-finish')).toBeNull();
    });
  });

  it.each([['styleMatch', 'flat-colour'], ['styleMatch', 'palette'], ['styleMatch', 'line-weight'], ['styleMatch', 'shading'], ['lightingMatch', 'shading']] as const)(
    'ranks a %s-only refusal explicitly graded as %s', (check, kind) => {
    const { doc, verdict } = finishReview(check, kind);
    const proof = withV3(doc), current = proof.quality;
    expect(structuredMediumFault(current.raw, finishTarget)).toBeNull();
    expect(readQualityStage(current, hideId, 13)?.verdict).toBe('fail');
    expect(readPlayerArtFinalQuality(proof, hideId, 13, 'rank-primary-finish')?.playable)
      .toMatchObject({ verdict: 'pass', [check]: 'pass' });

    Object.assign(verdict, { faceLikeness: 'fail', faults: [...verdict.faults,
      { check: 'faceLikeness', where: 'The inserted child is a different person from the enrolled identity.', severity: 'glaring', kind: 'other' }] });
    expect(readPlayerArtFinalQuality(withV3(doc), hideId, 13, 'rank-primary-finish')).toBeNull();
    expect(readOwnerArtQualityStage(withV3(doc), hideId, 13)).toBeNull();
  });

  it.each([1, 2, 3] as const)('binds owner review to the active claim only for a retained primary, attempt %i', async attempt => {
    const { verifiedOwnerArtCandidate } = await import('../owner-art-choice');
    const publication = await import('../local-patch-dual-publication');
    const { localPatchPublicationGeometryHash } = await import('../local-patch-publication-policy');
    const geometry = { rectJson: '[]', hitRectJson: '[]', headAnchorJson: '[]' };
    const geometrySha256 = localPatchPublicationGeometryHash(geometry);
    const scope = { gameId: 'synthetic', variantId: 'variant', sceneVersion: 13 as const, hideId, identitySha256: sha('identity') };
    const stage = withV3(finishReview('styleMatch', 'other').doc);
    const proof = { ...stage, single: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, subject: stage.quality,
      hideId, identitySha256: scope.identitySha256, geometrySha256, imageSha256: sha('paint') };
    const claim = sha('claim');
    const judgeJson = JSON.stringify({ boardReview: { dual: proof }, qualityDisposition: { state: 'retry' },
      wireFault: null, reviewState: 'board-review-complete', judgedSha256: proof.imageSha256, geometrySha256,
      ...(attempt === 3 ? { spareChoiceSha256: claim } : {}) });
    type Args = Parameters<typeof verifiedOwnerArtCandidate>;
    const game = { artContext: PLAYER_ART_FINAL_CHOICE_V3, identity: { identityAssetId: 'sheet' } } as Args[2];
    // Reject at the subject boundary. No mock approval, asset read or mail.
    const subject = vi.spyOn(publication, 'allowedDualSubject').mockResolvedValue(false);
    try {
      expect(await verifiedOwnerArtCandidate({} as Args[0], scope, game,
        { ...geometry, attempt, judgeJson, assetId: 'synthetic' }, claim)).toBeNull();
      expect(subject).toHaveBeenCalledOnce();
      expect(subject.mock.calls[0]![7]).toBe(attempt === 3 ? undefined : claim);
    } finally { subject.mockRestore(); }
  });

  it('offers an independently illustrated but unclassified finish to the owner only', () => {
    const { doc } = finishReview('styleMatch', 'other');
    const proof = withV3(doc);
    expect(structuredMediumFault(proof.quality.raw, finishTarget)).toBeNull();
    expect(readPlayerArtFinalQuality(proof, hideId, 13, 'rank-primary-finish')).toBeNull();
    expect(readPlayerArtFinalQuality(proof, hideId, 13, true)).toBeNull();
    expect(readOwnerArtQualityStage(proof, hideId, 13)).toMatchObject({ verdict: 'pass' });

    const older = prepareVisualReview({ ...base, structured, prompt: base.prompt + PLAYER_ART_FINAL_CHOICE_V2_DIRECTION });
    const newer = prepareVisualReview({ ...base, structured: finishTarget,
      prompt: base.prompt + PLAYER_ART_FINAL_CHOICE_V2_DIRECTION + PLAYER_ART_FINAL_CHOICE_V3_DIRECTION });
    expect(older.fingerprint).not.toBe(newer.fingerprint);
    expect(JSON.stringify(solBackgroundReviewBody(older))).not.toContain('faceRendering');
    expect(JSON.stringify(solBackgroundReviewBody(newer))).toContain('faceRendering');
    const legacyQuality = stageOf(doc);
    expect(readOwnerArtQualityStage({ ...proof, quality: legacyQuality }, hideId, 13)).toBeNull();
  });

  it('offers every doubt to the owner under the open rule, and still no confirmed wrong child or photographic face', () => {
    const { doc, verdict } = finishReview('styleMatch', 'other');
    const where = 'The inserted picture ends in a visible straight line beside the bench.';
    Object.assign(verdict, { severeSeam: 'fail', faceLikeness: 'unsure', faults: [...verdict.faults,
      { check: 'severeSeam', where, severity: 'glaring', kind: 'other' }] });
    Object.assign(doc, { doubt: true, doubtReason: 'The review could not settle the likeness.' });
    const read = (proof = withV3(doc)) => readOpenOwnerArt({ ...proof, subject: proof.quality }, hideId, 13);
    expect(structuredMediumFault(withV3(doc).quality.raw, finishTarget)).toBeNull();
    expect(readOwnerArtQualityStage(withV3(doc), hideId, 13)).toBeNull();
    expect(read()).toMatchObject({ reason: 'likeness', quality: { verdict: 'pass', severeSeam: 'pass', faults: [] } });

    // Another paid answer cannot stand in for this picture's own.
    const other = withV3(doc);
    expect(read({ ...other, continuity: { ...other.continuity, requestKey: 'another' } })).toBeNull();
    expect(read({ ...other, quality: { ...other.quality, structuredFault: { code: 'shape', path: '' } as never } })).toBeNull();
    expect(read({ ...other, quality: { ...other.quality, wireFault: 'cut' } })).toBeNull();

    Object.assign(verdict, { faceRendering: { status: 'photographic', observation: 'The returned face looks like a photograph.' } });
    expect(read()).toBeNull();
    Object.assign(verdict, { faceRendering: { status: 'illustrated', observation: 'The returned face has clearly drawn contours.' }, faceLikeness: 'fail',
      faults: [...verdict.faults, { check: 'faceLikeness', where: 'The inserted child is a different person.', severity: 'glaring', kind: 'other' }] });
    expect(read()).toBeNull();
  });

  it.each(['photographic', 'three-dimensional', 'unreadable', 'uncertain', 'broken-body', 'unrendered'] as const)(
    'refuses a %s illustration in automatic and owner selection even with a named shading fault', defect => {
    const { doc, verdict } = finishReview('styleMatch', 'shading');
    if (defect === 'broken-body') {
      Object.assign(doc.continuity.cases[0]!, { state: 'broken', faults: [{ kind: 'hard-cut', where: edge }] });
    } else {
      Object.assign(verdict, { faceRendering: { status: defect, observation: 'The shipping artwork has an explicit face or render defect.' } });
    }
    const proof = withV3(doc);
    expect(structuredMediumFault(proof.quality.raw, finishTarget)).toBeNull();
    expect(readPlayerArtFinalQuality(proof, hideId, 13, 'rank-primary-finish')).toBeNull();
    expect(readPlayerArtFinalQuality(proof, hideId, 13, true)).toBeNull();
    expect(readOwnerArtQualityStage(proof, hideId, 13)).toBeNull();
  });

  it('fails closed on a conflicting positive face grade, missing grade or missing picture review', () => {
    const { doc, verdict } = finishReview('styleMatch', 'photographic-face');
    const proof = withV3(doc);
    expect(readPlayerArtFinalQuality(proof, hideId, 13, true)).toBeNull();
    expect(readOwnerArtQualityStage(proof, hideId, 13)).toBeNull();
    Reflect.deleteProperty(verdict, 'faceRendering');
    expect(structuredMediumFault(withV3(doc).quality.raw, finishTarget)).toMatchObject({ code: 'shape' });
    expect(readOwnerArtQualityStage(withV3(doc), hideId, 13)).toBeNull();
    proof.quality.raw = null;
    expect(readPlayerArtFinalQuality(proof, hideId, 13, true)).toBeNull();
    expect(readOwnerArtQualityStage(proof, hideId, 13)).toBeNull();
  });

  it('still refuses a separate damaged bystander in a crowd trace', () => {
    const doc = paint(1);
    const { id, ...targetTrace } = doc.continuity.cases[0]!;
    const crowd = { ...doc, continuity: { ...doc.continuity, cases: [{ id, unlisted: 0, people: [
      { ...targetTrace, ref: 'target', role: 'target' },
      { ...targetTrace, ref: 'bystander', role: 'bystander', state: 'broken', faults: [{ kind: 'hard-cut', where: edge }] },
    ] }] } };
    const current = stageOf(doc), raw = JSON.stringify(crowd);
    expect(structuredMediumFault(raw, { ...structured, crowd: true })).toBeNull();
    const read = readContinuityStage({ ...current, raw, reading: undefined, reader: CONTINUITY_READER_CROWD,
      playerArtContext: PLAYER_ART_FINAL_CHOICE_V2 }, hideId, DUAL_VISUAL_REVIEW_V2);
    expect(localPatchRuntimeContinuityVerdict(read!).disposition).toBe('repair');
  });

  it('requires the original v2 continuity stage and same bound head/scene at publication readback', () => {
    const current = stageOf(paint(1));
    const rawSha256 = sha(current.raw!);
    const binding = { sourceRequestKey: current.requestKey, sourceFingerprint: current.fingerprint,
      rawSha256, readAt: '2026-01-01T00:00:00.000Z' };
    const continuity = { ...current, playerArtContext: PLAYER_ART_FINAL_CHOICE_V2, reader: CONTINUITY_READER_BOUNDED } as const;
    expect(readContinuityStage({ ...continuity, reading: {
      ...binding, version: 'continuity-reading/v1', previousReader: 'continuity-read/v1-strict-600',
      reader: CONTINUITY_READER_BOUNDED, disposition: 'pass', reason: 'pass',
    } }, hideId, DUAL_VISUAL_REVIEW_VERSION)).toBeNull();
    const movedHead = { ...current, headEvidence: { ...head, shippingSha256: 'b'.repeat(64) } };
    expect(readQualityStage(movedHead, hideId, 13, true, true)).toBeNull();
    const brokenHead = { ...current, raw: current.raw!.replace('"shippingCrown":"pass"', '"shippingCrown":"fail"') };
    expect(readQualityStage(brokenHead, hideId, 13, true, true)?.verdict).toBe('fail');
  });

  it('keeps missing, excessive, uncertain and identity evidence closed', () => {
    const tooLarge = paint(1);
    tooLarge.assessment.sourceNeighbors.neighbors[0]!.after[1]!.rect.width = 13;
    expect(readQualityStage(stageOf(tooLarge), hideId, 13, true, true)?.verdict).toBe('fail');
    const wrongRef = paint(1);
    wrongRef.assessment.sourceNeighbors.neighbors[0]!.after[1]!.ref = 'different-detail';
    expect(structuredMediumFault(JSON.stringify(wrongRef), structured)?.code).toBe('ids');
    expect(readQualityStage(stageOf(wrongRef), hideId, 13, true, true)).toBeNull();
    const differentChild = paint(2);
    const identity = differentChild.assessment.assessment.quality.hides[0]!.verdict;
    Object.assign(identity, { faceLikeness: 'fail', faults: [...identity.faults, { check: 'faceLikeness',
      where: 'The painted face does not resemble the approved identity.', severity: 'glaring', kind: 'other' }] });
    expect(readQualityStage(stageOf(differentChild), hideId, 13, true, true)?.verdict).toBe('fail');
    const doubtful = stageOf(paint(1));
    doubtful.raw = doubtful.raw!.replace('"doubt":false,"doubtReason":null', '"doubt":true,"doubtReason":"The contour is not readable enough to judge."');
    expect(readPlayerArtStageDetails(doubtful, hideId)).toEqual([]);
    expect(localPatchRuntimeContinuityVerdict(continuityOf(doubtful)!).disposition).toBe('repair');
  });
});

const id = 'resp_synthetic', usage = { input_tokens: 200, output_tokens: 500 };
const text = { type: 'output_text', text: valid, annotations: [] };
const answer = { type: 'message', role: 'assistant', status: 'completed', content: [text] };
const body = { id, status: 'completed', model: 'gpt-6.1-sol', service_tier: 'flex', usage, output: [{ type: 'reasoning', summary: [] }, answer] };
const responses = (wire: string) => new OpenAiBackgroundReviews('offline', (async () => new Response(wire)) as typeof fetch);

describe('mocked single MEDIUM responses', () => {
  it('reads one final assistant answer and isolates the legacy fragment reader', async () => {
    const reader = responses(JSON.stringify(body));
    expect(await reader.retrieve(id, STRUCTURED_MEDIUM_REVIEW)).toMatchObject({ reading: { raw: valid, usage } });
    const mixed = responses(JSON.stringify({ ...body, output: [answer, answer] }));
    expect(await mixed.retrieve(id)).toMatchObject({ reading: { raw: valid + '\n' + valid } });
    expect(await mixed.retrieve(id, STRUCTURED_MEDIUM_REVIEW)).toMatchObject({ reading: { raw: null, structuredIssue: 'ambiguous', usage } });
  });
  it.each([
    ['empty', { output: [] }],
    ['ambiguous', { output: [{ ...answer, role: 'user' }] }],
    ['ambiguous', { output: [{ ...answer, status: 'incomplete' }] }],
    ['ambiguous', { output: [{ type: 'reasoning', status: 'failed' }, answer] }],
    ['ambiguous', { output: [{ type: 'reasoning', text: 'different' }, answer] }],
    ['ambiguous', { output: [{ ...answer, output_text: 'different' }] }],
    ['ambiguous', { content: [text] }],
    ['ambiguous', { output: [answer, { type: 'tool_call' }] }],
    ['ambiguous', { output: [{ ...answer, content: [text, text] }] }],
    ['ambiguous', { error: { code: 'server_error' } }],
    ['refusal', { output: [{ ...answer, content: [text, { type: 'refusal', refusal: 'synthetic-blocked' }] }] }],
    ['refusal', { status: 'incomplete', incomplete_details: { reason: 'content_filter' } }],
  ] as const)('keeps usage but never passes %s as a verdict', async (code, change) => {
    const state = await responses(JSON.stringify({ ...body, ...change })).retrieve(id, STRUCTURED_MEDIUM_REVIEW);
    expect(state).toMatchObject({ reading: { raw: null, usage, structuredIssue: code,
      ...(code === 'refusal' ? { providerError: { code: 'content_filter' } } : {}) } });
    expect(JSON.stringify(state)).not.toContain('synthetic-blocked');
  });
  it('rejects incomplete, duplicate or unrelated response envelopes', async () => {
    const raw = JSON.stringify(body);
    await expect(responses(raw).retrieve('resp_wrong', STRUCTURED_MEDIUM_REVIEW)).rejects.toThrow();
    const duplicate = responses(raw.replace('"id":', '"i\\u0064":"resp_other","id":'));
    await expect(duplicate.retrieve(id, STRUCTURED_MEDIUM_REVIEW)).rejects.toThrow('ambiguous');
    await expect(duplicate.create(solBackgroundReviewBody(prepareVisualReview({ ...base, structured: target })))).rejects.toThrow('ambiguous');
    expect(await responses(JSON.stringify({ ...body, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }))
      .retrieve(id, STRUCTURED_MEDIUM_REVIEW)).toMatchObject({ status: 'incomplete', reading: { raw: null, usage, finishReason: 'length' } });
  });
});

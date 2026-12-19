import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from '@/domain/generation/single-visual-review';
import { singleMediumReviewPolicy, STRUCTURED_MEDIUM_REVIEW, structuredMediumPolicy } from '@/domain/generation/visual-review-policy';
import { structuredMediumFault, structuredMediumFormat, structuredMediumTarget, type StructuredMediumTarget } from '@/domain/generation/structured-medium-review';
import { SUBJECT_QUALITY_BUNDLE_VERSION } from '@/domain/generation/subject-quality-bundle';
import { SUBJECT_POLICY_V2 } from '@/domain/generation/subject-policy';
import { TARGET_HEAD_RETURN_VERSION, TARGET_HEAD_VISIBLE_VERSION } from '@/domain/generation/target-head-return';
import { SOURCE_NEIGHBOR_ANSWER_VERSION, SOURCE_NEIGHBOR_BUNDLE_VERSION, SOURCE_NEIGHBOR_POLICY, SOURCE_NEIGHBOR_READER,
  SOURCE_NEIGHBOR_GAMEPLAY_ANSWER, SOURCE_NEIGHBOR_GAMEPLAY_POLICY, SOURCE_NEIGHBOR_GAMEPLAY_READER } from '@/domain/scene/local-patch-source-neighbors';
import { OpenAiBackgroundReviews, solBackgroundReviewBody } from '@/infra/generation/openai-background-review';
import { CURRENT_QUALITY_READER, readQualityStage, type QualityStage } from '../local-patch-dual-evidence';
import { backgroundPolicyOfIntent } from '../continuity-background';
import { prepareVisualReview, visualReviewMaxCharge } from '../visual-review';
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

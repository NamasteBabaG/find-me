import { describe, expect, it } from 'vitest';
import { decide } from '@/domain/generation/planner/decide';
import { reviewFormat } from '@/domain/generation/planner/review26';
import { readResponse26, reviewRoutes26, type ReviewCandidate26, type ReviewInput26,
  type ReviewReceipt26 } from '@/domain/generation/planner/review-route26';
import { cost, fixture, ledger, replacement, route } from './fixtures';
import { clean26, reviewSeed26, reviewWire26 } from './review-route26-fixture';

const minor = { seam: 'cosmetic', reason: 'technical view only' };
const uncertain = { anatomy: 'unknown', reason: 'uncertain' };
const permit = { minorAtPlayScale: true, adjudication: true };
const first = (s: ReviewInput26) => s.candidates[0]!.receipts[0]!;
const patchCandidate = (s: ReviewInput26, change: Partial<ReviewCandidate26>): ReviewInput26 =>
  ({ ...s, candidates: [{ ...s.candidates[0]!, ...change }, ...s.candidates.slice(1)] });
const patchReceipt = (s: ReviewInput26, change: Partial<ReviewReceipt26>) =>
  patchCandidate(s, { receipts: [{ ...first(s), ...change }] });
function plan(s: ReviewInput26) {
  const r = reviewRoutes26(s);
  return decide(fixture(s.snapshot, s.board, s.slot, r.routes,
    { allow: false, patch: { exhausted: r.exhausted, missing: r.missing } }));
}
function adjudicate(s: ReviewInput26, evidence: object, change: Partial<ReviewReceipt26> = {}): ReviewInput26 {
  const responseId = 'resp_further';
  const next: ReviewReceipt26 = { target: first(s).target, responseId, step: 'ADJUDICATE',
    wire: reviewWire26(responseId, evidence), ...change };
  return { ...patchCandidate(s, { receipts: [first(s), next] }), snapshot: fixture(s.snapshot, s.board, s.slot,
    [], { allow: false, patch: { adjudications: 1 } }) };
}
const ranked = (s: ReviewInput26, choice: number) =>
  ({ ...s, ranking: { targets: s.candidates.map(c => c.receipts[0]!.target), raw: JSON.stringify({ choice }) } });

describe('offline Responses evidence', () => {
  const s = reviewSeed26([{}], permit);
  const id = first(s).responseId;
  const input = (text: object | string, patch?: object) => patchReceipt(s, { wire: reviewWire26(id, text, patch) });
  it('joins a complete assistant answer to a zero-price slot proposal under the exact grant', () => {
    const approved = reviewRoutes26(s);
    expect(approved).toMatchObject({ kind: 'SELECT', selected: 'attempt-1',
      routes: [{ step: 'COMMIT', proof: 'PASS', asset: 'image-1', max: 0 }] });
    expect(plan(s)).toMatchObject({ kind: 'RUN', actions: [{ action: 'COMMIT', maxAdditional: 0 }] });
    expect(JSON.stringify(approved)).not.toContain('output_text');
  });
  it('never decodes an absent field as agreement', () => {
    for (const k of reviewFormat.schema.required) {
      const r = first(input({ [k]: undefined }));
      expect(readResponse26(r)).toEqual({ finding: 'NO_VERDICT', code: 'MISSING_RESULT_FIELD' });
    }
    expect(readResponse26(first(input('{')))).toMatchObject({ finding: 'NO_VERDICT', code: 'MALFORMED_RESULT' });
    expect(readResponse26(first(input({ ...uncertain, reason: '' })))).toEqual({ finding: 'NO_VERDICT', code: 'INVALID_RESULT' });
    expect(readResponse26(first(input({}, { status: 'incomplete', output: [] })))).toEqual({ finding: 'NO_VERDICT', code: 'INCOMPLETE' });
  });
  it('never clarifies a contradictory partial response, even with a separately permitted later pass', () => {
    const text = JSON.stringify(clean26);
    for (const sample of [input(text + text), input('[' + text + ']'), input({ identity: { result: 'fail' } }),
      input({ identity: 'fail' }, { status: 'incomplete' }), input({}, { status: 'incomplete', output: [],
        error: { code: 'server_error' } })]) {
      expect(reviewRoutes26(sample)).toMatchObject({ kind: 'FAULT', routes: [] });
      expect(plan(adjudicate(sample, {})).actions).toEqual([]);
    }
    const empty = input({}, { status: 'incomplete', output: [], incomplete_details: { reason: 'max_output_tokens' } });
    expect(reviewRoutes26(empty)).toMatchObject({ kind: 'ADJUDICATE', routes: [{ step: 'ADJUDICATE' }] });
  });
  it('rejects duplicated escaped names at either JSON layer and contradictory text', () => {
    const duplicate = '{"fac\\u0065":"fail",' + JSON.stringify(clean26).slice(1);
    const raw = '{"sta\\u0074us":"failed",' + reviewWire26(id, {}).raw.slice(1);
    for (const fixture of [input(duplicate), patchReceipt(s, { wire: { state: 'RESPONSE', raw } }),
      input({ ...minor, reason: 'identity failed' }), input({ reason: 'unexplained finding' }),
      input({ anatomy: 'fail', hitArea: undefined }), input({ extra: 'field' })]) {
      expect(reviewRoutes26(fixture)).toMatchObject({ kind: 'FAULT', routes: [] });
      expect(plan(adjudicate(fixture, {})).actions).toEqual([]);
    }
  });
  it('does not cherry-pick a usable answer from an unrelated or ambiguous envelope', () => {
    const message = JSON.parse(reviewWire26(id, {}).raw).output[0];
    const bad = [{ id: 'resp_elsewhere' }, { model: 'unrelated' }, { status: undefined }, { output: [] },
      { error: { code: 'server_error' } }, { incomplete_details: { reason: 'max_output_tokens' } },
      { output: [message, message] }, { output: [{ ...message, role: 'user' }] },
      { output: [{ ...message, status: 'incomplete' }] }, { output: [{ ...message, type: 'tool_call' }] },
      { output: [{ ...message, content: [...message.content, ...message.content] }] },
      { output: [{ ...message, content: [] }] }, { output_text: JSON.stringify(clean26) }];
    for (const patch of bad) expect(reviewRoutes26(input({}, patch))).toMatchObject({ kind: 'FAULT', routes: [] });
    for (const raw of ['{', '{}', ' '.repeat(65_537)])
      expect(plan(patchReceipt(s, { wire: { state: 'RESPONSE', raw } })).actions).toEqual([]);
  });
  it('separates safety refusal even when it accompanies an otherwise passing result', () => {
    const message = JSON.parse(reviewWire26(id, {}).raw).output[0];
    const refusal = { type: 'refusal', refusal: 'withheld' };
    for (const sample of [patchReceipt(s, { wire: { state: 'REFUSAL' } }),
      input({}, { output: [{ ...message, content: [...message.content, refusal] }] }),
      input({}, { status: 'failed', error: { code: 'image_content_policy_violation' } }),
      input({}, { status: 'failed', error: { code: 'content_policy_violation' } }),
      input({}, { status: 'incomplete', incomplete_details: { reason: 'content_filter' } })])
      expect(reviewRoutes26(sample)).toMatchObject({ kind: 'BLOCK', missing: 'REFUSAL', routes: [] });
  });
  it('reconciles an interrupted, pending or failed operation without requesting another judge', () => {
    for (const sample of [patchReceipt(s, { wire: { state: 'TRANSPORT' } }),
      ...['failed', 'cancelled', 'queued', 'in_progress'].map(status => input({}, { status }))]) {
      expect(reviewRoutes26(sample)).toMatchObject({ kind: 'RECONCILE', routes: [] });
      expect(plan(sample).actions).toEqual([]);
    }
    expect(reviewRoutes26(patchReceipt(s, { wire: { state: 'UNOBSERVED' } }))).toMatchObject({ kind: 'FAULT', missing: 'UNOBSERVED' });
  });
});

describe('same-picture review history and permissions', () => {
  it('treats identical callbacks as one reading and conflicting callbacks as a fault', () => {
    const s = reviewSeed26([{}], permit), receipt = first(s);
    const copy = patchCandidate(s, { receipts: [receipt, structuredClone(receipt)] });
    expect(reviewRoutes26(copy).observations[0]!.readings).toHaveLength(1);
    expect(plan(copy).actions.map(a => a.action)).toEqual(['COMMIT']);
    const other = { ...receipt, wire: reviewWire26(receipt.responseId, { identity: 'fail' }) };
    for (const receipts of [[receipt, other], [other, receipt]]) {
      expect(reviewRoutes26(patchCandidate(s, { receipts }))).toMatchObject({ missing: 'CONFLICTING_RECEIPT', routes: [] });
    }
  });
  it('rejects drift in every dependency on the original or second review', () => {
    const s = reviewSeed26([uncertain], permit);
    for (const [key, value] of Object.entries(first(s).target)) {
      const target = { ...first(s).target, [key]: typeof value === 'number' ? value + 1 : 'different' };
      for (const sample of [patchReceipt(s, { target }), adjudicate(s, {}, { target })])
        expect(reviewRoutes26(sample)).toMatchObject({ missing: 'UNBOUND_REVIEW', routes: [] });
    }
    expect(reviewRoutes26({ ...s, version: 12 })).toMatchObject({ missing: 'UNBOUND_CONTEXT' });
    expect(reviewRoutes26({ ...s, snapshot: { ...s.snapshot, payment: 'MISSING' } }).routes).toEqual([]);
  });
  it('will not use a slot with an unaccounted second judge, unread evidence or wrong ordered position', () => {
    const s = reviewSeed26([{}]);
    const owed = fixture(s.snapshot, s.board, s.slot, [], { allow: false, patch: { adjudications: 1 } });
    const unread = fixture(s.snapshot, s.board, s.slot, [route('DECODE')], { allow: true });
    const wrong = fixture(s.snapshot, s.board, s.slot, [], { allow: false, triples: ['ACB'] });
    expect(reviewRoutes26({ ...s, snapshot: owed })).toMatchObject({ missing: 'MISSING_ADJUDICATION', routes: [] });
    expect(reviewRoutes26({ ...s, snapshot: unread })).toMatchObject({ kind: 'RECONCILE', routes: [] });
    expect(reviewRoutes26({ ...s, snapshot: wrong })).toMatchObject({
      observations: [{ excluded: 'INVALID_SLOT_POSITION' }], routes: [] });
  });
  it('needs the V13 policy, the exact authorized action, an available slot and a funded complete path', () => {
    const base = reviewSeed26([uncertain]);
    const s = reviewSeed26([uncertain], permit);
    expect(plan(base).actions).toEqual([]);
    expect(plan({ ...base, policy: s.policy }).actions).toEqual([]);
    expect(plan({ ...s, policy: base.policy }).actions).toEqual([]);
    expect(plan({ ...s, policy: { ...s.policy, maxReview: cost.review + 1 } }).actions).toEqual([]);
    expect(plan({ ...s, snapshot: { ...s.snapshot, budget: ledger(6_000_000) } }).actions).toEqual([]);
    expect(plan(s)).toMatchObject({ kind: 'RUN', required: cost.review,
      actions: [{ action: 'ADJUDICATE', input: 'image-1', maxAdditional: cost.review }] });
    expect(plan(adjudicate(s, {}))).toMatchObject({ actions: [{ action: 'COMMIT', maxAdditional: 0 }] });
    expect(plan(adjudicate(base, {})).actions).toEqual([]);
    const done = adjudicate(s, {});
    expect(plan({ ...done, snapshot: s.snapshot }).actions).toEqual([]);
    expect(plan({ ...done, snapshot: { ...done.snapshot, grants: base.snapshot.grants } }).actions).toEqual([]);
  });
  it('permits at most one clarification even with multiple candidates or an inconclusive second result', () => {
    const s = reviewSeed26([{ ...uncertain, reason: '' }, uncertain], permit);
    const spent = adjudicate(s, uncertain);
    expect(plan(s).actions).toHaveLength(1);
    expect(plan(spent).actions).toEqual([]);
    const c = s.candidates[1]!, responseId = 'resp_second_extra';
    const double = { ...spent, candidates: [spent.candidates[0]!, { ...c, receipts: [...c.receipts,
      { target: c.receipts[0]!.target, responseId, step: 'ADJUDICATE' as const, wire: reviewWire26(responseId, {}) }] }] };
    expect(reviewRoutes26(double)).toMatchObject({ missing: 'UNAUTHORIZED_ADJUDICATION', routes: [] });
    const three = [...spent.candidates[0]!.receipts, { ...spent.candidates[0]!.receipts[1]!, responseId,
      wire: reviewWire26(responseId, {}) }];
    expect(plan(patchCandidate(spent, { receipts: three })).actions).toEqual([]);
  });
  it.each(['identity', 'age', 'face', 'anatomy', 'style', 'difficulty', 'hitArea', 'composition'])(
    'cannot vote away an essential %s failure or treat it as a technical error', field => {
      const s = reviewSeed26([{ ...minor, [field]: 'fail' }], permit);
      expect(reviewRoutes26(s)).toMatchObject({ kind: 'BUSINESS_DECISION', routes: [],
        observations: [{ readings: [{ finding: field === 'identity' ? 'IDENTITY_MISMATCH' : 'HARD_FAIL' }] }] });
      expect(plan(adjudicate(s, {})).actions).toEqual([]);
    });
});

describe('retained candidates and the slot-wide decision', () => {
  it('makes the two-paint choice before authorizing a different position', () => {
    const limit = { primaryPaintLimit: 2 as const };
    const two = { ...reviewSeed26([minor, {}], permit), ...limit };
    expect(reviewRoutes26(two)).toMatchObject({ kind: 'SELECT', selected: 'attempt-2', routes: [{ max: 0 }] });
    expect(reviewRoutes26({ ...reviewSeed26([minor, { face: 'fail' }], permit), ...limit }))
      .toMatchObject({ kind: 'SELECT', selected: 'attempt-1', routes: [{ proof: 'MINOR_AT_PLAY_AND_ZOOM', max: 0 }] });
    const refused = { ...reviewSeed26([{ face: 'fail' }, { anatomy: 'fail' }], permit), ...limit };
    const moved = replacement('new-position', 'D');
    const samePosition = replacement('different-recipe', refused.candidates[0]!.position);
    const alternatives = fixture(refused.snapshot, refused.board, refused.slot, [moved, samePosition], { allow: true, triples: ['ABC', 'ABD'] });
    expect(reviewRoutes26({ ...refused, snapshot: alternatives })).toMatchObject({ kind: 'ALTERNATIVE', routes: [moved] });
    expect(reviewRoutes26({ ...refused, candidates: refused.candidates.slice(0, 1), snapshot: alternatives }))
      .toMatchObject({ kind: 'RECONCILE', routes: [] });
    expect(reviewRoutes26({ ...reviewSeed26([{}, {}, {}], permit), ...limit }))
      .toMatchObject({ kind: 'FAULT', missing: 'INCOMPLETE_INVENTORY' });
  });
  it('selects the earliest eligible clean attempt or reuses a bound player choice among allowable pictures', () => {
    const s = reviewSeed26([minor, {}, {}], permit);
    expect(reviewRoutes26({ ...s, candidates: [...s.candidates].reverse() }).selected).toBe('attempt-2');
    expect(reviewRoutes26(ranked(s, 3)).selected).toBe('attempt-3');
    const all = reviewSeed26([minor, minor, minor], permit);
    expect(reviewRoutes26(all)).toMatchObject({ selected: 'attempt-1', routes: [{ proof: 'MINOR_AT_PLAY_AND_ZOOM', max: 0 }] });
    expect(reviewRoutes26(ranked(all, 2)).selected).toBe('attempt-2');
    expect(plan(reviewSeed26([minor, minor, minor])).actions).toEqual([]);
    expect(reviewRoutes26(reviewSeed26([uncertain, minor, { face: 'fail' }], permit)).selected).toBe('attempt-2');
  });
  it('ignores a preferred broken picture and never downgrades a visible or unknown issue to a cosmetic seam', () => {
    for (const change of [{ play: 'visible' }, { zoom: 'visible' }, { zoom: 'unknown' }, { seam: 'material' }, { identity: 'fail' }]) {
      const s = reviewSeed26([{ ...minor, ...change }, minor, { face: 'fail' }], permit);
      expect(reviewRoutes26(ranked(s, 1))).toMatchObject({ kind: 'SELECT', selected: 'attempt-2' });
    }
    expect(plan(reviewSeed26([minor], { adjudication: true })).actions).toEqual([]);
  });
  it('does not transfer a review grant to changed pixels even if a new response is relabeled to match', () => {
    const s = reviewSeed26([minor], permit), pixels = 'f'.repeat(64);
    const updated = patchCandidate(s, { pixels, receipts: [{ ...first(s), target: { ...first(s).target, pixels } }] });
    expect(reviewRoutes26(updated)).toMatchObject({ observations: [{ excluded: 'NO_EXACT_GRANT' }], routes: [] });
    const derived = patchCandidate(s, { derived: true, receipts: [{ ...first(s), target: { ...first(s).target, derived: true } }] });
    expect(reviewRoutes26(derived)).toMatchObject({ kind: 'BUSINESS_DECISION', routes: [] });
  });
  it('does not accept an unrelated preference or treat missing evidence as an exhausted inventory', () => {
    const s = ranked(reviewSeed26([{}, {}, {}]), 2);
    const missing = [patchCandidate(s, { receipts: [] }), { ...s, complete: false }, { ...s, candidates: [] },
      { ...s, ranking: { ...s.ranking, targets: [...s.ranking.targets].reverse() } },
      { ...s, ranking: { ...s.ranking, raw: '{"choice":1,"choice":2}' } }, { ...s, candidates: s.candidates.slice(1) },
      patchCandidate(s, { pixels: s.candidates[1]!.pixels }), patchCandidate(s, { receipts: s.candidates[1]!.receipts })];
    for (const sample of missing) {
      expect(reviewRoutes26(sample)).toMatchObject({ kind: 'FAULT', routes: [] });
      expect(plan(sample).kind).toBe('FAULT');
    }
  });
  it('proposes only a separately granted replacement, otherwise seeks a business decision with no approval', () => {
    const s = reviewSeed26([{ identity: 'fail' }, { age: 'fail' }, { zoom: 'visible' }], permit);
    const other = replacement('new-position', 'C');
    const add = (allow: boolean) => ({ ...s, snapshot: fixture(s.snapshot, s.board, s.slot, [other], { allow }) });
    expect(reviewRoutes26(add(false))).toMatchObject({ kind: 'BUSINESS_DECISION', routes: [] });
    expect(plan(add(false))).toMatchObject({ kind: 'NO_PATH', actions: [], service: { action: 'OPEN_SERVICE_ONCE' } });
    expect(reviewRoutes26(add(true))).toMatchObject({ kind: 'ALTERNATIVE', routes: [other] });
    expect(plan(add(true))).toMatchObject({ kind: 'RUN', actions: [{ action: 'PAINT', protectedTail: cost.review }] });
  });
});

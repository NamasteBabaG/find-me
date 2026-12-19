import { optionsFor } from '@/domain/generation/planner/candidates';
import { grant } from '@/domain/generation/planner/paths';
import { reviewKey26, reviewTarget26, type ReviewCandidate26, type ReviewInput26 } from '@/domain/generation/planner/review-route26';
import { singleMediumReviewPolicy } from '@/domain/generation/visual-review-policy';
import { clone, cost, fixture, route } from './fixtures';

export const clean26 = { identity: 'ok', age: 'ok', face: 'ok', anatomy: 'ok', style: 'ok', difficulty: 'ok',
  hitArea: 'ok', composition: 'ok', seam: 'none', play: 'clear', zoom: 'clear', reason: '' };

export function reviewWire26(responseId: string, evidence: object | string, patch: object = {}) {
  const text = typeof evidence === 'string' ? evidence : JSON.stringify({ ...clean26, ...evidence });
  const message = { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
  return { state: 'RESPONSE' as const, raw: JSON.stringify({ id: responseId, object: 'response',
    model: singleMediumReviewPolicy().model, status: 'completed', output: [message], ...patch }) };
}

/** Explicit synthetic permissions. Never grant a result by reading the proposed action back from the adapter. */
export function reviewSeed26(evidence: readonly object[] = [{}], overrides: Partial<ReviewInput26['policy']> = {}): ReviewInput26 {
  const policy = { maxReview: cost.review, minorAtPlayScale: false, adjudication: false, ...overrides };
  const scope = { board: 'PARIS', slot: 3, version: 13,
    snapshot: fixture(clone(), 'PARIS', 3, [], { allow: false }) } as const;
  const grants: string[] = [];
  const candidates: ReviewCandidate26[] = evidence.map((patch, i) => {
    const attempt = (i + 1) as 1 | 2 | 3;
    const c = { attempt, key: 'attempt-' + attempt, asset: 'image-' + attempt, recipe: 'LEFT0', position: 'C',
      finishBy: 180, derived: false, checks: route('COMMIT').checks, pixels: String(attempt).repeat(64),
      geometry: 'a'.repeat(64), click: 'b'.repeat(64) };
    const responseId = 'resp_primary_' + attempt, target = reviewTarget26(scope, c);
    for (const verdict of ['PASS', 'MINOR', 'NO_VERDICT', 'INCONCLUSIVE'] as const) {
      if (verdict === 'MINOR' && !policy.minorAtPlayScale) continue;
      const proposed = optionsFor({ ...c, key: reviewKey26(target, responseId),
        state: { kind: 'REVIEWED', bound: true, verdict, playAndZoom: verdict === 'MINOR' } }, policy);
      for (const r of proposed.routes) grants.push(grant(scope.snapshot.revision.policy, 'PARIS/3', r));
    }
    return { ...c, receipts: [{ target, responseId, step: 'REVIEW', wire: reviewWire26(responseId, patch) }] };
  });
  return { ...scope, snapshot: { ...scope.snapshot, grants }, policy, complete: true, candidates };
}

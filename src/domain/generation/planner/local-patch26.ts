import { localPatchRestDecision, type LocalPatchRest } from '../../scene/local-patch-progress';
import { isStructuredMediumPolicy } from '../visual-review-policy';
import type { WorldBudgetAudit } from '../world-budget';
import { disposition } from './review26';

/** Scheduling facts only. No authorization, approval or price can be inferred
 * from a row. A same-image assessment still has to prove the original purchase,
 * immutable bindings, active trial and coverage just before dispatch. */
type Appearance = { status: string; lastError: string | null; judgeJson: string | null; assetId: string | null };
export function unresolved26(row: Appearance, retry: boolean) {
  if (row.status !== 'FAILED') return null;
  const unresolved = row.lastError?.startsWith('quality-unresolved:');
  try {
    const receipt = JSON.parse(row.judgeJson ?? 'null');
    const review = receipt?.boardReview, q = review?.dual?.quality;
    if (!unresolved) {
      // The status text cannot turn a recorded wire fault into a rejected
      // drawing or grant another attempt on inconsistent evidence.
      return q?.structuredFault || receipt?.qualityDisposition?.state === 'unresolved' ? 'invalid-evidence' : null;
    }
    if (!row.assetId || !q?.policy || !isStructuredMediumPolicy(q.policy)) return 'missing-evidence';
    if (q.structuredFault?.code !== 'no-verdict') return 'unusable-evidence';
    const used = review.evidenceReviewAttempt === 2;
    const action = disposition(['NO_VERDICT'], false, used);
    if (used && action === 'ALTERNATIVE') return 'no-verdict-exhausted';
    return retry && action === 'DECODE_BEFORE_REVIEW' ? 'same-pixels' : 'invalid-evidence';
  } catch { return unresolved ? 'missing-evidence' : null; }
}

type ReviewTarget = { hideId: string; retry: boolean; running: boolean; continuity: boolean };
/** One ready-only target per board per turn. Skip a running appearance, not its
 * siblings. If a turn made no progress rotate equal peers on the next claim. */
export function reviewTargets26<T extends ReviewTarget>(targets: readonly T[], unchangedClaims: number) {
  const available = targets.filter(x => !x.running);
  const rank = (x: T) => x.retry ? 2 : x.continuity ? 0 : 1;
  const ordered = [0, 1, 2].flatMap(priority => {
    const group = available.filter(x => rank(x) === priority);
    if (!group.length) return [];
    const offset = unchangedClaims % group.length;
    return [...group.slice(offset), ...group.slice(0, offset)];
  });
  return { awaiting: targets.length > 0 && !ordered.length, ordered };
}

/** A terminal decision here is confined to the current automatic routes.
 * Never assert full-world infeasibility from a missing answer or a stalled
 * dispatch. A verified repeated-window stop excludes only unchanged geometry. */
export function restDecision26(rests: readonly LocalPatchRest[], pendingReviews: number,
    budget: Pick<WorldBudgetAudit, 'pendingRequestKeys' | 'unknownRequestKeys'>) {
  const rest = localPatchRestDecision(rests);
  if (pendingReviews || !rest) return { kind: 'RUN' } as const;
  if (rest.action === 'wait' || budget.pendingRequestKeys.length) return { kind: 'WAIT' } as const;
  const kind = !budget.unknownRequestKeys.length && rests.every(r => r.rest === 'window' || r.rest === 'spent') ? 'NO_PATH' : 'FAULT';
  return { kind, reason: kind + ' ' + rest.reason } as const;
}

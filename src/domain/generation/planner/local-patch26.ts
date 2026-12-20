import { isStructuredMediumPolicy } from '../visual-review-policy';
import { disposition } from './review26';

/** Scheduling facts only. No authorization, approval or price can be inferred
 * from a row. A same-image assessment still has to prove the original purchase,
 * immutable bindings, active trial and coverage just before dispatch. */
type Appearance = { status: string; lastError: string | null; judgeJson: string | null; assetId: string | null };
export function unresolved26(row: Appearance, retry: boolean) {
  if (row.status !== 'FAILED') return null;
  try {
    const receipt = JSON.parse(row.judgeJson ?? 'null');
    const review = receipt?.boardReview, q = review?.dual?.quality;
    if (!receipt) return row.assetId ? 'missing-evidence' : null;
    const unresolved = q?.structuredFault || receipt.qualityDisposition?.state === 'unresolved' ||
      receipt.reviewState === 'board-review-complete' && receipt.verdict === null && !!receipt.wireFault;
    if (!unresolved) return null;
    if (!row.assetId || !q?.policy || !isStructuredMediumPolicy(q.policy)) return 'missing-evidence';
    if (q.structuredFault?.code !== 'no-verdict') return 'unusable-evidence';
    const used = review.evidenceReviewAttempt === 2;
    const action = disposition(['NO_VERDICT'], false, used);
    if (used && action === 'ALTERNATIVE') return 'no-verdict-exhausted';
    return retry && action === 'DECODE_BEFORE_REVIEW' ? 'same-pixels' : 'invalid-evidence';
  } catch { return 'missing-evidence'; }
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

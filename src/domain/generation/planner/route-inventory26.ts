import type { LocalPatchRest } from '../../scene/local-patch-progress';
import { placementGuideSchema } from '../placement-guide';

/** Facts from the fenced, version-bound scheduling pass. A count of failed
 * repair cycles on its own cannot establish that a slot has no other path. */
export type RouteProof26 = {
  version: 12 | 13; attempts: number; historical: boolean;
  qualityRejected: boolean; noReviewOwed: boolean; noRepairLeft: boolean;
  spare: 'NOT_ENROLLED' | 'NOT_GRANTED' | 'USED' | 'UNVERIFIED';
  twoPaint?: true;
};
export type VerifiedRest26 = LocalPatchRest & { readonly routeProof?: RouteProof26 };

/** A failed status, free-form message or an incomplete technical response is
 * not evidence of a rejected picture. The window guard independently checks
 * its pair of settled refusals. This reader cannot authorize paid work. */
export function reviewedFailure26(row: { status: string; attempts?: number; assetId: string | null; rejectedAssetIdsJson: string | null; judgeJson: string | null }, hideId: string, version: 12 | 13, authenticatedPlayerArt = false) {
  if (row.status !== 'FAILED' || !row.judgeJson) return false;
  try {
    const j = JSON.parse(row.judgeJson), dual = j?.boardReview?.dual;
    // Only Detective receipts carry dual.sceneVersion. An Explorer receipt
    // must instead bind the exact guide to this version, slot and attempt.
    if (version === 12 && !authenticatedPlayerArt) {
      const guide = placementGuideSchema.safeParse(j?.placementGuide).data;
      if (guide?.sceneVersion !== 12 || guide.hideId !== hideId || guide.attempt !== row.attempts) return false;
    }
    const rejected: unknown = JSON.parse(row.rejectedAssetIdsJson ?? 'null');
    if (!row.assetId || !Array.isArray(rejected) || !rejected.includes(row.assetId) ||
      !rejected.every(id => typeof id === 'string' && id.length > 0)) return false;
    return j?.hide === hideId && j.reviewState === 'board-review-complete' &&
      j.qualityDisposition?.state === 'retry' && j.verdict?.verdict === 'fail' &&
      !j.wireFault && !dual?.quality?.structuredFault && !dual?.subject?.readFault && !dual?.continuity?.readFault &&
      dual?.hideId === hideId && dual.sceneVersion === (version === 13 ? 13 : undefined) &&
      typeof dual.imageSha256 === 'string' && /^[0-9a-f]{64}$/.test(dual.imageSha256) &&
      dual.imageSha256 === j.judgedSha256 && typeof dual.geometrySha256 === 'string' &&
      /^[0-9a-f]{64}$/.test(dual.geometrySha256) && dual.geometrySha256 === j.geometrySha256;
  } catch { return false; }
}

/** Ordered account of the options excluded by a completed scheduling pass.
 * A spare is granted atomically at refusal two. No retrospective enrollment
 * and no repurchase of a matching window. A new grant reloads the board
 * before the worker reaches this end-of-pass check. */
export function routeInventory26(row: VerifiedRest26) {
  const p = row.routeProof;
  const inspected = (row.rest === 'spent' || row.rest === 'window') && p &&
    (p.version === 12 || p.version === 13) && Number.isSafeInteger(p.attempts) && p.attempts >= 2 &&
    typeof p.historical === 'boolean' && !row.evidenceKind ? p : undefined;
  const rejected = inspected?.qualityRejected === true && inspected.noReviewOwed === true;
  const noRepair = rejected && inspected?.noRepairLeft === true;
  const spare = inspected?.spare === 'NOT_ENROLLED' ? 'NO_SPARE_IN_PINNED_RELEASE'
    : (inspected?.version === 13 || inspected?.twoPaint === true) && !inspected.historical && inspected.spare === 'USED' && inspected.attempts === 3 && rejected ? 'SPARE_ALREADY_REJECTED'
    : (inspected?.version === 13 || inspected?.twoPaint === true) && !inspected.historical && inspected.spare === 'NOT_GRANTED' && rejected ? 'NO_GRANT_AT_SECOND_REFUSAL'
    : undefined;
  const options = [
    ['EXISTING', rejected ? 'REVIEWED_REJECTION_NO_SAVED_PASS' : undefined],
    ['RECOMPOSE', noRepair ? 'NO_REMAINING_AUTHORIZED_TRANSFORM' : undefined],
    ['SPARE', spare],
    ['NEW_STRATEGY', noRepair ? row.rest === 'window' ? 'REPEATED_GEOMETRY_FORBIDDEN'
      : 'NO_DISTINCT_REMAINING_RECIPE' : undefined],
  ].map(([route, reason]) => ({ route, status: reason ? 'EXCLUDED' : 'UNVERIFIED',
    reason: reason ?? 'MISSING_ROUTE_EVIDENCE' }));
  return { hideId: row.hideId, version: inspected?.version, attempts: inspected?.attempts,
    complete: options.every(x => x.status === 'EXCLUDED'), maxNewSpendMicroUsd: 0, options };
}

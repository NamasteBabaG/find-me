import { BOARDS_PER_WORLD, MISSIONS_PER_BOARD } from '../package';
import { IMAGE26 } from './planner/image26';
import { playerChoiceFits } from './player-choice';
import { SUNBURST_IMAGE_RESERVE_MICRO_USD, SUNBURST_REVIEW_COVERAGE_MICRO_USD, sunburstPaintRequiredCapacity } from './sunburst-painter';
import { auditWorldBudget, type WorldBudgetSnapshot } from './world-budget';

/** A discretionary comparison can be omitted. Preserve every unstarted
 * first paint and one ordinary review beyond those already owed. This is
 * rolling headroom, not an estimate of the total cost of all future reviews.
 * In-flight or unresolved purchases keep their full holds. Do not guess which
 * review a pending key covers, or add another charge while it is outstanding. */
export function trialPlayerChoiceFits(snapshot: WorldBudgetSnapshot, firstKeys: ReadonlySet<string>,
  owedReviews: number, comparisonMicroUsd: number): boolean {
  const total = BOARDS_PER_WORLD * MISSIONS_PER_BOARD;
  if (firstKeys.size !== total || !Number.isSafeInteger(owedReviews) || owedReviews < 1 || owedReviews > total) return false;
  const budget = auditWorldBudget(snapshot, 6_000_000);
  if (budget.held || budget.pendingRequestKeys.length || budget.unknownRequestKeys.length ||
    !playerChoiceFits(budget.capMicroUsd, budget.remainingMicroUsd, owedReviews, SUNBURST_REVIEW_COVERAGE_MICRO_USD, comparisonMicroUsd)) return false;
  const unpainted = new Set(firstKeys);
  for (const request of snapshot.requests) {
    if (!unpainted.has(request.requestKey)) continue;
    if (request.scope !== 'image' || request.state !== 'settled' || request.origin !== 'reserved' ||
      request.reserveMicroUsd !== SUNBURST_IMAGE_RESERVE_MICRO_USD || request.evidence.model !== IMAGE26) return false;
    unpainted.delete(request.requestKey);
  }
  if (unpainted.size + owedReviews > total) return false;
  if (!unpainted.size) return true; // playerChoiceFits already covered the remaining reviews.
  const floor = (unpainted.size - 1) * SUNBURST_IMAGE_RESERVE_MICRO_USD + sunburstPaintRequiredCapacity(owedReviews);
  return budget.remainingMicroUsd >= floor + comparisonMicroUsd;
}

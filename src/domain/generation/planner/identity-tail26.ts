import { BOARDS_PER_WORLD, MISSIONS_PER_BOARD } from '../../package';
import { WORLD_BUDGET_CAP_MICRO_USD, WorldBudgetError, type WorldBudgetOptions } from '../world-budget';
import { CROP26 } from './image26';
import { costValid } from './paths';

/** Synthetic pre-paint policy. The trusted composition root supplies both
 * maxima, never the checkout request. The reservation resolver executes again
 * inside each WorldBudget compare-and-swap attempt, including replacements.
 * It does not change the ledger's cap, prior bills, pending or unknown rows. */
export function identityTail26(wallet: string, limits: Readonly<{paint:number;review:number}>): WorldBudgetOptions {
  const {paint,review} = limits;
  const cap = WORLD_BUDGET_CAP_MICRO_USD;
  const protectedCost = BOARDS_PER_WORLD * MISSIONS_PER_BOARD * (paint + review);
  if (!wallet || ![paint, review].every(n=>costValid(n) && n>0) ||
      !Number.isSafeInteger(protectedCost) || protectedCost>cap)
    throw new WorldBudgetError('invalid_input','Unknown synthetic completion cost');
  return {
    async resolveReservationPolicy(snapshot, request) {
      if (snapshot.worldId!==wallet || request.scope!=='identity' ||
          !['offline-v2:identity:1','offline-v2:identity:2'].includes(request.requestKey) ||
          request.reserveMicroUsd!==CROP26.holdMicroUsd)
        throw new WorldBudgetError('invalid_input','Unbound identity reservation');
      return { capMicroUsd:cap, reservationCapMicroUsd:cap-protectedCost, countedUnknownRequestKeys:new Set<string>() };
    },
  };
}

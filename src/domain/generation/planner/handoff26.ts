import type { WorldBudgetAudit } from '../world-budget';
import type { BoardFacts } from './approval26';
import { decide } from './decide';
import type { Snapshot } from './model';
import { digest26, id26, type Ready26 } from './outbox26';
import type { Wizard26Pin } from './wizard26';

/** Trusted offline reader record. A generated sheet or a purchase is never
 * sufficient proof of an approved identity on its own. */
export type Approval26 = Readonly<{
  source: 'offline-identity-approval/v1'; status: 'APPROVED'; gameId: string; ownerId: string;
  orderId: string; childProfileId: string; ownerEpoch: number; authorizationEpoch: number;
  operation: string; sheetSha256: string; enrollment: string; receipt: string;
}>;

export function approvedIdentity26(pin: Wizard26Pin, binding: string, approval: Approval26 | null,
  operation: string, sheet: string, r: Ready26) {
  return approval?.source === 'offline-identity-approval/v1' && approval.status === 'APPROVED' &&
    id26(approval.receipt) && digest26(binding) && digest26(sheet) && digest26(operation) &&
    pin.orderId === approval.orderId && pin.childProfileId === approval.childProfileId &&
    pin.gameId === approval.gameId && pin.ownerId === approval.ownerId && pin.epoch === approval.authorizationEpoch &&
    binding === approval.enrollment && binding === r.configSha256 && operation === approval.operation &&
    sheet === approval.sheetSha256 && r.identity === sheet && r.owner === approval.ownerId && r.order === pin.gameId &&
    r.ownerEpoch === approval.ownerEpoch && r.authorizationEpoch === pin.epoch && pin.world === r.world &&
    pin.level === r.level && pin.catalog === r.catalog && pin.version === r.version &&
    (pin.kingdomRelease ?? null) === r.release && r.policy === 'strict' && r.status === 'READY';
}

/** Decide on a fresh ledger and compare all 27 selected rows to the committed
 * inventory, including the conversion from one-based planner slots. Called
 * only after the catalog, board seals, permissions and assets are verified. */
export function sameCompletion26(r: Ready26, s: Snapshot, budget: WorldBudgetAudit, now: number) {
  const v = s.revision;
  if (v.order !== r.order || v.world !== r.world || v.identity !== r.identity ||
      v.catalog !== r.catalog || v.difficulty !== r.level || v.policy !== r.policy ||
      v.ownerEpoch !== r.ownerEpoch || v.authorizationEpoch !== r.authorizationEpoch ||
      s.privacy !== true || s.now > now || s.deadline <= now ||
      budget.held !== false || budget.overCapMicroUsd !== 0 ||
      budget.overrunRequestKeys.length || budget.conflictRequestKeys.length ||
      budget.pendingRequestKeys.length || budget.unknownRequestKeys.length || budget.reservedMicroUsd !== 0 ||
      (['capMicroUsd','settledMicroUsd','reservedMicroUsd','committedMicroUsd','remainingMicroUsd','held','canReserve'] as const)
        .some(k => s.budget[k] !== budget[k])) return false;
  const decision = decide({ ...s, now, budget }, undefined, 'SLOTS');
  if (decision.kind !== 'DONE' || decision.required !== 0 || decision.selected.length !== 27) return false;
  const slots = new Map(decision.selected.map(c => [c.slot, c.route]));
  for (const {snapshot, claims} of r.boards) {
    const board: BoardFacts = JSON.parse(snapshot);
    for (const claim of claims) {
      const key = board.board + '/' + (claim.slot + 1);
      const route = slots.get(key);
      const candidate = board.candidates.find(c => c.key === claim.key);
      if (!candidate || !route || route.step !== 'APPROVED' || route.proof !== 'CURRENT' ||
          route.id !== claim.seal || route.asset !== candidate.current.asset ||
          route.recipe !== candidate.receipt || route.position !== claim.position) return false;
      slots.delete(key);
    }
  }
  return slots.size === 0;
}

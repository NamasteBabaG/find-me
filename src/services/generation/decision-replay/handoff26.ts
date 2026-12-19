import { createHash } from 'node:crypto';
import { approvedIdentity26, sameCompletion26, type Approval26 } from '@/domain/generation/planner/handoff26';
import type { Snapshot } from '@/domain/generation/planner/model';
import type { WorldBudgetAudit } from '@/domain/generation/world-budget';
import { boardWizardWorldId } from '../board-conditioned-wizard';
import { freezeNotice26, type Ready26 } from './outbox26';
import { wizard26Scope, wizardBinding26, type progressWizard26, type Wizard26Facts } from './wizard26';

type Handoff26 = {
  enrollment: Wizard26Facts; identity: Awaited<ReturnType<typeof progressWizard26>>; approval: Approval26 | null;
  snapshot: Snapshot; ready: Ready26; budget: WorldBudgetAudit; now: number;
};

/** All projections are local and synthetic. The enrollment is the saved
 * PAID snapshot, not a rollback of the READY order. A notice is a proposal:
 * outbox26 must still lock and revalidate before each actual local effect. */
export function prepareHandoff26(h: Handoff26) {
  try {
    const { enrollment, identity, approval, snapshot, ready, budget, now } = h;
    const scope = wizard26Scope(enrollment, ready.order);
    if (!scope) return { kind: 'INVALID_ENROLLMENT' } as const;
    const binding = wizardBinding26(enrollment, scope);
    let operation: string, sheet: string;
    if (identity.kind === 'CANDIDATE' && !enrollment.prior) {
      operation = identity.fingerprint;
      sheet = createHash('sha256').update(identity.character.sheetPng).digest('hex');
    } else if (identity.kind === 'REUSE' && enrollment.prior && identity.source === enrollment.prior.fingerprint) {
      operation = identity.source;
      sheet = enrollment.prior.sheetSha256;
    } else return { kind: 'INCOMPLETE_IDENTITY' } as const;
    if (!approvedIdentity26(enrollment.pin, binding, approval, operation, sheet, ready))
      return { kind: 'UNBOUND_IDENTITY' } as const;
    const notice = freezeNotice26(ready, now, snapshot.deadline);
    if (!notice) return { kind: 'NOT_READY' } as const;
    if (budget.worldId !== boardWizardWorldId(ready.order) || !sameCompletion26(ready, snapshot, budget, now)) return { kind: 'RELOAD_GAME' } as const;
    return { kind: 'PREPARED', notice } as const;
  } catch { return { kind: 'FAULT' } as const; }
}

import { IDENTITY26, identity26Route, type Image26Scope } from '@/domain/generation/planner/image26';
import { boardWizardWorldId } from '../board-conditioned-wizard';
import type { CharacterInput } from '@/infra/generation/types';
import { materialize26, prepare26, type Image26Client } from '@/infra/generation/decision-replay/identity26';
import { guardedPurchase } from './dispatch';

export type Identity26Boundary = Parameters<typeof guardedPurchase>[0] & {
  client: Image26Client; now(): number; current(binding: Image26Scope): Promise<boolean>;
};

/** No legacy override. Reuse does not require a raw photo or a currently offered V1 model. */
export async function acquireIdentity26(deps: Identity26Boundary, snapshot: Image26Scope,
  input: CharacterInput | null, times: { checkAt: number; deadline: number }) {
  const scope = structuredClone(snapshot);
  const action = identity26Route(scope);
  if (action === 'STOP' || action === 'FAULT') return { kind: action } as const;
  if (!await deps.current(scope)) return { kind: 'STOP' } as const;
  if (action === 'REUSE') return { kind: action, source: scope.prior!.fingerprint } as const;
  if (!input) return { kind: 'FAULT' } as const;
  const prepared = await prepare26(scope, input).catch(() => null);
  if (!prepared) return { kind: 'FAULT', reason: 'IDENTITY_INPUT_UNVERIFIED' } as const;
  if (!await deps.current(scope)) return { kind: 'STOP' } as const;
  const allowed = await prepared.authorized(deps.client);
  const intent = { ...times, worldId: boardWizardWorldId(scope.worldId), requestKey: 'offline-v2:identity:1', scope: 'identity' as const,
    reserveMicroUsd: IDENTITY26.holdMicroUsd, operationFingerprint: prepared.fingerprint, epoch: scope.epoch,
    policy: scope.identityPin };
  if (!allowed) {
    // Issued purchases can still be reconciled when provider access expires.
    // Never convert an unissued economic hold into permission to dispatch.
    const prior = await deps.gate.read(intent);
    if (prior === 'MISMATCH') return { kind: 'fault', reason: 'BINDING_CHANGED' } as const;
    if (prior !== 'ISSUED') return { kind: 'STOP' } as const;
  }
  const result = await guardedPurchase(deps, intent, async () => {
    if (!allowed || !await deps.current(scope)) throw Error('DISPATCH_NOT_ALLOWED');
    const remaining = Math.min(120000, (intent.checkAt - deps.now()) * 1000);
    if (remaining <= 0) throw Error('DISPATCH_NOT_ALLOWED');
    return prepared.send(deps.client, AbortSignal.timeout(remaining));
  }, deps.now());
  if (result.kind === 'wait' || result.kind === 'fault' || result.kind === 'service' || result.kind === 'stop') return result;
  if (result.kind !== 'bought') return { kind: 'FAULT' } as const;
  if (!await deps.current(scope)) return { kind: 'STOP' } as const;
  const character = await materialize26(result.bytes, result.evidence).catch((e: unknown) =>
    e instanceof Error && e.message === 'REFUSAL' ? 'SAFETY_REFUSAL' as const :
    e instanceof Error && e.message === 'MISSING_PIXELS' ? 'MISSING_PIXELS' as const :
      e instanceof Error && ['SIZE','SHEET'].includes(e.message) ? 'REJECTED_SHEET' as const : 'FAULT' as const);
  if (typeof character === 'string') return { kind: character };
  if (!await deps.current(scope)) return { kind: 'STOP' } as const;
  // Candidate, never an identity approval. The live quality gate is separate.
  return { kind: 'CANDIDATE', character, replayed: result.replayed, fingerprint: prepared.fingerprint } as const;
}

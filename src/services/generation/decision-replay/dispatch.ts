import type { WorldBudgetRequest, WorldReservationInput } from '@/domain/generation/world-budget';
import { purchaseOnce, type PurchaseInput, type PurchaseLedger, type PurchaseOutcome, type RetainedPurchaseStore } from '../paid-operation';

export type Intent = Readonly<WorldReservationInput & {
  worldId: string; epoch: number; policy: string; deadline: number; checkAt: number;
}>;
type Guard = 'PREPARED' | 'ISSUED' | 'REVOKED' | 'MISMATCH' | 'ABSENT';
export type Gate = {
  /** Create-only. Legacy requests cannot be adopted into this namespace. */
  prepare(input: Intent): Promise<void>;
  read(input: Intent): Promise<Guard>;
  /** Atomic transition, permits exactly one physical attempt. Unknown commit is an error, never a grant. */
  issue(input: Intent): Promise<boolean>;
  /** Confirm an issued claim whose inquiry expired, and record exactly one service intent. */
  close(input: Intent, unpricedPayload: string | null): Promise<boolean>;
};
type Boundary = {
  ledger: PurchaseLedger; store: RetainedPurchaseStore; gate: Gate;
  /** Compare-and-set pending only. Never overwrite a late settlement. */
  markUnknownIfPending(intent: Intent): Promise<void>;
};
type Followup = { kind: 'wait'; owner: 'reconciler'; checkAt: number; deadline: number } |
  { kind: 'stop' | 'fault' | 'service'; reason: string };
const matches = (r: WorldBudgetRequest, i: Intent) => r.scope === i.scope && r.requestKey === i.requestKey &&
  r.operationFingerprint === i.operationFingerprint && r.reserveMicroUsd === i.reserveMicroUsd;

/** Isolated V2 preview. No production composition root. The economic reservation and
 * one-shot dispatch permission have different lifetimes. Only a positive PREPARED
 * record can prove the same attempt was never issued. */
export async function guardedPurchase(deps: Boundary, i: Intent, buy: PurchaseInput['buy'], now: number):
Promise<PurchaseOutcome | Followup> {
  const { ledger, store, gate } = deps;
  if (!/^offline-v2:[A-Za-z0-9_:.-]{1,229}$/.test(i.requestKey) || !i.policy || !i.operationFingerprint ||
      ![i.epoch, i.checkAt, i.deadline, now, i.reserveMicroUsd].every(n => Number.isSafeInteger(n) && n >= 0)
      || i.deadline <= i.checkAt || !i.reserveMicroUsd) return { kind: 'fault', reason: 'INVALID_INTENT' };
  const read = () => ledger.readRequest(i.worldId, i.requestKey);
  let phase = await gate.read(i);
  const existing = await read();
  if (existing && !matches(existing, i)) return { kind: 'fault', reason: 'BINDING_CHANGED' };
  if (phase === 'ABSENT') {
    if (existing || await store.get(i.worldId, i.requestKey)) {
      // A concurrent worker can commit its intent and hold after our first read.
      if (await gate.read(i) === 'ABSENT') return { kind: 'fault', reason: 'ORPHAN' };
    } else {
      if (now >= i.checkAt) return { kind: 'stop', reason: 'DISPATCH_WINDOW_CLOSED' };
      await gate.prepare(i);
    }
    phase = await gate.read(i);
  }
  if (phase === 'REVOKED') return { kind: 'stop', reason: 'AUTHORITY_CHANGED' };
  if (phase !== 'PREPARED' && phase !== 'ISSUED') return { kind: 'fault', reason: 'BINDING_CHANGED' };
  if (phase === 'ISSUED' && !existing && !await read()) return { kind: 'fault', reason: 'ORPHAN' };
  if (phase === 'PREPARED' && now >= i.checkAt) return { kind: 'stop', reason: 'DISPATCH_WINDOW_CLOSED' };

  // purchaseOnce sees the physical dispatch journal. An economic hold with no
  // permission is not an issued request. The hold remains in the budget throughout.
  const dispatch: PurchaseLedger = {
    async readRequest() {
      const r = await read();
      if (r?.state === 'pending' && matches(r, i) && await gate.read(i) === 'PREPARED') return null;
      return r;
    },
    async reserve(world, input) {
      if (world !== i.worldId || input.requestKey !== i.requestKey ||
          input.operationFingerprint !== i.operationFingerprint || input.reserveMicroUsd !== i.reserveMicroUsd ||
          input.scope !== i.scope || await gate.read(i) !== 'PREPARED') return { acquired: false };
      await ledger.reserve(world, input);
      const held = await read();
      if (!held || held.state !== 'pending' || !matches(held, i)) return { acquired: false };
      // No optimistic retry if issue() committed but the reply was lost.
      return { acquired: await gate.issue(i) };
    },
    settle: ledger.settle.bind(ledger), markUnknown: ledger.markUnknown.bind(ledger),
  };
  const result = await purchaseOnce({ ledger: dispatch, store }, { ...i, buy });
  if (result.kind === 'bought') {
    if (await gate.read(i) !== 'ISSUED') return { kind: 'stop', reason: 'RECONCILED_AFTER_REVOCATION' };
    return result;
  }
  if (await gate.read(i) !== 'ISSUED') return { kind: 'fault', reason: 'RELOAD_INTENT' };
  if (now < i.deadline) return { kind: 'wait', owner: 'reconciler',
    checkAt: now < i.checkAt ? i.checkAt : i.deadline, deadline: i.deadline };

  // Exposure survives loss of the receipt. Service is an explicit non-delivery,
  // not a proof that nothing was sent or permission to redraw.
  const retained = await store.get(i.worldId, i.requestKey);
  // A retained but unpriceable body is different from a late usable bill. Preserve
  // its bytes, finish inquiry once, and keep its full exposure in the ledger.
  if (retained && (retained.evidence || !retained.unknownReason || retained.worldId !== i.worldId ||
      retained.requestKey !== i.requestKey || retained.operationFingerprint !== i.operationFingerprint ||
      retained.scope !== i.scope)) return { kind: 'fault', reason: 'RELOAD_RETAINED' };
  await deps.markUnknownIfPending(i);
  const final = await read();
  if (final?.state !== 'unknown' || !await gate.close(i, retained?.payloadSha256 ?? null)) return { kind: 'fault', reason: 'RELOAD_AFTER_CONFLICT' };
  return { kind: 'service', reason: retained ? 'UNPRICED_RETAINED' : 'UNRESOLVED_NO_REPLACEMENT' };
}

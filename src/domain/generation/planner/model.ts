/** Pure, offline decision boundary. All dates are absolute virtual seconds, prices integer micro-USD.
 * No action here is a dispatch token. Readers, not a planner, attest the evidence and placement facts. */
import type { WorldBudgetAudit } from '../world-budget';

export type Ledger = Pick<WorldBudgetAudit, 'capMicroUsd' | 'settledMicroUsd' | 'reservedMicroUsd' |
  'committedMicroUsd' | 'remainingMicroUsd' | 'held' | 'canReserve'>;
export type Revisions = Readonly<{
  order: string; orderEpoch: number; ownerEpoch: number; policy: string; world: string; difficulty: string;
  identity: string; catalog: string; decoder: string; price: string; assetEpoch: number; planEpoch: number;
  ledgerEpoch: number; authorizationEpoch: number; engine: string;
}>;
export type Wake = Readonly<{
  owner: string; dependency: string; wakeAt: number; deadline: number;
  onExpiry: 'VERIFY_LOSS' | 'SERVICE' | 'RECONCILE';
}>;
export type Step = 'APPROVED' | 'COMMIT' | 'POLL' | 'RECOVER' | 'DECODE' | 'RANK' |
  'RECOMPOSE' | 'REVIEW' | 'ADJUDICATE' | 'PAINT' | 'OPTIONAL';
export type Proof = 'CURRENT' | 'PASS' | 'MINOR_AT_PLAY_AND_ZOOM' | 'MATERIAL' | 'IDENTITY_MISMATCH' |
  'NO_VERDICT' | 'INCONCLUSIVE' | 'SAVED' | 'PENDING' | 'FRESH' | 'LOSS_PROVEN' | 'UNOBSERVED' | 'REFUSAL';
export type Checks = Readonly<Record<'hint' | 'click' | 'difficulty' | 'neighbors' | 'spacing' |
  'geometry' | 'ownership' | 'version' | 'reachable', boolean>>;
export type Cost = Readonly<{ key: string; max: number }>;
/** One proposed route, including the mandatory work *after* the immediate step.
 * Repeated tail keys represent one genuinely shared, immutable operation. */
export type Route = Readonly<{
  id: string; position: string; asset: string; recipe: string; step: Step; proof: Proof;
  checks: Checks; max: number; tail: readonly Cost[]; finishBy: number;
  wake?: Wake; pixelsCover?: boolean; changedPixels?: boolean; missingOutputProven?: boolean;
}>;
export type Slot = Readonly<{
  index: 1 | 2 | 3; home: string; approval: string | null; approvalBinding?: string; routes: readonly Route[];
  /** Empty inventory must have positive evidence of exhaustion. */
  exhausted?: string; missing?: string; unresolvedDispatch?: string;
  bannedRecipes: readonly string[]; adjudications: number;
}>;
export type Board = Readonly<{
  id: string; complete: boolean; triples: readonly (readonly string[])[]; slots: readonly Slot[];
}>;
export type Snapshot = Readonly<{
  mode: 'SYNTHETIC'; trial: 'CLOSED' | 'AUTHORIZED_CLONE'; payment: 'VERIFIED_STUB' | 'MISSING';
  status: 'ACTIVE' | 'DELETED' | 'CANCELLED' | 'REFUNDED'; authorized: boolean;
  privacy: boolean; modelAvailable: boolean; identityReady: boolean;
  /** Separately pinned by the version-aware catalog reader. Never inferred by the decision function. */
  contract: Readonly<Pick<Revisions, 'engine' | 'catalog' | 'difficulty' | 'world' | 'identity' |
    'decoder' | 'price' | 'policy'> & { boards: readonly string[] }>;
  now: number; started: number; deadline: number; revision: Revisions; budget: Ledger;
  expected: readonly string[]; boards: readonly Board[];
  /** Exact route grants bound to a policy, never inferred from historical attempts. */
  grants: readonly string[]; capacity?: Wake; budgetInquiry?: Wake;
}>;
export type Choice = Readonly<{ slot: string; route: Route }>;
export type Exclusion = Readonly<{ slot: string; route: string; why: string; fact: string }>;
export type Proposal = Readonly<{
  key: string; slot: string; allocation: string; action: Step; input: string; owner: string; deadline: number;
  maxAdditional: number; after: number; protectedTail: number; onFailure: string;
  recheck: readonly string[]; revision: Revisions;
}>;
export type Decision = {
  kind: 'DONE' | 'RUN' | 'WAIT' | 'STOP' | 'FAULT' | 'NO_PATH'; reason: string;
  exposure: number | null; remaining: number | null; required: number | null;
  selected: Choice[]; actions: Proposal[]; excluded: Exclusion[]; timers: Wake[];
  wakeAt?: number; service?: { owner: string; checkAt: number; deadline: number; action: string };
  alert: boolean;
};

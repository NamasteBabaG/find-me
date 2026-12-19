import contract from '../../../../../scripts/engine-replay/contract.json';
import type { Board, Route, Slot, Snapshot, Step, Wake } from '@/domain/generation/planner/model';
import { grant } from '@/domain/generation/planner/paths';
import { localPatchBoardsForVersion } from '@/domain/scene/local-patch-catalog';
import { auditWorldBudget, type WorldBudgetRequest } from '@/domain/generation/world-budget';
import { localPatchRestDecision, localPatchRestOf } from '@/domain/scene/local-patch-progress';
import { localPatchEvidenceRecovery } from '../../local-patch-review-recovery';

export { contract };
export const cost = contract.caseDefaults.fakeMaxMicroUSD;
const maps = {
  journey: ['newyork', 'amazon', 'paris', 'marrakech', 'giza', 'tokyo', 'greatwall', 'sydney', 'antarctica'],
  kingdom: ['castlegate', 'fairyforest', 'dragoncave', 'icepalace', 'underwater', 'cloudcity', 'sweetworkshop', 'giantlibrary', 'nightcarnival'],
};
const home = ['A', 'B', 'C'];
const ids = [1, 2, 3] as const;

export function request(key: string, max: number, state: 'settled' | 'unknown' | 'pending',
    scope: 'image' | 'judge' = 'image'): WorldBudgetRequest {
  const base = { requestKey: key, operationFingerprint: key, scope, origin: 'reserved' as const,
    reserveMicroUsd: max, conflicts: [], unknownReasons: state === 'unknown' ? ['synthetic-loss'] : [] };
  return state === 'settled' ? { ...base, state, evidence: { providerNamespace: 'offline', providerRequestId: key,
    usageId: key, model: 'stub', rawUsage: { count: 1 }, amountMicroUsd: max, costBasis: 'provider-billed' } }
    : { ...base, state };
}
export function audit(requests: WorldBudgetRequest[], counted: string[] = []) {
  // An explicit override is local to this authorized clone. The original ledger stays closed.
  return auditWorldBudget({ worldId: 'synthetic', requests }, 6_000_000, new Set(counted));
}
export function ledger(settled = 0, unknown = 0, pending = 0, counted = true) {
  const rs: WorldBudgetRequest[] = [];
  if (settled) rs.push(request('opening-aggregate', settled, 'settled'));
  if (unknown) rs.push(request('held', unknown, 'unknown'));
  if (pending) rs.push(request('waiting', pending, 'pending'));
  return audit(rs, counted ? ['held'] : []);
}

export function route(step: Step, position = 'C', change: Partial<Route> = {}): Route {
  const id = step + '-' + position;
  return { id, position, recipe: 'LEFT0', step, asset: 'asset-' + id,
    proof: step === 'APPROVED' ? 'CURRENT' : step === 'COMMIT' ? 'PASS' :
      step === 'ADJUDICATE' ? 'NO_VERDICT' : step === 'POLL' ? 'PENDING' :
      ['DECODE', 'RECOVER', 'RECOMPOSE', 'RANK'].includes(step) ? 'SAVED' : 'FRESH',
    max: step === 'PAINT' ? cost.paint : ['REVIEW', 'ADJUDICATE', 'OPTIONAL'].includes(step) ? cost.review : 0,
    tail: [], checks: { hint: true, click: true, difficulty: true, neighbors: true, spacing: true,
      geometry: true, ownership: true, version: true, reachable: true }, finishBy: 180, ...change };
}
export function replacement(name: string, position: string, max = cost.paint) {
  return route('PAINT', position, { id: name, recipe: 'ALT-' + position, max,
    asset: name + '-painting', tail: [{ key: 'review/' + name, max: cost.review }] });
}
export function timer(dependency: string, wakeAt: number): Wake {
  return { owner: 'poller/' + dependency, dependency, wakeAt, deadline: 150, onExpiry: 'VERIFY_LOSS' };
}

export function clone(map: keyof typeof maps = 'journey'): Snapshot {
  const expected = maps[map].map(b => b.toUpperCase());
  const catalog = localPatchBoardsForVersion(13);
  const boards: Board[] = maps[map].map((slug, n) => {
    const b = catalog.find(v => v.board === slug);
    if (!b || b.hides.length !== 3) throw Error('Changed V13 catalog');
    return { id: expected[n]!, complete: true, triples: [home], slots: ids.map(index => {
      const approval = 'frozen-' + b.hides[index - 1]!.id, position = home[index - 1]!;
      const approved = route('APPROVED', position, { asset: approval });
      return { index, home: position, approval, bannedRecipes: [], adjudications: 0,
        approvalBinding: grant('detectives-13', expected[n]! + '/' + index, approved), routes: [approved] };
    }) };
  });
  const pin = { engine: 'planner-2.1', identity: 'frozen', policy: 'fixture-base', world: map + '-13',
    catalog: 'detectives-13', difficulty: 'Detectives', decoder: 'medium-v1', price: 'fixture-only' };
  return { contract: { ...pin, boards: [...expected] }, mode: 'SYNTHETIC', trial: 'AUTHORIZED_CLONE', status: 'ACTIVE', payment: 'VERIFIED_STUB',
    authorized: true, identityReady: true, privacy: true, modelAvailable: true, now: 0, started: 0, deadline: 43_200,
    expected, boards, budget: ledger(), grants: [],
    revision: { order: 'synthetic', orderEpoch: 1, ownerEpoch: 1, assetEpoch: 1, planEpoch: 1, ledgerEpoch: 1,
      authorizationEpoch: 1, ...pin } };
}

/** Fixture author selects grants explicitly. Never derive a production grant this way. */
export function fixture(s: Snapshot, id: string, index: Slot['index'], routes: Route[], opts: {
  allow: boolean; patch?: Partial<Slot>; triples?: string[];
}): Snapshot {
  const slot = id + '/' + index;
  if (!s.expected.includes(id)) throw Error('Unknown board');
  return { ...s, grants: opts.allow ? [...s.grants, ...routes.map(r => grant(s.revision.policy, slot, r))] : s.grants,
    boards: s.boards.map(b => b.id !== id ? b : { ...b, triples: opts.triples?.map(t => [...t]) ?? b.triples,
      slots: b.slots.map(x => x.index !== index ? x : { ...x, approval: null, routes,
        approvalBinding: opts.patch?.approval && routes[0] ? grant(s.revision.catalog, slot, routes[0]) : undefined,
        ...opts.patch }) }) };
}

export function legacy() {
  const evidence = localPatchEvidenceRecovery({ status: 'FAILED', lastError: 'quality-unresolved: synthetic',
    judgeJson: JSON.stringify({ judgedSha256: 'a'.repeat(64), reviewState: 'board-review-complete',
      wireFault: 'schema', verdict: null, boardReview: { dual: { single: 'single-sol-medium/v1',
        quality: { wireFault: null, finishReason: 'stop' } }, evidenceReviewAttempt: 1 } }) }, 1000);
  const rest = { repairSpent: false, reviewOwed: false };
  const p = localPatchRestOf({ ...rest, hideId: 'PARIS', evidence: null, windowStopped: true });
  const y = localPatchRestOf({ ...rest, hideId: 'SYDNEY', evidence });
  return { pair: localPatchRestDecision([p, y]), waiting: localPatchRestDecision([p, { hideId: 'B', rest: 'waiting' }]),
    runnable: localPatchRestDecision([p, y, { hideId: 'C', rest: null }]) ?? { action: 'continue' } };
}

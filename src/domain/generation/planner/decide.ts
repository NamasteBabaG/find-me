import type { Assignment } from './paths';
import type { Choice, Decision, Proposal, Revisions, Snapshot, Step, Wake } from './model';
import { checks, costValid, grant, exclude, invalidRoute, keyOf, matchBoards } from './paths';

import { routeInventory26, type VerifiedRest26 } from './route-inventory26';
import type { WorldBudgetAudit } from '../world-budget';

export type Incident = 'NO_ACK' | 'PARTIAL' | 'TEMPORARY' | 'TERMINAL' | 'SAFETY' | 'MISSING' | 'NO_VERDICT' | 'QUALITY';
export type Reconciliation = 'RESERVED' | 'SETTLED' | 'ZERO';
/** No status grants spend. The caller must still prove a distinct authorization,
 * binding, hard cap and completion tail at the actual send boundary. */
export function diagnose(incident: Incident, charge: Reconciliation, alternative: boolean) {
  const validEvidence = incident === 'QUALITY' || incident === 'SAFETY';
  const next = incident === 'SAFETY' ? 'STOP_SUBJECT'
    : incident === 'QUALITY' ? 'EXCLUDE_ART'
    : incident === 'NO_VERDICT' ? 'DECODE'
    : incident === 'PARTIAL' ? 'RECOVER'
    : incident === 'TERMINAL' ? 'DIAGNOSE'
    : alternative ? 'VERIFY_NEW_ROUTE' : 'ISOLATE';
  return { incident, validEvidence, charge, next,
    mayProposePurchase: alternative && (next === 'EXCLUDE_ART' || next === 'VERIFY_NEW_ROUTE') };
}

type SlotAction = 'REVIEW' | 'PAINT' | 'REPAIR' | 'PUBLISH';
export type VerifiedSlot = {
  mode: 'VERIFIED_SLOT'; active: boolean; hideId: string; action: SlotAction;
  incident?: Incident; waitingUntil?: number; evidence?: string | null;
  approved: boolean; repeatedWindow: boolean; sent: boolean; now: number;
};

/** A proposal, never a dispatch token. Financial and ownership fences are
 * rechecked on actual request admission. No recovery depends on lastError. */
function planSlot(s: VerifiedSlot) {
  const base = { hideId: s.hideId, owner: 'worker', checkAt: s.now };
  if (!s.active) return { ...base, kind: 'STOP', reason: 'DISABLED' } as const;
  if (!s.hideId || !number(s.now) || s.waitingUntil !== undefined && !number(s.waitingUntil))
    return { ...base, kind: 'FAULT', reason: 'DAMAGED_SLOT' } as const;
  if (s.incident) return { ...base, kind: 'FAULT', owner: 'generation-operations',
    reason: s.incident, next: diagnose(s.incident, 'RESERVED', false).next } as const;
  if (s.approved) return { ...base, kind: 'DONE', reason: 'ALREADY_ACCEPTED' } as const;
  if (s.sent || s.waitingUntil !== undefined && s.waitingUntil > s.now)
    return { ...base, kind: 'WAIT', reason: 'DEPENDENCY',
      checkAt: Math.min(s.now + 60_000, s.waitingUntil ?? Infinity) } as const;
  if (s.evidence && !(s.evidence === 'same-pixels' && s.action === 'REVIEW'))
    return { ...base, kind: 'FAULT', reason: 'EVIDENCE_REQUIRED' } as const;
  if (s.repeatedWindow && (s.action === 'PAINT' || s.action === 'REPAIR'))
    return { ...base, kind: 'STOP', reason: 'REPEATED_GEOMETRY' } as const;
  return { ...base, kind: 'RUN', action: s.action, reason: 'RECHECK_BEFORE_DISPATCH' } as const;
}

export const FINISH_INDEPENDENT_WORK = 'finish-independent-work/v1' as const;
export type VerifiedWorld = {
  mode: 'VERIFIED_WORLD'; active: boolean; now: number;
  /** Chosen at draft creation. Omitted for the historical first-refusal policy. */
  completion?: typeof FINISH_INDEPENDENT_WORK;
  remaining: readonly VerifiedRest26[]; pendingReviews: number;
  ledger: Pick<WorldBudgetAudit, 'pendingRequestKeys' | 'held' | 'overCapMicroUsd' | 'conflictRequestKeys' | 'overrunRequestKeys'>;
};
function planWorld(input: VerifiedWorld) {
  const { remaining, ledger, now } = input;
  const result = (kind: 'DONE' | 'STOP' | 'RUN' | 'WAIT' | 'FAULT' | 'NO_PATH', reason: string, runnable: string[] = [],
    alternatives: ReturnType<typeof routeInventory26>[] = []) =>
    ({ kind, reason: kind + ' ' + reason, runnable, alternatives, owner: kind === 'FAULT' ? 'generation-operations'
      : kind === 'NO_PATH' ? 'order-service' : 'worker', checkAt: kind === 'WAIT' ? now + 60_000 : now });
  if (!input.active) return result('STOP', 'INACTIVE');
  if (!number(now) || !number(input.pendingReviews) || remaining.some(r => !r.hideId) ||
    new Set(remaining.map(r => r.hideId)).size !== remaining.length)
    return result('FAULT', 'INVALID_CHECKPOINT');
  if (ledger.overCapMicroUsd || ledger.conflictRequestKeys.length || ledger.overrunRequestKeys.length)
    return result('FAULT', 'CONFLICTING_LEDGER');
  // held is scoped by independently checked, fully reserved sibling proofs.
  // GETs on other responses always run independently of this decision.
  if (ledger.held) return ledger.pendingRequestKeys.length
    ? result('WAIT', 'COLLECT_BEFORE_RECONCILIATION') : result('FAULT', 'UNBOUND_RESERVATION');
  // Old holds use the first refused spare as their recovery key. New drafts
  // defer that decision until the complete inventory has no legal work left.
  const failedSpare = remaining.filter(row => row.routeProof?.twoPaint && row.routeProof.spare === 'USED')
    .map(routeInventory26).find(route => route.complete);
  if (failedSpare && input.completion !== FINISH_INDEPENDENT_WORK)
    return result('NO_PATH', 'SPARE_ALREADY_REJECTED ' + failedSpare.hideId, [], [failedSpare]);
  const runnable = remaining.filter(r => r.rest === null).map(r => r.hideId);
  if (runnable.length) return result('RUN', 'INDEPENDENT_WORK', runnable);
  if (remaining.some(r => r.rest === 'waiting') || ledger.pendingRequestKeys.length)
    return result('WAIT', 'PROVIDER_DEPENDENCY');
  if (input.pendingReviews) return result('RUN', 'REVIEW_SAVED_PIXELS');
  if (!remaining.length) return result('DONE', 'CHECK_PUBLICATION');
  // These states are produced only AFTER evaluating versioned alternative
  // routes. No unanswered review is evidence of a bad illustration.
  const proof = remaining.map(r => r.hideId + '=' + (r.evidenceKind ?? r.rest)).join(',');
  const alternatives = remaining.map(routeInventory26);
  if (!alternatives.every(record => record.complete)) return result('FAULT', 'UNRESOLVED_EVIDENCE ' + proof, [], alternatives);
  return result('NO_PATH', failedSpare ? 'SPARE_ALREADY_REJECTED ' + failedSpare.hideId
    : 'EXHAUSTED_APPROVED_ROUTES ' + proof, [], alternatives);
}

/** Applies only to a new selection. Previously pinned placements are read by their versioned adapter. */
export function chooseSpareRoute(input: { enabled: boolean; authorized: boolean; refused: number; interruptedFirst?: true;
  differentGeometry: boolean; compatible: boolean; alreadySelected: boolean; approved: boolean }): boolean {
  return input.enabled === true && input.authorized === true && input.refused === (input.interruptedFirst === true ? 1 : 2) &&
    input.differentGeometry === true && input.compatible === true &&
    input.alreadySelected === false && input.approved === false;
}

const priority: Record<Step, number> = {
  APPROVED: -1, COMMIT: 0, POLL: 1, RECOVER: 2, DECODE: 3, RANK: 4,
  RECOMPOSE: 5, ADJUDICATE: 6, REVIEW: 6, PAINT: 7, OPTIONAL: 8,
};
const evidence = new Set(['CURRENT', 'PASS', 'MINOR_AT_PLAY_AND_ZOOM', 'MATERIAL', 'IDENTITY_MISMATCH',
  'NO_VERDICT', 'INCONCLUSIVE', 'SAVED', 'PENDING', 'FRESH', 'LOSS_PROVEN', 'UNOBSERVED', 'REFUSAL']);
const onFailure: Record<Step, string> = {
  APPROVED: 'RELOAD_BINDINGS', COMMIT: 'RELOAD_WITHOUT_REPURCHASE', POLL: 'RECONCILE_BEFORE_EXPIRY',
  RECOVER: 'VERIFY_LOSS_OR_FAULT', DECODE: 'KEEP_UNRESOLVED', RANK: 'REPLAN_REMAINING_CANDIDATES',
  RECOMPOSE: 'EXCLUDE_TRANSFORM', ADJUDICATE: 'EXHAUST_ADJUDICATION', REVIEW: 'SEPARATE_WIRE_FROM_QUALITY',
  PAINT: 'RECONCILE_THEN_REPLAN', OPTIONAL: 'PRESERVE_MANDATORY_TAIL',
};
const array = (value: unknown): boolean => Array.isArray(value);
const number = (n: number) => Number.isSafeInteger(n) && n >= 0;
function validRevision(v: Revisions) {
  return [v.order, v.identity, v.world, v.catalog, v.engine, v.difficulty, v.price, v.policy, v.decoder]
    .every(x => typeof x === 'string' && !!x.trim()) &&
    [v.orderEpoch, v.ownerEpoch, v.assetEpoch, v.planEpoch, v.ledgerEpoch, v.authorizationEpoch].every(number);
}
function validWake(s: Snapshot, t: Wake) {
  return t.owner?.trim() && t.dependency?.trim() && number(t.wakeAt) && number(t.deadline)
    && t.wakeAt >= s.started && t.wakeAt <= t.deadline && t.deadline <= s.deadline
    && ['VERIFY_LOSS', 'SERVICE', 'RECONCILE'].includes(t.onExpiry);
}
function propose(s: Snapshot, x: Choice, total: number, allocation: string): Proposal {
  const r = x.route;
  return { key: keyOf(x.slot, r), allocation, slot: x.slot, action: r.step, input: r.asset,
    owner: r.wake?.owner ?? 'offline-planner', deadline: Math.min(r.finishBy, r.wake?.deadline ?? s.deadline),
    maxAdditional: r.max, after: s.budget.committedMicroUsd + r.max, protectedTail: total - r.max,
    onFailure: onFailure[r.step], recheck: checks, revision: { ...s.revision } };
}

/** Deterministic. No clock, storage, provider, mail or payment dependencies.
 * The authorized action set must be recomputed whenever any evidence changes. */
export function decide(s: VerifiedSlot): ReturnType<typeof planSlot>;
export function decide(s: VerifiedWorld): ReturnType<typeof planWorld>;
export function decide(s: Snapshot, limit?: number, assignment?: Assignment): Decision;
export function decide(s: Snapshot | VerifiedSlot | VerifiedWorld, limit = 20_000, assignment: Assignment = 'SET'): Decision | ReturnType<typeof planWorld> | ReturnType<typeof planSlot> {
  if (s.mode === 'VERIFIED_SLOT') return planSlot(s);
  if (s.mode === 'VERIFIED_WORLD') return planWorld(s);
  const d: Decision = { kind: 'STOP', reason: 'NOT_AUTHORIZED', exposure: null, remaining: null,
    required: null, actions: [], timers: [], excluded: [], selected: [], alert: false };
  const stop = (reason: string): Decision => ({ ...d, reason });
  if (s.trial === 'CLOSED') return stop('EXPERIMENT_CLOSED');
  if (s.status !== 'ACTIVE') return stop(s.status || 'NOT_AUTHORIZED');
  if (s.mode !== 'SYNTHETIC' || s.trial !== 'AUTHORIZED_CLONE' || s.payment !== 'VERIFIED_STUB'
      || s.authorized !== true) return stop('NOT_AUTHORIZED');
  const finish = (kind: 'FAULT' | 'NO_PATH', reason: string): Decision => {
    const now = number(s.now) ? s.now : 0;
    const deadline = number(s.deadline) ? Math.max(now, s.deadline) : now;
    const action = kind === 'FAULT' ? 'DIAGNOSE_OR_ESCALATE' : 'OPEN_SERVICE_ONCE';
    return { ...d, kind, reason, actions: [], alert: true,
      service: { owner: 'service', action, checkAt: Math.min(deadline, now + (kind === 'FAULT' ? 30 : 0)), deadline } };
  };
  const fault = (reason: string) => finish('FAULT', reason);
  if (![s.now, s.started, s.deadline].every(number) || s.now < s.started || s.deadline <= s.started ||
    !s.revision || !validRevision(s.revision)) return fault('UNKNOWN_REVISION_OR_CLOCK');
  const contract = s.contract;
  if (!contract || !array(contract.boards) || !array(s.expected) ||
      contract.boards.length !== s.expected.length || contract.boards.some((id, i) => id !== s.expected[i]) ||
      (['world', 'catalog', 'difficulty', 'engine', 'policy', 'identity', 'decoder', 'price'] as const)
        .some(k => contract[k] !== s.revision[k])) return fault('UNKNOWN_CONTRACT');
  const b = s.budget;
  if (!b || ![b.capMicroUsd, b.settledMicroUsd, b.reservedMicroUsd].every(costValid) ||
      b.capMicroUsd === 0 || b.committedMicroUsd !== b.settledMicroUsd + b.reservedMicroUsd ||
      b.remainingMicroUsd !== b.capMicroUsd - b.committedMicroUsd || b.remainingMicroUsd < 0 ||
      typeof b.held !== 'boolean' || b.canReserve !== (!b.held && b.remainingMicroUsd > 0)) return fault('LEDGER_CONFLICT');
  d.exposure = b.committedMicroUsd;
  d.remaining = b.remainingMicroUsd;
  if (s.identityReady !== true) return fault('RECOVER_IDENTITY_FIRST');
  if (!number(limit) || limit === 0) return fault('PLAN_LIMIT');
  if (!array(s.expected) || !array(s.boards) || !array(s.grants) ||
      s.expected.length !== 9 || new Set(s.expected).size !== 9 || s.boards.length !== 9 || s.boards.some(board => !board) ||
      new Set(s.boards.map(x => x.id)).size !== 9) return fault('MISSING_BOARD');
  if (s.now >= s.deadline) return finish('NO_PATH', 'SERVICE_DEADLINE');
  const groups = [], costs = new Map<string, number>(), optional: Choice[] = [];
  const timers = new Map<string, Wake>();
  const addTimer = (t: Wake) => {
    if (!validWake(s, t) || t.deadline <= s.now) return false;
    const old = timers.get(t.dependency);
    if (old && (old.owner !== t.owner || old.wakeAt !== t.wakeAt || old.deadline !== t.deadline ||
        old.onExpiry !== t.onExpiry)) return false;
    timers.set(t.dependency, t);
    return true;
  };
  const approvals = new Set<string>();
  for (const id of s.expected) {
    const board = s.boards.find(x => x.id === id);
    if (!board || !id || board.complete !== true || !array(board.slots) || board.slots.length !== 3 || board.slots.some(x => !x) ||
        !array(board.triples) || !board.triples.length ||
        board.triples.some(t => !array(t) || t.length !== 3 || t.some(p => !p) || new Set(t).size !== 3)) return fault('INCOMPLETE_CATALOG');
    const choices: Choice[][] = [];
    for (const index of [1, 2, 3] as const) {
      const x = board.slots.find(t => t.index === index);
      const slot = id + '/' + index;
      if (!x || !x.home || !number(x.adjudications) || !array(x.routes) ||
          !array(x.bannedRecipes) || (x.approval !== null && !x.approval)) return fault('MISSING_TARGET');
      if (x.missing) return fault(x.missing);
      if (x.routes.some(r => !r)) return fault('MISSING_ROUTE');
      if (x.routes.length > 32 || x.routes.some(r => r.tail?.length > 64)) return fault('PLAN_LIMIT');
      if (new Set(x.routes.map(r => r.id)).size !== x.routes.length) return fault('DUPLICATE_ROUTE');
      const eligible: Choice[] = [];
      for (const r of x.routes) {
        if (!Object.hasOwn(priority, r.step) || !evidence.has(r.proof)) return fault('UNKNOWN_STRATEGY');
        const problem = invalidRoute(r);
        if (problem) return fault(problem);
        for (const t of r.tail) {
          if (costs.has(t.key) && costs.get(t.key) !== t.max) return fault('PRICE_CONFLICT');
          costs.set(t.key, t.max);
        }
        const why = exclude(s, slot, x, r);
        if (why) {
          d.excluded.push({ slot, route: r.id, why, fact: r.recipe });
          continue;
        }
        if (r.wake && (!addTimer(r.wake) || r.wake.wakeAt > r.finishBy)) return fault('RECONCILE_EXPIRED_OR_INVALID_WAKE');
        if (r.step === 'OPTIONAL') optional.push({ slot, route: r });
        else eligible.push({ slot, route: r });
      }
      if (x.approval !== null) {
        if (eligible.length !== 1 || approvals.has(x.approval) ||
            grant(s.revision.catalog, slot, eligible[0]!.route) !== x.approvalBinding) return fault('RECHECK_APPROVAL');
        approvals.add(x.approval);
      }
      if (x.unresolvedDispatch && (!eligible.length || eligible.some(t => t.route.wake?.dependency !== x.unresolvedDispatch)))
        return fault('UNKNOWN_DISPATCH');
      if (!eligible.length) {
        if (!x.exhausted && (!x.routes.length || !x.routes.every(r => r.proof === 'MATERIAL' || r.proof === 'IDENTITY_MISMATCH')))
          return fault('INCOMPLETE_EVIDENCE');
        if (x.exhausted) d.excluded.push({ slot, route: '*', why: 'EXHAUSTED', fact: x.exhausted });
      }
      choices.push(eligible);
    }
    groups.push({ board, choices });
  }
  const paths = matchBoards(groups, d.excluded, limit, assignment);
  if (paths.fault) return fault(paths.fault);
  if (paths.incompatible) return finish('NO_PATH', paths.incompatible.join('+') + '_NO_COMPATIBLE_TRIPLE');
  const best = paths.best!;
  d.selected = best.choices;
  d.required = best.price;
  d.alert = Math.max(s.now, best.finish) - s.started > 6 * 3600;
  for (const { choices } of groups) for (const c of choices.flat()) {
    if (!d.selected.includes(c) && !d.excluded.some(e => e.slot === c.slot && e.route === c.route.id))
      d.excluded.push({ slot: c.slot, route: c.route.id, why: 'ALTERNATE_NOT_SELECTED', fact: c.route.recipe });
  }
  for (const x of optional) d.excluded.push({ slot: x.slot, route: x.route.id, fact: x.route.recipe,
    why: x.route.max + best.price > b.remainingMicroUsd ? 'PROTECT_MANDATORY_TAIL' : 'PREFER_REQUIRED_WORK' });
  if (approvals.size === 27) return { ...d, kind: 'DONE', reason: 'ALL_CURRENT' };
  const overBudget = best.price > b.remainingMicroUsd;
  if (overBudget && (!s.budgetInquiry || b.reservedMicroUsd + b.remainingMicroUsd < best.price)) return finish('NO_PATH', 'UNFUNDED_COMPLETE_PATH');
  const held = best.price > 0 && (b.held || overBudget);
  if (held && (!s.budgetInquiry || !addTimer(s.budgetInquiry))) return fault('HOLD_REQUIRES_RECONCILIATION');
  if (s.capacity && best.price && !addTimer(s.capacity)) return fault('INVALID_CAPACITY_WAKE');
  d.timers = [...timers.values()].sort((a, b) => a.wakeAt - b.wakeAt);
  const ready = d.selected.filter(x => x.route.step !== 'APPROVED' && (!x.route.wake || x.route.wake.wakeAt <= s.now));
  const diagnostic = ready.some(x => ['DECODE', 'RECOVER', 'RANK', 'RECOMPOSE'].includes(x.route.step));
  const unpaidOnly = held || s.privacy !== true || s.modelAvailable !== true ||
    (s.capacity && s.capacity.wakeAt > s.now) || (approvals.size >= 25 && diagnostic);
  const allocation = JSON.stringify(d.selected.map(c => keyOf(c.slot, c.route)));
  for (const x of ready) {
    if (unpaidOnly && x.route.max) continue;
    d.actions.push(propose(s, x, best.price, allocation));
  }
  d.actions.sort((a, b) => Number(a.maxAdditional > 0) - Number(b.maxAdditional > 0) ||
    a.maxAdditional - b.maxAdditional || priority[a.action] - priority[b.action] ||
    a.deadline - b.deadline || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  if (d.actions.length) return { ...d, kind: 'RUN', reason: unpaidOnly ? 'LOCAL_OR_RECOVERY_FIRST' : 'FUNDED_NEXT_STEPS' };
  if (best.price && s.privacy !== true) return fault('MISSING_PRIVACY_APPROVAL');
  if (best.price && s.modelAvailable !== true) return fault('MODEL_UNAVAILABLE');
  if (held && s.budgetInquiry!.wakeAt <= s.now) return fault('RECONCILE_NOW');
  const due = d.timers.filter(t => t.wakeAt > s.now);
  if (!due.length) return fault('NO_OWNED_ACTION');
  return { ...d, kind: 'WAIT', reason: held ? 'BUDGET_INQUIRY' : 'DEPENDENCY', wakeAt: due[0]!.wakeAt };
}

/** Preview of a conditional write, never an authorization or a substitute for an atomic DB fence. */
export function stillCurrent(proposal: Proposal, live: Snapshot): boolean {
  const fresh = decide(live);
  return fresh.kind === 'RUN' && fresh.actions.some(a => a.key === proposal.key && a.allocation === proposal.allocation &&
    a.maxAdditional === proposal.maxAdditional && a.protectedTail === proposal.protectedTail &&
    a.after === proposal.after && a.deadline === proposal.deadline &&
    (Object.keys(a.revision) as (keyof Revisions)[]).every(k => a.revision[k] === proposal.revision[k]));
}

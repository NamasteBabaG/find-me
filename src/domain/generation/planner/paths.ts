import type { Board, Choice, Exclusion, Route, Slot, Snapshot } from './model';

export const checks = ['hint', 'click', 'difficulty', 'neighbors', 'spacing', 'geometry',
  'ownership', 'version', 'reachable'] as const;

export const costValid = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= 6_000_000;
export const keyOf = (slot: string, r: Route) =>
  JSON.stringify([slot, r.id, r.position, r.step, r.asset, r.recipe]);
export const grant = (policy: string, slot: string, r: Route) =>
  JSON.stringify([policy, keyOf(slot, r), r.max, r.tail.map(t => [t.key, t.max]),
    r.proof, r.changedPixels, r.pixelsCover, r.missingOutputProven, checks.map(k => r.checks[k]), r.finishBy,
    r.wake && [r.wake.dependency, r.wake.owner, r.wake.wakeAt, r.wake.deadline, r.wake.onExpiry]]);

const paid = new Set(['REVIEW', 'ADJUDICATE', 'PAINT', 'OPTIONAL']);
export function invalidRoute(r: Route): string | undefined {
  if (!r.id || !r.recipe || !r.asset || !r.position || !r.checks ||
      checks.some(k => typeof r.checks[k] !== 'boolean') || !Number.isSafeInteger(r.finishBy))
    return 'INCOMPLETE_BINDING';
  if (!costValid(r.max) || paid.has(r.step) !== (r.max > 0) ||
      !Array.isArray(r.tail) || r.tail.some(t => !t || !t.key || !costValid(t.max) || !t.max) ||
      new Set(r.tail.map(t => t.key)).size !== r.tail.length) return 'UNKNOWN_MAXIMUM';
  if ((r.step === 'APPROVED' || r.step === 'COMMIT') && (r.tail.length || r.wake))
    return 'INVALID_APPROVAL_WORK';
  if (r.step === 'POLL' && !r.wake) return 'UNOWNED_POLL';
  if (r.proof === 'UNOBSERVED') return 'UNOBSERVED';
  if (r.proof === 'REFUSAL') return 'SAFETY_REVIEW';
}

/** A paid grant is necessary but never sufficient. Old pixels cannot approve derived pixels. */
export function exclude(s: Snapshot, slot: string, x: Slot, r: Route): string | undefined {
  if (x.approval !== null && (r.step !== 'APPROVED' || x.approval !== r.asset)) return 'FROZEN_APPROVAL';
  if (x.unresolvedDispatch && (r.step !== 'POLL' && r.step !== 'RECOVER')) return 'RECONCILE_FIRST';
  if (r.proof === 'IDENTITY_MISMATCH' || r.proof === 'MATERIAL') return r.proof;
  const bad = checks.find(k => !r.checks[k]);
  if (bad) return 'INVALID_' + bad.toUpperCase();
  if (r.step !== 'APPROVED' && (r.finishBy > s.deadline || r.finishBy < s.now)) return 'OUTSIDE_SERVICE_WINDOW';
  if (r.step === 'PAINT' && x.bannedRecipes.includes(r.recipe)) return 'REPEATED_GEOMETRY';
  if (r.step === 'APPROVED')
    return x.approval === r.asset && r.proof === 'CURRENT' ? undefined : 'MISSING_APPROVAL';
  if (!s.grants.includes(grant(s.revision.policy, slot, r))) return 'NO_EXACT_GRANT';
  switch (r.step) {
    case 'COMMIT':
      if (r.changedPixels && r.proof !== 'PASS') return 'NEW_PIXELS_REQUIRE_REVIEW';
      return r.proof === 'PASS' || r.proof === 'MINOR_AT_PLAY_AND_ZOOM' ? undefined : 'NO_VERDICT';
    case 'ADJUDICATE':
      if (x.adjudications >= 1) return 'ADJUDICATION_SPENT';
      return r.proof === 'NO_VERDICT' || r.proof === 'INCONCLUSIVE' ? undefined : 'NOT_ADJUDICABLE';
    case 'REVIEW': return r.proof === 'FRESH' ? undefined : 'ALREADY_REVIEWED';
    case 'POLL': return r.proof === 'PENDING' ? undefined : 'NOT_PENDING';
    case 'RECOVER': return r.proof === 'PENDING' || r.proof === 'SAVED' ? undefined : 'NO_RECEIPT';
    case 'DECODE': return r.proof === 'SAVED' ? undefined : 'NO_RESPONSE';
    case 'RANK': return r.proof === 'SAVED' && r.missingOutputProven ? undefined : 'INCOMPLETE_COHORT';
    case 'RECOMPOSE':
      if (!r.pixelsCover || !r.changedPixels || r.proof !== 'SAVED') return 'NO_NEW_PIXELS';
      return r.tail.length ? undefined : 'NO_REVIEW_BUDGET';
    case 'PAINT':
      if (r.proof !== 'FRESH' && r.proof !== 'LOSS_PROVEN') return 'NO_NEW_STRATEGY';
      return r.tail.length ? undefined : 'NO_REVIEW_BUDGET';
    case 'OPTIONAL': return undefined;
  }
}

type Path = { choices: Choice[]; price: number; shared: Map<string, number>; finish: number; key: string };
const empty = (): Path => ({ choices: [], price: 0, shared: new Map(), finish: 0, key: '' });
function join(a: Path, b: Path): Path {
  const shared = new Map(a.shared);
  let price = a.price + b.price;
  for (const [key, cost] of b.shared) {
    if (shared.has(key)) price -= cost;
    shared.set(key, cost);
  }
  return { choices: [...a.choices, ...b.choices], price, shared, finish: Math.max(a.finish, b.finish), key: a.key + b.key };
}
function single(c: Choice): Path {
  const { route: r } = c;
  return { choices: [c], price: r.tail.reduce((n, t) => n + t.max, r.max),
    shared: new Map(r.tail.map(t => [t.key, t.max])), finish: r.finishBy, key: keyOf(c.slot, r) };
}
function compare(a: Path, b: Path) {
  return a.price - b.price || a.finish - b.finish || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}
// The original synthetic matrices model sets. New 2.6 catalogs bind each
// hide to a slot, so a permutation of an approved triple is not equivalent.
export type Assignment = 'SET' | 'SLOTS';

/** All legal board assignments. Collapse paths only when the remaining boards see
 * the same shared operations. Charges for the first step are slot-specific. */
export function matchBoards(groups: { board: Board; choices: Choice[][] }[], excluded: Exclusion[], limit: number, assignment: Assignment = 'SET') {
  const triple = (ids: readonly string[]) => JSON.stringify(assignment === 'SET' ? [...ids].sort() : ids);
  let frontier = [empty()];
  const incompatible: string[] = [];
  const future = new Map<string, Set<string>>();
  for (const { board, choices } of groups) for (const { route } of choices.flat()) for (const t of route.tail) {
    if (!future.has(t.key)) future.set(t.key, new Set());
    future.get(t.key)!.add(board.id);
  }
  for (const { board, choices } of groups) {
    const allowed = new Set(board.triples.map(triple));
    const reachable = new Set<Choice>();
    const next = new Map<string, Path>();
    for (const ids of future.values()) ids.delete(board.id);
    for (const a of choices[0]!) for (const b of choices[1]!) for (const c of choices[2]!) {
      if (--limit < 0) return { fault: 'PLAN_LIMIT' } as const;
      const three = [a, b, c], ids = three.map(t => t.route.position);
      if (new Set(ids).size !== 3 || !allowed.has(triple(ids))) continue;
      three.forEach(t => reachable.add(t));
      const path = join(join(single(a), single(b)), single(c));
      for (const prefix of frontier) {
        if (--limit < 0) return { fault: 'PLAN_LIMIT' } as const;
        const candidate = join(prefix, path);
        const key = JSON.stringify([...candidate.shared.keys()].filter(k => future.get(k)!.size).sort());
        const old = next.get(key);
        if (!old || compare(candidate, old) < 0) next.set(key, candidate);
      }
    }
    for (const x of choices.flat()) if (!reachable.has(x)) excluded.push({
      slot: x.slot, route: x.route.id, why: 'NO_DISTINCT_COMPATIBLE_TRIPLE', fact: x.route.position,
    });
    if (!reachable.size) incompatible.push(board.id);
    else frontier = [...next.values()];
  }
  return incompatible.length ? { incompatible } : { best: frontier.sort(compare)[0]! };
}

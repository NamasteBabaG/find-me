import { decide } from '@/domain/generation/planner/decide';
import type { Decision, Snapshot } from '@/domain/generation/planner/model';
import { grant } from '@/domain/generation/planner/paths';
import { reviewRoutes26, type ReviewInput26, type ReviewRoutes26 } from '@/domain/generation/planner/review-route26';

const array = (value: unknown): boolean => Array.isArray(value);

function project(input: ReviewInput26, review: ReviewRoutes26): Decision {
  const { snapshot, board, slot } = input;
  if (!array(snapshot.boards)) return decide(snapshot, undefined, 'SLOTS');
  const projected: Snapshot = { ...snapshot, boards: snapshot.boards.map(b => b?.id !== board || !array(b.slots) ? b : {
    ...b, slots: b.slots.map(x => x?.index !== slot ? x : {
      ...x, routes: review.routes, missing: review.missing, exhausted: review.exhausted,
    }),
  }) };
  const decision = decide(projected, undefined, 'SLOTS');
  if (!review.missing || decision.kind === 'FAULT' || decision.kind === 'STOP') return decision;
  // An unknown target cannot receive the overlay. A valid sibling or an expired
  // deadline must never turn that missing observation into progress or exhaustion.
  return { kind: 'FAULT', reason: review.missing, exposure: decision.exposure, remaining: decision.remaining,
    required: null, selected: [], actions: [], excluded: [], timers: [], alert: true,
    service: { owner: 'service', action: 'DIAGNOSE_OR_ESCALATE', checkAt: snapshot.now,
      deadline: Math.max(snapshot.now, snapshot.deadline) } };
}

/** Offline proposals only. Re-evaluate against the original ledger, grants and
 * 26 siblings each time. No projection writes back an approval or a permission. */
export function planReview26(input: ReviewInput26): { review: ReviewRoutes26; decision: Decision } {
  const primary = reviewRoutes26(input);
  let decision = project(input, primary);
  const { snapshot } = input;
  let current = primary, grants = snapshot.grants;
  const routes = [...primary.routes];
  // The local winner can occupy a position that makes the whole board impossible.
  // Mask only its exact permission in the ranking query to enumerate the next
  // choice without dropping any receipt. Every decide() uses the original grants.
  for (let i = 0; decision.kind === 'NO_PATH' && decision.reason !== 'SERVICE_DEADLINE' &&
      (current.kind === 'SELECT' || current.kind === 'ADJUDICATE') && i < input.candidates.length; i++) {
    const skip = grant(snapshot.revision.policy, input.board + '/' + input.slot, current.routes[0]!);
    grants = grants.filter(g => g !== skip);
    current = reviewRoutes26({ ...input, snapshot: { ...snapshot, grants } });
    if (current.missing) return { review: current, decision: project(input, current) };
    if (!current.routes.length) break;
    routes.push(...current.routes);
    const review = { ...current, observations: primary.observations };
    decision = project(input, { ...review, routes });
    if (decision.kind !== 'NO_PATH') return { review, decision };
  }
  return { review: primary, decision };
}

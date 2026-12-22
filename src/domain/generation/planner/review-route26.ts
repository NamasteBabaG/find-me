import { DETECTIVES_SCENE_VERSION, INTEGRATED_COLLECTION_VERSION } from '../../scene/local-patch-versions';
import { backgroundFailureKind, sanitizeProviderError } from '../background-provider-error';
import { playerChoice } from '../player-choice';
import { singleMediumReviewPolicy } from '../visual-review-policy';
import { optionsFor, type Candidate, type Policy } from './candidates';
import { duplicates } from './evidence';
import type { Route, Slot, Snapshot } from './model';
import { checks, costValid, exclude, grant, invalidRoute } from './paths';
import { currentReview, disposition, finding, reviewFormat, type Finding, type ReviewBinding } from './review26';

type Attempt = 1 | 2 | 3;
type Version = typeof INTEGRATED_COLLECTION_VERSION | typeof DETECTIVES_SCENE_VERSION;
type Scope = Readonly<{ snapshot: Snapshot; board: string; slot: Slot['index']; version: Version }>;
export type ReviewTarget26 = ReviewBinding & Readonly<{
  board: string; slot: Slot['index']; version: Version; catalog: string; orderEpoch: number;
  key: string; attempt: Attempt; recipe: string; position: string; derived: boolean;
}>;
/** The issued operation supplies the expected id and target independently of the returned body. */
export type ReviewReceipt26 = Readonly<{
  target: ReviewTarget26; responseId: string; step: 'REVIEW' | 'ADJUDICATE';
  wire: { state: 'UNOBSERVED' | 'TRANSPORT' | 'REFUSAL' } | { state: 'RESPONSE'; raw: string };
}>;
type Picture = Omit<Candidate, 'state'> & Pick<ReviewBinding, 'pixels' | 'geometry' | 'click'> & { attempt: Attempt };
export type ReviewCandidate26 = Readonly<Picture & { receipts: readonly ReviewReceipt26[] }>;
export type ReviewInput26 = Scope & Readonly<{
  complete: boolean; policy: Omit<Policy, 'geometry'>; candidates: readonly ReviewCandidate26[];
  primaryPaintLimit?: 2;
  ranking?: { targets: readonly ReviewTarget26[]; raw: string };
}>;
type Reading = { finding: Finding; code: string; conflict?: true };
export type ReviewRoutes26 = {
  kind: 'SELECT' | 'ADJUDICATE' | 'ALTERNATIVE' | 'BUSINESS_DECISION' | 'RECONCILE' | 'BLOCK' | 'FAULT';
  routes: Route[]; missing?: string; exhausted?: string; selected?: string;
  observations: { key: string; readings: Reading[]; excluded?: string }[];
};

export function reviewTarget26(s: Scope, c: Picture): ReviewTarget26 {
  const { order, orderEpoch, ownerEpoch, authorizationEpoch, assetEpoch, identity, policy, catalog, world } = s.snapshot.revision;
  return { order, orderEpoch, ownerEpoch, authorizationEpoch, assetEpoch, identity, policy, catalog, world,
    board: s.board, slot: s.slot, version: s.version, key: c.key, attempt: c.attempt, recipe: c.recipe,
    position: c.position, asset: c.asset, derived: c.derived, pixels: c.pixels, geometry: c.geometry, click: c.click };
}
const bound = (a: ReviewTarget26, b: ReviewTarget26) => !!b && currentReview(a, b) &&
  (Object.keys(a) as (keyof ReviewTarget26)[]).every(k => a[k] === b[k]);

/** Include exact, ordered dependencies in the offline planner's grant, even if the asset id is recycled. */
export const reviewKey26 = (target: ReviewTarget26, responseId: string) =>
  JSON.stringify([reviewFormat.name, target, responseId]);

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const only = (x: Record<string, unknown>, keys: string[]) => Object.keys(x).every(k => keys.includes(k));
const conflict = (code: string): Reading => ({ finding: 'NO_VERDICT', code, conflict: true });
const refused = (): Reading => ({ finding: finding({ state: 'REFUSAL' }), code: 'REFUSAL' });

function decodeText(raw: string): Reading {
  if (raw.length > 4096) return conflict('OVERSIZED_RESULT');
  const result = finding({ state: 'COMPLETE', raw });
  let value: unknown;
  try {
    value = JSON.parse(raw);
    if (duplicates(raw)) return conflict('DUPLICATE_RESULT_FIELD');
  } catch { return conflict('MALFORMED_RESULT'); }
  if (!record(value)) return conflict('MALFORMED_RESULT');
  if (result === 'NO_VERDICT') {
    // An invalid document cannot disprove a defect in the same document.
    if (!Object.keys(value).length || Object.values(value).some(v => typeof v !== 'string' || v === 'fail') ||
        value.seam === 'material' || value.play === 'visible' ||
        value.zoom === 'visible' || !only(value, [...reviewFormat.schema.required])) return conflict('CONFLICTING_RESULT');
    const missing = reviewFormat.schema.required.some(k => !Object.hasOwn(value, k));
    return { finding: result, code: missing ? 'MISSING_RESULT_FIELD' : 'INVALID_RESULT' };
  }
  // The synthetic protocol uses the existing fixture's literal for a technical-only seam.
  // Arbitrary prose cannot establish cosmetic scope, nor override a structured all-clear.
  if (result === 'MINOR' && value.reason !== 'technical view only' ||
      result === 'INCONCLUSIVE' && !Object.entries(value).some(([k, v]) => k !== 'reason' && v === 'unknown'))
    return conflict('CONFLICTING_REASON');
  return { finding: result, code: 'STRUCTURED' };
}

/** Narrow synthetic Responses projection. Never concatenate fragments or select the first of several answers. */
export function readResponse26(r: ReviewReceipt26): Reading {
  const w = r?.wire;
  if (!w || w.state === 'UNOBSERVED') return { finding: finding({ state: 'UNOBSERVED' }), code: 'UNOBSERVED' };
  if (w.state === 'REFUSAL') return refused();
  if (w.state === 'TRANSPORT') return { finding: finding(w), code: 'TRANSPORT' };
  if (w.state !== 'RESPONSE' || typeof w.raw !== 'string' || w.raw.length > 65_536) return conflict('INVALID_ENVELOPE');
  let body: unknown;
  try {
    body = JSON.parse(w.raw);
    if (duplicates(w.raw)) return conflict('DUPLICATE_ENVELOPE_FIELD');
  } catch { return conflict('MALFORMED_ENVELOPE'); }
  if (!record(body) || body.id !== r.responseId || typeof body.id !== 'string' ||
      !/^resp_[A-Za-z0-9_-]{1,200}$/.test(body.id) || body.model !== singleMediumReviewPolicy().model)
    return conflict('UNBOUND_RESPONSE');
  const output = body.output;
  const error = sanitizeProviderError(body.error);
  const containsRefusal = (v: unknown) => record(v) && (v.type === 'refusal' || v.refusal != null);
  if (containsRefusal(body) || body.status === 'refused' ||
      record(body.incomplete_details) && body.incomplete_details.reason === 'content_filter' ||
      backgroundFailureKind(error) === 'content-policy' || error?.code === 'content_policy_violation' ||
      error?.code === 'moderation_blocked' ||
      Array.isArray(output) && output.some(m => containsRefusal(m) ||
        record(m) && Array.isArray(m.content) && m.content.some(containsRefusal))) return refused();
  if (body.status === 'failed' || body.status === 'cancelled' || body.status === 'queued' || body.status === 'in_progress')
    return { finding: finding({ state: 'TRANSPORT' }), code: 'RECONCILE_RESPONSE' };
  if (body.error != null || body.object !== undefined && body.object !== 'response' ||
      !only(body, ['id', 'object', 'status', 'model', 'output', 'error', 'incomplete_details', 'usage']))
    return conflict('CONFLICTING_ENVELOPE');
  if (body.status === 'incomplete') {
    if (!Array.isArray(output) || output.length || body.incomplete_details != null &&
        (!record(body.incomplete_details) || body.incomplete_details.reason !== 'max_output_tokens'))
      return conflict('AMBIGUOUS_INCOMPLETE');
    return { finding: finding({ state: 'INCOMPLETE' }), code: 'INCOMPLETE' };
  }
  if (body.status !== 'completed' || body.incomplete_details != null) return conflict('CONFLICTING_ENVELOPE');
  if (!Array.isArray(output) || !output.length) return conflict('MISSING_MESSAGE');
  const message = output[0];
  if (output.length !== 1 || !record(message) || message.type !== 'message' || message.role !== 'assistant' ||
      message.status !== 'completed' || !only(message, ['id', 'type', 'role', 'status', 'content']) ||
      !Array.isArray(message.content) || message.content.length !== 1) return conflict('AMBIGUOUS_MESSAGE');
  const part = message.content[0];
  if (!record(part) || part.type !== 'output_text' || typeof part.text !== 'string' || !part.text.trim() ||
      !only(part, ['type', 'text', 'annotations']) ||
      part.annotations !== undefined && (!Array.isArray(part.annotations) || part.annotations.length))
    return conflict('INVALID_CONTENT');
  return decodeText(part.text);
}

type Pick26 = { route: Route; picture: ReviewCandidate26 };
const label = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_.:-]{1,192}$/.test(v);
const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const pins = ['catalog', 'world', 'identity', 'policy', 'difficulty', 'engine', 'price', 'decoder'] as const;
// Validate at runtime while keeping the readonly element types of the typed projection.
const array = (value: unknown): boolean => Array.isArray(value);

/** A slot proposal only. decide() still protects the complete board assignment, budget, timers and remaining work. */
export function reviewRoutes26(s: ReviewInput26): ReviewRoutes26 {
  const observations: ReviewRoutes26['observations'] = [];
  const stop = (missing: string, kind: 'BLOCK' | 'RECONCILE' | 'FAULT' = 'FAULT'): ReviewRoutes26 =>
    ({ kind, missing, observations, routes: [] });
  const { snapshot: snap, candidates, policy: p } = s;
  const paintLimit = s.primaryPaintLimit ?? 3;
  const rev = snap?.revision;
  if (!rev || snap.mode !== 'SYNTHETIC' || snap.trial !== 'AUTHORIZED_CLONE' || snap.payment !== 'VERIFIED_STUB' ||
      snap.status !== 'ACTIVE' || snap.authorized !== true || snap.identityReady !== true ||
      !snap.contract || !array(snap.grants) || !array(snap.boards) ||
      !pins.every(k => typeof rev[k] === 'string' && rev[k].trim() && rev[k] === snap.contract[k]) ||
      !array(snap.contract.boards) || !snap.contract.boards.includes(s.board) ||
      !Number.isSafeInteger(rev.orderEpoch) || rev.orderEpoch < 1 || !label(s.board) || ![1, 2, 3].includes(s.slot) ||
      (s.version === DETECTIVES_SCENE_VERSION ? rev.difficulty.toLowerCase() !== 'detectives' :
        s.version !== INTEGRATED_COLLECTION_VERSION || rev.difficulty.toLowerCase() !== 'explorers'))
    return stop('UNBOUND_CONTEXT');
  const boards = snap.boards.filter(b => b?.id === s.board);
  const board = boards[0];
  if (boards.length !== 1 || board?.complete !== true || !array(board.slots) ||
      !array(board.triples) || !board.triples.length ||
      board.triples.some(t => !array(t) || t.length !== 3 || new Set(t).size !== 3 || !t.every(label)))
    return stop('INCOMPLETE_CATALOG');
  const slots = board.slots.filter(x => x?.index === s.slot);
  const slot = slots?.[0], id = s.board + '/' + s.slot;
  if (slots.length !== 1 || !slot || slot.approval !== null || slot.missing || ![0, 1].includes(slot.adjudications) ||
      !array(slot.routes) || !array(slot.bannedRecipes)) return stop('UNAVAILABLE_SLOT');
  if (slot.unresolvedDispatch || slot.routes.some(r => r && ['POLL', 'DECODE', 'RECOVER'].includes(r.step)))
    return stop('PENDING_EVIDENCE', 'RECONCILE');
  if (![2, 3].includes(paintLimit) || s.complete !== true || !array(candidates) || !candidates.length || candidates.length > paintLimit ||
      !p || typeof p.adjudication !== 'boolean' || typeof p.minorAtPlayScale !== 'boolean' ||
      !costValid(p.maxReview) || !p.maxReview) return stop('INCOMPLETE_INVENTORY');
  for (const field of ['key', 'asset', 'pixels', 'attempt'] as const)
    if (new Set(candidates.map(c => c?.[field])).size !== candidates.length) return stop('DUPLICATE_CANDIDATE');
  const picks: Pick26[] = [], pending: Pick26[] = [], ids = new Set<string>();
  let adjudicated = false, materialRefusals = 0;
  for (const c of candidates) {
    if (!c || ![1, 2, 3].includes(c.attempt) || c.attempt > paintLimit || ![c.key, c.asset, c.recipe, c.position].every(label) ||
        ![c.pixels, c.click, c.geometry].every(digest) || typeof c.derived !== 'boolean' || !c.checks ||
        checks.some(k => typeof c.checks[k] !== 'boolean') || !c.checks.ownership || !c.checks.version ||
        !c.checks.reachable || !Number.isSafeInteger(c.finishBy) || !array(c.receipts) ||
        !c.receipts.length || c.receipts.length > 8) return stop('MISSING_EVIDENCE');
    const target = reviewTarget26(s, c);
    const history: ReviewReceipt26[] = [];
    for (const r of c.receipts) {
      if (!r || !r.wire || !bound(target, r.target) || !label(r.responseId)) return stop('UNBOUND_REVIEW');
      const old = history.find(x => x.responseId === r.responseId);
      if (old && old.step === r.step && old.wire.state === r.wire.state &&
          (old.wire.state !== 'RESPONSE' || r.wire.state === 'RESPONSE' && old.wire.raw === r.wire.raw)) continue;
      if (ids.has(r.responseId)) return stop('CONFLICTING_RECEIPT');
      ids.add(r.responseId);
      history.push(r);
    }
    const readings = history.map(readResponse26);
    const observed: ReviewRoutes26['observations'][number] = { key: c.key, readings };
    observations.push(observed);
    const facts = readings.map(r => r.finding);
    if (facts.includes('SAFETY_REFUSAL')) return stop('REFUSAL', 'BLOCK');
    if (facts.includes('INFRA_ERROR')) return stop('RECONCILE_RESPONSE', 'RECONCILE');
    if (facts.includes('UNOBSERVED')) return stop('UNOBSERVED');
    const conflictReading = readings.find(r => r.conflict);
    if (conflictReading) return stop(conflictReading.code);
    const first = history[0]!;
    if (first.step !== 'REVIEW' || history.length > 2 || history.length === 2 && history[1]!.step !== 'ADJUDICATE')
      return stop('INVALID_REVIEW_HISTORY');
    const option = (verdict: 'PASS' | 'MINOR' | 'NO_VERDICT' | 'INCONCLUSIVE') =>
      optionsFor({ ...c, key: reviewKey26(target, first.responseId), state: { kind: 'REVIEWED',
        bound: true, verdict, playAndZoom: verdict === 'MINOR' } }, p).routes[0];
    const initial = facts[0];
    const next = initial === 'NO_VERDICT' || initial === 'INCONCLUSIVE' ? option(initial) : undefined;
    const used = history.length === 2;
    if (used) {
      if (adjudicated || slot.adjudications !== 1 || !next || next.step !== 'ADJUDICATE' ||
          !snap.grants.includes(grant(rev.policy, id, next))) return stop('UNAUTHORIZED_ADJUDICATION');
      adjudicated = true;
    }
    const result = disposition(facts, p.minorAtPlayScale && !c.derived, used);
    const last = facts.at(-1)!;
    if (result === 'FAULT') return stop('INVALID_REVIEW_HISTORY');
    const route = result === 'ELIGIBLE' && (last === 'PASS' || last === 'MINOR') ? option(last) :
      result === 'DECODE_BEFORE_REVIEW' ? next : undefined;
    if (!route) {
      if (result === 'REJECT' && (last === 'HARD_FAIL' || last === 'IDENTITY_MISMATCH')) materialRefusals++;
      observed.excluded = result === 'REJECT' ? last : 'NO_AUTHORIZED_REVIEW';
      continue;
    }
    const invalid = invalidRoute(route);
    if (invalid) return stop(invalid);
    observed.excluded = board.triples.some(t => t[s.slot - 1] === c.position) ?
      exclude(snap, id, slot, route) : 'INVALID_SLOT_POSITION';
    if (!observed.excluded) (route.step === 'COMMIT' ? picks : pending).push({ route, picture: c });
  }
  if (slot.adjudications === 1 && !adjudicated) return stop('MISSING_ADJUDICATION');
  let preferred: number | null = null;
  if (s.ranking !== undefined) {
    const rank = s.ranking;
    if (!rank || !array(rank.targets) || candidates.length !== 3 || rank.targets.length !== 3 ||
        ![1, 2, 3].every(n => bound(reviewTarget26(s, candidates.find(c => c.attempt === n)!), rank.targets[n - 1]!)) ||
        (preferred = playerChoice(rank.raw)) === null) return stop('UNBOUND_CHOICE');
  }
  // A saved player choice only breaks ties inside the eligible set. Absent one,
  // prefer a clean result to a cosmetic seam, then the earlier original attempt.
  const allowed = picks.length ? picks : pending;
  const best = picks.find(x => x.picture.attempt === preferred) ??
    allowed.sort((a, b) => Number(a.route.proof === 'MINOR_AT_PLAY_AND_ZOOM') -
      Number(b.route.proof === 'MINOR_AT_PLAY_AND_ZOOM') || a.picture.attempt - b.picture.attempt)[0];
  if (best) return { kind: picks.length ? 'SELECT' : 'ADJUDICATE', selected: best.picture.key,
    routes: [best.route], observations };
  // Failure to confirm an image is not evidence that the position needs replacing.
  // The two-paint contract moves only after both real pictures were found unacceptable.
  if (paintLimit === 2 && materialRefusals !== paintLimit)
    return stop('TWO_MATERIAL_REFUSALS_REQUIRED', 'RECONCILE');
  // Only an independently proposed and granted new recipe can replace exhausted candidates.
  if (slot.routes.some(r => !r || r.step !== 'PAINT' || invalidRoute(r))) return stop('UNVERIFIED_ALTERNATIVE');
  const alternatives = slot.routes.filter(r => board.triples.some(t => t[s.slot - 1] === r.position) &&
    !candidates.some(c => c.recipe === r.recipe || c.asset === r.asset || paintLimit === 2 && c.position === r.position) &&
    !exclude(snap, id, slot, r));
  if (alternatives.length) return { kind: 'ALTERNATIVE', routes: alternatives, observations };
  return { kind: 'BUSINESS_DECISION', exhausted: 'NO_ALLOWED_REVIEW_OR_REPLACEMENT', routes: [], observations };
}

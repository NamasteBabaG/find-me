import { strict as assert } from 'node:assert';
import { optionsFor, type Candidate } from '@/domain/generation/planner/candidates';
import { decide, stillCurrent } from '@/domain/generation/planner/decide';
import type { Decision, Route, Snapshot } from '@/domain/generation/planner/model';
import { audit, clone, contract, cost, fixture, legacy, replacement, request, route } from './fixtures';
import { document, read } from './readers';

type Example = 'T01' | 'T02' | 'T03' | 'T04';
export const examples: Example[] = ['T01', 'T02', 'T03', 'T04'];

type Initial = {
  fixture: string; unresolved: string[]; alreadyApproved: number; v13Fourth: boolean;
  legacyPaintAttemptsParis: number; legacyPaintAttemptsSydney: number; sameBoundaryOnDistinctParisImages: string;
  allowedCompat: string[]; completePlacementInventory?: boolean; parisSavedPixelsCoverLEFT1?: boolean;
  settled: number; reservedTotal: number; pendingIncludedInReserved?: number; unknownIncludedInReserved?: number;
};
const proof = (s: Snapshot) => s.boards.flatMap(b => b.slots.flatMap(x => x.approval ? [x.approval] : []));
const slots = (s: Snapshot) => s.boards.flatMap(b => b.slots.map(x => ({ slot: b.id + '/' + x.index,
  home: x.home, approval: x.approval, options: x.routes, forbidden: x.bannedRecipes, attempts: x.adjudications })));

/** Only explicit outcomes for the four policy fixtures. A success means the local reducer reached its stub.
 * The infrastructure cases with the same names still require both real adapters, processes and failure clocks. */
export function project(id: Example) {
  const spec = contract.cases.find(c => c.id === id)!;
  const initial = spec.syntheticInitialState as Initial;
  const allowed = (name: string) => initial.allowedCompat.includes(name);
  assert.equal(initial.fixture, '25_of_27');
  assert.deepEqual(initial.unresolved, ['PARIS', 'SYDNEY']);
  assert.equal(initial.v13Fourth, false);
  assert.equal(initial.legacyPaintAttemptsParis, 2);
  assert.equal(initial.legacyPaintAttemptsSydney, 2);
  assert.equal(initial.sameBoundaryOnDistinctParisImages, 'left');
  const journal = [request('reported-aggregate', initial.settled, 'settled')];
  const unknown = initial.unknownIncludedInReserved ?? initial.reservedTotal;
  const pending = initial.pendingIncludedInReserved ?? 0;
  assert.equal(unknown + pending, initial.reservedTotal);
  if (unknown) journal.push(request('held', unknown, 'unknown'));
  if (pending) journal.push(request('pending', pending, 'pending'));
  const budget = () => audit(journal, ['held']);
  const base = clone(), startingExposure = budget().committedMicroUsd;
  let s: Snapshot = { ...base, budget: budget(), contract: { ...base.contract, policy: 'synthetic-' + id },
    revision: { ...base.revision, policy: 'synthetic-' + id } };

  // All location letters and the chosen logical indices are synthetic. No inference from private records.
  const repeat = { ...replacement('original', 'C'), recipe: 'LEFT0' };
  const paris: Route[] = [repeat];
  const candidate = (asset: string, state: Candidate['state']): Candidate => ({ asset, key: asset, state,
    position: 'C', recipe: 'LEFT0', checks: repeat.checks, finishBy: 180, derived: false });
  const policy = { adjudication: false, maxReview: cost.review, minorAtPlayScale: allowed('play_scale_evidence_reuse') };
  for (const n of [1, 2]) {
    const minor = n === 2 && policy.minorAtPlayScale;
    const source = candidate('paris-existing-' + n, { kind: 'REVIEWED', verdict: minor ? 'MINOR' : 'MATERIAL',
      bound: true, localizedSeam: true, playAndZoom: minor });
    const geometry = n === 2 && allowed('LEFT1') && allowed('one_paris_review_for_derived_pixels')
      ? { from: source.asset, recipe: 'LEFT1', covers: initial.parisSavedPixelsCoverLEFT1 === true,
          changedPixels: 1, checks: source.checks } : undefined;
    // Positive delta is injected in T02 only. The actual synthetic window-width probe is separate.
    const options = optionsFor(source, { ...policy, geometry });
    assert.equal(options.missing, undefined);
    paris.push(...options.routes);
  }
  if (allowed('LEFT1_paid_changed_paint'))
    paris.push({ ...replacement('changed', 'C'), recipe: 'LEFT1' }, route('OPTIONAL'));
  if (id === 'T03') assert.equal(initial.completePlacementInventory, true);

  const compat = allowed('exact_decoder_extra_nonsemantic_key');
  const syId = 'sydney-detectives-hide-3';
  const raw = JSON.stringify(compat ? { ...document(syId), fixtureNote: 'offline-v1' } : { ...document(syId), doubt: true });
  const prior = read(raw, false, syId);
  assert.equal(prior.code, 'OUTER_INVALID');
  const diagnostic = read(raw, compat, syId);
  assert.equal(diagnostic.code, compat ? 'READABLE' : 'OUTER_INVALID');
  const sy = optionsFor(candidate('sydney-existing-1', { kind: 'REVIEWED', bound: true,
    verdict: diagnostic.code === 'READABLE' ? 'PASS' : 'NO_VERDICT' }),
    { ...policy, adjudication: allowed('one_sydney_adjudication') });
  s = fixture(s, 'SYDNEY', 3, sy.routes, { allow: compat || allowed('one_sydney_adjudication') });
  s = fixture(s, 'PARIS', 3, paris, { allow: true, patch: { bannedRecipes: ['LEFT0'], exhausted: initial.completePlacementInventory ? 'two material failures, inventory complete' : undefined } });
  const frozen = proof(s);
  assert.equal(frozen.length, initial.alreadyApproved);
  const frames: { time: number; input: ReturnType<typeof slots>; decision: Decision }[] = [];
  const billed: { slot: string; action: string; key: string; max: number }[] = [];
  const objects = new Set(frozen);
  const manifests = new Set<string>(), mail = new Set<string>(), service = new Set<string>();
  for (let n = 0; n < 12; n++) {
    const d = decide(s);
    frames.push({ time: s.now, input: slots(s), decision: d });
    assert.ok(frozen.every(k => proof(s).includes(k)));
    assert.ok(d.exposure !== null && d.exposure <= contract.caps.perGame);
    if (d.kind === 'DONE') {
      assert.equal(new Set(proof(s)).size, 27);
      assert.ok(proof(s).every(k => objects.has(k)));
      assert.equal(s.boards.length, 9);
      for (const b of s.boards) {
        const ids = b.slots.map(x => x.routes[0]!.position);
        assert.equal(new Set(ids).size, 3);
        assert.ok(b.triples.some(t => [...t].sort().join() === [...ids].sort().join()));
      }
      manifests.add(id);
      mail.add(id);
      break;
    }
    if (d.kind === 'NO_PATH') {
      assert.ok(d.service?.deadline && d.service.checkAt <= d.service.deadline);
      service.add(id);
      break;
    }
    assert.equal(d.kind, 'RUN', d.reason);
    const a = d.actions[0]!;
    assert.ok(stillCurrent(a, s));
    assert.ok(a.after + a.protectedTail <= contract.caps.perGame && a.deadline > s.now);
    const r = d.selected.find(x => x.slot === a.slot)!.route;
    const board = a.slot.split('/')[0]!;
    assert.ok(board === 'PARIS' || board === 'SYDNEY');
    if (a.maxAdditional) {
      // Independent ingress log and hard deny for operations not listed in this fixture.
      const permitted = (board === 'SYDNEY' && a.action === 'ADJUDICATE' && allowed('one_sydney_adjudication')) ||
        (board === 'PARIS' && a.action === 'PAINT' && allowed('LEFT1_paid_changed_paint')) ||
        (board === 'PARIS' && a.action === 'REVIEW' &&
          (allowed('one_paris_review_for_derived_pixels') || allowed('LEFT1_paid_changed_paint')));
      assert.ok(permitted && !billed.some(b => b.key === a.key));
      const scope = a.action === 'PAINT' ? 'image' : 'judge';
      const price = scope === 'image' ? cost.paint : cost.review;
      assert.equal(a.maxAdditional, price);
      billed.push({ slot: a.slot, action: a.action, key: a.key, max: price });
      journal.push(request(a.key, price, 'settled', scope));
    }
    if (a.action === 'PAINT' || a.action === 'RECOMPOSE') {
      assert.equal(r.recipe, 'LEFT1');
      s = fixture(s, board, 3, [route('REVIEW', 'C', { asset: 'paris-new', recipe: 'LEFT1', changedPixels: true })], { allow: true });
    } else if (a.action === 'REVIEW' || a.action === 'ADJUDICATE') {
      // Success is injected by the fixture, never copied from the earlier candidate.
      const hideId = board.toLowerCase() + '-detectives-hide-3';
      const inspected = read(JSON.stringify(document(hideId)), false, hideId);
      assert.equal(inspected.code, 'READABLE');
      if (a.action === 'REVIEW') assert.equal(a.input, 'paris-new');
      s = fixture(s, board, 3, [route('COMMIT', 'C', { asset: r.asset, recipe: r.recipe, changedPixels: r.changedPixels })],
        { allow: true, patch: { adjudications: a.action === 'ADJUDICATE' ? 1 : 0 } });
    } else {
      assert.equal(a.action, 'COMMIT');
      const approval = 'confirmed-' + a.input;
      objects.add(approval);
      s = fixture(s, board, 3, [route('APPROVED', 'C', { asset: approval, recipe: r.recipe })],
        { allow: false, patch: { approval } });
    }
    s = { ...s, now: s.now + 1, budget: budget(), revision: { ...s.revision, planEpoch: s.revision.planEpoch + 1,
      ledgerEpoch: s.revision.ledgerEpoch + Number(a.maxAdditional > 0) } };
  }
  const first = frames[0]!.decision, last = frames.at(-1)!.decision;
  assert.ok(last.kind === 'DONE' || last.kind === 'NO_PATH');
  assert.equal(budget().reservedMicroUsd, initial.reservedTotal);
  assert.equal(startingExposure + billed.reduce((sum, x) => sum + x.max, 0), budget().committedMicroUsd);
  if (id === 'T04') assert.ok(first.excluded.some(e => e.why === 'PROTECT_MANDATORY_TAIL'));
  const result = {
    terminal: mail.size ? 'DELIVERED_TO_STUB' : last.kind, reason: last.reason,
    validApprovals: proof(s).length, remainingApprovals: proof(s).length, unchangedPriorApprovals: frozen.length,
    publishedManifests: manifests.size, logicalMailAccepted: mail.size, serviceIntents: service.size,
    newPaidAiDispatches: billed.length, newPaints: billed.filter(b => b.action === 'PAINT').length,
    newParisReviews: billed.filter(b => b.slot === 'PARIS/3' && b.action === 'REVIEW').length,
    newSydneyReviews: billed.filter(b => b.slot === 'SYDNEY/3' && b.action === 'ADJUDICATE').length,
    startingExposure, endExposure: budget().committedMicroUsd, tailFunded: first.required,
    optionalAccepted: billed.filter(b => b.action === 'OPTIONAL').length,
  };
  for (const [key, value] of Object.entries(spec.expected))
    assert.deepEqual(result[key as keyof typeof result], value, id + '/' + key);
  return { id, phase: 'policy-projection-only', original: legacy().pair, prior, diagnostic, billed,
    result, finalEvidence: [...objects], frames };
}

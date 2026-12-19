import { strict as assert } from 'node:assert';
import { decide } from '@/domain/generation/planner/decide';
import { clone, fixture, ledger, replacement, route } from './fixtures';
import { reference } from './oracle';

export function matrix() {
  const counts = { comparisons: 0, funded: 0, budgetRejected: 0, incompatible: 0, optionalRejected: 0 };
  const base = clone();
  const prices = [10_000, 20_000, 30_000];
  const options = [1, 2, 3].map(i => [...'ABCD'].map((p, j) =>
    replacement(String(i) + p, p, prices[(4 * (i - 1) + j) % 3]!)));
  for (let mask = 0; mask < 4096; mask++) {
    let s = base;
    for (const i of [1, 2, 3] as const) {
      const routes = options[i - 1]!.filter((_, j) => (mask >> (4 * (i - 1) + j)) & 1);
      if (i === 3) routes.push(route('OPTIONAL'));
      s = fixture(s, 'PARIS', i, routes, { allow: true, triples: ['ABC', 'ABD', 'ACD', 'BCD'],
        patch: { exhausted: 'complete test matrix' } });
    }
    for (const money of [110_000, 170_000]) {
      const expected = reference(mask, money);
      const result = decide({ ...s, budget: ledger(6_000_000 - money) });
      assert.equal(result.kind, expected.kind, 'mask=' + mask + ' headroom=' + money);
      assert.equal(result.required, expected.minimum ?? null);
      if (expected.kind === 'NO_PATH') {
        assert.equal(result.reason, expected.reason);
        assert.equal(result.actions.length, 0);
        if (expected.minimum) counts.budgetRejected++;
        else counts.incompatible++;
      } else {
        const tuple = result.selected.filter(x => x.slot.startsWith('PARIS/')).map(x => x.route.position).join('');
        assert.ok(expected.permitted!.includes(tuple));
        assert.equal(result.actions.length, 3);
        const rejected = result.excluded.some(e => e.why === 'PROTECT_MANDATORY_TAIL');
        assert.equal(rejected, expected.rejectOptional);
        if (rejected) counts.optionalRejected++;
        counts.funded++;
      }
      counts.comparisons++;
    }
  }
  return counts;
}

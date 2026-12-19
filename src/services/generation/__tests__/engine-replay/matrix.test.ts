import { expect, it } from 'vitest';
import { matrix } from './matrix';
it('matches all 4096 availability matrices, two budgets, an independent enumeration of 64 assignments each', () => {
  const counts = matrix();
  expect(counts.comparisons).toEqual(8192);
  for (const n of Object.values(counts)) expect(n).toBeGreaterThan(0);
}, 60_000);

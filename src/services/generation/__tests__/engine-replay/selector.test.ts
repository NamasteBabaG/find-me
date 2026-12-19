import { expect, it } from 'vitest';
import { document, read } from './readers';
import { contract, legacy } from './fixtures';
import { selectors } from './selector';

it('pins V1 and the independent selector IDs from the uploaded contract', () => {
  expect(Object.keys(selectors)).toEqual(contract.selectorProbes.map(c => c.id));
  expect(legacy()).toMatchObject({ pair: { action: 'park' }, runnable: { action: 'continue' }, waiting: { action: 'wait' } });
});
for (const [id, probe] of Object.entries(selectors)) it(id, () => { probe(); });

it('distinguishes all four reader sites on the same synthetic Sydney record', () => {
  const doc = document();
  const check = (v: unknown) => read(JSON.stringify(v));
  expect(check(doc)).toMatchObject({ code: 'READABLE', outer: 'VALID', verdict: 'VALID', readSubject: 'VALID', readAnatomy: 'VALID' });
  expect(check({ ...doc, doubt: true })).toMatchObject({ code: 'OUTER_INVALID', verdict: 'NOT_EVALUATED' });
  expect(check({ ...doc, assessment: { ...doc.assessment, quality: {} } }).code).toBe('VERDICT_INVALID');
  expect(check({ ...doc, assessment: { ...doc.assessment, subject: {} } }).code).toBe('SUBJECT_INVALID');
  expect(check({ ...doc, continuity: {} }).code).toBe('ANATOMY_INVALID');
});

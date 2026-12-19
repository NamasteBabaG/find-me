import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { contract, legacy } from './fixtures';
import { document, read } from './readers';
import { matrix } from './matrix';
import { examples, project } from './projection';
import { selectors } from './selector';

// No writes during the regular suite. The isolated process emits an artifact only for the explicit offline command.
it('keeps contract probes, policy projections and deferred infrastructure runs separate', () => {
  if (contract.selectorProbes.length !== 8 || contract.cases.length !== 12 ||
      contract.separateRegressionProbes.length !== 14 || contract.schedules.length !== 5) throw Error('contract changed');
  const path = process.env.FINDME_REPLAY_REPORT;
  if (!path || process.env.FINDME_REPLAY_BASIS !== contract.basisCommit) return;
  const doc = document();
  const reader = (v: unknown) => read(JSON.stringify(v));
  const diagnostics = {
    baseline: reader(doc), outer: reader({ ...doc, doubt: true }),
    verdict: reader({ ...doc, assessment: { ...doc.assessment, quality: {} } }),
    readSubject: reader({ ...doc, assessment: { ...doc.assessment, subject: {} } }),
    readAnatomy: reader({ ...doc, continuity: {} }),
  };
  const output = { source: contract.contract, historical: contract.reportedBaseline, legacy: legacy(),
    diagnostics, matrix: matrix(), selectors: Object.fromEntries(Object.entries(selectors).map(([k, run]) => [k, run()])),
    projections: examples.map(project), deferredInfrastructure: contract.cases.map(c => c.id), realSends: 0 };
  writeFileSync(path, JSON.stringify(output, null, 2) + '\n', { flag: 'wx' });
});

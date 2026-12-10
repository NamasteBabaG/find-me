# CI tiers: Core on push, full gate before release

From 11.12.2026 (FM-PM-15). The repository becomes private, where GitHub Pro includes
3,000 Actions minutes a month. The old gate spent about 18,200 job minutes in a month
(65 runs, 10.11 to 10.12), so the heavy world tests no longer run on every push.

## What runs when

| Trigger | Jobs | Verify passes when |
| --- | --- | --- |
| `push` (any branch) | Core quality and privacy | Core passed and every full-only job is `skipped` |
| `workflow_dispatch` (manual) | Core, then generation worlds 1/2 and 2/2, lean worlds, Detective worlds 1/4 to 4/4 | Core and every full-only job passed |

- Core is `npm run check` (typecheck and every test file not listed in
  `scripts/ci-test-tiers.mjs`), both content validators, the production build, the
  private-asset audit and the generated-source drift check. Nothing was removed from Core
  except the files in that list.
- `scripts/ci-test-tiers.mjs` is the only list of full-only test files. Each listed file is
  excluded from Core and runs in exactly one full-run job; `release-tooling.test.ts` fails
  if a file is missing, duplicated or dropped.
- Full-only jobs start after Core passes, so a broken commit does not spend their minutes.
- There is no `pull_request` trigger. The branch push already tested the commit, and the
  same commit must not be paid for twice. `master` has no branch protection.
- A later push does not cancel a running full run: concurrency is per ref and per event.

## Before any QA or production release

1. Push the exact release commit.
2. Start the full gate on that commit:

   ```powershell
   gh workflow run quality.yml --repo NamasteBabaG/find-me --ref <pushed branch>
   ```

   The run uses the branch tip at dispatch time. Do not push to that branch until the run
   finishes, or dispatch again from the new tip. `gh run list --workflow quality.yml
   --event workflow_dispatch --commit <sha>` shows it.
3. `deploy-qa-clean.mjs --deploy` and `deploy-production-prelaunch.mjs` call
   `requireFullQualityRun` in `scripts/qa-ci-proof.mjs`. They refuse unless the newest
   `workflow_dispatch` run on the exact commit completed with success and each of the nine
   full jobs (Core, 2 generation, lean, 4 Detective, verify) ran once and passed. A green
   Core-only push run, a skipped heavy job or a newer failed full run are all refused.

## Minutes

Billing rounds each job up to a whole minute. Measured on the public 4-core runner:

- Core before this change: median 40 minutes; the moved files were ~6,100 of its ~8,200
  test-seconds.
- A complete run before this change: median about 320 job minutes.

Monthly minutes = pushes x Core + full runs x full run. The measured values after this change
and the estimate are in the FM-PM-15 report. A private repository's standard Linux runner has 2
cores instead of 4, so expect job minutes to rise after the switch and measure again then.

# Quality checks and release evidence

Push a reviewed batch of changes to a branch that carries this workflow.
One job runs TypeScript, fast tests (including the tracked-file credential
scan and release guards), scene and adventure validators, the complete
alternate audit, the production build, private-asset and player budget
audits, and the source drift check. Pushes changing only root Markdown or
docs Markdown do not start Actions. Run the credential scan locally for
those edits. PRs do not start another run. New pushes may replace obsolete
push checks on that ref. Each manual run has an independent concurrency group.

## Before staging either environment

1. Freeze the reviewed branch. Record its full commit and verify the remote tip.
2. Dispatch once from that branch. Confirm the actual head SHA in the result.
   A moved branch requires a new decision about the intended SHA.

   ```sh
   gh workflow run quality.yml --repo NamasteBabaG/find-me --ref "$branch"
   gh run list --repo NamasteBabaG/find-me --workflow quality.yml --event workflow_dispatch --commit "$sha"
   ```

3. Wait for all 21 jobs, including verify. Both deploy tools query the
   newest dispatch for the precise commit, check its job inventory and
   recheck that it is still the newest. A green push, missing job, skip,
   cancellation or newer pending dispatch cannot authorize a deployment.
   The usual independent release approvals still apply. Never deploy
   an older release checkout to bypass this guard.

## Coverage

Local `npm run check` still selects every file. The explicit CI config
reads the tier manifest in `scripts/ci-test-tiers.mjs`. Run Core locally
with `FM_CI_TIER=core npm run check -- --config vitest.ci.config.mjs --maxWorkers=2`
in a POSIX shell. The three extended groups use the same config with
`FM_CI_TIER=extended-1`, `extended-2` or `extended-3`. New files default to
Core. The inventory test compares real Vitest file lists and tracked tests.
A missing file or duplicate assignment fails Core. Existing opt-in tests
that require separate private fixtures retain their existing prerequisites.

Each dispatch includes Core, the three measured integration groups, lean,
four Detective shards, five production paint shards, three Time Travel
shards, durable scheduler and PostgreSQL replay, two scoped refusal groups
and verify. The PostgreSQL checkout file runs once with its disposable
database. Every specialist shard retains the existing case partition.
The eleven refusal commands still start independent processes with isolated
environments. Each group installs dependencies and pulls PostgreSQL once,
runs every assigned command even after a failure, checks drift after each,
and fails if any failed. Keep the workflow, inventory test and independent
list in `scripts/qa-ci-proof.mjs` synchronized.

## Measurement on the release base

[759024b8, run 52104984745](https://github.com/NamasteBabaG/find-me/actions/runs/52104984745)
used 904 public Linux job minutes after rounding each occupied job up.
The following times sum Vitest file durations over all shards in that run.
They exclude queue, setup and shell replay time. Parallel file durations
are not interchangeable with billed runner minutes.

| Test file | Minutes | Behaviour retained |
| --- | ---: | --- |
| image26-production-paint | 256.1 | Declined then paid, provider grant, interruptions, publication and deletion |
| detectives-single-review-world | 232.7 | Single review, edge repairs, expiry and held-world recovery |
| time-travel-worker | 103.3 | Both levels, time-specific pins, spares, restarts and deletion |
| local-patch-lean-world | 43.3 | Lean enrollment, context, price and capacity |
| quality-batch | 23.8 | Batch identifiers, deferred answers and batch pricing |
| image26-wizard-product | 18.5 | Wizard admission and identity retries through the scheduler |
| review-window | 13.6 | Spare head containment and review context on full worlds |
| local-patch-incremental-review | 13.4 | Incremental decisions and separate pending answers |
| local-patch-dual-world | 10.4 | Independent reviewers, replay and repair |
| local-patch-subject-v2-world | 7.4 | Subject evidence, pose variety and free rereads |

The first six repeat whole-world setup. The wizard and production paths
overlap on checkout and delivery, and lean, incremental, dual and subject
tests share painting and review setup. Each also asserts a different
contract or fault. No scenario or assertion was merged away. In particular,
sharing mutable paid state between these suites would hide order isolation
and recovery failures.

Use `sum(ceil((completedAt - startedAt) / 60 seconds))` over jobs that
actually ran, adding attempts separately. Model a month as pushes times
Core plus release candidates times a full dispatch, which already includes
Core. At 216 pushes, four releases and eight minutes per push, the full
run can use at most 317 whole minutes to stay strictly under 3,000.
Benchmark the intended machine before relying on a private budget.

## Runner selection

Leave repository variable `CI_RUNNER` unset for `ubuntu-latest`. A future
Linux host needs a unique label, fresh disposable workspaces, Git, Docker,
and support for the workflow's Node 22 and 24 tools. Keep untrusted jobs
off machines with access to production or private customer data. Do not
attach a persistent shared machine to a public repository. No runner
configuration is changed by this patch.

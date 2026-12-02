# engine-launch/v1: painting a paid production order with QA's engine (2026-11-26)

Started in `claude/production-engine-20261126` from `9ecbc9f2`. The handoff includes the site, team notices and payment retirement. The switch is **off by default**, and nothing in production changes until it is turned on.

## What it is

Until now the local-patch engine answered only `APP_ENV=qa`. A production draft was born without an engine, and nothing could paint it. This change adds one setting:

```
ENGINE_RELEASE=off | launch-v1        (default off)
```

- The pure rule is `src/domain/generation/engine-release.ts`, and `src/lib/engine-env.ts` reads it from the environment.
- **Anywhere but production, `launch-v1` refuses to boot.** QA uses the usual engine with the switch off.
- **A production launch boots only in QA's qualified configuration.** Each requirement a production does not meet is named in the boot error, by name only, never with its value:

| Area | Requirement |
|---|---|
| Engine releases | `LOCAL_PATCH_PROMPT_RELEASE=v19`, `LOCAL_PATCH_IDENTITY_SOURCE=full-source-v1`, `LOCAL_PATCH_VISUAL_REVIEW=dual-high-v3` |
| Lean, painter and quality channel | `LOCAL_PATCH_LEAN=lean-v1`, `LOCAL_PATCH_PAINTER=sunburst-v1`, `LOCAL_PATCH_QUALITY_CHANNEL=sync` |
| Kingdom | `KINGDOM_GENERATION_RELEASE=v7` or `v8` (both are $6 stop-and-hold, with no automatic refund); `KINGDOM_QA_FOUR_DOLLAR_GAME_ID` unset |
| Search level | `SEARCH_LEVEL_CHOICE=on` |
| Image generation | `GENERATION_PROVIDER=openai`, `GENERATION_MODEL=gpt-image-2`, `GENERATION_QUALITY=medium`, `GENERATION_ENABLED=on` |
| Model keys | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` |
| Payment | a real `PAYMENT_PROVIDER` (not mock) |
| Email | `EMAIL_PROVIDER=resend`, `RESEND_API_KEY` |
| Storage and database | `STORAGE_PROVIDER=db`, a PostgreSQL `DATABASE_URL` |
| Jobs and spend | `CRON_SECRET`, `GENERATION_DAILY_CENTS>0`, `ADMIN_EMAILS` |
| QA-only switches | `QA_WIZARD_MOCK` off, `QA_DELIVER_WITH_PROBLEMS` off, `QA_BOARD_CONDITIONED_WIZARD` off |

**Named-buyer PayPlus qualification.** The dedicated production profile can enable `launch-v1` with live PayPlus for `PURCHASING_ENABLED=testers`. Mock and sandbox payments cannot power this production engine. Public purchasing requires closing the live payment gaps in [`PAYPLUS_ADAPTER.md`](PAYPLUS_ADAPTER.md).

`PURCHASING_ENABLED` remains independent of the switch. Turning purchases off stops new drafts while paid worlds finish.

## What opened (the engine's own path)

Each item reads `engineEnvironment()` (QA, or a launched production) or passes `launch` to a pure qualifier. Any qualifier caller that passes no `launch` stays QA-only.

- **Draft birth:** `newDraftStyleVersion`, the Detectives offer, the dual-review pin, Sunburst, lean, full-source identity, the source family and source placement, the operational policies (Detectives and Explorers), and `world-cost-rule/v1`.
- **Checkout seal:** the Kingdom release pin. In a launched production, a Kingdom seal without Sunburst **throws** instead of silently skipping as QA does, so a Kingdom world is never left on the generic ceiling.
- **Identity stage and painting:** `pipeline.ts` and the identity lifecycle.
- **Ceilings:** the three ceiling readers (Kingdom, world-cost-rule, lean). The QA-only budget extension is no longer called outside QA, so a production world without a pin keeps the $4 default instead of throwing.
- **Spend permission:** in a launched production, permission is **the world's own paid, unrefunded order from its owner with a real provider transaction ID**, never a tester list (`paidOrderPermitsSpend` in `spend-policy.ts`). `assertGenerationSpendAllowed(c, ownerId, gameId)` refuses a caller that does not name the world. The kill switch and the daily ceiling are unchanged.
- **The ordinary worker's free corrections, with their publication checks:** none of them calls a provider or grants anything.
  - the orphan-image closer;
  - the prospective Kingdom window (the windows the Kingdom pin hashes);
  - the prop join;
  - the crown return;
  - the body gap;
  - the read-only bound source-neighbor reader.
- **Identity-reason recovery:** the worker can reuse the original owned, settled review for a held identity when the world has a verified real order. It rechecks the order in the requeue transaction. The recovery adds no provider call and leaves the ledger intact.
- **Player review:** the PayPlus qualification profile pins `LOCAL_PATCH_PLAYER_REVIEW=on` to match QA. The live preflight verifies the effective value.
- **Status route:** hold and recovery signals for a launched world. `qaCost` stays QA-only, so a parent never sees the world's dollars.
- **Health:** shows `engine: { release, launched }`. The engine details stay on QA's gated health only.

`engine-launch.test.ts` pins the exact set of files that read the launch, and checks that none of them is an operator tool, a budget grant, a QA route or the QA gate.

## What stays QA-only

- **Operator tools:** admin actions, `/api/admin/**`, `/api/qa/**`, `qa-review`, `qa/subject-upgrade`.
- **Tick route:** the review-existing mode and every free restore.
- **Budget grants and extensions:**
  - the five-dollar, capacity, Sunburst-tail, Detectives and lean completion grants;
  - lean capacity recovery;
  - the emergency budget;
  - the new-QA six-dollar policy;
  - the board-wizard extension;
  - the four-dollar Kingdom game.
- **Testers and access:** the tester list, the QA access gate, `deliverWithProblems`, the LOW painter and Message Batches.

## For Codex: QA's automatic wakes that a launched production does NOT run

Over the 21 days to 2026-11-23, QA's `AuditLog` shows these running on its own. Each is still `APP_ENV=qa` here, so in production the world parks for a person instead, and in production a person can only refund. Codex knows which of them are general engine behavior and which belong to specific QA incidents. Please decide which to open:

| Wake | Where | QA evidence |
|---|---|---|

| Prop-join software wake for an old refusal | `prop-join-repair.ts:76` | — |
| Bound envelope reconciliation | `bound-envelope-reconciliation.ts:31/66` | 1 |
| Source-head join recovery | `source-head-join-recovery.ts:63` (queue, recovery-exhausted) | 1 |
| Source-head recovery | `source-head-recovery.ts:87` (queue, recovery-exhausted) | 1 |
| Detectives completion wake and source-body geometry repair | `detectives-completion-budget.ts`, `source-body-repair.ts:54` | — |
| Kingdom head edge | `head-pixel-correction.ts:85` and the extended return at `:134` (v8 fallback) | — |
| Kingdom fallback placement enrollment | `kingdom-fallback-recovery.ts` (v8). Currently a QA operator action. | — |
| Identity-source revision queue | `identity-source-revision-queue.ts:28` | — |
| QA completion recovery and whole-source context wakes | (operator authority) | — |

Already open without any change (no env gate): ordinary self-repair (`local-patch:automatic-recovery-request`, 355), head-pixel correction other than the Kingdom fallback (4), parked wakes, the repeat-window stop, notifications and publication by policy.

## Open decisions (Guy)

- The production daily spend ceiling, `GENERATION_DAILY_CENTS`. It is required before launch.
- Kingdom v7 or v8 in production. QA runs v8 today; both apply the same $4/$5/$6 rule.

# Scripts: production tools versus historical authoring

All tracked TypeScript scripts compile through the root tsconfig and npm run check.
That is a type-safety claim, not permission to run them and not proof that their
private input pictures exist. scripts/ is never imported by production src/.

## Entry-point map

| Kind | Entry points | Side effects |
| --- | --- | --- |
| Kingdom Detective packaging | prepare-kingdom-detectives.mjs <native-source-directory> | Offline hash-verified child-free native illustrations to exact 2x lossless WebP plus source/runtime/style data. Uses content/detectives/kingdom/authoring-v1.json. Never generates identity or changes an existing paid recipe. |
| Local verification | validate-scenes.ts, validate-adventures.ts, build trace audits | Read-only validation; no paid providers |
| Complete-world CI | ci-detective-worlds.mjs --list or --shard 1/4 | Collects every expanded test name in the Detective world file, partitions it once across four isolated test databases and runs the selected synthetic scenarios. No provider credentials or deployment access. Every shard is required by the full quality gate. |
| CI test tiers | ci-test-tiers.mjs core or generation-1/generation-2 | The one list of full-only test files. Core (every push) runs `npm run check` without them; the full run (workflow_dispatch) runs each in exactly one job. Read-only; no provider or deployment access. See docs/CI_TIERS.md. |
| Retained collection preparation | prepare-retained-collection-repair.ts | Offline, write-once private candidates and admin input from two existing paid raw images; no DB, provider or publication. Accepts a private JSON spec and output directory. Requires explicit native return/core/face rectangles and original raw hashes. Final approval belongs to the normal fenced QA repair worker. |
| Local album pilot | pilot-test-board.ts, pilot-game.ts | Draws the marked 16:9 dummy board and creates the pilot game in a LOCAL file: database only (refuses anything else); public demo art, no photo, no provider, no money. See docs/ADVENTURE_PILOT_2026-09-14.md |
| Build/setup | prisma-generate.mjs, prisma-sql.mjs, finalize-build-traces.mjs, vendor-face-detector.mjs (copies the photo step's face-detector runtime into `public/vendor/mediapipe/`) | Generated local files; schema commands are separately guarded |
| Product diagnostics | game-status.ts, inspect-five-hide-layout.ts | DB reads / local previews; require the correct owned QA inputs |
| Subject/review upgrade | subject-upgrade.ts | `plan` reads one supplied owned world; `apply` writes a fenced immutable enrollment for that exact plan and admits only eligible interrupted-review continuation. No provider dispatch in the command. The normal engine performs subsequent purchases within the same cap. See docs/CLAUDE_SUBJECT_RECOVERY_20261018.md. |
| Marketing | refresh-hero-found.ts, prepare-transformation-preview.ts, build-demo-assets.ts | Public demo assets, explicit apply where supported; never customer images |
| Ready mail pictures | email-heroes.ts | Cuts public/email/*.jpg (1040x520) from the child-free board art listed in src/services/email/ready-hero.ts; no photo, provider or database |
| Paid local-patch pilot/recovery | local-patch-style-pilot.ts, resume-local-patch-repairs.ts | Real spend/writes when enabled; explicit scope and budget required |
| Environment/deployment | qa-secrets.mjs, qa-env-preflight.mjs, qualification-env.mjs | Preflight inspects; secrets script changes real settings; qualification-env.mjs is a dry run unless `--apply`, then writes only the non-secret PayPlus qualification profile to find-me-production |
| Historical authoring | fixed-*, board-conditioned-*, author-*, slot-patch.ts, prepare-boards.ts, rejudge.ts, character.ts | Different generations of contracts; may call providers or rewrite assets |

The HTTP creation path is in src/services/generation/pipeline.ts and queue.ts,
not character.ts, prepare-boards.ts or a private work/ runner.
Do not use a historical CLI to repair a current game without checking its engine,
content version, evidence bindings and accounting. The global generation flag
does not guard every one-off script.

## Why old files still exist

Some tools reproduce old catalog releases and paid evidence. Moving or deleting
them can break historical reports, operator workflows and tests. They are not a
fallback engine for new games. A missing private capture is not a reason to
generate a replacement automatically.

Three tracked modules currently have no non-test caller in this checkout:

- src/domain/scene/hide-acceptance.ts: historical assembler decision contract;
  live local-patch uses its publication/human-approval modules.
- src/services/generation/patch-site-complexity.ts: uncalibrated authoring
  diagnostic, not a placement acceptance gate.
- src/services/generation/fixed-world-enrollment.ts: manual fixed-world bootstrap
  contract, not checkout routing.

They are retained intentionally for now. Before removal, migrate any external
authoring consumers and keep their evidence readable. Adventure geometry and
the album service are active: the player, authenticated album API and deletion
lifecycle use them. The original ADVENTURE_FOUNDATION_2026-09-14.md is historical;
see ARCHITECTURE.md for the current connections. Pilot boards without approved
artwork remain planned and are not part of the active creation catalog.

## Reproducible maintenance

- Run npm run check from a clean checkout; no private work/ folder is needed.
- check:work is a compatibility alias to typecheck. The old second tsconfig
  checked an ignored directory that a clean checkout did not contain.
- Keep source, schema, tests and current runbooks together in a reviewed commit.
- Do not delete worktrees, databases, captures, paid replies or customer images
  as a code-cleanup shortcut. Customer deletion uses the lifecycle services.
- Use explicit git add paths. Never stage a dotenv file or private output.
- Do not pipe check into tail/grep and use the latter's exit code as a gate.

## Player display transport

`node scripts/prepare-board-display.mjs --write` prepares public board display copies only (near-lossless60, same dimensions, maximum channel error2/255). `node scripts/prepare-board-display.mjs` verifies the source and derivative hashes, byte limits and dimensions. Canonical painting inputs and saved GameConfig paths/hashes are never rewritten. The player selects a copy only through the exact saved board source hash.

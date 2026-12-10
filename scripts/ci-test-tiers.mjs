import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WORLD_TEST_FILE as DETECTIVE_WORLD_FILE } from "./ci-detective-worlds.mjs";

/** The one list that decides which test files run on every push (Core) and
 * which run only in the full release run (workflow_dispatch). A file listed
 * here is excluded from Core and runs in exactly one full-run job, so moving a
 * file between tiers can never drop it from the full gate. */
export const LEAN_WORLD_FILE = "src/services/generation/__tests__/local-patch-lean-world.test.ts";
const generation = name => `src/services/generation/__tests__/${name}.test.ts`;
// Measured on the 4-core public runner (10.12.2026): together ~6,100 of the
// ~8,200 test-seconds that Core spent. Each group is about 50 minutes of CPU.
export const GENERATION_WORLD_GROUPS = [
  ["quality-batch", "local-patch-subject-v2-world", "local-patch-subject-upgrade", "collection-world"].map(generation),
  ["local-patch-incremental-review", "local-patch-dual-world", "local-patch-extra-attempt-world",
    "detectives-completion-budget", "detectives-world", "local-patch-strict-world"].map(generation),
];
export const FULL_ONLY_TEST_FILES = [LEAN_WORLD_FILE, DETECTIVE_WORLD_FILE, ...GENERATION_WORLD_GROUPS.flat()];

/** npm arguments for one tier. Core keeps typecheck, every other test and the
 * managed-script checks of `npm run check`; it only leaves out full-only files. */
export function tierArgs(tier) {
  if (tier === "core") return ["run", "check", "--", "--maxWorkers=4", ...FULL_ONLY_TEST_FILES.flatMap(file => ["--exclude", file])];
  const match = /^generation-([1-9])$/.exec(tier ?? "");
  const group = match && GENERATION_WORLD_GROUPS[Number(match[1]) - 1];
  if (!group) throw Error(`Unknown CI test tier ${JSON.stringify(tier)}; use core or generation-1..${GENERATION_WORLD_GROUPS.length}`);
  return ["run", "test", "--", ...group, "--maxWorkers=2"];
}

function main(args) {
  if (args.length !== 1) throw Error("Usage: node scripts/ci-test-tiers.mjs core | generation-1 | generation-2");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const missing = FULL_ONLY_TEST_FILES.filter(file => !existsSync(path.join(root, file)));
  if (missing.length) throw Error(`CI tier list names missing test files: ${missing.join(", ")}`);
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npm, tierArgs(args[0]), { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  process.exit(result.status ?? 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

describe("reviewed release tooling", () => {
  it("requires passing evidence for the exact commit and latest full quality run", () => {
    const moduleUrl = pathToFileURL(path.resolve("scripts/qa-ci-proof.mjs")).href;
    const evaluate = (runs: unknown) => spawnSync(process.execPath, ["--input-type=module", "-e",
      `import { passingQaCiRun } from ${JSON.stringify(moduleUrl)}; console.log(passingQaCiRun(JSON.parse(process.argv[1]), process.argv[2]));`, JSON.stringify(runs), "a".repeat(40)], { encoding: "utf8" });
    const pass = { databaseId: 123, headSha: "a".repeat(40), workflowName: "Quality gate", status: "completed", conclusion: "success", event: "workflow_dispatch" };
    const corePush = { ...pass, databaseId: 456, event: "push" };
    expect(evaluate([pass]).stdout.trim()).toBe("123");
    // A newer Core-only push run neither counts as proof nor hides the full run.
    expect(evaluate([corePush, pass]).stdout.trim()).toBe("123");
    for (const runs of [[], [corePush], [{ ...pass, event: "pull_request" }], [{ ...pass, headSha: "b".repeat(40) }], [{ ...pass, status: "in_progress" }],
      [{ ...pass, conclusion: "failure" }, pass], [{ ...pass, workflowName: "Other workflow" }]]) {
      expect(evaluate(runs).stderr).toContain("Refusing QA deployment");
    }
  });
  it("refuses a green full run unless every full-only job ran and passed exactly once", async () => {
    const { assertFullQualityJobs, requireFullQualityRun, FULL_QUALITY_JOBS } = await import(pathToFileURL(path.resolve("scripts/qa-ci-proof.mjs")).href);
    const jobs = FULL_QUALITY_JOBS.map((name: string) => ({ name, status: "completed", conclusion: "success" }));
    expect(() => assertFullQualityJobs(jobs)).not.toThrow();
    const detective = "Complete Detective worlds (3/4)";
    for (const broken of [
      jobs.filter((job: { name: string }) => job.name !== "Complete generation worlds (2/2)"),
      jobs.map((job: { name: string }) => job.name === detective ? { ...job, conclusion: "skipped" } : job),
      jobs.map((job: { name: string }) => job.name === "Complete controlled lean worlds" ? { ...job, status: "in_progress", conclusion: "" } : job),
      [...jobs, { name: detective, status: "completed", conclusion: "success" }],
    ]) expect(() => assertFullQualityJobs(broken)).toThrow("Refusing QA deployment");
    const commit = "a".repeat(40), calls: string[][] = [];
    const run = { databaseId: 77, headSha: commit, workflowName: "Quality gate", status: "completed", conclusion: "success", event: "workflow_dispatch" };
    const gh = (view: unknown) => (args: string[]) => { calls.push(args); return JSON.stringify(args[1] === "view" ? view : [run]); };
    expect(requireFullQualityRun(commit, gh({ headSha: commit, event: "workflow_dispatch", jobs }))).toBe(77);
    expect(calls[0]).toEqual(expect.arrayContaining(["--commit", commit, "--event", "workflow_dispatch"]));
    expect(calls[1]!.slice(0, 3)).toEqual(["run", "view", "77"]);
    expect(() => requireFullQualityRun(commit, gh({ headSha: "b".repeat(40), event: "workflow_dispatch", jobs }))).toThrow("do not match");
    expect(() => requireFullQualityRun(commit, gh({ headSha: commit, event: "push", jobs }))).toThrow("do not match");
  });
  it("keeps mock application environment confined to the build step", () => {
    const workflow = readFileSync(".github/workflows/quality.yml", "utf8");
    const beforeBuild = workflow.split("      - name: Production build and private-asset audit")[0]!;
    for (const key of ["APP_ENV", "APP_URL", "DATABASE_URL", "PAYMENT_PROVIDER", "GENERATION_PROVIDER", "SESSION_SECRET"]) expect(beforeBuild).not.toContain(`${key}:`);
    expect(workflow).toContain("          APP_ENV: development");
    const build = workflow.split("      - name: Production build and private-asset audit")[1]!.split("      - name: No generated source drift")[0]!;
    expect(build).toContain("DATABASE_URL: file:./ci.db");
    expect(build).toMatch(/npx prisma db push --schema prisma\/schema.prisma --skip-generate\r?\n          npm run build/);
  });
  it("partitions every expanded world scenario exactly once and rejects ambiguous inventories", async () => {
    const { planWorldShard, WORLD_TEST_FILE, WORLD_TEST_SHARDS } = await import(pathToFileURL(path.resolve("scripts/ci-detective-worlds.mjs")).href);
    const names = Array.from({ length: 32 }, (_, i) => `synthetic case ${i}: [a.b]+ (repair)? $ ^ | \\`);
    const inventory = names.map(name => ({ name, file: "/synthetic/" + WORLD_TEST_FILE }));
    const plans = Array.from({ length: WORLD_TEST_SHARDS }, (_, i) => planWorldShard(inventory, i + 1));
    expect(plans.flatMap(plan => plan.selected).sort()).toEqual([...names].sort());
    for (const name of names) {
      expect(plans.filter(plan => new RegExp(plan.testNamePattern).test(name))).toHaveLength(1);
      expect(plans.some(plan => new RegExp(plan.testNamePattern).test("prefix " + name))).toBe(false);
    }
    for (const invalid of [[], [...inventory, inventory[0]], [{ name: "foreign", file: "/synthetic/foreign.test.ts" }],
      [{ name: "", file: "/synthetic/" + WORLD_TEST_FILE }]]) expect(() => planWorldShard(invalid, 1)).toThrow();
    for (const invalid of [0, 5, 1.5]) expect(() => planWorldShard(inventory, invalid)).toThrow();
  });
  it("runs Core on push and requires every full-only job, never a skipped one, in a full run", async () => {
    const workflow = readFileSync(".github/workflows/quality.yml", "utf8").replaceAll("\r\n", "\n");
    const on = workflow.split("\npermissions:")[0]!.split("\non:\n")[1]!;
    expect(on.trim().split("\n").map(line => line.trim())).toEqual(["push:", "workflow_dispatch:"]);
    expect(workflow).toContain("group: quality-${{ github.workflow }}-${{ github.ref }}-${{ github.event_name }}");
    expect(workflow).toContain("needs: [checks, generation-world, lean-world, detective-world]");
    const job = (id: string) => workflow.split(`\n  ${id}:\n`)[1]!.split(/\n  [a-z-]+:\n/)[0]!;
    expect(job("checks")).not.toContain("if:");
    expect(job("checks")).toContain("run: node scripts/ci-test-tiers.mjs core");
    for (const id of ["generation-world", "lean-world", "detective-world"]) {
      expect(job(id)).toContain("    needs: checks\n    if: github.event_name == 'workflow_dispatch'\n");
    }
    for (const id of ["generation-world", "detective-world"]) expect(job(id)).toContain("fail-fast: false");
    expect(job("generation-world")).toContain("group: [1, 2]");
    expect(job("generation-world")).toContain("run: node scripts/ci-test-tiers.mjs generation-${{ matrix.group }}");
    expect(job("detective-world")).toContain("shard: [1, 2, 3, 4]");
    expect(job("detective-world")).toContain("node scripts/ci-detective-worlds.mjs --shard ${{ matrix.shard }}/4");
    const verify = job("verify");
    expect(verify).toContain("if: always()");
    expect(verify).toContain("FULL_RUN: ${{ github.event_name == 'workflow_dispatch' }}");
    expect(verify).toContain('if [ "$FULL_RUN" = true ]; then expected=success; else expected=skipped; fi');
    for (const result of ["GENERATION", "LEAN", "DETECTIVE"]) expect(verify).toContain(`test "$${result}_RESULT" = "$expected"`);
    expect(verify).toContain('test "$CORE_RESULT" = success');
    // The release proof names exactly the jobs this workflow creates in a full run.
    const { FULL_QUALITY_JOBS } = await import(pathToFileURL(path.resolve("scripts/qa-ci-proof.mjs")).href);
    const named = (id: string) => /(?:^|\n)    name: (.+)\n/.exec(job(id))![1]!;
    expect([...FULL_QUALITY_JOBS].sort()).toEqual([named("checks"), ...[1, 2].map(group => named("generation-world").replace("${{ matrix.group }}", String(group))),
      named("lean-world"), ...[1, 2, 3, 4].map(shard => named("detective-world").replace("${{ matrix.shard }}", String(shard))), "verify"].sort());
  });
  it("keeps every full-only test file out of Core and in exactly one full-run job", async () => {
    const tiers = await import(pathToFileURL(path.resolve("scripts/ci-test-tiers.mjs")).href);
    const { WORLD_TEST_FILE } = await import(pathToFileURL(path.resolve("scripts/ci-detective-worlds.mjs")).href);
    const full: string[] = tiers.FULL_ONLY_TEST_FILES;
    expect(new Set(full).size).toBe(full.length);
    for (const file of full) expect(existsSync(file), file).toBe(true);
    const core: string[] = tiers.tierArgs("core");
    expect(core.slice(0, 4)).toEqual(["run", "check", "--", "--maxWorkers=4"]);
    expect(core.filter((_, i) => core[i - 1] === "--exclude").sort()).toEqual([...full].sort());
    const groups: string[][] = tiers.GENERATION_WORLD_GROUPS.map((_: unknown, i: number) => tiers.tierArgs(`generation-${i + 1}`).slice(3, -1));
    // lean and Detective files have their own jobs; every other full-only file is in one generation group.
    expect([...groups.flat(), tiers.LEAN_WORLD_FILE, WORLD_TEST_FILE].sort()).toEqual([...full].sort());
    expect(readFileSync(".github/workflows/quality.yml", "utf8")).toContain(`run: npm run test -- ${tiers.LEAN_WORLD_FILE} --maxWorkers=1`);
    for (const tier of ["", "generation-0", "generation-3", "all"]) expect(() => tiers.tierArgs(tier)).toThrow("Unknown CI test tier");
  });
  it("requires a clean commit on a freshly verified remote, while allowing detached release snapshots", () => {
    const root = mkdtempSync(path.join(tmpdir(), "findme-release-guard-"));
    const repo = path.join(root, "repo"), remote = path.join(root, "remote.git");
    mkdirSync(repo);
    // Synthetic repositories must not inherit the release checkout selected by Git environment variables.
    const fixtureEnv = { ...process.env };
    for (const name of Object.keys(fixtureEnv)) if (name.startsWith("GIT_")) delete fixtureEnv[name];
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env: fixtureEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    try {
      git("init", "--bare", remote); git("init");
      git("config", "user.name", "Synthetic Review"); git("config", "user.email", "test@example.test");
      git("checkout", "-b", "codex/release-fixture"); git("remote", "add", "find-me", remote);
      writeFileSync(path.join(repo, ".gitignore"), ".vercel/\n");
      writeFileSync(path.join(repo, "guard.mjs"), readFileSync("scripts/deploy-qa-clean.mjs"));
      writeFileSync(path.join(repo, "qa-ci-proof.mjs"), readFileSync("scripts/qa-ci-proof.mjs"));
      mkdirSync(path.join(repo, ".vercel"));
      const project = path.join(repo, ".vercel/project.json");
      const valid = { projectId: "prj_LbqCRqwU8WfZpeaWU7HTXM4SsfG4", orgId: "team_2bLUDGyHayGB1UHIvcCBgyWh" };
      writeFileSync(project, JSON.stringify(valid));
      git("add", "."); git("commit", "-m", "synthetic base"); git("push", "find-me", "HEAD");
      const check = () => spawnSync(process.execPath, ["guard.mjs", "--check"], { cwd: repo, env: fixtureEnv, encoding: "utf8" });
      expect(check().status).toBe(0);
      writeFileSync(path.join(repo, "new.txt"), "fixture");
      expect(check().stderr).toContain("dirty release tree");
      git("add", "new.txt"); git("commit", "-m", "not pushed");
      expect(check().stderr).toContain("unpushed release commit");
      git("push", "find-me", "HEAD"); git("checkout", "--detach");
      const published = check(); expect(published.status).toBe(0);
      expect(JSON.parse(published.stdout).remoteBranches).toEqual(["find-me/codex/release-fixture"]);
      writeFileSync(path.join(repo, "new.txt"), "changed");
      expect(check().stderr).toContain("dirty release tree");
      writeFileSync(project, JSON.stringify({ ...valid, projectId: "wrong-project" }));
      expect(check().stderr).toContain("outside the dedicated");
    } finally {
      // Only this test's freshly allocated, validated temporary directory.
      if (path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith("findme-release-guard-")) rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});

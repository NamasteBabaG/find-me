import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

describe("reviewed release tooling", () => {
  it("replaces the actual lab process even when it traps graceful shutdown and keeps IPC open", () => {
    execFileSync(process.execPath, ["-e", `
      const { spawn } = require('node:child_process')
      const { once } = require('node:events')
      const { crashLabChild } = require('./scripts/engine-replay/durable/adapter.cjs')
      const assert = require('node:assert/strict')
      const child = spawn(process.execPath, ['-e',
        "process.on('SIGTERM',()=>{}); process.on('message',()=>{}); process.send('active')"],
        { windowsHide: true, stdio: ['ignore','ignore','ignore','ipc'] })
      async function check() {
        try {
          await once(child,'message',{signal:AbortSignal.timeout(5000)})
          await crashLabChild(child)
          assert.ok(child.exitCode!==null || child.signalCode!==null)
          if (process.platform==='linux') assert.equal(child.signalCode,'SIGKILL')
          await crashLabChild(child)
        } finally {
          if (child.exitCode===null && child.signalCode===null) child.kill('SIGKILL')
        }
      }
      check().catch(() => { process.exitCode = 1 })
    `], { env: { ...process.env, FINDME_LOCAL_TOOLS: process.cwd() }, stdio: "pipe", timeout: 18_000 });
  }, 20_000);

  it("requires a writable scheduler after PostgreSQL restart and never retries a permission failure", () => {
    execFileSync(process.execPath, ["-e", `
      const assert = require('node:assert/strict')
      const { writable } = require('./scripts/engine-replay/durable/lab.cjs')
      const fail = code => Object.assign(Error('postgres'), { code })
      async function probe() {
        const calls = [], pauses = []
        const outcomes = [fail('57P03'), { writable: false }, { writable: true }]
        const store = { async one(sql) {
          calls.push(sql)
          const result = outcomes.shift()
          if (result instanceof Error) throw result
          return result
        } }
        await writable(store, async ms => pauses.push(ms))
        assert.equal(calls.length, 3)
        assert.deepEqual(pauses, [100, 150])
        assert.ok(calls.every(s => s.startsWith('SELECT ') && s.includes('pg_is_in_recovery') && s.includes('transaction_read_only')))
        await assert.rejects(writable({ one() { throw fail('28P01') } }, async () => assert.fail('must not retry auth')), {code:'28P01'})
        await assert.rejects(writable({ one: () => null }), /invalid-postgres-probe/)
        await assert.rejects(writable({ one() { throw fail('57P03') } }, async () => {}), /postgres-not-writable/)
      }
      probe().catch(() => { process.exitCode = 1 })
    `], { env: { ...process.env, FINDME_LOCAL_TOOLS: process.cwd() }, stdio: "pipe" });
  });
  it("requires passing evidence for the exact commit and latest quality run", () => {
    const moduleUrl = pathToFileURL(path.resolve("scripts/qa-ci-proof.mjs")).href;
    const evaluate = (runs: unknown) => spawnSync(process.execPath, ["--input-type=module", "-e",
      `import { passingQaCiRun } from ${JSON.stringify(moduleUrl)}; console.log(passingQaCiRun(JSON.parse(process.argv[1]), process.argv[2]));`, JSON.stringify(runs), "a".repeat(40)], { encoding: "utf8" });
    const pass = { databaseId: 123, headSha: "a".repeat(40), workflowName: "Quality gate", status: "completed", conclusion: "success" };
    expect(evaluate([pass]).stdout.trim()).toBe("123");
    for (const runs of [[], [{ ...pass, headSha: "b".repeat(40) }], [{ ...pass, status: "in_progress" }], [{ ...pass, conclusion: "failure" }, pass], [{ ...pass, workflowName: "Other workflow" }]]) {
      expect(evaluate(runs).stderr).toContain("Refusing QA deployment");
    }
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
  it("assigns every collected production paint case once and requires a pass for each selection", async () => {
    const { planProductionPaintShard, verifyProductionPaintResults, PRODUCTION_PAINT_FILE, PRODUCTION_PAINT_SHARDS } = await import(
      pathToFileURL(path.resolve("scripts/ci-production-paint.mjs")).href);
    const inventory = JSON.parse(execFileSync(process.execPath,
      ["node_modules/vitest/vitest.mjs", "list", PRODUCTION_PAINT_FILE, "--json"], { encoding: "utf8" })) as { name: string; file: string }[];
    const plans = Array.from({ length: PRODUCTION_PAINT_SHARDS }, (_, index) => planProductionPaintShard(inventory, index + 1));
    expect(plans.flatMap(plan => plan.selected).sort()).toEqual(inventory.map(record => record.name).sort());
    for (const { name } of inventory) {
      const executionName = name.replace(" > ", " ");
      expect(plans.filter(plan => new RegExp(plan.testNamePattern).test(executionName))).toHaveLength(1);
    }
    const [first] = inventory;
    expect(() => planProductionPaintShard(inventory.slice(1), 1)).toThrow(/Missing:/);
    expect(() => planProductionPaintShard([...inventory, { ...first!, name: "new unassigned production case" }], 1)).toThrow(/Unassigned:/);
    expect(() => planProductionPaintShard([...inventory, first!], 1)).toThrow(/duplicate/);
    const [plan] = plans;
    const assertionResults = plan!.selected.map((name: string) => {
      const [suite, title] = name.split(" > ");
      return { ancestorTitles: [suite], title, status: "passed" };
    });
    const report = { success: true, testResults: [{ name: first!.file, assertionResults }] };
    expect(() => verifyProductionPaintResults(report, plan!.selected)).not.toThrow();
    assertionResults[0]!.status = "skipped";
    expect(() => verifyProductionPaintResults(report, plan!.selected)).toThrow(/every assigned case/);
  }, 45_000);
  it("requires all complete suites before the quality gate can pass", () => {
    const workflow = readFileSync(".github/workflows/quality.yml", "utf8");
    expect(workflow).toContain("needs: [checks, lean-world, detective-world, production-paint, time-travel, durable-replay, strict-judges]");
    expect(workflow).toContain('test "$STRICT_RESULT" = success');
    expect(workflow).toContain("STRICT_RESULT: ${{ needs.strict-judges.result }}");
    expect(workflow).toContain("PRODUCTION_PAINT_RESULT: ${{ needs.production-paint.result }}");
    expect(workflow).toContain('test "$PRODUCTION_PAINT_RESULT" = success');
    const core = workflow.slice(workflow.indexOf("  checks:"), workflow.indexOf("  lean-world:"));
    expect(core).toContain("shard: [1, 2, 3, 4]");
    expect(core).toContain("--maxWorkers=2 --shard=${{ matrix.shard }}/4");
    expect(core).toContain("--exclude src/services/generation/__tests__/local-patch-lean-world.test.ts");
    expect(core).toContain("--exclude src/services/generation/__tests__/detectives-single-review-world.test.ts");
    expect(core).toContain("--exclude src/services/generation/__tests__/image26-production-paint.test.ts");
    expect(core).toContain("--exclude src/services/generation/__tests__/time-travel-worker.test.ts");
    expect(workflow).toContain("TIMELINE_RESULT: ${{ needs.time-travel.result }}");
    expect(workflow).toContain('test "$TIMELINE_RESULT" = success');
    expect(workflow).toContain("node scripts/ci-production-paint.mjs --timeline --shard ${{ matrix.shard }}/3");
    const paint = workflow.slice(workflow.indexOf("  production-paint:"), workflow.indexOf("  durable-replay:"));
    expect(paint).toContain("shard: [1, 2, 3, 4, 5]");
    expect(paint).toContain("node scripts/ci-production-paint.mjs --shard ${{ matrix.shard }}/5");
    expect(core).toMatch(/Production build and private-asset audit\r?\n        if: matrix\.shard == 1/);
    const requiredScenarios = [
      "strict-identities", "strict-hides", "strict-fifth", "repeat",
      "player-art-three", "player-art-three-spare-stop",
      "player-art-three-transport", "player-art-three-transport-qa-worlds", "player-art-three-game-view",
      "player-art-three-final-choice", "player-art-three-final-choice-hard-stop",
    ];
    expect(workflow).toContain(`scenario: [${requiredScenarios.join(", ")}]`);
    expect(workflow).toContain("scripts/audit-board-alternatives.ts --require-complete");
    expect(workflow).toContain('paid-worlds-pg.cjs --offline --"$SCENARIO"');
    expect(workflow).toContain("paid-worlds-pg.cjs --offline --outage");
    expect(workflow).toContain('test "$REPLAY_RESULT" = success');
    expect(workflow).toContain('scripts/engine-replay/durable/compare.cjs "$RUNNER_TEMP"/receipts/scheduler-* --current');
    expect(workflow).toContain("shard: [1, 2, 3, 4]");expect(workflow).toContain("fail-fast: false");
    expect(workflow).toContain("node scripts/ci-detective-worlds.mjs --shard ${{ matrix.shard }}/4");
    expect(workflow).toContain('test "$DETECTIVE_RESULT" = success');
    expect(workflow).toContain("--exclude src/services/generation/__tests__/detectives-single-review-world.test.ts");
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

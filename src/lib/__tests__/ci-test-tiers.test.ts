import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const script = (name: string) => import(pathToFileURL(path.resolve("scripts", name + ".mjs")).href);
const workflow = readFileSync(".github/workflows/quality.yml", "utf8").replaceAll("\r\n", "\n");

// Ask Vitest for the actual inventories. Globs, aliases, bracketed Next routes
// and newly added files must behave exactly as they do in the CI processes.
function inventory(tier?: string): string[] {
  const args = ["node_modules/vitest/vitest.mjs", "list", "--filesOnly", "--json"];
  if (tier) args.push("--config", "vitest.ci.config.mjs");
  const files: {file: string}[] = JSON.parse(execFileSync(process.execPath, args, {
    env: { ...process.env, FM_CI_TIER: tier }, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
  }));
  return files.map(row => path.relative(process.cwd(), row.file).replaceAll("\\", "/")).sort();
}

describe("quality gate inventory", () => {
  it("partitions every Vitest file once, including the actual PostgreSQL job", async () => {
    const { dedicated, extended, fullOnly, verifyPartition } = await script("ci-test-tiers");
    const all = inventory();
    const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0")
      .filter(file => /^(src|content)\/.*\.test\.tsx?$/.test(file));
    expect(tracked.filter(file => !all.includes(file))).toEqual([]);
    const core = inventory("core");
    expect(core).toContain("src/lib/__tests__/no-secrets.test.ts");
    expect(core).toContain("src/lib/__tests__/ci-test-tiers.test.ts");
    expect(core).toContain("src/lib/__tests__/release-tooling.test.ts");
    expect(core).toContain("src/lib/__tests__/production-prelaunch-release.test.ts");
    expect(core).toEqual(all.filter(file => !fullOnly.includes(file)));
    expect(extended).toHaveLength(3);
    const groups: Record<string, string[]> = { core };
    for (const [i, files] of extended.entries()) {
      const key = "extended-" + (i + 1);
      groups[key] = inventory(key);
      expect(groups[key]).toEqual([...files].sort());
    }
    expect(dedicated).toEqual({
      "lean-world": "src/services/generation/__tests__/local-patch-lean-world.test.ts",
      "detective-world": (await script("ci-detective-worlds")).WORLD_TEST_FILE,
      "production-paint": (await script("ci-production-paint")).PRODUCTION_PAINT_FILE,
      "time-travel": "src/services/generation/__tests__/time-travel-worker.test.ts",
      "durable-replay": "src/services/generation/__tests__/image26-checkout.postgres.test.ts",
    });
    for (const [key, file] of Object.entries<string>(dedicated)) groups[key] = [file];
    verifyPartition(all, groups);
    expect(() => verifyPartition(all, { ...groups, core: core.slice(1) })).toThrow(/Unassigned/);
    expect(() => verifyPartition(all, { ...groups, duplicate: [core[0]] })).toThrow(/Duplicate/);
    expect(() => verifyPartition(all, { ...groups, extra: ["missing.test.ts"] })).toThrow(/unknown/);
  }, 90_000);

  it("limits pushes to Core and keeps full runs independent of future pushes", async () => {
    expect(workflow).toContain("  workflow_dispatch:");
    expect(workflow).not.toContain("pull_request");
    expect(workflow).toContain("github.event_name == 'workflow_dispatch' && github.run_id || github.ref");
    expect(workflow).toContain("cancel-in-progress: ${{ github.event_name == 'push' }}");
    const jobs = workflow.split("\njobs:\n")[1]!.split(/(?=^  [a-z-]+:\n)/m);
    expect(jobs).toHaveLength(9);
    const names: string[] = [];
    for (const job of jobs) {
      expect(job).toContain("runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}");
      if (job.startsWith("  checks:")) expect(job).not.toMatch(/^    if:/m);
      else expect(job).toMatch(/^    if: (?:always\(\) && )?github.event_name == 'workflow_dispatch'$/m);
      const label = job.match(/^    name: (.+)$/m)?.[1] ?? "verify";
      const matrix = job.match(/shard: \[([\d, ]+)\]/)?.[1]?.split(", ") ??
        [...job.matchAll(/- batch: (\d+)/g)].map(m => m[1]!);
      if (matrix.length) {
        expect(job).toContain("fail-fast: false");
        for (const id of matrix) names.push(label.replace(/\$\{\{ matrix\.(shard|batch) \}\}/, id));
      } else names.push(label);
    }
    expect(names).toEqual((await script("qa-ci-proof")).fullJobNames);
  });

  it("requires a fresh successful dispatch and every distinct job before release", async () => {
    const { fullJobNames, requireFullGate } = await script("qa-ci-proof");
    const commit = "c".repeat(40);
    const run = { headSha: commit, workflowName: "Quality gate", databaseId: 12,
      status: "completed", conclusion: "success", event: "workflow_dispatch" };
    const jobs = fullJobNames.map((name: string) => ({ name, status: "completed", conclusion: "success" }));
    function verify(detail: object, newer = run) {
      let listed = false;
      return requireFullGate(commit, (_: string, args: string[]) => {
        if (args[1] === "view") return JSON.stringify({ ...run, jobs, ...detail });
        const latest = listed ? newer : run;
        listed = true;
        return JSON.stringify([latest]);
      }, ".", "linux");
    }
    expect(verify({})).toBe(12);
    for (const invalid of [{ jobs: jobs.slice(1) }, { jobs: [jobs[1], ...jobs.slice(1)] },
      { jobs: [...jobs, jobs[1]] }, { databaseId: 123 }, { headSha: "b".repeat(40) }, { event: "push" }])
      expect(() => verify(invalid)).toThrow(/full Quality gate/);
    for (const conclusion of ["skipped", "cancelled", "failure", "neutral", null])
      for (const index of jobs.keys())
        expect(() => verify({ jobs: jobs.with(index, { ...jobs[index], conclusion }) })).toThrow(/full Quality gate/);
    expect(() => verify({}, { ...run, databaseId: 13 })).toThrow(/full Quality gate/);
  });
});

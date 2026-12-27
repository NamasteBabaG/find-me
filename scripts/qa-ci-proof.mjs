const jobs = (name, count) => Array.from({ length: count }, (_, i) => name + " (" + (i + 1) + "/" + count + ")");

// Do not accept a green summary alone. GitHub can report success with a
// skipped job. Keep this independent list in lockstep with quality.yml.
export const fullJobNames = [
  "Core quality and privacy",
  ...jobs("Extended integration", 3),
  "Complete controlled lean worlds",
  ...jobs("Complete Detective worlds", 4),
  ...jobs("Production paint and delivery", 5),
  ...jobs("Time Travel worker", 3),
  "Synthetic scheduler recovery and dispatch accounting",
  ...jobs("Scoped refusal and delivery", 2),
  "verify",
];

const refusal = "Refusing QA deployment or production release without the latest passing full Quality gate for this exact commit";
const passed = record => record?.status === "completed" && record.conclusion === "success";
function latestDispatch(runs, commit) {
  // The CLI query is filtered by workflow, event and SHA, newest first.
  if (!Array.isArray(runs) || !/^[0-9a-f]{40}$/.test(commit)) throw Error(refusal);
  const latest = runs[0];
  if (!passed(latest) || latest.headSha !== commit || latest.workflowName !== "Quality gate" ||
      latest.event !== "workflow_dispatch" || !Number.isSafeInteger(latest.databaseId) || latest.databaseId <= 0)
    throw Error(refusal);
  return latest.databaseId;
}

export function passingQaCiRun(runs, commit) {
  const id = latestDispatch(runs, commit);
  const { jobs } = runs[0];
  const missing = new Set(fullJobNames);
  if (!Array.isArray(jobs) || jobs.length !== missing.size) throw Error(refusal);
  for (const job of jobs) {
    if (!passed(job) || !missing.delete(job.name)) throw Error(refusal);
  }
  if (missing.size) throw Error(refusal);
  return id;
}

export function requireFullGate(commit, execute, cwd, platform) {
  const fields = "databaseId,headSha,workflowName,status,conclusion,event";
  const run = (action, args) => JSON.parse(execute(platform === "win32" ? "gh.exe" : "gh",
    ["run", action, "--repo", "NamasteBabaG/find-me", ...args], { cwd, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }));
  const newest = () => latestDispatch(run("list", ["--workflow", "quality.yml", "--commit", commit,
    "--event", "workflow_dispatch", "--limit", "1", "--json", fields]), commit);
  const id = newest();
  const detail = run("view", [String(id), "--json", fields + ",jobs"]);
  // Refuse if another dispatch superseded this one during the job read.
  if (passingQaCiRun([detail], commit) !== id || newest() !== id) throw Error(refusal);
  return id;
}

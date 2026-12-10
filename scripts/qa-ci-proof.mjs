/** Release evidence is the full Quality gate on the exact commit. A push runs
 * Core only, so its green run is not release proof: only a workflow_dispatch
 * run counts, and every full-only job in it must have run and passed. */
export const QUALITY_RUN_FIELDS = "databaseId,headSha,workflowName,status,conclusion,event";
export const FULL_QUALITY_EVENT = "workflow_dispatch";
export const FULL_QUALITY_JOBS = Object.freeze([
  "Core quality and privacy",
  "Complete generation worlds (1/2)", "Complete generation worlds (2/2)",
  "Complete controlled lean worlds",
  "Complete Detective worlds (1/4)", "Complete Detective worlds (2/4)", "Complete Detective worlds (3/4)", "Complete Detective worlds (4/4)",
  "verify",
]);

/** The deploy command supplies fresh runs from this repository's quality workflow. */
export function passingQaCiRun(runs, commit) {
  if (!Array.isArray(runs)) throw Error("Invalid QA CI evidence");
  // gh lists newest first: the latest full run decides, so a later failure blocks.
  const latest = runs.find(run => run?.headSha === commit && run.workflowName === "Quality gate" && run.event === FULL_QUALITY_EVENT);
  if (!latest || latest.status !== "completed" || latest.conclusion !== "success") {
    throw Error("Refusing QA deployment without a completed passing full Quality gate (workflow_dispatch) for this exact commit");
  }
  if (!Number.isSafeInteger(latest.databaseId) || latest.databaseId <= 0) throw Error("Invalid QA CI run identifier");
  return latest.databaseId;
}

/** A green run conclusion is not enough: each full-only job must appear once and pass. */
export function assertFullQualityJobs(jobs) {
  if (!Array.isArray(jobs)) throw Error("Invalid QA CI job evidence");
  for (const name of FULL_QUALITY_JOBS) {
    const matches = jobs.filter(job => job?.name === name);
    if (matches.length !== 1 || matches[0].status !== "completed" || matches[0].conclusion !== "success") {
      throw Error(`Refusing QA deployment: full Quality gate job "${name}" did not run and pass exactly once`);
    }
  }
}

/** Reads the exact commit's runs and the chosen run's jobs through gh. */
export function requireFullQualityRun(commit, gh) {
  const runs = JSON.parse(gh(["run", "list", "--repo", "NamasteBabaG/find-me", "--workflow", "quality.yml", "--commit", commit,
    "--event", FULL_QUALITY_EVENT, "--limit", "20", "--json", QUALITY_RUN_FIELDS]));
  const runId = passingQaCiRun(runs, commit);
  const view = JSON.parse(gh(["run", "view", String(runId), "--repo", "NamasteBabaG/find-me", "--json", "headSha,event,jobs"]));
  if (view?.headSha !== commit || view.event !== FULL_QUALITY_EVENT) throw Error("Refusing QA deployment: CI run details do not match the release commit");
  assertFullQualityJobs(view.jobs);
  return runId;
}

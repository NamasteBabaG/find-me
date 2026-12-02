import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { PRODUCTION_PRELAUNCH_TARGET, QUALIFICATION_ENVIRONMENT } from "./production-prelaunch-proof.mjs";

/**
 * Sets the non-secret settings for the PayPlus qualification on find-me-production.
 * The release profile supplies the fixed values and the operator supplies the two decisions.
 *
 *   node scripts/qualification-env.mjs --kingdom v8 --daily-cents 2000            (dry run: prints the plan)
 *   node scripts/qualification-env.mjs --kingdom v8 --daily-cents 2000 --apply    (writes)
 *
 * Credential presence is checked from Vercel metadata with decryption disabled.
 * Only the reviewed non-secret keys enter writes or output.
 */
export const QUALIFICATION_ENV_TARGET = Object.freeze({ projectId: PRODUCTION_PRELAUNCH_TARGET.projectId,
  teamId: PRODUCTION_PRELAUNCH_TARGET.teamId, name: PRODUCTION_PRELAUNCH_TARGET.name });

/** Guy enters these himself (secrets, or the tester list, which names people). Presence is checked by name only. */
export const QUALIFICATION_CREDENTIALS = Object.freeze(["DATABASE_URL", "SESSION_SECRET", "CRON_SECRET", "PAYPLUS_API_KEY",
  "PAYPLUS_SECRET_KEY", "PAYPLUS_PAYMENT_PAGE_UID", "PURCHASE_TESTER_EMAILS", "OPENAI_API_KEY", "ANTHROPIC_API_KEY",
  "RESEND_API_KEY", "ADMIN_EMAILS"]);

const deny = reason => { throw Error(`Refusing qualification settings: ${reason}`); };
const targetPath = `/v9/projects/${QUALIFICATION_ENV_TARGET.projectId}`;

function runCli(command, args, options) {
  const result = spawnSync(command, args, options);
  if (result.error || result.status !== 0) deny("Vercel CLI request failed");
  try { return JSON.parse(result.stdout); }
  catch { deny("Vercel CLI returned invalid JSON"); }
}

export function qualificationEnvArgs(args) {
  const options = { apply: false };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (seen.has(arg)) deny("each option can appear only once");
    seen.add(arg);
    if (arg === "--apply") options.apply = true;
    else if (arg === "--kingdom") options.kingdom = args[++i];
    else if (arg === "--daily-cents") options.dailyCents = args[++i];
    else deny("use --kingdom v7|v8 --daily-cents <positive integer> [--apply]");
  }
  if (!["v7", "v8"].includes(options.kingdom)) deny("--kingdom must be v7 or v8 (Guy's decision)");
  if (typeof options.dailyCents !== "string" || !/^[1-9]\d*$/.test(options.dailyCents) || !Number.isSafeInteger(Number(options.dailyCents)))
    deny("--daily-cents must be a positive whole number of US cents (Guy's decision)");
  return options;
}

/** What would be written, from the names already on the project. Pure: no cloud access. */
export function qualificationEnvPlan({ names, kingdom, dailyCents }) {
  const present = new Set(names);
  const missing = QUALIFICATION_CREDENTIALS.filter(name => !present.has(name));
  if (missing.length) deny(`Guy has not entered ${missing.join(", ")} on ${QUALIFICATION_ENV_TARGET.name} yet`);
  // The profile pins some settings to the empty string: they must be absent, and removing one is a person's call.
  const mustBeAbsent = Object.entries(QUALIFICATION_ENVIRONMENT).filter(([, value]) => value === "").map(([name]) => name);
  const unexpected = mustBeAbsent.filter(name => present.has(name));
  if (unexpected.length) deny(`${unexpected.join(", ")} must be unset for the qualification profile; remove it in Vercel first`);
  const writes = { ...Object.fromEntries(Object.entries(QUALIFICATION_ENVIRONMENT).filter(([, value]) => value !== "")),
    KINGDOM_GENERATION_RELEASE: kingdom, GENERATION_DAILY_CENTS: dailyCents };
  const secret = Object.keys(writes).filter(name => QUALIFICATION_CREDENTIALS.includes(name) || /KEY|SECRET|PASSWORD|TOKEN|DATABASE_URL|EMAILS/.test(name));
  if (secret.length) deny(`would write a credential (${secret.join(", ")}); this script never does`);
  return { writes, names: Object.keys(writes) };
}

function productionRows(listing) {
  if (!Array.isArray(listing?.envs) || listing.pagination?.next != null) deny("complete environment metadata is required");
  return listing.envs.filter(row => (Array.isArray(row?.target) ? row.target.includes("production") : row?.target === "production"));
}

function productionOnly(row) {
  return Array.isArray(row?.target) && row.target.length === 1 && row.target[0] === "production"
    && !row.gitBranch && !row.customEnvironmentIds?.length;
}

export function runQualificationEnv({ args = process.argv.slice(2), execute = runCli, platform = process.platform, print = console.log } = {}) {
  const options = qualificationEnvArgs(args);
  const api = (endpoint, method, body) => execute(platform === "win32" ? "vercel.cmd" : "vercel", ["api", endpoint,
    "--scope", QUALIFICATION_ENV_TARGET.teamId, "--raw", "--non-interactive", ...(body ? ["--method", method, "--input", "-"] : [])], {
    encoding: "utf8", shell: platform === "win32", timeout: 60_000,
    ...(body ? { input: JSON.stringify(body), stdio: ["pipe", "pipe", "pipe"] } : { stdio: ["ignore", "pipe", "pipe"] }),
  });
  const project = api(targetPath);
  if (project?.id !== QUALIFICATION_ENV_TARGET.projectId || project.accountId !== QUALIFICATION_ENV_TARGET.teamId
    || project.name !== QUALIFICATION_ENV_TARGET.name || project.paused === true) deny("wrong or paused Vercel project");
  const rows = productionRows(api(`${targetPath}/env?decrypt=false`));
  const plan = qualificationEnvPlan({ names: rows.map(row => row.key), kingdom: options.kingdom, dailyCents: options.dailyCents });
  const changes = Object.entries(plan.writes).map(([name, value]) => {
    const bindings = rows.filter(row => row.key === name);
    const existing = bindings[0];
    if (bindings.length > 1 || (existing && (!productionOnly(existing) || typeof existing.id !== "string"
      || !/^[A-Za-z0-9_-]+$/.test(existing.id) || existing.configurationId || existing.system))) {
      deny(`${name} must have a single project-owned production binding before it can be changed`);
    }
    return { name, value, id: existing?.id };
  });
  print(`${options.apply ? "Setting" : "Would set"} on ${QUALIFICATION_ENV_TARGET.name} (production):`);
  for (const { name, value, id } of changes) {
    if (options.apply) {
      // Update a verified record in place. Create a new production-only record without upsert.
      const row = id ? api(`${targetPath}/env/${id}`, "PATCH", { value })
        : api(`/v10/projects/${QUALIFICATION_ENV_TARGET.projectId}/env`, "POST", { key: name, value, type: "plain", target: ["production"] })?.created;
      if (row?.key !== name || !productionOnly(row)) deny(`Vercel did not confirm the production write for ${name}`);
    }
    print(`  ${name}=${value}`);
  }
  if (!options.apply) print("Dry run. The release lane applies the settings before --check.");
  return plan;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try { runQualificationEnv(); }
  catch (error) { console.error(`\n  ${error instanceof Error ? error.message : error}\n`); process.exit(1); }
}

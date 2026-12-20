import { createHash } from "node:crypto";

/** A separate, protected foundation deployment. This is not a shop launch. */
export const PRODUCTION_PRELAUNCH_VERSION = "findme-production-prelaunch/v1";
export const PRODUCTION_PRELAUNCH_TARGET = Object.freeze({
  projectId: "prj_b2zHHVVG9B6ypJUsmXXUg3Uf62jG", teamId: "team_2bLUDGyHayGB1UHIvcCBgyWh",
  name: "find-me-production", projectRef: "pazdlpginuhnobeedzyn", schema: "app", runtimeRole: "findme_runtime",
});
export const PRELAUNCH_ENVIRONMENT = Object.freeze({
  APP_ENV: "production", APP_URL: "https://find-me-production.vercel.app", PURCHASING_ENABLED: "off",
  GENERATION_ENABLED: "off", GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", EMAIL_PROVIDER: "console",
  STORAGE_PROVIDER: "db", ANALYTICS_PROVIDER: "none", QA_AUTO_APPROVE: "false", QA_DELIVER_WITH_PROBLEMS: "false",
  QA_BOARD_CONDITIONED_WIZARD: "false", LOCAL_PATCH_PLAYER_REVIEW: "off", ADMIN_EMAILS: "",
});
export const PAYPLUS_QUALIFICATION_PROFILE = "payplus-qualification";
export const PAYPLUS_QUALIFICATION_VERSION = "findme-production-payplus-qualification/v1";
export const PAYPLUS_PUBLIC_PROFILE = "payplus-public";
export const PAYPLUS_PUBLIC_VERSION = "findme-production-payplus-public/v1";
export const QUALIFICATION_ORIGIN = "https://findmeworlds.com";
export const QUALIFICATION_ENVIRONMENT = Object.freeze({
  APP_ENV: "production", APP_URL: QUALIFICATION_ORIGIN, PURCHASING_ENABLED: "testers",
  PAYMENT_PROVIDER: "payplus", PAYMENT_RETURN_CONFIRM: "observe", PAYPLUS_ENVIRONMENT: "live", PAYPLUS_VAT: "exempt",
  ENGINE_RELEASE: "launch-v1", GENERATION_ENABLED: "on", GENERATION_PROVIDER: "openai",
  GENERATION_MODEL: "gpt-image-2.6-sunburst", GENERATION_QUALITY: "medium", SEARCH_LEVEL_CHOICE: "on",
  LOCAL_PATCH_PROMPT_RELEASE: "v19", LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", LOCAL_PATCH_VISUAL_REVIEW: "dual-high-v3",
  LOCAL_PATCH_LEAN: "lean-v1", LOCAL_PATCH_PAINTER: "sunburst-v1", LOCAL_PATCH_QUALITY_CHANNEL: "sync", LOCAL_PATCH_PLAYER_REVIEW: "on",
  KINGDOM_QA_FOUR_DOLLAR_GAME_ID: "", EMAIL_PROVIDER: "resend", STORAGE_PROVIDER: "db", ANALYTICS_PROVIDER: "none",
  QA_WIZARD_MOCK: "off", QA_AUTO_APPROVE: "false", QA_DELIVER_WITH_PROBLEMS: "false", QA_BOARD_CONDITIONED_WIZARD: "false",
});
export const PUBLIC_PURCHASING_ENVIRONMENT = Object.freeze({
  ...QUALIFICATION_ENVIRONMENT, PURCHASING_ENABLED: "on", GENERATION_DAILY_CENTS: "15000",
});
const FRESH_MS = 15 * 60_000;
const deny = reason => { throw Error(`Refusing production-prelaunch deployment: ${reason}`); };
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const releaseSha = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const utcTimestamp = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const sha = value => createHash("sha256").update(value).digest("hex");
const publicHost = new URL(QUALIFICATION_ORIGIN).hostname;
const defaultDomain = name => typeof name === "string" && /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.vercel\.app$/.test(name);
const isPaymentProfile = profile => profile === PAYPLUS_QUALIFICATION_PROFILE || profile === PAYPLUS_PUBLIC_PROFILE;
const versionFor = profile => profile === PAYPLUS_PUBLIC_PROFILE ? PAYPLUS_PUBLIC_VERSION
  : profile === PAYPLUS_QUALIFICATION_PROFILE ? PAYPLUS_QUALIFICATION_VERSION : PRODUCTION_PRELAUNCH_VERSION;

export function publicLaunchPriceUntil(opening) {
  const timeZone = "Asia/Jerusalem";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "numeric", day: "numeric" })
    .formatToParts(new Date(opening));
  const year = Number(parts.find(part => part.type === "year").value);
  const month = Number(parts.find(part => part.type === "month").value);
  const day = Number(parts.find(part => part.type === "day").value);
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const closingDay = Math.min(day, lastDay);
  const target = new Date(Date.UTC(year, month, closingDay, 23, 59, 59));
  const offset = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
    .formatToParts(new Date(Date.UTC(year, month, closingDay, 12))).find(part => part.type === "timeZoneName").value.slice(3);
  return new Date(target.toISOString().slice(0, 19) + offset).toISOString();
}

function object(value, fields, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some(key => !fields.includes(key))) deny(`invalid sanitized ${label} metadata`);
}

export function productionPrelaunchMode(args) {
  const paymentProfile = Array.isArray(args) && args.length === 5 && args[3] === "--profile" && isPaymentProfile(args[4]);
  if (!Array.isArray(args) || (!paymentProfile && args.length !== 3) || !["--check", "--deploy", ...(paymentProfile ? ["--verify-live"] : [])].includes(args[0])
    || args[1] !== "--preflight" || typeof args[2] !== "string" || !args[2].trim()) {
    deny("use --check|--deploy --preflight <sanitized evidence.json>, adding --profile payplus-qualification or payplus-public for the live terminal");
  }
  return { mode: args[0], preflightPath: args[2], profile: paymentProfile ? args[4] : "foundation" };
}

export function assertProductionProjectLink(link) {
  if (!link || link.projectId !== PRODUCTION_PRELAUNCH_TARGET.projectId || link.orgId !== PRODUCTION_PRELAUNCH_TARGET.teamId
    || link.projectName !== PRODUCTION_PRELAUNCH_TARGET.name) deny("checkout is not linked to the dedicated production project");
}

function assertDomains(domains, qualification, live) {
  if (!Array.isArray(domains)) deny("missing production domain evidence");
  for (const domain of domains) {
    object(domain, qualification ? ["name", "verified", "redirect", "gitBranch", "customEnvironmentId"] : ["name"], "domain");
    if (defaultDomain(domain.name)) continue;
    if (qualification && domain.name === publicHost && domain.verified === true && !domain.redirect && !domain.gitBranch && !domain.customEnvironmentId) continue;
    if (qualification && domain.name === `www.${publicHost}` && domain.redirect === publicHost) continue;
    // The first-party GA4 tag host (added 2026-12-14). Same strict shape as the apex; nothing else is allowed.
    if (qualification && domain.name === `analytics.${publicHost}` && domain.verified === true && !domain.redirect && !domain.gitBranch && !domain.customEnvironmentId) continue;
    deny("unexpected domain or unverified canonical production routing");
  }
  if (live && !domains.some(domain => domain.name === publicHost)) deny("the canonical domain is not on the dedicated production project");
}

function approvedEnvironment(environment, profile) {
  const paymentProfile = isPaymentProfile(profile), publicShop = profile === PAYPLUS_PUBLIC_PROFILE;
  const fixed = publicShop ? PUBLIC_PURCHASING_ENVIRONMENT : paymentProfile ? QUALIFICATION_ENVIRONMENT : PRELAUNCH_ENVIRONMENT;
  const variable = paymentProfile ? ["KINGDOM_GENERATION_RELEASE", "GENERATION_DAILY_CENTS"] : [];
  if (publicShop) variable.push("LAUNCH_PRICE_UNTIL");
  object(environment, [...Object.keys(fixed), ...variable], "environment");
  for (const [key, required] of Object.entries(fixed)) {
    if (environment[key] !== required) deny(`safe ${key} setting is missing or changed`);
  }
  if (paymentProfile) {
    const { KINGDOM_GENERATION_RELEASE, GENERATION_DAILY_CENTS, LAUNCH_PRICE_UNTIL } = environment;
    if (!["v7", "v8"].includes(KINGDOM_GENERATION_RELEASE)) deny("KINGDOM_GENERATION_RELEASE must be v7 or v8");
    if (typeof GENERATION_DAILY_CENTS !== "string" || !/^[1-9]\d*$/.test(GENERATION_DAILY_CENTS)
      || !Number.isSafeInteger(Number(GENERATION_DAILY_CENTS))) deny("a configured positive GENERATION_DAILY_CENTS ceiling is required");
    if (publicShop && !utcTimestamp(LAUNCH_PRICE_UNTIL)) deny("a UTC LAUNCH_PRICE_UNTIL is required for public purchases");
    return { ...fixed, KINGDOM_GENERATION_RELEASE, GENERATION_DAILY_CENTS, ...(publicShop ? { LAUNCH_PRICE_UNTIL } : {}) };
  }
  return { ...fixed };
}

/** The caller supplies freshly captured cloud metadata, never credentials.
 * An offline DDL manifest is deliberately not live database evidence. This
 * validates an operator preflight; it does not query or configure any cloud. */
export function assertProductionPrelaunchProof(proof, { commit, schemaSource, now = Date.now(), profile = "foundation", live = false }) {
  const paymentProfile = isPaymentProfile(profile), publicShop = profile === PAYPLUS_PUBLIC_PROFILE, version = versionFor(profile);
  if ((profile !== "foundation" || live) && !paymentProfile) deny("invalid prelaunch profile");
  object(proof, ["version", "observedAt", "releaseCommit", "project", "environment", "credentialsConfigured", "database",
    ...(publicShop ? ["existingLaunchPriceUntil"] : [])], "preflight");
  if (proof.version !== version || !releaseSha(commit) || proof.releaseCommit !== commit) deny("preflight is not bound to this exact release commit and profile");
  const observedAt = Date.parse(proof.observedAt);
  if (typeof proof.observedAt !== "string" || !Number.isFinite(observedAt) || !Number.isFinite(now)
    || now - observedAt > FRESH_MS || observedAt - now > 30_000) deny("preflight cloud observation is stale or in the future");
  const project = proof.project;
  object(project, ["id", "teamId", "name", "paused", "ssoProtection", "autoAssignCustomDomains", "nodeVersion", "regions", "domains"], "project");
  if (project.id !== PRODUCTION_PRELAUNCH_TARGET.projectId || project.teamId !== PRODUCTION_PRELAUNCH_TARGET.teamId
    || project.name !== PRODUCTION_PRELAUNCH_TARGET.name || project.paused !== false) deny("wrong or paused cloud project");
  object(project.ssoProtection, ["deploymentType"], "protection");
  const protection = paymentProfile ? "prod_deployment_urls_and_all_previews" : "all";
  if (project.ssoProtection.deploymentType !== protection || project.autoAssignCustomDomains !== false) {
    deny(paymentProfile ? "use Standard Protection with staged domain assignment for live PayPlus"
      : "every deployment must be protected and automatic custom-domain assignment disabled");
  }
  if (project.nodeVersion !== "24.x" || !Array.isArray(project.regions) || project.regions.length !== 1 || project.regions[0] !== "fra1") deny("cloud runtime differs from the approved prelaunch configuration");
  assertDomains(project.domains, paymentProfile, live);
  const environment = approvedEnvironment(proof.environment, profile);
  if (publicShop) {
    // The operator observes this nonsecret value on the already-open shop before
    // rotating credentials. The deployment must carry that same value forward.
    if (proof.existingLaunchPriceUntil !== undefined) {
      if (!utcTimestamp(proof.existingLaunchPriceUntil) || environment.LAUNCH_PRICE_UNTIL !== proof.existingLaunchPriceUntil) {
        deny("a public re-release must keep the observed production LAUNCH_PRICE_UNTIL");
      }
    } else if (!live && environment.LAUNCH_PRICE_UNTIL !== publicLaunchPriceUntil(now)) {
      deny("launch price must end one calendar month after the Israeli opening date");
    }
  }
  const configured = ["database", "session", "cron", ...(paymentProfile ? ["payplusApiKey", "payplusSecretKey", "payplusPaymentPageUid",
    "purchaseTesterEmails", "openAi", "anthropic", "resend", "adminEmails"] : [])];
  object(proof.credentialsConfigured, configured, "credential presence");
  if (configured.some(key => proof.credentialsConfigured[key] !== true)) deny("required independent credential or allowlist presence is unverified");
  const database = proof.database;
  object(database, ["version", "projectRef", "schema", "runtimeRole", "sourceSha256", "schemaVerified", "runtimeRoleVerified", "allTablesRlsVerified", "connectionIdentity", "runtimeProbeVerified"], "database");
  if (database.version !== "findme-production-database-live/v1" || database.projectRef !== PRODUCTION_PRELAUNCH_TARGET.projectRef
    || database.schema !== PRODUCTION_PRELAUNCH_TARGET.schema || database.runtimeRole !== PRODUCTION_PRELAUNCH_TARGET.runtimeRole
    || !digest(database.sourceSha256) || typeof schemaSource !== "string" || database.sourceSha256 !== sha(schemaSource)
    || database.schemaVerified !== true || database.runtimeRoleVerified !== true || database.allTablesRlsVerified !== true) {
    deny("live isolated schema, restricted runtime role and all-table RLS must match the current schema source");
  }
  // Capture using the exact DATABASE_URL stored for this Vercel project's
  // production environment, not an independently supplied admin/QA connection.
  // Privately establish its Supabase project identity, query current_database(),
  // current_user, current_schema() and app's source marker through that runtime
  // credential, and complete the authorized synthetic runtime probe. Only this
  // sanitized witness is retained; never include the URL/password or their hash.
  const connection = database.connectionIdentity;
  object(connection, ["vercelProjectId", "vercelEnvironment", "projectRef", "schema", "database", "currentUser", "sourceSha256"], "runtime connection identity");
  if (connection.vercelProjectId !== PRODUCTION_PRELAUNCH_TARGET.projectId || connection.vercelEnvironment !== "production"
    || connection.projectRef !== PRODUCTION_PRELAUNCH_TARGET.projectRef || connection.schema !== PRODUCTION_PRELAUNCH_TARGET.schema
    || connection.database !== "postgres" || connection.currentUser !== PRODUCTION_PRELAUNCH_TARGET.runtimeRole
    || connection.sourceSha256 !== database.sourceSha256 || database.runtimeProbeVerified !== true) {
    deny("the configured production database credential must verify the approved runtime connection and synthetic probe");
  }
  return { version, profile, projectId: project.id, commit, environment, preflightSha256: sha(JSON.stringify(proof)) };
}

export function productionPrelaunchDeployArgs(commit, preflightSha256, { profile = "foundation", environment = PRELAUNCH_ENVIRONMENT } = {}) {
  if (!releaseSha(commit) || !digest(preflightSha256) || (profile !== "foundation" && !isPaymentProfile(profile))) deny("invalid release identity");
  const settings = approvedEnvironment(environment, profile);
  const args = ["deploy", "--prod", "--skip-domain", "--yes", "--no-wait", "--scope", PRODUCTION_PRELAUNCH_TARGET.teamId,
    "--meta", `releaseCommit=${commit}`, "--meta", `prelaunchGuard=${versionFor(profile)}`, "--meta", `preflightSha256=${preflightSha256}`];
  // Provider credentials and tester addresses stay in Vercel's production environment.
  for (const [key, value] of Object.entries({ ...settings, APP_COMMIT: commit })) {
    // In a payment profile "" means the setting must be absent (qualification-env.mjs). Passing it as
    // KEY= set it to an empty string, which env() refuses: on 2026-12-12 the whole site returned 500.
    if (value === "" && isPaymentProfile(profile)) continue;
    args.push("--env", `${key}=${value}`, "--build-env", `${key}=${value}`);
  }
  return args;
}

/** Check public health, protected payment configuration and anonymous webhook ingress. */
export async function verifyPayPlusQualificationIngress(commit, request = fetch, { profile = PAYPLUS_QUALIFICATION_PROFILE,
  environment = QUALIFICATION_ENVIRONMENT, cronSecret } = {}) {
  if (!releaseSha(commit) || !isPaymentProfile(profile)) deny("live verification needs the full release commit and a PayPlus profile");
  const publicShop = profile === PAYPLUS_PUBLIC_PROFILE;
  const purchasing = publicShop ? "on" : "testers";
  if (publicShop && !cronSecret?.trim()) deny("public purchase verification requires CRON_SECRET in the operator environment");
  const probe = async (path, init) => {
    try {
      return await request(`${QUALIFICATION_ORIGIN}${path}`, { ...init, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    } catch {
      deny(`${path} could not be reached`);
    }
  };
  const health = await probe("/api/health");
  if (health.status !== 200 || health.headers.get("x-findme-commit") !== commit) deny(`public health does not serve the exact release (HTTP ${health.status})`);
  const status = await health.json().catch(() => null);
  if (status?.ok !== true || status.commit !== commit.slice(0, 7) || status.paymentQualification?.purchasing !== purchasing
    || Object.keys(status).length !== 3 || Object.keys(status.paymentQualification).length !== 1) {
    deny("public health does not confirm the qualified release and redacted response");
  }

  // Public launch needs runtime proof of the price and cap. The bearer is used only for this canonical health request.
  if (cronSecret?.trim()) {
    const authenticated = await probe("/api/health", { headers: { authorization: `Bearer ${cronSecret}` } });
    if (authenticated.status !== 200 || authenticated.headers.get("x-findme-commit") !== commit) {
      deny(`authenticated health does not serve the exact release (HTTP ${authenticated.status})`);
    }
    const detail = await authenticated.json().catch(() => null);
    const payment = detail?.paymentQualification;
    if (detail?.ok !== true || detail.commit !== commit.slice(0, 7) || detail.db?.ok !== true || detail.appEnv !== "production"
      || detail.engine?.release !== "launch-v1" || detail.engine.launched !== true
      || detail.providers?.payment !== "payplus" || detail.providers.generation !== "openai" || detail.providers.generationEnabled !== true
      || detail.providers.storage !== "db" || detail.providers.email !== "resend"
      || payment?.environment !== "live" || payment.purchasing !== purchasing || payment.testersConfigured !== true || payment.vat !== "exempt"
      || (publicShop && (payment.dailyGenerationCents !== Number(environment.GENERATION_DAILY_CENTS)
        || payment.launchPriceUntil !== environment.LAUNCH_PRICE_UNTIL))
      || payment.callbackOrigin !== QUALIFICATION_ORIGIN || payment.playerReview !== "on") {
      deny("authenticated health does not confirm the qualified PayPlus configuration");
    }
  }

  // An unsigned body is rejected before order lookup. The webhook must be reachable anonymously.
  const webhook = await probe("/api/webhooks/payment", { method: "POST", body: "{}",
    headers: { "content-type": "application/json", "user-agent": "PayPlus" } });
  if (webhook.status !== 400 || webhook.headers.get("x-findme-commit") !== commit || await webhook.text() !== "rejected: bad signature") {
    deny(`anonymous payment webhook did not reach the exact application's signature check (HTTP ${webhook.status})`);
  }
  return { health: 200, webhook: 400, reachedSignatureCheck: true };
}

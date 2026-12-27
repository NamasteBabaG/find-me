import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const helperUrl = pathToFileURL(path.resolve("scripts/production-prelaunch-proof.mjs")).href;
const commandUrl = pathToFileURL(path.resolve("scripts/deploy-production-prelaunch.mjs")).href;
const commit = "a".repeat(40), observedAt = "2026-10-06T09:00:00.000Z";
const schemaSource = "model Synthetic { id String @id }\n";
const environment: Record<string, string> = {
  APP_ENV: "production", APP_URL: "https://find-me-production.vercel.app", PURCHASING_ENABLED: "off", GENERATION_ENABLED: "off",
  GENERATION_PROVIDER: "mock", PAYMENT_PROVIDER: "mock", EMAIL_PROVIDER: "console", STORAGE_PROVIDER: "db", ANALYTICS_PROVIDER: "none",
  QA_AUTO_APPROVE: "false", QA_DELIVER_WITH_PROBLEMS: "false", QA_BOARD_CONDITIONED_WIZARD: "false", LOCAL_PATCH_PLAYER_REVIEW: "off", ADMIN_EMAILS: "",
};
const qualificationEnvironment: Record<string, string> = {
  ...environment, APP_URL: "https://findmeworlds.com", PURCHASING_ENABLED: "testers", PAYMENT_PROVIDER: "payplus", PAYMENT_RETURN_CONFIRM: "observe",
  PAYPLUS_ENVIRONMENT: "live", PAYPLUS_VAT: "exempt", ENGINE_RELEASE: "launch-v1", GENERATION_ENABLED: "on",
  GENERATION_PROVIDER: "openai", GENERATION_MODEL: "gpt-image-2.6-sunburst", GENERATION_QUALITY: "medium", SEARCH_LEVEL_CHOICE: "on",
  EMAIL_PROVIDER: "resend", LOCAL_PATCH_PROMPT_RELEASE: "v19", LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", LOCAL_PATCH_VISUAL_REVIEW: "dual-high-v3",
  LOCAL_PATCH_LEAN: "lean-v1", LOCAL_PATCH_PAINTER: "sunburst-v1", LOCAL_PATCH_QUALITY_CHANNEL: "sync", LOCAL_PATCH_PLAYER_REVIEW: "on", KINGDOM_GENERATION_RELEASE: "v8",
  KINGDOM_QA_FOUR_DOLLAR_GAME_ID: "", QA_WIZARD_MOCK: "off", GENERATION_DAILY_CENTS: "600",
};
delete qualificationEnvironment.ADMIN_EMAILS;
function fixture() {
  return { version: "findme-production-prelaunch/v1", observedAt, releaseCommit: commit,
    project: { id: "prj_b2zHHVVG9B6ypJUsmXXUg3Uf62jG", teamId: "team_2bLUDGyHayGB1UHIvcCBgyWh", name: "find-me-production", paused: false,
      ssoProtection: { deploymentType: "all" }, autoAssignCustomDomains: false, nodeVersion: "24.x", regions: ["fra1"], domains: [{ name: "find-me-production.vercel.app" }] },
    environment: { ...environment }, credentialsConfigured: { database: true, session: true, cron: true },
    database: { version: "findme-production-database-live/v1", projectRef: "pazdlpginuhnobeedzyn", schema: "app", runtimeRole: "findme_runtime",
      sourceSha256: createHash("sha256").update(schemaSource).digest("hex"), schemaVerified: true, runtimeRoleVerified: true, allTablesRlsVerified: true,
      connectionIdentity: { vercelProjectId: "prj_b2zHHVVG9B6ypJUsmXXUg3Uf62jG", vercelEnvironment: "production", projectRef: "pazdlpginuhnobeedzyn",
        schema: "app", database: "postgres", currentUser: "findme_runtime", sourceSha256: createHash("sha256").update(schemaSource).digest("hex") }, runtimeProbeVerified: true } };
}
const profile = "payplus-qualification";
function qualificationFixture() {
  const base = fixture();
  return { ...base, version: "findme-production-payplus-qualification/v1", environment: { ...qualificationEnvironment },
    project: { ...base.project, ssoProtection: { deploymentType: "prod_deployment_urls_and_all_previews" },
      domains: [{ name: "findmeworlds.com", verified: true }, ...base.project.domains] },
    credentialsConfigured: { ...base.credentialsConfigured, payplusApiKey: true, payplusSecretKey: true,
      payplusPaymentPageUid: true, purchaseTesterEmails: true, openAi: true, anthropic: true, resend: true, adminEmails: true } };
}
const passing = { databaseId: 42, event: "workflow_dispatch", headSha: commit, workflowName: "Quality gate", status: "completed", conclusion: "success" };
const cronSecret = "synthetic-health-verification";

/** Real guard functions/command orchestrator, with every CLI and filesystem
 * read supplied in memory. No remote, cloud, DB, secrets or provider is read. */
function evaluate(operation: "proof" | "run" | "args", options: Record<string, unknown> = {}) {
  const input = { operation, proof: fixture(), commit, now: observedAt, schemaSource, mode: "--check", runs: [passing], ...options };
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import {assertProductionPrelaunchProof,productionPrelaunchDeployArgs} from ${JSON.stringify(helperUrl)};
    import {runProductionPrelaunch} from ${JSON.stringify(commandUrl)};
    import {fullJobNames} from ${JSON.stringify(pathToFileURL(path.resolve("scripts/qa-ci-proof.mjs")).href)};
    const input=JSON.parse(process.argv[1]),calls=[],printed=[],requests=[];
    let afterCi=false,statusReads=0,headReads=0;
    const now=()=>Date.parse(input.now)+(afterCi&&input.expireAfterCi?16*60_000:0);
    const read=(file)=>{
      if(file.endsWith('project.json'))return JSON.stringify({projectId:afterCi&&input.changedLinkAfterCi?'wrong':input.linkProjectId??input.proof.project.id,orgId:input.proof.project.teamId,projectName:input.proof.project.name});
      if(file.endsWith('schema.prisma'))return input.schemaSource;
      if(file.endsWith('preflight.json'))return JSON.stringify(input.proof);
      throw Error('Unexpected filesystem read');
    };
    const execute=(command,args,options)=>{
      calls.push({command,args,...(command==='vercel'?{projectId:options.env.VERCEL_PROJECT_ID,orgId:options.env.VERCEL_ORG_ID}: {})});
      if(command==='git'){
        if(args[0]==='status'){statusReads++;return input.dirty||statusReads>1&&input.dirtyAfterCi?' M source.ts':'';}
        if(args[0]==='rev-parse'){headReads++;return headReads>1&&input.changedHeadAfterCi?'b'.repeat(40):input.commit;}
        if(args[0]==='fetch')return '';
        if(args[0]==='for-each-ref')return input.unpushed?'':'find-me/codex/prelaunch';
      }
      if(command==='gh'){
        afterCi=true;
        if(args[1]==='list')return JSON.stringify(input.runs);
        if(args[1]==='view')return JSON.stringify({...input.runs[0],jobs:fullJobNames.map(name=>({
          name,status:'completed',conclusion:input.skipHeavy && name==='Time Travel worker (2/3)'?'skipped':'success'
        }))});
      }
      if(command==='vercel')return '';
      throw Error('Unexpected external command');
    };
    const request=async (url,init)=>{
      const {signal,...rest}=init;
      requests.push({url,...rest});
      if (url.endsWith('/api/health')) {
        const purchasing = input.healthPurchasing ?? 'testers';
        const publicHealth = { ok: input.healthOk ?? true, commit: input.healthBodyCommit ?? input.commit.slice(0,7),
          ...(input.healthPurchasing === null ? {} : { paymentQualification: { purchasing,
            ...(input.publicPaymentExtra ? { vat: 'exempt' } : {}) } }),
          ...(input.publicExtra ? { appEnv: 'production' } : {}) };
        const authenticated = init.headers?.authorization === "Bearer synthetic-health-verification";
        if (!authenticated) return Response.json(publicHealth, {
          status: input.healthStatus ?? 200, headers: { 'x-findme-commit': input.healthCommit ?? input.commit },
        });
        return Response.json({
          ok: true, commit: input.authenticatedHealthBodyCommit ?? input.commit.slice(0,7), db: { ok: true }, appEnv: 'production',
          engine: { release: 'launch-v1', launched: true },
          providers: { payment: input.healthProvider ?? 'payplus', generation: 'openai', generationEnabled: true, storage: 'db', email: 'resend' },
          paymentQualification: { environment: input.healthEnvironment ?? 'live', purchasing, testersConfigured: input.healthTesters ?? true,
            vat: 'exempt', callbackOrigin: input.callbackOrigin ?? 'https://findmeworlds.com', playerReview: input.playerReview ?? 'on',
            dailyGenerationCents: input.healthDaily, launchPriceUntil: input.healthPriceUntil },
        }, {
          status: input.authenticatedHealthStatus ?? 200, headers: { 'x-findme-commit': input.authenticatedHealthCommit ?? input.commit },
        });
      }
      if (input.webhookTransport) throw Error('synthetic timeout');
      return new Response(input.webhookBody??'rejected: bad signature',{status:input.webhookStatus??400,headers:{'x-findme-commit':input.webhookCommit??input.commit}});
    };
    try {
      const result=input.operation==='proof'?assertProductionPrelaunchProof(input.proof,{commit:input.commit,schemaSource:input.schemaSource,now:now(),profile:input.profile,live:input.live}):
        input.operation==='args'?productionPrelaunchDeployArgs(input.commit,'c'.repeat(64)):
        await runProductionPrelaunch({args:input.args??[input.mode,'--preflight','preflight.json',...(input.profile?['--profile',input.profile]:[])],cwd:'/synthetic',read,execute,request,cronSecret:input.cronSecret??null,now,platform:'linux',print:value=>printed.push(value)});
      console.log(JSON.stringify({ok:true,result,calls,printed,requests}));
    }catch(error){console.log(JSON.stringify({ok:false,error:error.message,calls,printed,requests}));}
  `, JSON.stringify(input)], { encoding: "utf8", timeout: 10_000, windowsHide: true });
  expect(child.error).toBeUndefined(); expect(child.status, child.stderr).toBe(0);
  return JSON.parse(child.stdout) as { ok: boolean; error?: string; result: Record<string, unknown> | string[];
    calls: Array<{ command: string; args: string[]; projectId?: string; orgId?: string }>; printed: Array<Record<string, unknown>>;
    requests: Array<Record<string, unknown>> };
}

describe("closed production foundation deployment", () => {
  it("accepts fresh protected metadata and a live schema bound to the current source", () => {
    const result = evaluate("proof");
    expect(result.ok).toBe(true);
    expect(result.result).toMatchObject({ commit, projectId: fixture().project.id, version: "findme-production-prelaunch/v1" });
    expect((result.result as Record<string, unknown>).preflightSha256).toMatch(/^[a-f0-9]{64}$/);
    const noAlias = fixture(); noAlias.project.domains = [];
    expect(evaluate("proof", { proof: noAlias }).ok).toBe(true);
  });

  it.each([
    "wrong-version", "wrong-commit", "wrong-project", "wrong-team", "wrong-name", "paused", "production-only-protection", "no-protection",
    "automatic-custom-domains", "custom-domain", "wrong-node", "wrong-region", "qa-database", "qa-schema", "admin-role", "offline-manifest",
    "changed-schema", "unverified-schema", "unverified-role", "unverified-rls", "missing-session",
  ])("refuses %s before executing any CLI", kind => {
    const proof = fixture();
    if (kind === "wrong-version") proof.version = "future";
    if (kind === "wrong-commit") proof.releaseCommit = "b".repeat(40);
    if (kind === "wrong-project") proof.project.id = "qa-project";
    if (kind === "wrong-team") proof.project.teamId = "another-team";
    if (kind === "wrong-name") proof.project.name = "find-me-qa";
    if (kind === "paused") proof.project.paused = true;
    if (kind === "production-only-protection") proof.project.ssoProtection.deploymentType = "prod_deployment_urls_and_all_previews";
    if (kind === "no-protection") proof.project.ssoProtection.deploymentType = "";
    if (kind === "automatic-custom-domains") proof.project.autoAssignCustomDomains = true;
    if (kind === "custom-domain") proof.project.domains = [{ name: "findmeworlds.com" }];
    if (kind === "wrong-node") proof.project.nodeVersion = "22.x";
    if (kind === "wrong-region") proof.project.regions = ["iad1"];
    if (kind === "qa-database") proof.database.projectRef = "qa-project-reference";
    if (kind === "qa-schema") proof.database.schema = "qa";
    if (kind === "admin-role") proof.database.runtimeRole = "postgres";
    if (kind === "offline-manifest") proof.database.version = "findme-production-bootstrap/v1";
    if (kind === "changed-schema") proof.database.sourceSha256 = "b".repeat(64);
    if (kind === "unverified-schema") proof.database.schemaVerified = false;
    if (kind === "unverified-role") proof.database.runtimeRoleVerified = false;
    if (kind === "unverified-rls") proof.database.allTablesRlsVerified = false;
    if (kind === "missing-session") proof.credentialsConfigured.session = false;
    const result = evaluate("proof", { proof });
    expect(result.ok).toBe(false); expect(result.calls).toEqual([]);
  });

  it.each(["PURCHASING_ENABLED", "GENERATION_ENABLED", "GENERATION_PROVIDER", "PAYMENT_PROVIDER", "EMAIL_PROVIDER", "STORAGE_PROVIDER", "APP_ENV", "QA_AUTO_APPROVE", "QA_DELIVER_WITH_PROBLEMS"])("refuses changed %s", key => {
    const proof = fixture(); proof.environment[key] = "unsafe";
    expect(evaluate("run", { proof, mode: "--deploy" }).calls.every(call => call.command !== "vercel")).toBe(true);
    expect(evaluate("proof", { proof }).ok).toBe(false);
  });

  it.each(["vercel-project", "vercel-environment", "supabase-project", "schema", "database", "privileged-role", "source", "probe"])("refuses a wrong credential-bound runtime %s despite correct independent schema metadata", kind => {
    const proof = fixture();
    if (kind === "vercel-project") proof.database.connectionIdentity.vercelProjectId = "qa-vercel-project";
    if (kind === "vercel-environment") proof.database.connectionIdentity.vercelEnvironment = "preview";
    if (kind === "supabase-project") proof.database.connectionIdentity.projectRef = "qa-project-reference";
    if (kind === "schema") proof.database.connectionIdentity.schema = "qa";
    if (kind === "database") proof.database.connectionIdentity.database = "other";
    if (kind === "privileged-role") proof.database.connectionIdentity.currentUser = "postgres";
    if (kind === "source") proof.database.connectionIdentity.sourceSha256 = "b".repeat(64);
    if (kind === "probe") proof.database.runtimeProbeVerified = false;
    const result = evaluate("run", { proof, mode: "--deploy" });
    expect(result.ok).toBe(false); expect(result.calls.every(call => call.command !== "vercel")).toBe(true);
  });

  it.each(["connectionIdentity", "runtimeProbeVerified"])("credential presence alone cannot replace missing %s evidence", key => {
    const proof = fixture();
    delete (proof.database as Record<string, unknown>)[key];
    const result = evaluate("proof", { proof });
    expect(result.ok).toBe(false); expect(result.calls).toEqual([]);
  });

  it("rejects secret material inside connection evidence without echoing it", () => {
    const proof = fixture();
    const sensitive = "synthetic-sensitive-runtime-credential";
    Object.assign(proof.database.connectionIdentity, { password: sensitive });
    const result = evaluate("proof", { proof });
    expect(result.ok).toBe(false); expect(result.error).not.toContain(sensitive); expect(result.calls).toEqual([]);
  });

  it.each(["2026-10-06T08:44:59.999Z", "2026-10-06T09:00:30.001Z", "not-a-date"])("requires a recent real observation: %s", observed => {
    const proof = fixture(); proof.observedAt = observed;
    expect(evaluate("proof", { proof }).ok).toBe(false);
  });

  it("rejects accidental secret/connection metadata without echoing its value", () => {
    const proof = fixture(); proof.environment.DATABASE_URL = "synthetic-sensitive-value-must-not-be-printed";
    const result = evaluate("proof", { proof });
    expect(result.ok).toBe(false); expect(result.error).not.toContain(proof.environment.DATABASE_URL);
  });

  it("check mode still refreshes pushed and exact-CI evidence, but never deploys", () => {
    const result = evaluate("run");
    expect(result.ok).toBe(true);
    expect(result.calls).toEqual(expect.arrayContaining([
      expect.objectContaining({ command: "git", args: ["fetch", "--prune", "find-me"] }),
      expect.objectContaining({ command: "gh", args: expect.arrayContaining(["quality.yml", "--commit", commit]) }),
    ]));
    expect(result.calls.some(call => call.command === "vercel")).toBe(false);
  });

  it.each(["dirty", "unpushed", "changedHeadAfterCi", "changedLinkAfterCi", "dirtyAfterCi", "expireAfterCi"])("cannot deploy after %s", issue => {
    const result = evaluate("run", { [issue]: true, mode: "--deploy" });
    expect(result.ok).toBe(false); expect(result.calls.some(call => call.command === "vercel")).toBe(false);
  });

  it.each([[], [{ ...passing, status: "in_progress" }], [{ ...passing, headSha: "b".repeat(40) }], [{ ...passing, conclusion: "failure" }, passing]].map(runs => ({ runs })))("cannot deploy without latest completed exact-CI proof ($runs)", ({ runs }) => {
    const result = evaluate("run", { runs, mode: "--deploy" });
    expect(result.ok).toBe(false); expect(result.calls.some(call => call.command === "vercel")).toBe(false);
  });

  it.each([{ runs: [{ ...passing, event: "push" }] }, { skipHeavy: true }])("refuses Core or a skipped heavy job before staging production", options => {
    const result = evaluate("run", { ...options, mode: "--deploy" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("full Quality gate");
    expect(result.calls.some(call => call.command === "vercel")).toBe(false);
  });

  it("pins every build/runtime flag off/mock and the exact target, never promoting an alias", () => {
    const result = evaluate("run", { mode: "--deploy" });
    expect(result.ok).toBe(true);
    const deployment = result.calls.filter(call => call.command === "vercel");
    expect(deployment).toHaveLength(1);
    const call = deployment[0]!;
    expect(call.args.slice(0, 5)).toEqual(["deploy", "--prod", "--skip-domain", "--yes", "--no-wait"]);
    expect(call.projectId).toBe(fixture().project.id); expect(call.orgId).toBe(fixture().project.teamId);
    for (const [key, value] of Object.entries({ ...environment, APP_COMMIT: commit })) {
      for (const flag of ["--env", "--build-env"]) expect(call.args.some((arg, index) => arg === flag && call.args[index + 1] === `${key}=${value}`)).toBe(true);
    }
    expect(call.args).not.toEqual(expect.arrayContaining(["promote", "alias", "--prebuilt"]));
    expect(JSON.stringify(result.printed)).not.toContain("DATABASE_URL");
  });

  it("rejects extra command arguments rather than exposing a launch override", () => {
    const result = evaluate("run", { args: ["--deploy", "--preflight", "preflight.json", "--env", "PURCHASING_ENABLED=on"] });
    expect(result.ok).toBe(false); expect(result.calls).toEqual([]);
  });
});

describe("named-buyer PayPlus production qualification", () => {
  it("pins the approved production settings and stages without alias promotion or exposing credential values", () => {
    const proof = qualificationFixture();
    const result = evaluate("run", { proof, profile, mode: "--deploy" });
    expect(result.ok).toBe(true);
    expect(result.requests).toEqual([]);
    const deployment = result.calls.filter(call => call.command === "vercel");
    expect(deployment).toHaveLength(1);
    expect(deployment[0]!.args.slice(0, 5)).toEqual(["deploy", "--prod", "--skip-domain", "--yes", "--no-wait"]);
    for (const [key, value] of Object.entries({ ...qualificationEnvironment, APP_COMMIT: commit })) {
      // An empty profile value means "absent": sending KEY= makes env() refuse the whole deployment.
      const sent = value !== "";
      for (const flag of ["--env", "--build-env"]) expect(deployment[0]!.args.some((arg, index) => arg === flag && deployment[0]!.args[index + 1] === `${key}=${value}`)).toBe(sent);
    }
    expect(deployment[0]!.args.some(arg => arg.startsWith("KINGDOM_QA_FOUR_DOLLAR_GAME_ID="))).toBe(false);
    expect(JSON.stringify(deployment)).not.toMatch(/(?:PURCHASE_TESTER_EMAILS|PAYPLUS_SECRET_KEY|PAYPLUS_PAYMENT_PAGE_UID|ADMIN_EMAILS)=/);
    expect(result.printed).toEqual([expect.objectContaining({ profile, purchasing: "testers", generation: "on" })]);
  });

  it.each([
    ["PURCHASING_ENABLED", "on"], ["PAYMENT_RETURN_CONFIRM", "on"], ["PAYPLUS_ENVIRONMENT", "sandbox"], ["PAYPLUS_VAT", "included"], ["ENGINE_RELEASE", "off"],
    ["LOCAL_PATCH_PAINTER", "by-version"], ["LOCAL_PATCH_PLAYER_REVIEW", "off"], ["KINGDOM_GENERATION_RELEASE", "v6"], ["QA_WIZARD_MOCK", "on"],
    ["GENERATION_DAILY_CENTS", "0"], ["GENERATION_DAILY_CENTS", "6&whoami"], ["APP_URL", "https://qa.findmeworlds.com"],
  ])("refuses %s=%s before staging", (key, value) => {
    const proof = qualificationFixture();
    proof.environment[key] = value;
    const result = evaluate("run", { proof, profile, mode: "--deploy" });
    expect(result.ok).toBe(false);
    expect(result.calls.some(call => call.command === "vercel")).toBe(false);
  });

  it("requires a named-buyer allowlist and keeps credential-bound production schema and exact CI checks", () => {
    const proof = qualificationFixture();
    proof.credentialsConfigured.purchaseTesterEmails = false;
    expect(evaluate("proof", { proof, profile }).ok).toBe(false);
    proof.credentialsConfigured.purchaseTesterEmails = true;
    expect(evaluate("proof", { proof }).ok).toBe(false);
    expect(evaluate("run", { proof, profile, mode: "--deploy", runs: [{ ...passing, headSha: "b".repeat(40) }] }).ok).toBe(false);
    proof.database.connectionIdentity.schema = "qa";
    expect(evaluate("proof", { proof, profile }).ok).toBe(false);
  });

  it("keeps generated deployments protected and requires apex attachment for live proof only", () => {
    const proof = qualificationFixture();
    proof.project.domains = [{ name: "find-me-production.vercel.app" }];
    expect(evaluate("proof", { proof, profile }).ok).toBe(true);
    expect(evaluate("proof", { proof, profile, live: true }).ok).toBe(false);
    proof.project.domains = [{ name: "findmeworlds.com", verified: false }];
    expect(evaluate("proof", { proof, profile }).ok).toBe(false);
    proof.project.domains = [{ name: "findmeworlds.com", verified: true }, { name: "analytics.findmeworlds.com", verified: true }];
    expect(evaluate("proof", { proof, profile, live: true }).ok).toBe(true);
    for (const extra of [{ name: "analytics.findmeworlds.com", verified: false }, { name: "analytics.findmeworlds.com", verified: true, redirect: "findmeworlds.com" },
      { name: "analytics.findmeworlds.com", verified: true, gitBranch: "main" }, { name: "shop.findmeworlds.com", verified: true }]) {
      proof.project.domains = [{ name: "findmeworlds.com", verified: true }, extra];
      expect(evaluate("proof", { proof, profile, live: true }).ok).toBe(false);
    }
    proof.project.domains = [{ name: "findmeworlds.com", verified: true }];
    proof.project.ssoProtection.deploymentType = "all";
    expect(evaluate("proof", { proof, profile }).ok).toBe(false);
  });

  it("proves public ingress with an unsigned POST to the exact app after passing CI", () => {
    const result = evaluate("run", { proof: qualificationFixture(), profile, mode: "--verify-live" });
    expect(result.ok).toBe(true);
    expect(result.requests).toEqual([
      { url: "https://findmeworlds.com/api/health", redirect: "manual", cache: "no-store" },
      { url: "https://findmeworlds.com/api/webhooks/payment", method: "POST", body: "{}", redirect: "manual", cache: "no-store",
        headers: { "content-type": "application/json", "user-agent": "PayPlus" } },
    ]);
    expect(result.calls.some(call => call.command === "vercel")).toBe(false);
    expect(result.printed).toEqual([expect.objectContaining({ anonymousIngress: { health: 200, webhook: 400, reachedSignatureCheck: true } })]);
  });

  it.each([
    { healthStatus: 401 }, { healthCommit: commit.slice(0, 7) + "b".repeat(33) }, { healthOk: false }, { healthBodyCommit: "b".repeat(7) },
    { healthPurchasing: "on" }, { healthPurchasing: "off" }, { healthPurchasing: null }, { publicExtra: true }, { publicPaymentExtra: true },
    { webhookStatus: 302 }, { webhookStatus: 401 }, { webhookCommit: "b".repeat(40) },
    { webhookBody: "Vercel Authentication Required" }, { webhookTransport: true },
  ])("does not mistake a different, protected or unrelated response for webhook reachability (%j)", issue => {
    const result = evaluate("run", { proof: qualificationFixture(), profile, mode: "--verify-live", ...issue });
    expect(result.ok).toBe(false);
    expect(result.printed).toEqual([]);
  });
});

describe("authenticated PayPlus configuration", () => {
  it.each([
    { healthProvider: "mock" }, { healthEnvironment: "sandbox" }, { healthTesters: false },
    { playerReview: "off" }, { callbackOrigin: "https://qa.findmeworlds.com" },
    { authenticatedHealthStatus: 401 }, { authenticatedHealthCommit: "b".repeat(40) }, { authenticatedHealthBodyCommit: "b".repeat(7) },
  ])("rejects a mismatched protected report (%j)", issue => {
    const result = evaluate("run", { proof: qualificationFixture(), profile, mode: "--verify-live", cronSecret, ...issue });
    expect(result.ok).toBe(false);
    expect(result.printed).toEqual([]);
    expect(result.requests).toHaveLength(2);
  });
});

describe("public PayPlus production launch", () => {
  const profile = "payplus-public";
  const openDate = "2026-12-09T09:00:00.000Z", priceUntil = "2027-01-09T21:59:59.000Z";
  const proofForPublic = () => {
    const base = qualificationFixture();
    return { ...base, version: "findme-production-payplus-public/v1", observedAt: openDate,
      environment: { ...base.environment, PURCHASING_ENABLED: "on", GENERATION_DAILY_CENTS: "15000", LAUNCH_PRICE_UNTIL: priceUntil } };
  };

  it("sets the end of the corresponding Israeli date a calendar month after opening", async () => {
    const { publicLaunchPriceUntil } = await import(helperUrl);
    expect(publicLaunchPriceUntil(openDate)).toBe(priceUntil);
    expect(publicLaunchPriceUntil("2026-12-09T22:10:00.000Z")).toBe("2027-01-10T21:59:59.000Z");
    expect(publicLaunchPriceUntil("2027-01-31T10:00:00.000Z")).toBe("2027-02-28T21:59:59.000Z");
    expect(publicLaunchPriceUntil("2027-04-05T10:00:00.000Z")).toBe("2027-05-05T20:59:59.000Z");
  });

  it("pins public checkout, daily cap and the launch price on an unaliased exact-commit build", () => {
    const result = evaluate("run", { proof: proofForPublic(), now: openDate, profile, mode: "--deploy" });
    expect(result.ok, result.error).toBe(true);
    const deploy = result.calls.find(call => call.command === "vercel")!;
    expect(deploy.args).toContain("--skip-domain");
    for (const setting of ["PURCHASING_ENABLED=on", "PAYMENT_RETURN_CONFIRM=observe", "GENERATION_DAILY_CENTS=15000", "LAUNCH_PRICE_UNTIL=" + priceUntil]) {
      expect(deploy.args).toContain(setting);
    }
    expect(result.printed).toEqual([expect.objectContaining({ profile, purchasing: "on", launchPriceUntil: priceUntil })]);
  });

  it("refuses the old tester profile or an incorrect cap or expiry before staging", () => {
    for (const overrides of [{ PURCHASING_ENABLED: "testers" }, { GENERATION_DAILY_CENTS: "2000" }, { GENERATION_DAILY_CENTS: "15001" }, { LAUNCH_PRICE_UNTIL: "2027-01-08T21:59:59.000Z" }]) {
      const proof = proofForPublic();
      Object.assign(proof.environment, overrides);
      const result = evaluate("run", { proof, now: openDate, profile, mode: "--deploy" });
      expect(result.ok).toBe(false);
      expect(result.calls.some(call => call.command === "vercel")).toBe(false);
    }
  });

  it("keeps the observed production expiry on a public re-release after the opening date", () => {
    const now = "2026-12-15T08:00:00.000Z", existingLaunchPriceUntil = "2027-01-14T21:59:59.000Z";
    const proof = { ...proofForPublic(), observedAt: now, existingLaunchPriceUntil };
    proof.environment.LAUNCH_PRICE_UNTIL = existingLaunchPriceUntil;
    const result = evaluate("run", { proof, now, profile, mode: "--deploy" });
    expect(result.ok, result.error).toBe(true);
    const deploy = result.calls.find(call => call.command === "vercel")!;
    expect(deploy.args.filter(arg => arg.startsWith("LAUNCH_PRICE_UNTIL="))).toEqual([
      "LAUNCH_PRICE_UNTIL=" + existingLaunchPriceUntil, "LAUNCH_PRICE_UNTIL=" + existingLaunchPriceUntil,
    ]);

    proof.environment.LAUNCH_PRICE_UNTIL = "2027-01-15T21:59:59.000Z";
    const changed = evaluate("run", { proof, now, profile, mode: "--deploy" });
    expect(changed.ok).toBe(false);
    expect(changed.calls.some(call => call.command === "vercel")).toBe(false);
  });

  it("rejects an invalid calendar date even when both re-release values match", () => {
    const existingLaunchPriceUntil = "2027-02-29T21:59:59.000Z";
    const proof = { ...proofForPublic(), existingLaunchPriceUntil };
    proof.environment.LAUNCH_PRICE_UNTIL = existingLaunchPriceUntil;
    const result = evaluate("run", { proof, now: openDate, profile, mode: "--deploy" });
    expect(result.ok).toBe(false);
    expect(result.calls.some(call => call.command === "vercel")).toBe(false);
  });

  function publicLiveInput() {
    return { proof: proofForPublic(), now: openDate, profile, mode: "--verify-live", healthPurchasing: "on", healthDaily: 15000, healthPriceUntil: priceUntil };
  }

  it("verifies the redacted public health and sends the bearer only to the protected health request", () => {
    const result = evaluate("run", { ...publicLiveInput(), cronSecret });
    expect(result.ok, result.error).toBe(true);
    expect(result.requests).toEqual([
      { url: "https://findmeworlds.com/api/health", redirect: "manual", cache: "no-store" },
      { url: "https://findmeworlds.com/api/health", redirect: "manual", cache: "no-store", headers: { authorization: `Bearer ${cronSecret}` } },
      { url: "https://findmeworlds.com/api/webhooks/payment", method: "POST", body: "{}", redirect: "manual", cache: "no-store",
        headers: { "content-type": "application/json", "user-agent": "PayPlus" } },
    ]);
    expect(JSON.stringify(result.printed)).not.toContain(cronSecret);
  });

  it.each([
    { cronSecret: null }, { cronSecret: " " }, { cronSecret: "incorrect" }, { healthPurchasing: "testers" },
    { healthDaily: 2000 }, { healthDaily: 14999 }, { healthPriceUntil: null },
  ])("refuses public launch proof without access or the exact runtime settings (%j)", issue => {
    const result = evaluate("run", { ...publicLiveInput(), cronSecret, ...issue });
    expect(result.ok).toBe(false);
    expect(result.printed).toEqual([]);
    expect(result.requests.some(request => request.url === "https://findmeworlds.com/api/webhooks/payment")).toBe(false);
  });
});

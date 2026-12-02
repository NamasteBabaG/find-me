import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const scriptUrl = pathToFileURL(path.resolve("scripts/qualification-env.mjs")).href;
const proofUrl = pathToFileURL(path.resolve("scripts/production-prelaunch-proof.mjs")).href;
const credentials = ["DATABASE_URL", "SESSION_SECRET", "CRON_SECRET", "PAYPLUS_API_KEY", "PAYPLUS_SECRET_KEY", "PAYPLUS_PAYMENT_PAGE_UID",
  "PURCHASE_TESTER_EMAILS", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "RESEND_API_KEY", "ADMIN_EMAILS"];
const project = { id: "prj_b2zHHVVG9B6ypJUsmXXUg3Uf62jG", accountId: "team_2bLUDGyHayGB1UHIvcCBgyWh", name: "find-me-production", paused: false };
const envPath = `/v9/projects/${project.id}/env`;
const inputArgs = ["--kingdom", "v8", "--daily-cents", "2000"];
const productionCredential = (key: string) => ({ id: `synthetic-${key}`, key, target: ["production"], value: "synthetic-never-output-this-value" });
const playerReview = { id: "env-prod-review", key: "LOCAL_PATCH_PLAYER_REVIEW", target: ["production"] };

function vercelFixture(listing = { envs: [...credentials.map(productionCredential), playerReview] }, reportedProject = project) {
  const calls: Array<{ command: string; endpoint: string; method: string; args: string[]; body?: Record<string, unknown> }> = [];
  const execute = (command: string, args: string[], options: { input?: string }) => {
    const method = args[args.indexOf("--method") + 1] ?? "GET";
    const operation = args.includes("--method") ? method : "GET";
    const endpoint = args[1]!;
    const body = options.input === undefined ? undefined : JSON.parse(options.input) as Record<string, unknown>;
    calls.push({ command, endpoint, method: operation, args, body });
    if (endpoint === `/v9/projects/${project.id}`) return reportedProject;
    if (endpoint === `${envPath}?decrypt=false`) return listing;
    if (operation === "PATCH" && endpoint === `${envPath}/${playerReview.id}`) return { ...playerReview, ...body };
    if (operation === "POST" && endpoint === `/v10/projects/${project.id}/env`) return { created: body };
    throw Error("Unexpected fixture request");
  };
  return { calls, execute };
}

describe("qualification-env", () => {
  it("writes the release tool's qualification profile plus Guy's two decisions, and no credential", async () => {
    const { qualificationEnvPlan } = await import(scriptUrl);
    const { QUALIFICATION_ENVIRONMENT } = await import(proofUrl);
    const plan = qualificationEnvPlan({ names: credentials, kingdom: "v8", dailyCents: "2000" });
    expect(plan.writes).toMatchObject({ PAYMENT_PROVIDER: "payplus", PAYPLUS_ENVIRONMENT: "live", PURCHASING_ENABLED: "testers",
      ENGINE_RELEASE: "launch-v1", APP_URL: "https://findmeworlds.com", KINGDOM_GENERATION_RELEASE: "v8", GENERATION_DAILY_CENTS: "2000", LOCAL_PATCH_PLAYER_REVIEW: "on" });
    for (const [name, value] of Object.entries(QUALIFICATION_ENVIRONMENT)) {
      if (value === "") expect(plan.writes).not.toHaveProperty(name);
      else expect(plan.writes[name]).toBe(value);
    }
    for (const name of credentials) expect(plan.writes).not.toHaveProperty(name);
  });

  it("refuses until every credential is present by name, and names what is missing", async () => {
    const { qualificationEnvPlan } = await import(scriptUrl);
    expect(() => qualificationEnvPlan({ names: credentials.filter(name => name !== "ANTHROPIC_API_KEY"), kingdom: "v8", dailyCents: "2000" }))
      .toThrow(/ANTHROPIC_API_KEY/);
  });

  it("refuses a setting the profile requires to be unset", async () => {
    const { qualificationEnvPlan } = await import(scriptUrl);
    expect(() => qualificationEnvPlan({ names: [...credentials, "KINGDOM_QA_FOUR_DOLLAR_GAME_ID"], kingdom: "v8", dailyCents: "2000" }))
      .toThrow(/KINGDOM_QA_FOUR_DOLLAR_GAME_ID must be unset/);
  });

  it("requires both decisions", async () => {
    const { qualificationEnvArgs } = await import(scriptUrl);
    expect(() => qualificationEnvArgs(["--kingdom", "v6", "--daily-cents", "2000"])).toThrow(/v7 or v8/);
    expect(() => qualificationEnvArgs(["--kingdom", "v8", "--daily-cents", "0"])).toThrow(/positive whole number/);
    expect(() => qualificationEnvArgs(["--kingdom", "v8"])).toThrow(/positive whole number/);
    expect(qualificationEnvArgs(["--kingdom", "v8", "--daily-cents", "2000"])).toEqual({ apply: false, kingdom: "v8", dailyCents: "2000" });
    expect(() => qualificationEnvArgs([...inputArgs, "--kingdom", "v7"])).toThrow(/only once/);
  });

  it("is a dry run unless --apply, and targets only the dedicated project", async () => {
    const { runQualificationEnv } = await import(scriptUrl);
    const { calls, execute } = vercelFixture();
    const output: string[] = [];
    runQualificationEnv({ args: inputArgs, execute, platform: "linux", print: (line: string) => output.push(line) });
    expect(calls.map(call => [call.command, call.endpoint, call.method])).toEqual([
      ["vercel", `/v9/projects/${project.id}`, "GET"], ["vercel", `${envPath}?decrypt=false`, "GET"],
    ]);
    expect(output.join("\n")).not.toContain("synthetic-never-output-this-value");

    calls.length = 0;
    const plan = runQualificationEnv({ args: [...inputArgs, "--apply"], execute, platform: "win32", print: () => {} });
    const writes = calls.filter(call => call.method !== "GET");
    const adds = writes.filter(call => call.method === "POST");
    expect(writes.every(call => call.command === "vercel.cmd" && call.args.includes(project.accountId))).toBe(true);
    expect(adds.map(call => call.body?.key)).toEqual(plan.names.filter((key: string) => key !== playerReview.key));
    expect(adds.every(call => JSON.stringify(call.body?.target) === '["production"]' && !call.endpoint.includes("upsert"))).toBe(true);
    expect(adds.find(call => call.body?.key === "GENERATION_DAILY_CENTS")?.body?.value).toBe("2000");
    expect(writes.filter(call => call.method === "PATCH")).toEqual([
      expect.objectContaining({ endpoint: `${envPath}/${playerReview.id}`, body: { value: "on" } }),
    ]);
  });

  it("refuses a listing of any other project, including the live find-me", async () => {
    const { runQualificationEnv } = await import(scriptUrl);
    const { execute, calls } = vercelFixture(undefined, { ...project, name: "find-me" });
    expect(() => runQualificationEnv({ args: [...inputArgs, "--apply"], execute, platform: "linux", print: () => {} }))
      .toThrow(/wrong or paused Vercel project/);
    expect(calls).toHaveLength(1);
  });

  it("checks production credential presence and refuses multi-environment writes before changing anything", async () => {
    const { runQualificationEnv } = await import(scriptUrl);
    const allCredentials = credentials.map(productionCredential), args = [...inputArgs, "--apply"];
    const previewSecret = vercelFixture({ envs: allCredentials.map(row => row.key === "PAYPLUS_SECRET_KEY" ? { ...row, target: ["preview"] } : row) });
    expect(() => runQualificationEnv({ args, execute: previewSecret.execute })).toThrow(/PAYPLUS_SECRET_KEY/);
    const sharedSetting = vercelFixture({ envs: [...allCredentials, { ...playerReview, target: ["production", "preview"] }] });
    expect(() => runQualificationEnv({ args, execute: sharedSetting.execute })).toThrow(/single project-owned production binding/);
    expect([...previewSecret.calls, ...sharedSetting.calls].every(call => call.method === "GET")).toBe(true);
  });
});

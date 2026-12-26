import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ environment: {} as Record<string, unknown> }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/env", () => ({ env: () => f.environment }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ db: { $queryRaw: async () => [{ value: 1 }] } }), deliverWithProblemsOf: () => false }));
import { GET } from "../route";
import { JOURNEY_WINDOW_MANIFEST_SHA256, JOURNEY_WINDOW_BODY_SHA256,
  JOURNEY_FOOTWEAR_BODY_SHA256, JOURNEY_FOOTWEAR_SHA256,
  JOURNEY_WINDOW_SLEEVE_BODY_SHA256 } from '../../../../../content/detectives/journey-window-release-v1';
import { SOURCE_BODY_REPAIR_MANIFEST_SHA256 } from '../../../../../content/detectives/source-body-repair';
import { KINGDOM_GENERATION_WINDOWS_V2_SHA256 } from '../../../../../content/detectives/retained-window-v1';
// FM-PM-13 S5: outside QA the full report needs the CRON_SECRET bearer; these read it as the cron does.
const AS_CRON = { headers: { authorization: "Bearer synthetic-cron-secret" } };
beforeEach(() => { f.environment = { APP_ENV: "qa", CRON_SECRET: "synthetic-cron-secret", STORAGE_PROVIDER: "db", LOCAL_PATCH_PROMPT_RELEASE: "v19", LOCAL_PATCH_PAINTER: "low-v1",
  LOCAL_PATCH_QUALITY_CHANNEL: "anthropic-batch-v1", LOCAL_PATCH_VISUAL_REVIEW: "dual-high-v3", GENERATION_PROVIDER: "openai",
  OPENAI_API_KEY: "synthetic", ANTHROPIC_API_KEY: "synthetic" }; });
const health = async () => { const response = await GET(new Request("https://qa.example.invalid/api/health", AS_CRON)); return { status: response.status, body: await response.json() }; };

describe("health reports the painter new drafts are pinned to", () => {
  it("shows LOW in its qualified configuration", async () => {
    expect(await health()).toMatchObject({ status: 200, body: { ok: true, painter: { newGames: "low-v1", qualified: true } } });
  });
  it.each([{ LOCAL_PATCH_PROMPT_RELEASE: "v18" }, { LOCAL_PATCH_VISUAL_REVIEW: "dual-high-v1" }, { LOCAL_PATCH_VISUAL_REVIEW: "legacy" }])(
    "fails while LOW would refuse every new draft: %j", async changed => {
      Object.assign(f.environment, changed);
      expect(await health()).toMatchObject({ status: 503, body: { ok: false, painter: { newGames: "low-v1", qualified: false } } });
    });
  it("reports each content version's own quality by default, and outside QA", async () => {
    Object.assign(f.environment, { LOCAL_PATCH_PAINTER: "by-version", LOCAL_PATCH_QUALITY_CHANNEL: "sync" });
    expect(await health()).toMatchObject({ status: 200, body: { painter: { newGames: "by-version", qualified: true } } });
    Object.assign(f.environment, { APP_ENV: "production", LOCAL_PATCH_PAINTER: "low-v1" });
    expect((await health()).body.painter).toEqual({ newGames: "by-version", qualified: true });
  });
  it("keeps production liveness separate from the prospective draft report", async () => {
    Object.assign(f.environment, { APP_ENV: 'production', ENGINE_RELEASE: 'launch-v1',
      LOCAL_PATCH_PAINTER: 'sunburst-v1', LOCAL_PATCH_QUALITY_CHANNEL: 'sync', LOCAL_PATCH_LEAN: 'lean-v1',
      LOCAL_PATCH_IDENTITY_SOURCE: 'face-crop-v1', LOCAL_PATCH_PROMPT_RELEASE: 'v19',
      LOCAL_PATCH_VISUAL_REVIEW: 'dual-high-v3', GENERATION_ENABLED: 'on', DETECTIVES_WINDOW_RELEASE: 'off' });
    expect(await health()).toMatchObject({ status: 200, body: { ok: true, engine: { launched: true } } });
    // Production boot validates launch admission. The public heartbeat has
    // no new dependency on the protected prospective qualification report.
    f.environment.LOCAL_PATCH_PROMPT_RELEASE = 'v18';
    expect(await health()).toMatchObject({ status: 200, body: { ok: true } });
    f.environment.APP_ENV = 'qa';
    expect((await health()).status).toBe(503);
  });
});

describe("health reports how new drafts' Opus quality questions are delivered", () => {
  it("shows Message Batches in its qualified, configured state", async () => {
    expect(await health()).toMatchObject({ status: 200, body: { ok: true, qualityChannel: { newGames: "anthropic-batch-v1", qualified: true, configured: true } } });
  });
  it("fails while every new draft would be refused, or its pinned games could not be served", async () => {
    Object.assign(f.environment, { LOCAL_PATCH_VISUAL_REVIEW: "dual-high-v1" });
    expect(await health()).toMatchObject({ status: 503, body: { qualityChannel: { qualified: false } } });
    Object.assign(f.environment, { LOCAL_PATCH_VISUAL_REVIEW: "dual-high-v3", ANTHROPIC_API_KEY: " " });
    expect(await health()).toMatchObject({ status: 503, body: { qualityChannel: { qualified: true, configured: false } } });
  });
  it("reports synchronous delivery by default and outside QA", async () => {
    Object.assign(f.environment, { LOCAL_PATCH_QUALITY_CHANNEL: "sync" });
    expect((await health()).body.qualityChannel).toEqual({ newGames: "sync", qualified: true, configured: true });
    Object.assign(f.environment, { APP_ENV: "production", LOCAL_PATCH_QUALITY_CHANNEL: "anthropic-batch-v1", LOCAL_PATCH_PAINTER: "by-version" });
    expect((await health()).body.qualityChannel).toEqual({ newGames: "sync", qualified: true, configured: true });
  });
});


describe('health reports the prospective Detective judge separately from historical policies',()=>{
 it('reports the selected authoring companion and its body hash only after explicit qualified opt-in',async()=>{
  Object.assign(f.environment,{LOCAL_PATCH_LEAN:'lean-v1',LOCAL_PATCH_IDENTITY_SOURCE:'full-source-v1'});
  const old=await health();expect(old.body.visualReview.detectivesNewGames.sourceBodyManifestSha256).toBe(SOURCE_BODY_REPAIR_MANIFEST_SHA256);
  expect(old.body.visualReview.detectivesNewGames.journeyWindowRelease).toBeUndefined();
  Object.assign(f.environment,{DETECTIVES_WINDOW_RELEASE:'v1'});
  const next=await health();expect(next.status).toBe(200);expect(next.body.visualReview.detectivesNewGames).toMatchObject({sourceBodyManifestSha256:JOURNEY_WINDOW_BODY_SHA256,
    journeyWindowRelease:{version:'journey-window-release/v1',manifestSha256:JOURNEY_WINDOW_MANIFEST_SHA256,prospectiveOnly:true,repeatWindowStop:'repeat-window-stop/v1'},worldCapMicroUsd:4000000,automaticBudgetExtension:false});
  Object.assign(f.environment, { LOCAL_PATCH_SPARE_SPOTS: 'v1' });
  expect((await health()).body.visualReview.detectivePlayerArtNewDrafts).toEqual({
    spareSetting: 'v1', catalog: 'original', completion: 'first-refused-spare', prospectiveOnly: true,
  });
  Object.assign(f.environment, { DETECTIVES_WINDOW_RELEASE: 'v3', LOCAL_PATCH_SPARE_SPOTS: 'v3' });
  expect((await health()).body.visualReview.detectivePlayerArtNewDrafts).toEqual({
    spareSetting: 'v3', catalog: 'board-spares/v3', completion: 'finish-independent-work/v1', prospectiveOnly: true,
  });
  expect(await health()).toMatchObject({ status: 200, body: { visualReview: { detectivesNewGames: {
    sourceBodyManifestSha256: JOURNEY_FOOTWEAR_BODY_SHA256,
    journeyWindowRelease: { version: 'journey-window-release/v3', manifestSha256: JOURNEY_FOOTWEAR_SHA256, prospectiveOnly: true },
  } } } });
  f.environment.DETECTIVES_WINDOW_RELEASE = 'v2';
  Object.assign(f.environment, { LOCAL_PATCH_SPARE_SPOTS: 'v1' });
  expect(await health()).toMatchObject({ status: 200, body: { visualReview: { detectivesNewGames: {
    sourceBodyManifestSha256: JOURNEY_WINDOW_SLEEVE_BODY_SHA256,
    journeyWindowRelease: { version: 'journey-window-release/v2', manifestSha256: JOURNEY_WINDOW_MANIFEST_SHA256, prospectiveOnly: true },
  } } } });
  Object.assign(f.environment, { APP_ENV: 'production', ENGINE_RELEASE: 'launch-v1', LOCAL_PATCH_IDENTITY_SOURCE: 'face-crop-v1' });
  expect(await health()).toMatchObject({ status: 200, body: { visualReview: { detectivesNewGames: {
    journeyWindowRelease: { version: 'journey-window-release/v2' },
  } } } });
  f.environment.STORAGE_PROVIDER = 'local';
  expect((await health()).status).toBe(503);
 });
 it.each([{APP_ENV:'production'},{LOCAL_PATCH_IDENTITY_SOURCE:'legacy'},{LOCAL_PATCH_LEAN:'off'},{STORAGE_PROVIDER:'local'}])('fails health when the window flag cannot enroll drafts: %j',async change=>{
  Object.assign(f.environment,{LOCAL_PATCH_LEAN:'lean-v1',LOCAL_PATCH_IDENTITY_SOURCE:'full-source-v1',DETECTIVES_WINDOW_RELEASE:'v1'},change);
  expect((await health()).status).toBe(503);
 });
 it('identifies one combined SOL LOW answer and the ordinary 4m cap for qualified new Detectives',async()=>{
  Object.assign(f.environment,{LOCAL_PATCH_LEAN:'lean-v1',LOCAL_PATCH_IDENTITY_SOURCE:'full-source-v1'});
  expect((await health()).body.visualReview.detectivesNewGames).toMatchObject({version:'detectives-operational/v1',reviewMode:'single-sol-medium/v1',model:'gpt-6.1-sol',effort:'medium',birthReviewMode:'single-sol-low/v1',birthEffort:'low',nativeHeadReturnEvidence:true,oneUsableAssessmentPerImage:true,normalImageAttemptLimit:3,worldCapMicroUsd:4000000,automaticBudgetExtension:false});
  // world-cost-rule/v1 beside it: new Explorer and Detective drafts stop and hold at six dollars.
  const rule={version:'world-cost-rule/v1',targetMicroUsd:4000000,alertAboveMicroUsd:5000000,ceilingMicroUsd:6000000,ceilingOutcome:'hold'};
  const body=(await health()).body.visualReview;
  expect(body.detectivesNewGames.worldCostRule).toEqual(rule);expect(body.explorersNewGames.worldCostRule).toEqual(rule);
 });
 it('advertises the inclusive Kingdom ceiling only for qualified real Sunburst drafts', async () => {
  Object.assign(f.environment, { LOCAL_PATCH_PAINTER: 'sunburst-v1', LOCAL_PATCH_QUALITY_CHANNEL: 'sync',
    LOCAL_PATCH_LEAN: 'lean-v1', LOCAL_PATCH_IDENTITY_SOURCE: 'full-source-v1', DETECTIVES_WINDOW_RELEASE: 'v1' });
  const real = (await health()).body.visualReview.detectivesNewGames;
  expect(real.kingdomGenerationRelease).toMatchObject({ version: 'kingdom-generation/v1', world: 'kingdom', prospectiveOnly: true,
    paintAhead: 1, flexOverloadCooldownMs: 600_000, worldCapMicroUsd: 4_000_000,
    includesUnknownReservations: true, automaticBudgetExtension: false });
  expect(real.journeyWindowRelease.manifestSha256).toBe(JOURNEY_WINDOW_MANIFEST_SHA256);
  Object.assign(f.environment, { KINGDOM_GENERATION_RELEASE: 'v2' });
  const versioned = (await health()).body.visualReview.detectivesNewGames;
  expect(versioned.kingdomGenerationRelease).toMatchObject({ version: 'kingdom-generation/v2',
    windowsSha256: KINGDOM_GENERATION_WINDOWS_V2_SHA256, stopFlexAfterOverload: true, worldCapMicroUsd: 4_000_000 });
  expect(versioned.journeyWindowRelease).toEqual(real.journeyWindowRelease);
  Object.assign(f.environment, { KINGDOM_GENERATION_RELEASE: 'v3' });
  const compact = (await health()).body.visualReview.detectivesNewGames;
  expect(compact.kingdomGenerationRelease).toMatchObject({ version: 'kingdom-generation/v3', initialTier: 'default',
    reviewEvidence: 'kingdom-native-compact/v1', worldCapMicroUsd: 4_000_000, includesUnknownReservations: true, automaticBudgetExtension: false });
  expect(compact.journeyWindowRelease).toEqual(real.journeyWindowRelease);
  Object.assign(f.environment, { KINGDOM_GENERATION_RELEASE: 'v4' });
  const playability = (await health()).body.visualReview.detectivesNewGames;
  expect(playability.kingdomGenerationRelease).toEqual({ ...compact.kingdomGenerationRelease,
    version: 'kingdom-generation/v4', reviewEvidence: 'kingdom-native-compact/v2' });
  expect(playability.journeyWindowRelease).toEqual(real.journeyWindowRelease);
  Object.assign(f.environment, { QA_WIZARD_MOCK: 'on' });
  expect((await health()).body.visualReview.detectivesNewGames.kingdomGenerationRelease).toBeUndefined();
 });
 it.each([{APP_ENV:'production'},{LOCAL_PATCH_IDENTITY_SOURCE:'legacy'},{LOCAL_PATCH_LEAN:'off'},{STORAGE_PROVIDER:'local'}])('does not advertise the new Detective policy in an unqualified deployment: %j',async change=>{
  Object.assign(f.environment,{LOCAL_PATCH_LEAN:'lean-v1',LOCAL_PATCH_IDENTITY_SOURCE:'full-source-v1'},change);
  expect((await health()).body.visualReview.detectivesNewGames).toBeNull();
 });
});

import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { IDENTITY_FEATURES, SHEET_CHECKS, SOFT_IDENTITY_CONTRACTS, SOFT_IDENTITY_GATE_VERSION, SOFT_IDENTITY_RESPONSE_FORMAT, softIdentityPrompt, type SoftIdentityReview } from "../../../domain/generation/identity-sheet-decision";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { identityGateReceiptSchema, identityGateReceiptOf, identityReceiptReadyForPublication, validateIdentityGateBill } from "../board-wizard-identity-gate";
import { readIdentityReviewPolicy } from "../identity-source-release";
import { runGenerationPipeline } from "../pipeline";
import { qaTrialStopped } from "../qa-trial-stop";
import { syntheticImage26Wire } from "./image26-complete-wire";

afterEach(() => { vi.restoreAllMocks(); });

const answer = (glasses: "same" | "different", croppedHair: boolean) => JSON.stringify({
  sourcePhoto: { visibility: "clear", note: "Synthetic routing only." },
  features: Object.fromEntries(IDENTITY_FEATURES.map(f => [f, { source: "synthetic " + f, sheet: "synthetic " + f, match: f === "glasses" ? glasses : croppedHair && f === "hairLength" ? "unsure" : "same" }])),
  checks: Object.fromEntries(SHEET_CHECKS.map(k => [k, { severity: "none", note: "synthetic " + k }])),
  fixes: glasses === "different" ? ["Remove the glasses: the photograph shows none."] : [], reason: "Synthetic routing only.",
});

/** A QA synthetic face trial pinned to soft-v1: the real pipeline, signed seats, ledger and transport
 * adapters. Only the provider is simulated. approveAt = the sheet whose review approves, or null. */
async function exercise(version: 12 | 13, approveAt: 1 | 3 | null, review: SoftIdentityReview = "soft-v1") {
  const contract = SOFT_IDENTITY_CONTRACTS[review];
  state.face = true; state.review = review;
  const source = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } }).png().toBuffer();
  const { gameId, claim } = await prepare(source, version === 13 ? "kingdom" : "journey", version === 13);
  expect(await readIdentityReviewPolicy(db, gameId)).toBe(review);
  const wire = syntheticImage26Wire(version);
  const prompts: string[] = [];
  let images = 0;
  const send = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith("/images/edits")) { images++; return wire.send(url, init); }
    if (!String(url).endsWith("/chat/completions") || init?.method !== "POST") throw Error("Unexpected provider operation");
    const body = JSON.parse(String(init.body));
    const [question, ...pictures] = body.messages[0].content;
    prompts.push(question.text);
    // Exactly the production soft question, its schema and the existing Sol HIGH transport settings.
    expect(question.text).toBe(softIdentityPrompt(8, "face-crop", contract.policy));
    expect(body.response_format).toEqual(SOFT_IDENTITY_RESPONSE_FORMAT);
    expect([body.model, body.reasoning_effort, body.max_completion_tokens, body.store, body.service_tier]).toEqual(["gpt-6.1-sol", "high", 6500, false, "default"]);
    expect(pictures).toHaveLength(3);
    return Response.json({ model: body.model, usage: { prompt_tokens: 2000, completion_tokens: 400 },
      choices: [{ finish_reason: "stop", message: { content: answer(images === approveAt ? "same" : "different", review === "soft-v2") } }] },
      { headers: { "x-request-id": "req_synthetic_soft_trial_" + prompts.length } });
  });
  vi.stubGlobal("fetch", send);
  const where = { id: claim.jobId };
  await db.game.update({ where: { id: gameId }, data: { status: "PAID" } });
  await db.generationJob.update({ where, data: { status: "QUEUED", attempts: 0, currentStep: null } });
  const tick = async () => {
    const ctx = { ...c, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) };
    await runGenerationPipeline(ctx, gameId, { hardDeadlineAt: Date.now() + 290_000 });
    return db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
  };
  let game = await tick();
  for (let i = 0; i < 7 && game.status === "AVATAR_GENERATING"; i++) game = await tick();
  const job = await db.generationJob.findUniqueOrThrow({ where });
  const sheets = approveAt ?? 4;
  expect({ images, reviews: prompts.length, status: game.status, error: game.lastError, jobError: job.lastError })
    .toMatchObject({ images: sheets, reviews: sheets, status: approveAt ? "TARGETS_GENERATING" : "MANUAL_REVIEW" });
  expect(send).toHaveBeenCalledTimes(images + prompts.length);
  expect(wire.stats().errors).toEqual([]);
  // Three and four consecutive likeness failures: the strict trial would switch to the split
  // fictional-character questions here. Under soft-v1 they never exist.
  for (const text of prompts) expect(text).not.toMatch(/IDENTITY26_DIRECT|fictional|synthetic design/i);
  const world = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(c);
  const rows = JSON.parse((await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: world } })).snapshotJson).requests;
  expect(rows).toHaveLength(images + prompts.length);
  expect(rows.every((r: { state: string }) => r.state === "settled")).toBe(true);
  expect(rows.filter((r: { requestKey: string }) => r.requestKey.startsWith("wizard:identity-direct-"))).toEqual([]);
  expect(rows.filter((r: { scope: string }) => r.scope === "identity").map((r: { requestKey: string }) => r.requestKey))
    .toEqual(Array.from({ length: sheets }, (_, i) => "wizard:identity:" + (i + 1)));
  expect(await budget.audit(world)).toMatchObject({ held: false, pendingRequestKeys: [], unknownRequestKeys: [] });
  const receipt = await identityGateReceiptOf(db, game.childProfile!.identityAssetId!);
  expect(receipt).toMatchObject({ version: contract.gateVersion, soft: { attempt: sheets, policy: contract.policy }, imageHashes: expect.any(Array) });
  expect(receipt!.imageHashes).toHaveLength(3);
  expect(receipt!.direct).toBeUndefined();
  if (review === "soft-v2") {
    expect(receipt!.soft?.decision.findings).toContain("identity:hairLength:uncertainty-tolerated");
    expect(identityGateReceiptSchema.safeParse({ ...receipt, version: SOFT_IDENTITY_GATE_VERSION }).success).toBe(false);
  }
  await validateIdentityGateBill(budget, gameId, receipt!);
  expect(identityReceiptReadyForPublication(receipt, version)).toBe(!!approveAt);
  if (approveAt) {
    expect(receipt).toMatchObject({ approved: true, soft: { decision: { kind: "approve" } }, automaticSelection: { reason: "soft-decision" } });
    expect(await qaTrialStopped(db, state.trial, gameId)).toBe(false);
  } else {
    expect(receipt).toMatchObject({ approved: false, soft: { decision: { kind: "hold", cause: "attempt-limit" } } });
    expect(job).toMatchObject({ status: "DONE", lastError: "board-wizard: identity-attempt-limit" });
    expect(JSON.parse(job.stepsJson).boardWizardIdentity).toMatchObject({ state: "held", reason: "identity-attempt-limit" });
    expect(await qaTrialStopped(db, state.trial, gameId)).toBe(true);
    const sent = send.mock.calls.length;
    await tick();
    expect(send).toHaveBeenCalledTimes(sent);
    expect(await budget.readRequest(world, "wizard:identity:5")).toBeNull();
  }
}

it("a soft-v2 QA trial approves its first sheet even when the exact hair ends are outside the crop", async () => {
  await exercise(12, 1, "soft-v2");
}, 120_000);

it("a soft-v1 QA trial approves its first sheet with the production question", async () => {
  await exercise(12, 1);
}, 120_000);

it("a soft-v1 QA trial repaints a clear mismatch twice and approves the third sheet, never asking a split question", async () => {
  await exercise(13, 3);
}, 120_000);

it("a soft-v1 QA trial holds after four mismatched sheets and stops spending, with no fictional-character fallback", async () => {
  await exercise(12, null);
}, 120_000);

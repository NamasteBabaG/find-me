import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { directIdentityPrompts26, identityRecovery26, syntheticDirectPrompts26 } from "../../../domain/generation/identity-recovery26";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { identityGateReceiptOf, identityReceiptReadyForPublication, validateIdentityGateBill } from "../board-wizard-identity-gate";
import { runGenerationPipeline } from "../pipeline";
import { qaTrialStopped } from "../qa-trial-stop";
import { sha256Bytes } from "../fixed-sprite";
import { syntheticImage26Wire } from "./image26-complete-wire";

afterEach(() => { vi.restoreAllMocks(); });

it("switches once on three consecutive explicit likeness failures and counts a missing first sheet", () => {
  expect(identityRecovery26(1, ["fail", "uncertain", "fail", "fail"])).toEqual({ attempt: 5, direct: false, exhausted: false });
  expect(identityRecovery26(2, ["fail", "fail", "fail", "pass"])).toEqual({ attempt: 6, direct: true, exhausted: false });
  expect(identityRecovery26(2, ["pass", "pass", "pass", "pass", "pass"]).exhausted).toBe(true);
});

it("pins the two calibrated questions and preserves the original paid questions", () => {
  const digest = (value: ReturnType<typeof directIdentityPrompts26>) => sha256Bytes(Buffer.from(JSON.stringify(value)));
  expect(digest(directIdentityPrompts26(8))).toBe("ad8fb711b698d8f09de8b2d8c9a3b9b6ed3b3e0a4ff6504c773b3cc5d4471f05");
  expect(digest(syntheticDirectPrompts26(8))).toBe("ef5fdc5dcf60c94418d2ca63d0b66c039e34635aa464fc399a8037b3da5ba962");
  expect(syntheticDirectPrompts26(6).likeness).toContain("stated age of 6 years");
  expect(syntheticDirectPrompts26(6).style).toBe(syntheticDirectPrompts26(8).style);
});

// Use real signed synthetic seats, payment proof, claims, storage, world
// accounting and product transport adapters. Only the provider is simulated.
async function exercise(version: 12 | 13, approveAt: 5 | 6 | null, interruption = false, malformedStyle = false) {
  state.face = true;
  const source = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#89aaaa" } }).png().toBuffer();
  const { gameId, claim } = await prepare(source, version === 13 ? "kingdom" : "journey", version === 13);
  const wire = syntheticImage26Wire(version);
  const trace: { attempt: number; role: string; evidence: string[]; settings: unknown[] }[] = [];
  const repairs: boolean[] = [];
  let images = 0, offset = 0;
  const realNow = Date.now;
  if (interruption) vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
  const send = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith("/images/edits")) {
      images++;
      repairs.push(init?.body instanceof FormData && String(init.body.get("prompt")).includes("Rebuild directly from Image 1"));
      return wire.send(url, init);
    }
    if (!String(url).endsWith("/chat/completions") || init?.method !== "POST") throw Error("Unexpected provider operation");
    const body = JSON.parse(String(init.body));
    const [question, ...pictures] = body.messages[0].content;
    const role = question.text.startsWith("IDENTITY26_DIRECT_LIKENESS_V2_SYNTHETIC") ? "likeness"
      : question.text.startsWith("IDENTITY26_DIRECT_STYLE_V2") ? "style"
      : question.text.includes("preferredCandidate") ? "pair" : "initial";
    trace.push({ attempt: images, role, evidence: pictures.map((item: { image_url: { url: string } }) => sha256Bytes(Buffer.from(item.image_url.url))),
      settings: [body.model, body.reasoning_effort, body.max_completion_tokens, body.store] });
    if (interruption && role === "likeness" && images === 4) offset = 100_000;
    const likeness = { identity: images === approveAt || ((approveAt || malformedStyle) && images === 4) ? "pass" : "fail", age: "pass",
      sourceFaceVisible: "pass", viewConsistency: "pass" };
    // A style failure after the strategy changes must remain a failure even
    // with a perfect likeness, and cannot restore first-candidate comparison.
    if (role === "likeness") {
      expect(question.text).toContain("Completely disregard clothing, costume, accessories");
      expect(question.text).not.toContain("facialVolume");
    }
    if (role === "style") expect(question.text).toContain("facialVolume");
    const style = { facialVolume: "pass", paintedStyle: approveAt && images === 4 ? "fail" : "pass", sheetLayout: "pass" };
    const checks = role === "likeness" ? likeness : role === "style" ? style : { ...likeness, ...style };
    const answer = { checks, reason: "Synthetic routing only", ...(role === "pair" ? { preferredCandidate: "second" } : {}) };
    return Response.json({ model: body.model, usage: { prompt_tokens: 2000, completion_tokens: 400 },
      choices: [{ finish_reason: "stop", message: { content: malformedStyle && role === "style" ?
        JSON.stringify(answer).replace('"paintedStyle":"pass"', '"paintedStyle":"fail","paintedStyle":"pass"') : JSON.stringify(answer) } }] },
      { headers: { "x-request-id": "req_synthetic_judge_" + trace.length } });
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
  const turns = [];
  for (let i = 0; i < 7 && game.status === "AVATAR_GENERATING"; i++) {
    turns.push(trace.at(-1)?.role);
    game = await tick();
  }
  const job = await db.generationJob.findUniqueOrThrow({ where });
  const target = malformedStyle ? 4 : approveAt ?? 6;
  expect({ images, error: game.lastError, jobError: job.lastError, status: game.status, roles: trace.map(t => t.role) })
    .toMatchObject({ images: target, status: approveAt ? "TARGETS_GENERATING" : "MANUAL_REVIEW", roles: [
      "initial", "pair", "pair", ...Array.from({ length: target - 3 }, () => ["likeness", "style"]).flat()] });
  expect(send).toHaveBeenCalledTimes(images + trace.length);
  expect(repairs).toEqual(Array.from({ length: images }, (_, i) => i >= 3));
  expect(wire.stats().errors).toEqual([]);
  if (interruption) expect(turns).toContain("likeness");
  for (const [index, entry] of trace.entries()) {
    expect(entry.settings).toEqual(["gpt-6.1-sol", "high", 6500, false]);
    if (entry.role === "style") {
      expect(entry.evidence).toEqual(trace[index - 1]!.evidence.slice(1));
    } else {
      expect(entry.evidence).toHaveLength(entry.role === "pair" ? 4 : 3);
      expect(entry.evidence[0]).toBe(trace[0]!.evidence[0]);
      if (entry.role === "likeness") expect(entry.evidence).not.toContain(trace[0]!.evidence[1]);
    }
  }
  const world = boardWizardWorldId(gameId);
  const budget = boardWizardBudgetOf(c);
  const ledger = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: world } });
  const rows = JSON.parse(ledger.snapshotJson).requests;
  expect(rows).toHaveLength(images + trace.length);
  expect(rows.every((r: { state: string }) => r.state === "settled")).toBe(true);
  expect(rows.filter((r: { requestKey: string }) => r.requestKey.startsWith("wizard:identity-direct-")))
    .toEqual(Array.from({ length: 2 * (target - 3) }, () => expect.objectContaining({ reserveMicroUsd: 400_000, scope: "judge" })));
  expect(new Set(rows.map((r: { evidence: { providerRequestId: string } }) => r.evidence.providerRequestId)).size).toBe(rows.length);
  expect(await budget.audit(world)).toMatchObject({ held: false, pendingRequestKeys: [], unknownRequestKeys: [] });
  const receipt = await identityGateReceiptOf(db, game.childProfile!.identityAssetId!);
  expect(receipt?.direct).toMatchObject({ attempt: target, contentVersion: version, policy: "identity-direct-synthetic/v2" });
  expect(identityReceiptReadyForPublication(receipt, version)).toBe(!!approveAt);
  await validateIdentityGateBill(budget, gameId, receipt!);
  if (approveAt) {
    expect(receipt?.automaticSelection).toMatchObject({ reason: "direct-repair", candidates: [game.childProfile!.identityAssetId] });
    expect(identityReceiptReadyForPublication({ ...receipt, direct: undefined }, version)).toBe(false);
    expect(identityReceiptReadyForPublication({ ...receipt, direct: { ...receipt!.direct, style: undefined } }, version)).toBe(false);
    expect(identityReceiptReadyForPublication({ ...receipt, checks: { ...receipt!.checks, paintedStyle: "fail" } }, version)).toBe(false);
    expect(identityReceiptReadyForPublication({ ...receipt, direct: { ...receipt!.direct, attempt: 4 } }, version)).toBe(false);
    expect(identityReceiptReadyForPublication({ ...receipt, direct: { ...receipt!.direct, policy: "identity-direct-split/v1" } }, version)).toBe(false);
    expect(identityReceiptReadyForPublication({ ...receipt, checks: { ...receipt!.checks, facialVolume: "uncertain" } }, version)).toBe(false);
    const changedBill = structuredClone(receipt!);
    changedBill.direct!.style!.costMicroUsd++;
    await expect(validateIdentityGateBill(budget, gameId, changedBill)).rejects.toThrow("Direct style billing");
    expect(await qaTrialStopped(db, state.trial, gameId)).toBe(false);
  } else {
    const reason = malformedStyle ? "unresolved-identity" : "identity-attempt-limit";
    expect(job).toMatchObject({ status: "DONE", lastError: "board-wizard: " + reason });
    expect(JSON.parse(job.stepsJson).boardWizardIdentity).toMatchObject({ state: "held", reason });
    if (malformedStyle) expect(receipt).toMatchObject({ checks: null, direct: { style: { outcome: { state: "json-invalid" } } } });
    expect(await qaTrialStopped(db, state.trial, gameId)).toBe(true);
    expect(await qaTrialStopped(db, state.trial, "unrelated")).toBe(false);
    const sent = send.mock.calls.length;
    await tick();
    expect(send).toHaveBeenCalledTimes(sent);
    expect(await budget.readRequest(world, "wizard:identity:" + (target + 1))).toBeNull();
  }
}

it("resumes a paid split answer without duplicating it, then approves on attempt five", async () => {
  await exercise(12, 5, true);
}, 120_000);

it("holds after six failed sheets and durably stops just this game", async () => {
  await exercise(13, null);
}, 120_000);

it("allows a genuine pass on the sixth and final candidate", async () => {
  await exercise(13, 6);
}, 120_000);

it("holds an ambiguous paid style answer without a replacement, even with a passing likeness", async () => {
  await exercise(12, null, false, true);
}, 120_000);

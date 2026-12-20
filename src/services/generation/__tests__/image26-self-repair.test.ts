import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { maskForHide } from "../../../domain/scene/local-patch-hides";
import { sourcePlacementRecoveryGeometryAllowed } from "../../../domain/scene/source-placement-release";
import { LOCAL_PATCH_SUNBURST_IMAGE_POLICY, localPatchRenderPolicySha256 } from "../../../infra/generation/openai-local-patch";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { generateBoardWizardIdentity } from "../board-wizard-identity-lifecycle";
import { sha256Bytes } from "../fixed-sprite";
import { enrollLeanWorld } from "../lean-enrollment";
import { LOCAL_PATCH_PROVIDER } from "../local-patch-hide";
import { LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION } from "../local-patch-prompt";
import { localPatchPainterForGame } from "../local-patch-world";
import * as identityGate from "../board-wizard-identity-gate";
import { subjectUpgradeOf } from "../subject-enrollment";
import { LocalPatchRetainedPurchaseStore } from "../local-patch-lifecycle";
import { expectedAuthoredLocalPatchReturn } from "../local-patch-authored-return";
import * as diagnosis from "../local-patch-integration-diagnosis";
import { RETAINED_RENDER_VERSION } from "../local-patch-render";
import { runLocalPatchSelfRepair, type SelfRepairWire } from "../local-patch-self-repair";
import { purchaseOnce } from "../paid-operation";
import { resolveLocalPatchBoardsForGame, sourcePlacementForHide } from "../source-placement-release";
import { bill, reply } from "./local-patch-fixtures";

// The fixture's synthetic sheet bypasses only the unrelated visual likeness verdict.
vi.mock("../board-wizard-identity-gate", async importOriginal => ({
  ...await importOriginal<typeof import("../board-wizard-identity-gate")>(), requireBoardWizardIdentityApproval: async () => ({}),
}));
const png = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();

async function setup(version: 12 | 13, realAdapterWorld?: "journey" | "kingdom") {
  state.face = !!realAdapterWorld;
  const source = await png(384, 384, "#346532");
  const f = await prepare(source, realAdapterWorld ?? "journey", version === 13);
  const { gameId, claim } = f;
  const unused = vi.fn(async () => { throw Error("No provider allowed"); });
  const ctx = { ...c, backgroundReview: { namespace: "openai:find-me-existing", create: unused, retrieve: unused, cancel: unused } };
  expect(await generateBoardWizardIdentity(ctx, claim, { reserve: f.reserve, attempt: 1, provenance: f.provenance,
    model: f.dispatch.model, generate: async () => {
      await f.dispatch.input.beforeImageSend!({ sourceSha256: f.provenance.photoSha256, ageYears: 8,
        crop: { x: .25, y: .25, w: .5, h: .5 }, atlasSha256: f.provenance.style.atlasSha256,
        catalogSha256: f.provenance.style.catalogSha256, repair: false });
      return { model: IMAGE26, costMicroUsd: 3805, costCents: .3805, providerRequestId: "req_identity_" + gameId,
        usage: { textInputTokens: 1, imageInputTokens: 100, inputTokens: 101, outputTokens: 100, totalTokens: 201 },
        sheetPng: f.sheet, sheetWidth: 1024, sheetHeight: 1024, durationMs: 10, attempts: 1,
        avatarPng: await sharp(f.sheet).resize(512, 512).png().toBuffer(), avatarWidth: 512, avatarHeight: 512 };
    } })).toBe(true);
  await db.game.update({ where: { id: gameId }, data: { status: "TARGETS_GENERATING" } });
  await db.generationJob.update({ where: { id: claim.jobId }, data: { currentStep: "local-patch" } });
  expect(await enrollLeanWorld(ctx, gameId, async () => {})).toEqual({ state: "enrolled" });
  if (realAdapterWorld) {
    const subject = await subjectUpgradeOf(db, gameId);
    vi.spyOn(identityGate, "identityGateReceiptOf").mockResolvedValue({
      approved: true, sheetSha256: subject!.identitySha256, provenance: f.provenance,
    } as identityGate.IdentityGateReceipt);
  }
  const placement = await resolveLocalPatchBoardsForGame(db, gameId, version);
  const scene = await db.gameScene.findFirstOrThrow({ where: { gameId, orderIndex: 4 } });
  const board = placement.boards.find(b => b.board === scene.sceneSlug)!;
  const hide = board.hides[0]!, initial = maskForHide(hide);
  const authoredReturn = expectedAuthoredLocalPatchReturn(board, hide, version, placement);
  const left = initial.left + Math.floor(initial.width / 2) - 24, top = initial.top + Math.floor(initial.height / 2) - 36;
  const key = hide.id + ":" + hide.pose + ":render:1";
  const decision = { cause: "paint-style", explanation: "The original surface has portrait lighting.",
    action: "restyle-retained", sourceKey: key, returnWindow: authoredReturn?.local ?? { left: left - 20, top: top - 20, width: 88, height: 112 },
    protectedCore: { left, top, width: 48, height: 72 }, faceRect: { left, top, width: 36, height: 36 } };
  if (authoredReturn) {
    expect(authoredReturn.sourcePlacement!.manifestSha256).toBe(placement.manifestSha256);
    expect(sourcePlacementRecoveryGeometryAllowed(sourcePlacementForHide(placement, hide.id)!, { crop: authoredReturn.crop,
      child: decision.protectedCore, returnRect: decision.returnWindow })).toBe(true);
  }
  const target = await db.targetInstance.create({ data: { id: "target-" + gameId, gameSceneId: scene.id, targetId: hide.targetId,
    targetType: "child", slotAId: "a", slotBId: "b" } });
  const row = await db.targetVariantAsset.create({ data: { id: "variant-" + gameId, targetInstanceId: target.id,
    ...(realAdapterWorld ? { promptVersion: LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION } : {}),
    variant: "A", slotId: "a", status: "FAILED", provider: LOCAL_PATCH_PROVIDER, attempts: 2, judgeJson: "{}" } });
  const ledger = boardWizardBudgetOf(ctx), worldId = boardWizardWorldId(gameId);
  const store = new LocalPatchRetainedPurchaseStore(ctx, gameId, ledger);
  const raw = await png(512, 768, "#996544");
  const art = await png(authoredReturn?.source.width ?? 3840, authoredReturn?.source.height ?? 2160, "#aaccbb");
  await purchaseOnce({ ledger, store }, { worldId, requestKey: key, scope: "image", operationFingerprint: sha256Bytes(raw),
    reserveMicroUsd: 150_000, buy: async () => ({ bytes: Buffer.from(JSON.stringify({ version: RETAINED_RENDER_VERSION,
      rejected: null, bytesBase64: raw.toString("base64"), authoredReturn })), evidence: { ...bill("req_paint_" + gameId), model: IMAGE26 } }) });
  const diagnose = vi.fn(async (_wire: SelfRepairWire) => reply({ requestId: "req_diagnosis_" + gameId, raw: JSON.stringify(decision) }));
  const painter = realAdapterWorld ? await localPatchPainterForGame(ctx, gameId, version) : null;
  if (realAdapterWorld) expect(painter).toBeTruthy();
  const run = () => runLocalPatchSelfRepair(ctx, { gameId, sceneId: scene.id, board, hide }, {
    ...(painter ? { render: painter.render, apiKey: painter.apiKey } : { diagnose, render: unused }),
    readBoardArt: async () => art, renderPolicySha256: localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY),
    fence: async () => {} });
  const where = { id: row.id };
  const read = async () => {
    const current = await db.targetVariantAsset.findUniqueOrThrow({ where });
    return { state: JSON.parse(current.judgeJson!).selfRepair, cost: current.costCents };
  };
  const write = (selfRepair: unknown, costCents?: number) => db.targetVariantAsset.update({ where, data: {
    judgeJson: JSON.stringify({ selfRepair }), ...(costCents === undefined ? {} : { costCents }) } });
  await run();
  const frozen = (await read()).state;
  expect(frozen.phase).toBe("diagnosing");
  const audit = () => ledger.audit(worldId);
  return { run, read, write, frozen, audit, unused, diagnose, decision, gameId, source };
}

it.each([["journey", 12], ["journey", 13], ["kingdom", 12], ["kingdom", 13]] as const)(
  "dispatches only an authorized diagnosis and a 2.6 redraw for %s v%i", async (world, version) => {
    const blocked = fetch;
    try {
      const t = await setup(version, world);
      const painted = await png(768, 1152, "#ebeafa");
      const answer = { ...t.decision, action: "redraw-with-new-placement", cause: "drawing-defect" };
      const wire = vi.fn<typeof fetch>(async (url) => {
        if (String(url) === "https://api.openai.com/v1/chat/completions")
          return Response.json({ model: "gpt-5.6-sol", service_tier: "default", usage: { prompt_tokens: 1000, completion_tokens: 600 },
            choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }] },
          { headers: { "x-request-id": "req_diagnosis_" + t.gameId } });
        if (String(url) !== "https://api.openai.com/v1/images/edits") throw Error("Unexpected transport");
        return Response.json({ model: IMAGE26, quality: "high", complexity: "low",
          usage: { input_tokens: 30, output_tokens: 196, total_tokens: 226, input_tokens_details: { text_tokens: 10, image_tokens: 20 } },
          data: [{ b64_json: painted.toString("base64") }] }, { headers: { "x-request-id": "req_retry_" + t.gameId } });
      });
      vi.stubGlobal("fetch", wire);
      for (let i = 0; i < 3 && !wire.mock.calls.length; i++) await t.run();
      expect(wire).toHaveBeenCalledTimes(1);
      const diagnostic = JSON.parse(String(wire.mock.calls[0]![1]!.body));
      expect(diagnostic).toMatchObject({ store: false, model: "gpt-5.6-sol", reasoning_effort: "medium", max_completion_tokens: 4000 });
      expect(JSON.stringify(diagnostic)).not.toContain(t.source.toString("base64"));
      const plan = (await t.read()).state;
      expect(plan.phase, plan.feedback).toBe("applying");
      await t.run();
      expect(wire).toHaveBeenCalledTimes(2);
      const edit = wire.mock.calls[1]![1]!.body as FormData;
      expect(edit.get("model")).toBe(IMAGE26);
      expect(edit.get("quality")).toBe("high");
      const images = edit.getAll("image[]") as File[];
      const face = images.find(i => i.name === "reference-1.png");
      expect(face).toBeTruthy();
      expect(Buffer.from(await face!.arrayBuffer()).equals(t.source)).toBe(false);
      expect((await t.audit()).unknownRequestKeys).toHaveLength(0);
      expect(t.diagnose).not.toHaveBeenCalled();
      expect(t.unused).not.toHaveBeenCalled();
    } finally { vi.stubGlobal("fetch", blocked); vi.restoreAllMocks(); }
  }, 90_000);

it("limits a new photo-backed diagnosis and rejects an unsupported reply without painting", async () => {
  const t = await setup(12);
  for (let i = 0; i < 3 && !t.diagnose.mock.calls.length; i++) await t.run();
  const prompt = t.diagnose.mock.calls[0]![0].prompt;
  expect(prompt).not.toContain("restyle-retained");
  expect(prompt).toContain('"action":"recompose-retained|redraw-with-new-placement"');
  const current = await t.read();
  expect(current.state, current.state.feedback).toMatchObject({ phase: "rejected", decision: t.decision, subjectV2Cycles: 1 });
  expect(t.unused).not.toHaveBeenCalled();
}, 30_000);

it("authenticates a saved paid surface diagnosis and never rebuys or converts it", async () => {
  const t = await setup(13);
  // Recreate the original question under the old prompt, keeping real retained bytes and charges.
  const prompt = diagnosis.integrationDiagnosisPrompt;
  const old = vi.spyOn(diagnosis, "integrationDiagnosisPrompt").mockImplementation(input => prompt({ ...input, photoBackedOnly: false }));
  try { await t.run(); } finally { old.mockRestore(); }
  expect(t.diagnose.mock.calls[0]![0].prompt).toContain("restyle-retained");
  const paid = await t.read(), original = await t.audit();
  expect(paid.state.decision, paid.state.feedback).toEqual(t.decision);
  // A crash after provider retention, before checkpointing, must replay the historical prompt for free.
  await t.write(t.frozen, 0);
  await t.run();
  expect(await t.read()).toEqual(paid);
  const saved = { ...paid.state, phase: "applying", history: t.frozen.history, feedback: t.frozen.feedback };
  await t.write({ ...saved, cycle: 2 });
  await expect(t.run()).rejects.toThrow(/lacks clean paid evidence/);
  await t.write({ ...saved, feedback: "different question" });
  await expect(t.run()).rejects.toThrow(/diagnosis inputs changed/);
  await t.write({ ...saved, decision: { ...saved.decision, explanation: "An altered plan does not match." } });
  await expect(t.run()).rejects.toThrow(/differs from the paid diagnosis/);
  await t.write(saved);
  const photo = { key: "private/photo-" + t.gameId + ".jpg" };
  const source = await db.fileBlob.findUniqueOrThrow({ where: photo });
  await db.fileBlob.update({ where: photo, data: { data: new Uint8Array([1, 2, 3]) } });
  await expect(t.run()).rejects.toThrow(/pinned subject/);
  await db.fileBlob.update({ where: photo, data: { data: source.data } });
  await t.run();
  const rejected = await t.read();
  expect(rejected.cost).toBe(paid.cost);
  expect(rejected.state).toMatchObject({ phase: "rejected", cycle: 1, decision: t.decision,
    history: [{ cause: "paint-style", result: expect.stringContaining("Surface edits") }] });
  await t.run();
  expect((await t.read()).state).toMatchObject({ phase: "diagnosing", cycle: 2, subjectV2Cycles: 2 });
  expect(t.diagnose).toHaveBeenCalledTimes(1);
  expect(t.unused).not.toHaveBeenCalled();
  expect(await t.audit()).toEqual(original);
}, 30_000);

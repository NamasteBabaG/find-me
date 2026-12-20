import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { beforeAll, expect, it, vi } from "vitest";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { LOCAL_PATCH_PHOTO_REFERENCE_MODE, LOCAL_PATCH_SUNBURST_IMAGE_POLICY, localPatchRenderPolicySha256 } from "../../../infra/generation/openai-local-patch";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { generateBoardWizardIdentity } from "../board-wizard-identity-lifecycle";
import { sha256Bytes } from "../fixed-sprite";
import { subjectUpgradeOf } from "../subject-enrollment";
import { image26EnrollmentOf } from "../image26-enrollment";
import { enrollLeanWorld } from "../lean-enrollment";
import { prepareLocalPatchIdentityReferences } from "../local-patch-identity-reference";
import { subjectDirectionFor } from "../local-patch-subject-review";
import { localPatchPainterForGame } from "../local-patch-world";
import { localPatchPainterAuditId } from "../painter-release";
import * as settings from "../../../lib/env";
import * as identityGate from "../board-wizard-identity-gate";
import { nativeDetailSubjectDirection } from "../native-detail-painter";
import { resolveLocalPatchBoardsForGame } from "../source-placement-release";

let source: Buffer, style: Buffer, mask: Buffer, painted: Buffer;
beforeAll(async () => {
  const png = (width: number, height: number, background: string) =>
    sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();
  source = await png(448, 448, "#8f71b0");
  style = await png(512, 768, "#467087");
  mask = await sharp(style).composite([{ input: await png(144, 256, "#ffffff"), blend: "dest-out" }]).png().toBuffer();
  painted = await png(768, 1152, "#63ae92");
});

it.each([["journey", 12], ["journey", 13], ["kingdom", 12], ["kingdom", 13]] as const)(
  "selects the real %s v%i painter for a photo-backed repair with no legacy fallback", async (world, version) => {
    state.face = true;
    const f = await prepare(source, world, version === 13);
    const unused = vi.fn(async () => { throw Error("Review is outside this synthetic painter test"); });
    const ctx = { ...c, backgroundReview: { namespace: "openai:find-me-existing", create: unused, retrieve: unused, cancel: unused } };
    const { gameId, claim } = f;
    // Let the normal lifecycle bind the fixture's geometric sheet to this exact synthetic photo.
    expect(await generateBoardWizardIdentity(ctx, claim, { reserve: f.reserve, attempt: 1,
      model: f.dispatch.model, provenance: f.provenance, generate: async () => {
        await f.dispatch.input.beforeImageSend!({ sourceSha256: f.provenance.photoSha256,
          crop: { x: .25, y: .25, w: .5, h: .5 }, ageYears: 8,
          atlasSha256: f.provenance.style.atlasSha256, catalogSha256: f.provenance.style.catalogSha256, repair: false });
        return { model: IMAGE26, costMicroUsd: 3805, costCents: .3805, providerRequestId: "req_identity_" + gameId,
          usage: { textInputTokens: 1, imageInputTokens: 100, inputTokens: 101, outputTokens: 100, totalTokens: 201 },
          sheetPng: f.sheet, sheetWidth: 1024, sheetHeight: 1024, durationMs: 10, attempts: 1,
          avatarPng: await sharp(f.sheet).resize(512, 512).png().toBuffer(), avatarWidth: 512, avatarHeight: 512 };
      } })).toBe(true);
    await db.game.update({ where: { id: gameId }, data: { status: "TARGETS_GENERATING" } });
    await db.generationJob.update({ where: { id: claim.jobId }, data: { currentStep: "local-patch" } });
    expect(await image26EnrollmentOf(db, gameId)).toMatchObject({ world, version, model: IMAGE26 });
    const original = await db.asset.findUniqueOrThrow({ where: { id: claim.photoAssetId } });
    const replace = (bytes: Buffer) => db.fileBlob.update({ where: { key: original.storagePath }, data: { data: new Uint8Array(bytes) } });
    const enroll = () => enrollLeanWorld(ctx, gameId, async tx => {
      await tx.generationJob.findFirstOrThrow({ where: { id: claim.jobId, attempts: claim.jobAttempt, status: "RUNNING" } });
    });
    if (world === "journey" && version === 12) {
      state.source += "," + sha256Bytes(style); // another authorized source is not the one this sheet was made from
      await replace(style);
      expect(await enroll()).toMatchObject({ state: "refused" });
      expect(await subjectUpgradeOf(db, gameId)).toBeNull();
      await replace(source);
    }
    expect(await enroll()).toEqual({ state: "enrolled" });
    // This isolated fixture supplies only the approved portrait gate. The
    // regular wizard test runs the real review and all 27 render requests.
    const identity = await subjectUpgradeOf(db, gameId);
    vi.spyOn(identityGate, "identityGateReceiptOf").mockResolvedValue({
      approved: true, sheetSha256: identity!.identitySha256, provenance: f.provenance,
    } as identityGate.IdentityGateReceipt);
    const placement = await resolveLocalPatchBoardsForGame(db, gameId, version);
    const scene = await db.gameScene.findFirstOrThrow({ where: { gameId, orderIndex: 4 } });
    const hide = placement.boards.find(b => b.board === scene.sceneSlug)!.hides[1]!;
    expect(await localPatchPainterForGame(ctx, gameId, version === 12 ? 13 : 12)).toBeNull();
    const trial = state.trial;
    try {
      state.trial = trial + "x";
      expect(await localPatchPainterForGame(ctx, gameId, version)).toBeNull();
      state.trial = "";
      expect(await localPatchPainterForGame(ctx, gameId, version)).toBeNull();
    } finally { state.trial = trial; }
    const painter = (await localPatchPainterForGame(ctx, gameId, version))!;
    expect(painter.renderPolicySha256).toBe(localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY));
    const direction = async () => nativeDetailSubjectDirection(await subjectDirectionFor(ctx, gameId, hide.id, version, null,
      { basePolicySha256: painter.renderPolicySha256, attemptNumber: 3, forceMedium: true, placement }));
    const subject = (await direction())!;
    expect(subject).toMatchObject({ quality: "high", policySha256: painter.renderPolicySha256 });
    const { identityPng } = await prepareLocalPatchIdentityReferences(f.sheet, version);
    const operationFingerprint = sha256Bytes(Buffer.from(JSON.stringify([hide.id, subject.sha256, sha256Bytes(style),
      sha256Bytes(mask), sha256Bytes(identityPng), painter.renderPolicySha256])));
    const request = { worldId: boardWizardWorldId(gameId), requestKey: hide.id + ":" + hide.pose + ":render:3", operationFingerprint,
      prompt: subject.text, stylePng: style, maskPng: mask, identityPng, referenceMode: LOCAL_PATCH_PHOTO_REFERENCE_MODE,
      subjectPhotoPng: subject.photoPng, subjectQuality: subject.quality };
    const send = vi.fn<typeof fetch>(async () => Response.json({ model: IMAGE26, quality: "high", complexity: "low",
      usage: { input_tokens: 30, output_tokens: 196, total_tokens: 226, input_tokens_details: { text_tokens: 10, image_tokens: 20 } },
      data: [{ b64_json: painted.toString("base64") }] }, { headers: { "x-request-id": "req_" + gameId } }));
    vi.stubGlobal("fetch", send);
    await expect(painter.render({ ...request, subjectPhotoPng: undefined })).rejects.toThrow(/photo-backed/);
    await expect(painter.render({ ...request, subjectQuality: "medium" })).rejects.toThrow(/historical/);
    if (painter.sunburstHeadRender)
      await expect(painter.sunburstHeadRender({ ...request, subjectQuality: "low" })).rejects.toThrow(/historical/);
    const ledger = boardWizardBudgetOf(ctx);
    await expect(painter.render(request)).rejects.toThrow(/authority/);
    await ledger.reserve(request.worldId, { requestKey: request.requestKey, scope: "image",
      operationFingerprint, reserveMicroUsd: LOCAL_PATCH_SUNBURST_IMAGE_POLICY.reserveMicroUsd });
    await expect(painter.render({ ...request, operationFingerprint: "e".repeat(64) })).rejects.toThrow(/authority/);
    await expect(painter.render({ ...request, subjectPhotoPng: style })).rejects.toThrow(/authority/);
    if (world === "kingdom" && version === 13) {
      await expect(painter.render({ ...request, identityPng: style })).rejects.toThrow(/authority/);
      const get = ctx.storage.get.bind(ctx.storage);
      const replaceAtSend = vi.spyOn(ctx.storage, "get").mockImplementation(async key => {
        const prior = await get(key);
        if (key === original.storagePath) await replace(style);
        return prior;
      });
      try { await expect(painter.render(request)).rejects.toThrow(/authority/); }
      finally { replaceAtSend.mockRestore(); await replace(source); }
      await db.order.update({ where: { id: gameId }, data: { refundedAt: new Date() } });
      await expect(painter.render(request)).rejects.toThrow(/authority/);
      await db.order.update({ where: { id: gameId }, data: { refundedAt: null } });
    }
    expect(send).not.toHaveBeenCalled();
    const result = await painter.render(request);
    expect(result.png?.equals(painted)).toBe(true);
    expect(result.evidence).toMatchObject({ model: IMAGE26, amountMicroUsd: 6090 });
    const form = send.mock.calls[0]![1]!.body as FormData;
    expect(Object.fromEntries(form)).toMatchObject({ model: IMAGE26, quality: "high", complexity: "low", size: "768x1152", n: "1" });
    const images = form.getAll("image[]") as File[];
    expect(images).toHaveLength(3);
    expect(Buffer.from(await images[2]!.arrayBuffer()).equals(subject.photoPng)).toBe(true);
    await ledger.settle(request.worldId, request.requestKey, result.evidence!);
    await expect(painter.render(request)).rejects.toThrow(/authority/);
    // The checkout seal and subject survive a disabled trial. Losing the
    // painter pin on resume must not reselect the historic image model.
    const inactive = { ...settings.env(), GENERATION_MODEL: "gpt-image-2", QA_IMAGE26_TRIAL: undefined,
      QA_IMAGE26_SYNTHETIC_SHA256: undefined, LOCAL_PATCH_PAINTER: "by-version" as const };
    const disabled = vi.spyOn(settings, "env").mockReturnValue(inactive);
    try {
      await db.auditLog.delete({ where: { id: localPatchPainterAuditId(gameId) } });
      expect(await subjectUpgradeOf(db, gameId)).toBeTruthy();
      await expect(localPatchPainterForGame(ctx, gameId, version)).rejects.toThrow(/IMAGE26/);
      expect(send).toHaveBeenCalledOnce();
    } finally { disabled.mockRestore(); }
    await replace(style);
    await expect(direction()).rejects.toThrow(/bytes differ/);
    await db.childProfile.update({ where: { id: claim.childId }, data: { originalPhotoAssetId: null } });
    await expect(direction()).rejects.toThrow(/no longer kept/);
    expect(send).toHaveBeenCalledOnce();
    expect(unused).not.toHaveBeenCalled();
  });

import { c, db, state, photo, prepare, draft } from "./image26-fixture";
import { expect, it, vi } from "vitest";
import { localPatchPainterForGame } from "../local-patch-world";
import { assertGenerationSpendAllowed } from "../board-conditioned-wizard";
import { identitySourceAuditId } from "../identity-source-release";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { Identity26Error } from "../../../infra/generation/openai-identity26";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { generateBoardWizardIdentity } from "../board-wizard-identity-lifecycle";
import { image26TrialGameIds, image26EnrollmentOf, wizardRequiresFaceCrop, wizardSourceAllowed } from "../image26-enrollment";

it("enables the upload hint only on the exact QA face pin, without bypassing the byte allowlist", async () => {
  state.face = true;
  const { gameId } = await draft("game_face_crop");
  const game = { id: gameId, styleVersion: "local-patch-world-v1" };
  const crop = { x: .2, y: .2, w: .6, h: .6 };
  expect(await wizardRequiresFaceCrop(db, game)).toBe(true);
  expect(await wizardSourceAllowed(db, gameId, photo, crop)).toBe(true);
  expect(await wizardSourceAllowed(db, gameId, Buffer.from("re-encoded"), crop)).toBe(false);
  expect(await wizardSourceAllowed(db, gameId, photo, { x: 0, y: 0, w: 1, h: 1 })).toBe(false);
  expect(await wizardRequiresFaceCrop(db, { ...game, styleVersion: "legacy" })).toBe(false);
  state.face = false;
  expect(await wizardRequiresFaceCrop(db, game)).toBe(false);
  state.face = true;
  state.trial += "changed";
  expect(await wizardRequiresFaceCrop(db, game)).toBe(false);
  expect(await wizardSourceAllowed(db, gameId, photo, crop)).toBe(false);
});

it.each([["journey", true], ["journey", false], ["kingdom", true], ["kingdom", false]] as const)(
  "binds the whole %s world (detectives %s) only to the pinned identity, painter and review", async (world, detectives) => {
    const f = await draft("game_seal" + state.trial, world, detectives);
    expect(await wizardSourceAllowed(db, f.gameId, photo)).toBe(true);
    expect(await wizardSourceAllowed(db, f.gameId, Buffer.from("other"))).toBe(false);
    await f.checkout();
    expect(await image26EnrollmentOf(db, f.gameId)).toMatchObject({ world, version: detectives ? 13 : 12, model: IMAGE26,
      structuredReview: true, kingdomRelease: world === "kingdom" && detectives ? "kingdom-generation/v8" : null });
    await db.auditLog.delete({ where: { id: identitySourceAuditId(f.gameId) } });
    await expect(image26EnrollmentOf(db, f.gameId)).rejects.toThrow();
  });

it("allocates three seats atomically and never borrows from another trial", async () => {
  const games = [];
  for (let i = 0; i < 4; i++) {
    const f = await draft("game_seats" + i);
    if (i < 3) { await f.checkout(); games.push(f.gameId); }
    else await expect(f.checkout()).rejects.toThrow("IMAGE26");
  }
  expect(await image26TrialGameIds(db)).toEqual(games);
  state.trial += "x";
  expect(await image26TrialGameIds(db)).toEqual([]);
});

it("prevents a new trial from taking over an uploaded photo or inheriting a pending checkout", async () => {
  const f = await draft("game_swapped");
  state.trial += "other";
  expect(await wizardSourceAllowed(db, f.gameId, photo)).toBe(false);
  await expect(f.checkout()).rejects.toThrow("IMAGE26");
  expect(await image26TrialGameIds(db)).toEqual([]);
});

it("parks the painter and pending dispatch when the trial changes or the whole board set changes", async () => {
  const f = await prepare();
  const originalTrial = state.trial;
  await f.reserve();
  await assertGenerationSpendAllowed(c, f.userId, f.gameId);
  expect(await localPatchPainterForGame(c, f.gameId, 12)).toBeNull();
  expect(await localPatchPainterForGame(c, f.gameId, 13)).not.toBeNull();
  state.trial = "differenttrial0001";
  await expect(assertGenerationSpendAllowed(c, f.userId, f.gameId)).rejects.toThrow();
  await expect(f.dispatch.input.beforeImageSend!()).rejects.toThrow();
  expect(await localPatchPainterForGame(c, f.gameId, 13)).toBeNull();
  state.trial = originalTrial;
  await db.gameScene.updateMany({ where: { gameId: f.gameId, orderIndex: 0 }, data: { sceneVersion: 12 } });
  await expect(f.dispatch.input.beforeImageSend!()).rejects.toThrow();
  await expect(assertGenerationSpendAllowed(c, f.userId, f.gameId)).rejects.toThrow();
});

it("rechecks the exact charge before dispatch and rejects revocation after reserving", async () => {
  const f = await prepare();
  expect(f.dispatch.input).toMatchObject({ imageModel: IMAGE26, allowFullSource26: true });
  await expect(f.dispatch.input.beforeImageSend!()).rejects.toThrow();
  await f.reserve();
  await f.dispatch.input.beforeImageSend!();
  await db.order.update({ where: { id: f.gameId }, data: { refundedAt: new Date() } });
  await expect(f.dispatch.input.beforeImageSend!()).rejects.toThrow();
});

it.each(["MISSING_PIXELS", "TRANSPORT", "REFUSAL", "SHEET", "OK"] as const)(
  "settles verified evidence for %s but only retries a proven empty completion", async outcome => {
    const f = await prepare();
    const receipt = { model: IMAGE26, costMicroUsd: 3805, costCents: 0.3805, providerRequestId: "req_" + f.gameId,
      usage: { textInputTokens: 1, imageInputTokens: 100, inputTokens: 101, outputTokens: 100, totalTokens: 201 } } as const;
    const generated = vi.fn(async () => {
      await f.dispatch.input.beforeImageSend!();
      if (outcome !== "OK") throw new Identity26Error(outcome, outcome === "TRANSPORT" ? undefined : receipt);
      return { ...receipt, attempts: 1, durationMs: 30, avatarPng: f.sheet, avatarWidth: 512, avatarHeight: 512,
        sheetPng: f.sheet, sheetWidth: 1024, sheetHeight: 1024 };
    });
    const saved = await generateBoardWizardIdentity(c, f.claim, { attempt: 1, provenance: f.provenance, model: f.dispatch.model,
      reserve: f.reserve, generate: generated });
    expect(generated).toHaveBeenCalledTimes(1);
    expect(saved).toBe(outcome === "OK");
    const charge = await boardWizardBudgetOf(c).readRequest(boardWizardWorldId(f.gameId), "wizard:identity:1");
    if (outcome === "TRANSPORT") expect(charge?.state).not.toBe("settled");
    else expect(charge).toMatchObject({ state: "settled", evidence: { model: IMAGE26, amountMicroUsd: 3805 } });
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: f.claim.jobId } });
    expect(!!JSON.parse(job.stepsJson).firstIdentityRetry).toBe(outcome === "MISSING_PIXELS");
    if (saved) expect(JSON.parse((await db.auditLog.findFirstOrThrow({ where: { action: "sheet:painted" } })).metaJson!).model).toBe(IMAGE26);
  });

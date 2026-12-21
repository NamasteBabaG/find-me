import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { IdentityStyleReviewer } from "../../../infra/generation/identity-style-reviewer";
import type { WorldReservationInput } from "../../../domain/generation/world-budget";
import { FACE_IDENTITY26 } from "../../../domain/generation/child-image-policy";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import * as pins from "../identity-source-release";
import { IDENTITY_SELECTION_POLICY, reviewBoardWizardIdentity, type IdentityProvenance } from "../board-wizard-identity-gate";
import { trialSpendConfirmed } from "../image26-financial";
import { sha256Bytes } from "../fixed-sprite";

const solid = (width: number, color: string) => sharp({ create: {
  width, height: width, channels: 3, background: color,
} }).png().toBuffer();

async function fixture(face = true) {
  state.face = face;
  // Only the center is blue. Any inclusion of the original exposes red pixels.
  const photo = await sharp(await solid(384, "#ff0000")).composite([
    { input: await solid(192, "#0000ff"), left: 96, top: 96 },
  ]).png().toBuffer();
  const f = await prepare(photo, "journey", false);
  const { gameId } = f, atlas = await solid(384, "#00cc00"), sheet = await solid(512, "#777777");
  const input = { gameId, contentVersion: 12, identityAssetId: "synthetic-sheet-" + gameId, sheet, photo, atlas,
    provenance: { ...f.provenance, style: { ...f.provenance.style, atlasSha256: sha256Bytes(atlas) } } };
  const budget = boardWizardBudgetOf(c), reserve = vi.spyOn(budget, "reserve");
  const review = vi.fn<IdentityStyleReviewer["review"]>(async ({ images }) => ({
    httpOk: true, httpStatus: 200, bodyFormat: "json", requestId: "req_identity_review_" + gameId,
    body: { model: "gpt-6.1-sol", service_tier: "default", usage: { prompt_tokens: 2000, completion_tokens: 400 },
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
        checks: { identity: "pass", age: "pass", paintedStyle: "pass", sheetLayout: "pass",
          sourceFaceVisible: "pass", facialVolume: "pass", viewConsistency: "pass" },
        reason: "Synthetic transport fixture only", ...(images.length === 4 ? { preferredCandidate: "second" } : {}),
      }) } }] },
  }));
  const beforeTrialReviewSend = vi.fn(async (request: WorldReservationInput) => {
    if (!await trialSpendConfirmed(db, gameId, "AVATAR_GENERATING", request)) throw Error("Unverified trial budget");
  });
  const beforeDispatch = vi.fn(async (): Promise<void> => {});
  const deps = { db, budget, reviewer: { review }, apiKey: "synthetic-never-live", beforeDispatch, beforeTrialReviewSend,
    write: async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => db.$transaction(work) };
  const noPurchase = async () => {
    expect(reserve).not.toHaveBeenCalled();
    expect(beforeTrialReviewSend).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    expect(await budget.audit(boardWizardWorldId(gameId))).toMatchObject({
      pendingRequestKeys: [], unknownRequestKeys: [], committedMicroUsd: 0,
    });
  };
  return { input, deps, noPurchase, reserve, childId: f.claim.childId };
}

it.each([false, true])("sends only the selected face in a synthetic review, comparison=%s", async compare => {
  const f = await fixture();
  const input = { ...f.input, ...(compare ? { compareWith: {
    identityAssetId: "synthetic-first", sheet: await solid(512, "#444444"),
  } } : {}) };
  const paid = await reviewBoardWizardIdentity(f.deps, input);
  expect(paid.approved).toBe(true);
  const images = f.deps.reviewer.review.mock.calls[0]![0].images;
  expect(images).toHaveLength(compare ? 4 : 3);
  expect((await sharp(images[0]).stats()).channels[0]!.max).toBe(0);
  expect((await sharp(images[0]).stats()).channels[2]!.min).toBe(255);
  // A stored answer is readable without fresh dispatch authority or a second bill.
  state.app = "paused";
  expect(await reviewBoardWizardIdentity(f.deps, input)).toEqual(paid);
  expect(f.reserve).toHaveBeenCalledTimes(1);
  expect(f.deps.beforeTrialReviewSend).toHaveBeenCalledTimes(1);
  expect(f.deps.reviewer.review).toHaveBeenCalledTimes(1);
});

it("never sends the fictional-character prompt without the synthetic trial pin, even on attempt four", async () => {
  const { input, deps, noPurchase } = await fixture();
  const pin = await pins.readIdentitySourcePin(db, input.gameId);
  expect(pin?.face).toBe(true);
  expect(pin?.trial).toBeTruthy();
  // Simulate a future non-trial face grant. Every other dispatch prerequisite is present.
  const read = vi.spyOn(pins, "readIdentitySourcePin").mockResolvedValue({ ...pin!, trial: null });
  try {
    const provenance: IdentityProvenance = { ...input.provenance,
      repair: { policy: IDENTITY_SELECTION_POLICY, feedbackSha256: "b".repeat(64) } };
    await expect(reviewBoardWizardIdentity(deps, { ...input, provenance, directAttempt: 4 }))
      .rejects.toThrow("Direct recovery requires");
    expect(deps.beforeDispatch).not.toHaveBeenCalled();
    await noPurchase();
  } finally { read.mockRestore(); }
});

it("rejects a retained full-photo or legacy prompt even when the caller drops the trial callback", async () => {
  const { input, deps, noPurchase } = await fixture();
  const full: IdentityProvenance = { ...input.provenance, promptVersion: "character-v8-full-source-volume-identity" };
  const legacy: IdentityProvenance = { ...full, promptVersion: "character-v6-painted-identity-geometry",
    style: { ...full.style, version: "board-matched-identity/v4" } };
  for (const provenance of [full, legacy]) {
    for (const beforeTrialReviewSend of [deps.beforeTrialReviewSend, undefined]) {
      await expect(reviewBoardWizardIdentity({ ...deps, beforeTrialReviewSend }, { ...input, provenance }))
        .rejects.toThrow("pinned review policy");
    }
  }
  await expect(reviewBoardWizardIdentity({ ...deps, beforeTrialReviewSend: undefined }, input)).rejects.toThrow("dispatch authority");
  await expect(reviewBoardWizardIdentity(deps, { ...input, gameId: "synthetic-missing" })).rejects.toThrow("dispatch authority");
  expect(deps.beforeDispatch).not.toHaveBeenCalled();
  await noPurchase();
});

it("does not let a historical full-source grant authorize trial dispatch or a face upgrade", async () => {
  const { input, deps, noPurchase } = await fixture(false);
  await expect(reviewBoardWizardIdentity(deps, input)).rejects.toThrow("dispatch authority");
  await expect(reviewBoardWizardIdentity({ ...deps, beforeTrialReviewSend: undefined }, input))
    .rejects.toThrow("retained review reads only");
  await expect(reviewBoardWizardIdentity(deps, { ...input, provenance: { ...input.provenance,
    promptVersion: FACE_IDENTITY26.prompt, crop: { x: .25, y: .25, w: .5, h: .5 } } })).rejects.toThrow("pinned review policy");
  await noPurchase();
});

it("checks current private bytes, permitted source, trial, child and crop before reserving", async () => {
  const { input, deps, noPurchase, childId } = await fixture();
  const ask = (patch: Partial<IdentityProvenance>) => reviewBoardWizardIdentity(deps, { ...input,
    provenance: { ...input.provenance, ...patch } });
  for (const change of [{ ageYears: 9 }, { photoAssetId: "synthetic-other" }, { crop: { x: .05, y: .05, w: .5, h: .5 } }])
    await expect(ask(change)).rejects.toThrow("selection changed");
  const trial = state.trial;
  state.trial = "othertrial000000000";
  await expect(ask({})).rejects.toThrow("not authorized");
  state.trial = trial;
  state.source = "c".repeat(64);
  await expect(ask({})).rejects.toThrow("not authorized");
  state.source = sha256Bytes(input.photo);
  const second = await solid(384, "#222222");
  state.source += "," + sha256Bytes(second);
  await expect(reviewBoardWizardIdentity(deps, { ...input, photo: second,
    provenance: { ...input.provenance, photoSha256: sha256Bytes(second) } })).rejects.toThrow("source changed");
  deps.beforeDispatch.mockImplementationOnce(async () => {
    await db.childProfile.update({ where: { id: childId }, data: { photoCropJson: null } });
  });
  await expect(ask({})).rejects.toThrow("selection changed");
  await noPurchase();
});

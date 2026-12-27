import { afterEach, expect, it, vi } from "vitest";
import sharp from "sharp";
import { c, db, prepare, sqliteCheckoutWriter, state as trialState } from "./image26-fixture";
import { bill } from "./local-patch-fixtures";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from "../../../domain/generation/sunburst-painter";
import { DbStorage } from "../../../infra/storage/db";
import { reviewTargets26 } from "../../../domain/generation/planner/local-patch26";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../../domain/generation/single-visual-review";
import { structuredMediumPolicy } from "../../../domain/generation/visual-review-policy";
import { LOCAL_PATCH_SUNBURST_IMAGE_POLICY, localPatchRenderPolicySha256 } from "../../../infra/generation/openai-local-patch";
import { generateBoardWizardIdentity } from "../board-wizard-identity-lifecycle";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import * as wizard from "../board-conditioned-wizard";
import * as samePixel from "../same-pixel-review";
import * as background from "../continuity-background";
import * as review from "../local-patch-board-review";
import * as painter from "../local-patch-hide";
import * as windows from "../repeat-window-stop";
import * as identitySource from "../identity-source-release";
import { PLAYER_ART_REVIEW } from "../../../domain/generation/subject-policy";
import * as legacyRest from "../../../domain/scene/local-patch-progress";
import * as engine from "../../../domain/generation/planner/decide";
import { enrollLeanWorld } from "../lean-enrollment";
import { resolveLocalPatchBoardsForGame } from "../source-placement-release";
import { IMAGE_CAPACITY_WAIT_ACTION, localPatchImageCapacity, recheckUnsentPaint, stoppedUnsentPaint } from "../local-patch-image-capacity";
import { LEAN_RECOVERY_BACKOFF_MS, LOCAL_PATCH_NEEDS_RELEASE, STRUCTURED_REVIEW_HOLD_26, runLocalPatchWorldSlice } from "../local-patch-world";
import * as server from "../structured-server-recovery";
import * as interruptions from "../subject-upgrade";
import { qaWorkerJobs } from "../qa-generation-worker";
import { QA_TRIAL_STOP, qaTrialPurchasesOpen, qaTrialStopped, stopQaTrial } from "../qa-trial-stop";
import { scheduledGenerationGames, scheduledRecoveryGames, tickGeneration } from "../queue";
import { nextParkedWake, LOCAL_PATCH_PARKED_WAKE_ACTION, PARKED_WAKE_SPACING_MS } from "../local-patch-parked-wake";

afterEach(() => vi.restoreAllMocks());

type State = "fresh" | "missing" | "malformed" | "first" | "second" | "window" | "approved";
const pixels = "a".repeat(64), geometry = "b".repeat(64);
function row(hide: string, state: State) {
  if (state === "approved") return { status: "APPROVED", attempts: 1, judgeJson: null, lastError: null };
  const binding = { hide, judgedSha256: pixels, geometrySha256: geometry };
  if (state === "fresh") return { status: "GENERATED", attempts: 1, lastError: null,
    judgeJson: JSON.stringify({ ...binding, reviewState: "pending-board-review" }) };
  if (state === "window") return { status: "FAILED", attempts: 2, lastError: "quality-retry: located window",
    judgeJson: JSON.stringify({ ...binding, reviewState: "board-review-complete" }) };
  const attempt = state === "second" ? 2 : 1;
  const answer = { requestKey: hide + "-review-" + attempt, fingerprint: "c".repeat(64), raw: "{}" };
  const quality = { ...answer, attempt, policy: structuredMediumPolicy("flex", true), wireFault: null,
    structuredFault: { code: state === "malformed" ? "syntax" : "no-verdict", path: "" } };
  return { status: "FAILED", attempts: 1, lastError: "quality-unresolved: synthetic evidence",
    judgeJson: state === "missing" ? null : JSON.stringify({ ...binding, reviewState: "board-review-complete",
      verdict: null, wireFault: "schema", boardReview: { ...answer, evidenceReviewAttempt: attempt,
        dual: { hideId: hide, imageSha256: pixels, geometrySha256: geometry, single: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, quality } } }) };
}

/** Real SQLite checkout, identity lifecycle, enrollment, scheduler, ledger and
 * fenced job writes. Only the visual decision, running flags and verified
 * repeated-window set are supplied by synthetic doubles. No delivery fixture. */
async function world(states: State[], version: 12 | 13 = 13, worldName = "journey") {
  const f = await prepare(await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8755aa" } }).png().toBuffer(),
    worldName, version === 13);
  const { gameId, claim } = f;
  const unused = vi.fn(async () => { throw Error("Unexpected provider or art read"); });
  const ctx = { ...c, backgroundReview: { namespace: "openai:find-me-existing", create: unused, retrieve: unused, cancel: unused } };
  expect(await generateBoardWizardIdentity(ctx, claim, { reserve: f.reserve, attempt: 1, provenance: f.provenance,
    model: f.dispatch.model, generate: async () => {
      await f.dispatch.input.beforeImageSend!();
      return { model: IMAGE26, costMicroUsd: 3805, costCents: .3805, providerRequestId: "req_identity_" + gameId,
        usage: { textInputTokens: 1, imageInputTokens: 100, inputTokens: 101, outputTokens: 100, totalTokens: 201 },
        sheetPng: f.sheet, sheetWidth: 1024, sheetHeight: 1024, durationMs: 10, attempts: 1,
        avatarPng: await sharp(f.sheet).resize(512, 512).png().toBuffer(), avatarWidth: 512, avatarHeight: 512 };
    } })).toBe(true);
  await db.game.update({ where: { id: gameId }, data: { status: "TARGETS_GENERATING" } });
  const where = { id: claim.jobId };
  await db.generationJob.update({ where, data: { currentStep: "local-patch" } });
  expect(await enrollLeanWorld(ctx, gameId, async () => {})).toEqual({ state: "enrolled" });
  await db.generationJob.update({ where, data: { status: "QUEUED" } });
  const placement = await resolveLocalPatchBoardsForGame(db, gameId, version);
  const scenes = await db.gameScene.findMany({ where: { gameId } });
  const ids: string[] = [];
  const stops = new Set<string>();
  const variant = (id: string) => gameId + "-v-" + id;
  await db.$transaction(async tx => {
    for (const scene of scenes) {
      const selected = worldName === "journey" ? scene.sceneSlug === "sydney" : scene === scenes[0];
      await tx.gameScene.update({ where: { id: scene.id }, data: { generationStatus: selected ? "NEEDS_REGENERATION" : "GENERATED" } });
      for (const hide of placement.boards.find(b => b.board === scene.sceneSlug)!.hides) {
        const state = selected ? states[ids.length] ?? "approved" : "approved";
        if (selected) ids.push(hide.id);
        if (state === "window") stops.add(variant(hide.id));
        const data = row(hide.id, state);
        await tx.targetInstance.create({ data: { id: gameId + "-t-" + hide.id, gameSceneId: scene.id, targetId: hide.targetId,
          targetType: "CHILD", slotAId: "a", slotBId: "b", status: data.status, variants: { create: { ...data,
            id: variant(hide.id), slotId: "a", variant: "A", provider: painter.LOCAL_PATCH_PROVIDER, assetId: "synthetic-" + hide.id } } } });
      }
    }
  });
  expect(ids).toHaveLength(3);
  if (stops.size) vi.spyOn(windows, "windowStoppedRows").mockResolvedValue(stops);
  const reviewed = vi.spyOn(review, "reviewLocalPatchBoard").mockResolvedValue({ state: "pending", reason: null, costCents: 0, replayed: false });
  const render = vi.spyOn(painter, "runLocalPatchHide").mockImplementation(unused);
  const run = (worker = ctx) => runLocalPatchWorldSlice(worker, {
    renderPolicySha256: localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY), render: unused, readBoardArt: unused,
  }, gameId, { respectSchedule: true, boardJudge: unused, diagnose: unused });
  const budget = boardWizardBudgetOf(ctx), worldId = boardWizardWorldId(gameId);
  const audit = () => budget.audit(worldId);
  let start = await audit();
  const settled = async (requestKey: string) => {
    await budget.reserve(worldId, { requestKey, scope: "judge", operationFingerprint: "c".repeat(64), reserveMicroUsd: 50_000 });
    await budget.settle(worldId, requestKey, { ...bill("synthetic-" + gameId + requestKey), model: "gpt-6.1-sol" });
    start = await audit();
  };
  const job = () => db.generationJob.findUniqueOrThrow({ where });
  const check = async (renderAttempts = 0) => {
    expect(await audit()).toEqual(start);
    expect(render).toHaveBeenCalledTimes(renderAttempts);
    expect(unused).not.toHaveBeenCalled();
    expect(await db.targetVariantAsset.count({ where: { targetInstance: { gameScene: { gameId } } } })).toBe(27);
    expect((await db.game.findUniqueOrThrow({ where: { id: gameId } })).status).toBe("TARGETS_GENERATING");
  };
  return { ids, variant, run, check, job, reviewed, gameId, where, render, settled, ctx, budget, worldId };
}

/** The server proof and continuation have their own evidence fixtures. Keep
 * the frozen QA worker policy separate from the engine's historical wake
 * protocol. Neither suite prepares or purchases a new review. */
async function parkedTrial(additionalPending: string[] = []) {
  const f = await world(["fresh"]);
  const key = "self-repair:board:sydney:" + "c".repeat(64);
  const pending = "self-repair:board:sydney:" + "d".repeat(64);
  for (const requestKey of [key, pending, ...additionalPending]) await f.budget.reserve(f.worldId, {
    requestKey, scope: "judge", operationFingerprint: requestKey.slice(-64), reserveMicroUsd: 50_000,
  });
  await f.budget.markUnknown(f.worldId, key, "synthetic missing bill");
  const old = new Date(Date.now() - 12 * 60 * 60_000);
  await db.generationJob.update({ where: f.where, data: { status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE,
    lastError: STRUCTURED_REVIEW_HOLD_26, updatedAt: old } });
  const saved = await f.job();
  const proof = vi.spyOn(server, "structuredServerFailure26").mockImplementation(async (_, gameId, worldId, requestKey) =>
    gameId === f.gameId && worldId === f.worldId && requestKey === key);
  const poll = vi.spyOn(background, "advanceContinuityInBackground").mockResolvedValue(0);
  const receipts = () => db.auditLog.count({ where: { action: LOCAL_PATCH_PARKED_WAKE_ACTION, entityId: f.gameId } });
  // Test the recovery implementation below worker admission on an isolated
  // fixture. Use the real paid wake proof, cooldown, claim and write fences.
  const historicalTurn = async () => {
    const parkedWake = await nextParkedWake(f.ctx, Date.now(), f.gameId);
    if (!parkedWake) return;
    return tickGeneration(f.ctx, f.gameId, 30_000, 270_000, { scheduled: "recovery", parkedWake });
  };
  return { ...f, key, pending, saved, proof, poll, historicalTurn, receipts };
}

it("freezes only the game on a verified historical HOLD even when the engine knows a recovery", async () => {
  const f = await parkedTrial();
  const before = await f.budget.audit(f.worldId);
  const continueTurn = vi.spyOn(interruptions, "continueAdmittedReviewInterruptions");
  expect(await nextParkedWake(f.ctx, Date.now(), f.gameId)).toMatchObject({ structured26: [f.key] });
  for (let restart = 0; restart < 2; restart++) {
    const jobs = qaWorkerJobs(f.ctx, { mode: "authorized-qa", commit: "a".repeat(40) }, async () => true);
    expect(await jobs.discover()).toMatchObject({ generation: [], recovery: [], failures: 0 });
    expect(await jobs.run(f.gameId, false)).toBe(false);
    expect(await jobs.run(f.gameId, true)).toBe(false);
  }
  const stops = await db.auditLog.findMany({ where: { action: QA_TRIAL_STOP, entityId: trialState.trial } });
  expect(stops).toHaveLength(1);
  expect(JSON.parse(stops[0]!.metaJson!)).toEqual({ kind: "HOLD", gameId: f.gameId });
  expect(await qaTrialStopped(db, trialState.trial)).toBe(false);
  expect(await qaTrialStopped(db, trialState.trial, f.gameId)).toBe(true);
  await f.historicalTurn();
  expect(await f.run()).toMatchObject({ claimed: false, pending: false, paused: true, attention: "QA_TRIAL_PURCHASE_STOPPED" });
  expect(await f.job()).toEqual(f.saved);
  expect(await f.budget.audit(f.worldId)).toEqual(before);
  expect(await f.receipts()).toBe(0);
  expect(continueTurn).not.toHaveBeenCalled();
  expect(f.poll).not.toHaveBeenCalled();
  expect(f.reviewed).not.toHaveBeenCalled();
  expect(f.render).not.toHaveBeenCalled();
});

it("recovers an old exact hold in the historical engine and leaves the next review for ordinary scheduling", async () => {
  const f = await parkedTrial();
  const before = await f.budget.audit(f.worldId);
  const continueTurn = vi.spyOn(interruptions, "continueAdmittedReviewInterruptions").mockResolvedValue("done");
  const recorded = vi.spyOn(interruptions, "reviewContinuationRecorded").mockResolvedValue(true);
  vi.spyOn(interruptions, "resumptionAfterContinuation").mockResolvedValue({ action: "release" });
  expect(await scheduledGenerationGames(f.ctx)).toEqual([]);
  expect(await scheduledRecoveryGames(f.ctx)).toEqual({ games: [f.gameId], discoveryFailed: 0 });
  await f.run();
  expect(await f.receipts()).toBe(0);
  expect(f.poll).not.toHaveBeenCalled();
  await f.historicalTurn();
  expect(f.poll).toHaveBeenCalledTimes(1);
  expect(continueTurn).toHaveBeenCalledTimes(1);
  expect(recorded).toHaveBeenCalledWith(expect.anything(), f.gameId, f.key);
  expect(f.proof).toHaveBeenCalledTimes(2);
  expect(await f.receipts()).toBe(1);
  expect(await f.job()).toMatchObject({ status: "QUEUED", currentStep: "local-patch", attempts: f.saved.attempts, lastError: null });
  expect(await scheduledGenerationGames(f.ctx)).toEqual([f.gameId]);
  expect(await f.budget.audit(f.worldId)).toEqual(before);
  expect(f.reviewed).not.toHaveBeenCalled();
  expect(f.render).not.toHaveBeenCalled();
});

it("withholds a parked turn when a proof, paid event, active trial, or retry window changes", async () => {
  const f = await parkedTrial();
  const discovery = () => scheduledRecoveryGames(f.ctx).then(r => r.games);
  expect(await discovery()).toEqual([f.gameId]);
  const token = trialState.trial;
  trialState.trial += "x";
  expect(await nextParkedWake(c, Date.now(), f.gameId)).toBeNull();
  trialState.trial = token;
  await db.generationJob.update({ where: f.where, data: { nextEligibleAt: new Date(Date.now() + 60_000) } });
  expect(await discovery()).toEqual([]);
  await db.generationJob.update({ where: f.where, data: { nextEligibleAt: null } });
  f.proof.mockResolvedValue(false);
  expect(await discovery()).toEqual([]);
  expect(await f.historicalTurn()).toBeUndefined();
  f.proof.mockResolvedValue(true);
  await db.order.update({ where: { id: f.gameId }, data: { refundedAt: new Date(), paymentStatus: "REFUNDED" } });
  expect(await discovery()).toEqual([]);
  expect(await f.historicalTurn()).toBeUndefined();
  expect(await f.receipts()).toBe(0);
  expect(f.poll).not.toHaveBeenCalled();
  expect(await f.job()).toMatchObject({ status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE, lastError: f.saved.lastError });
});

it("does not release an unproved late unknown or consume another turn during the same hold's cooldown", async () => {
  const f = await parkedTrial();
  const continueTurn = vi.spyOn(interruptions, "continueAdmittedReviewInterruptions");
  f.poll.mockImplementationOnce(async () => {
    await f.budget.markUnknown(f.worldId, f.pending, "synthetic unresolved pending response");
    return 1;
  });
  await f.historicalTurn();
  expect(await f.receipts()).toBe(1);
  expect(continueTurn).toHaveBeenCalledTimes(1);
  expect(await continueTurn.mock.results[0]!.value).toBe("blocked");
  expect(await f.job()).toMatchObject({ status: "FAILED", updatedAt: f.saved.updatedAt, lastError: f.saved.lastError });
  expect(await nextParkedWake(c, Date.now() + PARKED_WAKE_SPACING_MS, f.gameId)).toBeNull();
  expect(f.proof).toHaveBeenCalledWith(expect.anything(), f.gameId, f.worldId, f.pending);
  f.proof.mockClear().mockResolvedValue(true);
  expect((await scheduledRecoveryGames(f.ctx)).games).toEqual([]);
  expect(await f.historicalTurn()).toBeUndefined();
  expect(await f.receipts()).toBe(1);
  expect(f.proof).not.toHaveBeenCalled();
  expect(await nextParkedWake(c, Date.now() + PARKED_WAKE_SPACING_MS, f.gameId)).toMatchObject({ attempt: 2 });
});

it("keeps a replacement hold written while the worker was reading pending GETs", async () => {
  const f = await parkedTrial();
  const continueTurn = vi.spyOn(interruptions, "continueAdmittedReviewInterruptions");
  f.poll.mockImplementationOnce(async () => {
    await db.generationJob.update({ where: f.where, data: { lastError: "synthetic replacement hold" } });
    return 0;
  });
  await f.historicalTurn();
  expect(await f.job()).toMatchObject({ status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE, lastError: "synthetic replacement hold" });
  expect(continueTurn).not.toHaveBeenCalled();
  expect(await f.receipts()).toBe(1);
});

it("reconciles a verified missing sibling and a successful late GET before continuing the original failure", async () => {
  const answered = "self-repair:board:sydney:" + "f".repeat(64);
  const f = await parkedTrial([answered]);
  f.poll.mockImplementationOnce(async () => {
    await f.budget.markUnknown(f.worldId, f.pending, "synthetic verified 404");
    await f.budget.settle(f.worldId, answered, { ...bill("synthetic-late-" + f.gameId), model: "gpt-6.1-sol" });
    return 2;
  });
  const continued = vi.spyOn(interruptions, "continueAdmittedReviewInterruptions").mockImplementation(async () => {
    const audit = await f.budget.audit(f.worldId);
    expect(audit.pendingRequestKeys).toEqual([]);
    expect(audit.unknownRequestKeys.sort()).toEqual([f.key, f.pending].sort());
    expect(audit.reservedMicroUsd).toBe(100_000);
    return "done";
  });
  vi.spyOn(interruptions, "reviewContinuationRecorded").mockResolvedValue(true);
  vi.spyOn(interruptions, "resumptionAfterContinuation").mockResolvedValue({ action: "release" });
  await f.historicalTurn();
  expect(continued).toHaveBeenCalledTimes(1);
  expect(await f.job()).toMatchObject({ status: "QUEUED", currentStep: "local-patch", lastError: null });
  expect(f.reviewed).not.toHaveBeenCalled();
  expect(f.render).not.toHaveBeenCalled();
});

it("selects a fresh Sydney sibling before a permitted same-pixel retry and skips the settled window", async () => {
  const f = await world(["first", "window", "fresh"]);
  expect(await f.run()).toMatchObject({ pending: true, attention: null });
  expect(f.reviewed.mock.calls.map(call => call[3])).toEqual([{ onlyHideId: f.ids[2] }]);
  await f.check();
});

it("selects by the persisted fault even when the operator label has changed", async () => {
  const f = await world(["first", "window"]);
  await db.targetVariantAsset.update({ where: { id: f.variant(f.ids[0]!) }, data: { lastError: null } });
  expect(await f.run()).toMatchObject({ pending: true, attention: null });
  expect(f.reviewed.mock.calls.map(call => call[3])).toEqual([{ onlyHideId: f.ids[0] }]);
  await f.check();
});

it("does not replay the old answer as new and continues a second Sydney retry on a local pre-reservation denial", async () => {
  const f = await world(["first", "first", "window"]);
  const first = f.ids[0]!;
  await f.settled(first + "-review-1");
  vi.spyOn(background, "backgroundReviewAnswered").mockResolvedValue(new Map([
    [f.variant(first) + ":" + pixels, [first + "-review-1"]],
  ]));
  f.reviewed.mockResolvedValueOnce({ state: "held", costCents: 0, replayed: false,
    holdType: "ADMISSION", reason: "Localized copy must never govern the scheduler" });
  expect(await f.run()).toMatchObject({ pending: true, attention: null });
  expect(f.reviewed.mock.calls.map(call => call[3])).toEqual([{ onlyHideId: first }, { onlyHideId: f.ids[1] }]);
  await f.check();
});

it("decodes the newly settled second answer before any fresh question, even with ample budget", async () => {
  const f = await world(["first", "fresh"]);
  const id = f.ids[0]!, answers = [id + "-review-1", id + "-review-2"];
  for (const key of answers) await f.settled(key);
  vi.spyOn(background, "backgroundReviewAnswered").mockResolvedValue(new Map([[f.variant(id) + ":" + pixels, answers]]));
  f.reviewed.mockImplementationOnce(async () => {
    await db.targetVariantAsset.update({ where: { id: f.variant(id) }, data: row(id, "second") });
    return { state: "blocked", costCents: 0, replayed: true, reason: "unreadable" };
  });
  expect(await f.run()).toMatchObject({ pending: true, attention: null });
  expect(f.reviewed.mock.calls.map(call => call[3])).toEqual([{ onlyHideId: id, replayOnly: true }]);
  expect(await f.run()).toMatchObject({ pending: true });
  expect(f.reviewed.mock.calls.map(call => call[3])).toEqual([{ onlyHideId: id, replayOnly: true }, { onlyHideId: f.ids[1] }]);
  await f.check();
});

it("offers only the untouched sibling for painting beside an unreadable verdict and a settled window stop", async () => {
  const f = await world(["second", "window", "approved"]);
  const id = f.ids[2]!;
  await db.targetVariantAsset.update({ where: { id: f.variant(id) },
    data: { status: "PENDING", attempts: 0, assetId: null, judgeJson: null } });
  f.render.mockImplementationOnce(async (_ctx, _deps, { hide, board }) => ({
    boardId: board.board, hideId: hide.id, targetId: hide.targetId, state: "gave-up", reason: "synthetic",
    attempt: 0, attempts: 0, assetId: null, geometry: null, geometryBasis: null, renderCents: 0, judgeCents: 0, costUnknown: false, replayed: false,
  }));
  expect(await f.run()).toMatchObject({ pending: false, attention: expect.stringMatching(/^FAULT /) });
  expect(f.render.mock.calls.map(call => call[2].hide.id)).toEqual([id]);
  expect(f.reviewed).not.toHaveBeenCalled();
  await f.check(1);
});

it.each([["journey", 12], ["journey", 13], ["kingdom", 12], ["kingdom", 13]] as const)(
  "keeps a missing %s v%i review receipt for diagnosis without recomposing or buying an image", async (name, version) => {
  const f = await world(["missing"], version, name);
  const planner = vi.spyOn(engine, "decide");
  const legacy = vi.spyOn(legacyRest, "localPatchRestDecision").mockImplementation(() => {
    throw Error("The historic rest adapter cannot decide an enrolled trial");
  });
  expect(await f.run()).toMatchObject({ pending: false, attention: expect.stringMatching(/^FAULT /) });
  expect(legacy).not.toHaveBeenCalled();
  expect(planner).toHaveBeenCalledWith(expect.objectContaining({ mode: "VERIFIED_SLOT", hideId: f.ids[0] }));
  expect(planner).toHaveBeenCalledWith(expect.objectContaining({ mode: "VERIFIED_WORLD", active: true }));
  expect(f.reviewed).not.toHaveBeenCalled();
  await f.check();
});

it("keeps an ambiguous post-reservation hold global, with no second review", async () => {
  const f = await world(["first", "first"]);
  f.reviewed.mockResolvedValue({ state: "held", costCents: 0, replayed: false, reason: "Unknown charge" });
  expect(await f.run()).toMatchObject({ pending: false, attention: "FAULT UNBOUND_REVIEW_LEDGER" });
  expect(await f.job()).toMatchObject({ status: "FAILED", currentStep: "local-patch:planner-fault" });
  expect(f.reviewed).toHaveBeenCalledTimes(1);
  await f.check();
});

it.each([true, false])("requires proof of fully reserved sibling interruptions before skipping a denial (proved=%s)", async proved => {
  const f = await world(["first", "first", "window"]);
  const first = f.ids[0]!;
  const audit = { ...await f.budget.audit(f.worldId), unknownRequestKeys: ["synthetic sibling"] };
  const check = vi.spyOn(samePixel, "approvedSiblingReservations26").mockResolvedValue(proved);
  f.reviewed.mockImplementationOnce(async () => {
    vi.spyOn(wizard, "boardWizardBudgetOf").mockReturnValueOnce(f.budget);
    vi.spyOn(f.budget, "audit").mockResolvedValueOnce(audit);
    return { state: "held", costCents: 0, replayed: false,
      holdType: "ADMISSION", reason: "Localized copy must never govern the scheduler" };
  });
  expect(await f.run()).toMatchObject({ pending: proved });
  expect(check).toHaveBeenCalledWith(expect.anything(), f.gameId,
    { variantId: f.variant(first), hideId: first, imageSha256: pixels }, audit);
  expect(f.reviewed.mock.calls.map(call => call[3]?.onlyHideId)).toEqual(proved ? [first, f.ids[1]] : [first]);
  await f.check();
});

it.each([["window", "NO_PATH"], ["missing", "FAULT"], ["malformed", "FAULT"], ["second", "FAULT"]] as const)(
  "parks %s with %s and never diagnoses missing evidence as a bad picture", async (state, kind) => {
    const f = await world([state, "window"]);
    expect(await f.run()).toMatchObject({ pending: false, attention: expect.stringMatching("^" + kind + " ") });
    expect(await f.job()).toMatchObject({ status: "FAILED", currentStep: kind === "FAULT" ? "local-patch:planner-fault" : "local-patch:planner-no-path" });
    expect(f.reviewed).not.toHaveBeenCalled();
    const saved = await db.auditLog.findFirstOrThrow({ where: { entityId: f.gameId, action: "local-patch:rest-diagnostics/v1" } });
    expect(JSON.parse(saved.metaJson!).hides).toMatchObject([{ hideId: f.ids[0], rest: state === "window" ? "window" : "evidence" },
      { hideId: f.ids[1], rest: "window" }]);
    const inventory = JSON.parse(saved.metaJson!).alternatives;
    expect(inventory).toHaveLength(2);
    expect(inventory[0].complete).toBe(state === "window");
    expect(inventory[1]).toMatchObject({ hideId: f.ids[1], version: 13, attempts: 2, complete: true, maxNewSpendMicroUsd: 0 });
    expect(inventory[1].options).toMatchObject([
      { route: "EXISTING", status: "EXCLUDED" }, { route: "RECOMPOSE", status: "EXCLUDED" },
      { route: "SPARE", status: "EXCLUDED" }, { route: "NEW_STRATEGY", reason: "REPEATED_GEOMETRY_FORBIDDEN" },
    ]);
    await f.check();
  });

it.each([[true, false], [false, false], [true, true], [false, true]])(
  "an incomplete Sydney receipt cannot prove exhaustion under the two-paint policy (matching digests=%s, two-paint=%s)", async (matchingDigests, twoPaints) => {
  if (twoPaints) vi.spyOn(identitySource, "readPlayerArtReviewPin").mockResolvedValue({ policy: PLAYER_ART_REVIEW, context: undefined });
  const f = await world(["approved", "approved", "fresh"]);
  const hide = f.ids[2]!;
  expect(hide).toBe("sydney-detectives-hide-3");
  const current = await db.targetVariantAsset.findUniqueOrThrow({ where: { id: f.variant(hide) } });
  // The historical reader accepts this digest-bound fixture. The two-paint
  // reader requires the retained paid verdict and head evidence as well.
  await db.targetVariantAsset.update({ where: { id: current.id }, data: {
    attempts: 2, status: "FAILED", rejectedAssetIdsJson: JSON.stringify([current.assetId]),
    judgeJson: JSON.stringify({ hide, judgedSha256: pixels, geometrySha256: geometry,
      reviewState: "board-review-complete", qualityDisposition: { state: "retry", faults: ["pictureWhole"] },
      verdict: { verdict: "fail", pictureWhole: "fail" },
      boardReview: { dual: { imageSha256: matchingDigests ? pixels : "e".repeat(64), geometrySha256: geometry, hideId: hide, sceneVersion: 13 } },
      ...(twoPaints ? {} : { selfRepair: { phase: "rejected", cycle: 3, subjectV2Cycles: 3 } }) }),
  } });
  const verified = matchingDigests && !twoPaints;
  const kind = verified ? "NO_PATH" : "FAULT";
  expect(await f.run()).toMatchObject({ pending: false, attention: expect.stringMatching("^" + kind + " ") });
  const diagnostic = await db.auditLog.findFirstOrThrow({ where: { entityId: f.gameId, action: "local-patch:rest-diagnostics/v1" } });
  const decision = JSON.parse(diagnostic.metaJson!);
  expect(decision.alternatives).toMatchObject([{ hideId: hide, attempts: 2, version: 13, complete: verified, maxNewSpendMicroUsd: 0 }]);
  expect(decision.alternatives[0].options.map((o: { route: string }) => o.route))
    .toEqual(["EXISTING", "RECOMPOSE", "SPARE", "NEW_STRATEGY"]);
  expect(await f.job()).toMatchObject({ status: "FAILED", currentStep: verified ? "local-patch:planner-no-path" : "local-patch:planner-fault" });
  const terminal = await f.job();
  const queue = await import("../queue");
  expect(await queue.scheduledGenerationGames(f.ctx)).not.toContain(f.gameId);
  expect((await queue.scheduledRecoveryGames(f.ctx)).games).not.toContain(f.gameId);
  for (const recovery of [false, true])
    expect((await queue.runScheduledGeneration(f.ctx, f.gameId, 20_000, 270_000, recovery)).pending).toBe(false);
  expect((await queue.tickGeneration(f.ctx, f.gameId, 20_000)).pending).toBe(false);
  expect((await f.run()).claimed).toBe(false);
  expect(await f.job()).toEqual(terminal);
  expect(f.reviewed).not.toHaveBeenCalled();
  await f.check();
});

it("keeps the second fresh review actionable while a peer is already awaiting the provider", async () => {
  const f = await world(["fresh", "fresh", "first"]);
  vi.spyOn(background, "advanceContinuityInBackground").mockImplementation(async (_c, _id, options) => {
    options?.running?.add(f.variant(f.ids[0]!) + ":" + pixels);
    return 0;
  });
  expect(await f.run()).toMatchObject({ pending: true, attention: null });
  expect(f.reviewed.mock.calls.map(call => call[3])).toEqual([{ onlyHideId: f.ids[1] }]);
  await f.check();
});

it("schedules the next claim one minute later and ends stale waits with a bounded diagnostic", async () => {
  const f = await world(["fresh", "second"]);
  const now = Date.now();
  let time = now;
  vi.spyOn(Date, "now").mockImplementation(() => time);
  vi.spyOn(background, "advanceContinuityInBackground").mockImplementation(async (_c, _id, options) => {
    options?.running?.add(f.variant(f.ids[0]!) + ":" + pixels);
    return 0;
  });
  expect(await f.run()).toMatchObject({ pending: true });
  expect(await f.job()).toMatchObject({ status: "QUEUED", noProgressClaims: 1, nextEligibleAt: new Date(now + 60_000) });
  expect(await f.run()).toMatchObject({ claimed: false, pending: true });
  await db.generationJob.update({ where: f.where, data: { noProgressClaims: 4 } });
  time += 21 * 60_000;
  expect(await f.run()).toMatchObject({ pending: false, attention: expect.stringMatching(/^FAULT /) });
  expect(await f.job()).toMatchObject({ status: "FAILED", noProgressClaims: 5, currentStep: "local-patch:planner-fault" });
  expect(f.reviewed).not.toHaveBeenCalled();
  await f.check();
});

it.each(["db-contention","subject","authority"] as const)("bounds a blocked %s paint under the original worker fence", async reason => {
  const f = await world(["approved", "approved"]);
  const [id] = f.ids;
  const hide = (await resolveLocalPatchBoardsForGame(db, f.gameId, 13)).boards
    .flatMap(board => board.hides).find(h => h.id === id)!;
  await db.targetVariantAsset.update({ where: { id: f.variant(id!) },
    data: { status: "PENDING", assetId: null, attempts: 1 } });
  const binding = { worldId: f.worldId, requestKey: [hide.id, hide.pose, "render", 1].join(":"),
    operationFingerprint: "c".repeat(64), reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD };
  const { worldId, ...reservation } = binding;
  await f.budget.reserve(worldId, { ...reservation, scope: "image" });
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const permit = () => localPatchImageCapacity(f.ctx, f.gameId, async () => {});
  const stale = localPatchImageCapacity(f.ctx, f.gameId, async () => { throw Error("lost fence"); });
  await expect(stale.defer(binding, 0, false, reason)).rejects.toThrow("lost fence");
  expect(await permit().claim(binding)).toBeNull();
  for (let i = 0; i < (reason === "db-contention" ? 4 : 0); i++) {
    const retry = await permit().defer(binding, 0, false, reason);
    expect(await stoppedUnsentPaint(db, f.gameId)).toBeUndefined();
    expect(await permit().claim(binding)).toEqual({ retryAt: retry });
    now = retry;
    expect(await permit().claim(binding)).toBe("claimed");
    expect(await permit().claim(binding)).toBeNull();
  }
  now += 15 * 60_000;
  await permit().defer(binding, 0, false, reason);
  now += 86400000;
  expect(await stoppedUnsentPaint(db, f.gameId)).toBe(reason);
  expect(await f.run()).toMatchObject({ pending: false, attention: "FAULT UNSENT_PAINT_BLOCKED " + reason });
  expect(await db.generationJob.findUniqueOrThrow({ where: f.where })).toMatchObject({
    status: "FAILED", currentStep: "local-patch:planner-fault", lastError: "FAULT UNSENT_PAINT_BLOCKED " + reason,
  });
  expect(f.render).not.toHaveBeenCalled();
  expect(await permit().claim(binding)).not.toBe("claimed");
  expect(await f.budget.readRequest(f.worldId, binding.requestKey)).toMatchObject({ state: "pending", unknownReasons: [] });
  const { attempts, updatedAt } = await db.generationJob.findUniqueOrThrow({ where: f.where });
  const owner = await db.game.findUniqueOrThrow({ where: { id: f.gameId }, select: { ownerId: true } });
  const user = await db.user.findUniqueOrThrow({ where: { id: owner.ownerId! } });
  const admin = { type: "ADMIN" as const, id: user.id };
  const context = { ...f.ctx, adminEmails: [user.email] };
  const expected = { attempts, updatedAt, binding };
  expect(await recheckUnsentPaint(context, { type: "USER", id: user.id }, f.gameId, expected)).toBe(false);
  expect(await recheckUnsentPaint({ ...context, adminEmails: [] }, admin, f.gameId, expected)).toBe(false);
  expect(await recheckUnsentPaint(context, admin, f.gameId, { ...expected, attempts: attempts + 1 })).toBe(false);
  expect(await recheckUnsentPaint(context, admin, f.gameId, { ...expected, binding: { ...binding, operationFingerprint: "d".repeat(64) } })).toBe(false);
  if (reason === "subject") await db.game.update({ where: { id: f.gameId }, data: { deletedAt: new Date() } });
  if (reason === "authority") await db.order.updateMany({ where: { gameId: f.gameId }, data: { refundedAt: new Date() } });
  const allowed = reason === "db-contention";
  expect(await recheckUnsentPaint(context, admin, f.gameId, expected)).toBe(allowed);
  expect(await recheckUnsentPaint(context, admin, f.gameId, expected)).toBe(false);
  expect(await db.auditLog.count({ where: { action: "generation:unsent-paint-recheck/v1", entityId: f.gameId } })).toBe(Number(allowed));
  expect((await db.generationJob.findUniqueOrThrow({ where: f.where })).status).toBe(allowed ? "QUEUED" : "FAILED");
  expect(await f.budget.readRequest(f.worldId, binding.requestKey)).toMatchObject({ state: "pending", unknownReasons: [] });
  expect(f.render).not.toHaveBeenCalled();
});

it("retains a funded image capacity wait through a restart, a sibling budget deferral and a missed checkpoint", async () => {
  const f = await world(["approved", "approved"]);
  const [waiting, sibling] = f.ids;
  const placement = await resolveLocalPatchBoardsForGame(db, f.gameId, 13);
  const hides = placement.boards.flatMap(board => board.hides);
  const request = (hideId: string, attempt: number) => ({
    requestKey: [hideId, hides.find(hide => hide.id === hideId)!.pose, "render", attempt].join(":"),
    operationFingerprint: "c".repeat(64), reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD,
  });
  await db.targetVariantAsset.update({ where: { id: f.variant(waiting!) },
    data: { status: "PENDING", assetId: null, attempts: 1 } });
  await db.targetVariantAsset.update({ where: { id: f.variant(sibling!) },
    data: { status: "PENDING", assetId: null, attempts: 0 } });
  const delayed = { worldId: f.worldId, ...request(waiting!, 1) };
  await f.budget.reserve(f.worldId, { ...request(waiting!, 1), scope: "image" });
  const priorKey = "synthetic-prior-work";
  const amount = (await f.budget.audit(f.worldId)).remainingMicroUsd - 50_000;
  await f.budget.reserve(f.worldId, { requestKey: priorKey, scope: "image", operationFingerprint: "b".repeat(64), reserveMicroUsd: amount });
  await f.budget.settle(f.worldId, priorKey, bill(priorKey, amount));
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const retryAt = await localPatchImageCapacity(f.ctx, f.gameId).defer(delayed, 45 * 60_000);
  const aboutToExpire = () => db.generationJob.update({ where: f.where, data: { noProgressClaims: 4,
    noProgressSince: new Date(now - 21 * 60_000), nextEligibleAt: null } });
  await aboutToExpire();
  const coldDb = sqliteCheckoutWriter();
  try {
    const failedWrites: string[] = [];
    const watchedDb = coldDb.$extends({ query: { generationJob: {
      async updateMany({ args, query }) {
        const result = await query(args);
        if (args.data.status === "FAILED" && result.count) failedWrites.push("FAILED");
        return result;
      },
    } } }) as unknown as typeof coldDb;
    const worker = { ...f.ctx, db: watchedDb, storage: new DbStorage(watchedDb) };
    const budget = boardWizardBudgetOf(worker);
    f.render.mockImplementation(async (_context, _deps, { hide }) => {
      expect(hide.id).toBe(sibling);
      await budget.reserve(f.worldId, { ...request(sibling!, 1), scope: "image" });
      throw Error("The synthetic sibling should not fit");
    });
    expect(await f.run(worker)).toMatchObject({ claimed: true, pending: true, attention: null });
    expect(await f.job()).toMatchObject({ status: "QUEUED", noProgressClaims: 0, nextEligibleAt: new Date(now + LEAN_RECOVERY_BACKOFF_MS) });
    expect(await budget.readRequest(f.worldId, request(sibling!, 1).requestKey)).toBeNull();

    // A later turn preserves the earlier provider wake even when a sibling
    // throws before the world reaches its ordinary WAIT decision.
    await db.auditLog.create({ data: { id: "damaged-capacity-" + f.gameId, action: IMAGE_CAPACITY_WAIT_ACTION,
      actorType: "SYSTEM", entityType: "Game", entityId: f.gameId, metaJson: "{}" } });
    now = retryAt - 30_000;
    await aboutToExpire();
    f.render.mockRejectedValueOnce(Error("Synthetic sibling worker interrupted"));
    await expect(f.run(worker)).rejects.toThrow("Synthetic sibling worker interrupted");
    expect(await f.job()).toMatchObject({
      status: "QUEUED", currentStep: "local-patch", noProgressClaims: 0, nextEligibleAt: new Date(retryAt),
    });
    expect(failedWrites).toEqual([]);
    expect(await qaTrialPurchasesOpen(worker.db, trialState.trial, f.gameId)).toBe(true);
    expect(await scheduledGenerationGames(worker)).not.toContain(f.gameId);
    expect(await budget.readRequest(f.worldId, delayed.requestKey)).toMatchObject({ state: "pending", unknownReasons: [] });
    expect(await localPatchImageCapacity(worker, f.gameId).claim(delayed)).toEqual({ retryAt });
    now = retryAt;
    expect(await scheduledGenerationGames(worker)).toContain(f.gameId);
    expect(await localPatchImageCapacity(worker, f.gameId).claim(delayed)).toBe("claimed");
  } finally { await coldDb.$disconnect(); }
});

it("rotates unchanged peers and keeps a pending purchase or missing route out of NO_PATH", () => {
  const ready = { hideId: "a", running: false, retry: false, continuity: false };
  const next = reviewTargets26([ready, { ...ready, hideId: "b" }, { ...ready, hideId: "c", running: true }], 1);
  expect(next.ordered.map(x => x.hideId)).toEqual(["b", "a"]);
  const ledger = { pendingRequestKeys: [], held: false, conflictRequestKeys: [], overrunRequestKeys: [], overCapMicroUsd: 0 };
  const checkpoint = { mode: "VERIFIED_WORLD", active: true, now: 1, pendingReviews: 0, ledger,
    remaining: [{ hideId: "a", rest: "window" }] } as const;
  expect(engine.decide({ ...checkpoint, ledger: { ...ledger, pendingRequestKeys: ["one"] } }).kind).toBe("WAIT");
  expect(engine.decide({ ...checkpoint, ledger: { ...ledger, held: true } }).kind).toBe("FAULT");
  expect(engine.decide({ ...checkpoint, remaining: [{ hideId: "a", rest: "unroutable" }] }).kind).toBe("FAULT");
  expect(engine.decide({ ...checkpoint, remaining: [{ hideId: "a", rest: null }] }).kind).toBe("RUN");
});

it.each([12, 13] as const)("refuses direct v%s generation on an already frozen game", async version => {
  const f = await world(["fresh"], version);
  const before = await f.job();
  await stopQaTrial(db, trialState.trial, { kind: "HOLD", gameId: f.gameId });
  expect(await f.run()).toMatchObject({ claimed: false, pending: false, paused: true, attention: "QA_TRIAL_PURCHASE_STOPPED" });
  expect(await f.job()).toEqual(before);
  expect(f.reviewed).not.toHaveBeenCalled();
  await f.check();
});

it("closes direct recovery if a durable stop lands while an existing GET is running", async () => {
  const f = await parkedTrial();
  const resume = vi.spyOn(interruptions, "continueAdmittedReviewInterruptions");
  f.poll.mockImplementationOnce(async () => {
    // The wake was already recorded. Keep that receipt and refuse to
    // resume the held work after the in-flight collection completes.
    expect(await f.receipts()).toBe(1);
    await stopQaTrial(db, trialState.trial, { kind: "STALLED", gameId: f.gameId });
    return 1;
  });
  await f.historicalTurn();
  expect(f.poll).toHaveBeenCalledOnce();
  expect(resume).not.toHaveBeenCalled();
  expect(await f.job()).toEqual(f.saved);
  expect(await f.receipts()).toBe(1);
  expect(f.render).not.toHaveBeenCalled();
  expect(f.reviewed).not.toHaveBeenCalled();
});

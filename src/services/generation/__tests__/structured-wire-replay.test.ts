import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";
import { OpenAiBackgroundReviews } from "../../../infra/generation/openai-background-review";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import { runGenerationPipeline } from "../pipeline";
import { boardWizardWorldId } from "../board-conditioned-wizard";
import * as background from "../continuity-background";
import { sha256Bytes } from "../fixed-sprite";
import { reviewLocalPatchBoard } from "../local-patch-board-review";
import { hasLocalPatchPublicationPolicy } from "../local-patch-publication-policy";
import { localPatchEvidenceRecovery } from "../local-patch-review-recovery";
import { localPatchPainterForGame, runLocalPatchWorldSlice } from "../local-patch-world";
import { STRUCTURED_WIRE_REPLAY, correctedStructuredWire, structuredWireHide } from "../structured-wire-replay";
import { syntheticImage26Wire } from "./image26-complete-wire";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

/** Feed one synthetic response through the former extractor's failure.
 * The sidecar below contains the exact same message, id, model and usage. */
it.each([["journey", 12, "pass"], ["kingdom", 13, "missing"]] as const)(
  "automatically replays the original %s v%i answer once, preserving a %s verdict", async (world, version, mode) => {
    const picture = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8755aa" } }).png().toBuffer();
    state.face = true;
    const f = await prepare(picture, world, version === 13);
    const { gameId, claim } = f, worldId = boardWizardWorldId(gameId);
    const wire = syntheticImage26Wire(version);
    let reread: Buffer | undefined;
    const send = vi.fn<typeof fetch>(async (url, init) => {
      const response = await wire.send(url, init);
      if (init?.method !== "GET") return response;
      const completed = await response.json(), text = completed.output[0].content[0];
      if (mode === "missing") {
        // Every observation exists except the final grade. The transport
        // recovery cannot turn that omission into a new paid assessment.
        const answer = JSON.parse(text.text);
        delete (answer.assessment.assessment ?? answer.assessment).quality.hides[0].verdict.verdict;
        text.text = JSON.stringify(answer);
      }
      text.annotations = [];
      completed.output.unshift({ type: "reasoning", content: [], summary: [] });
      reread = Buffer.from(JSON.stringify(completed));
      return Response.json(completed);
    });
    vi.stubGlobal("fetch", send);
    const never = vi.fn(async () => { throw Error("No new dispatch allowed"); });
    const transport = new OpenAiBackgroundReviews("synthetic-never-live", send);
    const ctx = { ...c, visualReview: { request: never }, backgroundReview: transport,
      avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) };
    const retrieve = transport.retrieve.bind(transport);
    vi.spyOn(transport, "retrieve").mockImplementation(async (id, structured) => {
      const response = await retrieve(id, structured);
      if (response.status !== "completed" || !response.reading.raw) throw Error("Missing synthetic response");
      return { status: "completed", reading: { ...response.reading, raw: null, structuredIssue: "ambiguous" } };
    });
    const where = { id: claim.jobId };
    await db.game.update({ where: { id: gameId }, data: { status: "PAID" } });
    await db.generationJob.update({ where, data: { status: "QUEUED", attempts: 0, currentStep: null } });
    await runGenerationPipeline(ctx, gameId, { hardDeadlineAt: Date.now() + 290_000 });
    const painter = (await localPatchPainterForGame(ctx, gameId, version))!;
    const tick = () => runLocalPatchWorldSlice(ctx, painter, gameId, { maxHides: 1, diagnose: never });
    expect(await tick()).toMatchObject({ claimed: true, pending: true, attention: null });
    const current = () => db.targetVariantAsset.findFirstOrThrow({
      where: { assetId: { not: null }, targetInstance: { gameScene: { gameId } } }, include: { targetInstance: true } });
    const first = await current(), sceneId = first.targetInstance.gameSceneId;
    const hideId = JSON.parse(first.judgeJson!).hide;
    const review = (replay: boolean) => reviewLocalPatchBoard(ctx, { gameId, sceneId }, { fence: async () => {} },
      { onlyHideId: hideId, decideRetained: replay });
    for (let i = 0; i < 2 && (await current()).status !== "FAILED"; i++) await review(false);
    const failed = await current(), prior = JSON.parse(failed.judgeJson!);
    expect(structuredWireHide(failed)).toBe(hideId);
    for (const change of [
      { evidenceReviewAttempt: 2 }, { raw: "{}" }, { reviewedHideIds: ["different"] }, { fingerprint: "0".repeat(64) },
      { dual: { ...prior.boardReview.dual, subject: { ...prior.boardReview.dual.subject, wireFault: "http" } } },
      { dual: { ...prior.boardReview.dual, quality: { ...prior.boardReview.dual.quality, structuredFault: { code: "shape", path: "" } } } },
    ]) expect(structuredWireHide({ ...failed, judgeJson: JSON.stringify({ ...prior,
      boardReview: { ...prior.boardReview, ...change } }) })).toBeNull();
    expect(wire.stats()).toMatchObject({ reviews: 1, images: 2, errors: [] });
    expect(reread).toBeDefined();
    const store = new PrismaRetainedPurchaseStore(db), key = prior.boardReview.requestKey;
    const original = await store.original(worldId, key);
    const round = () => background.backgroundRoundOfKey(db, gameId, worldId, key);
    const before = await round();
    expect(before?.terminal).toMatchObject({ kind: "outcome", state: "unusable", providerStatus: "completed" });
    const ledger = () => db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } });
    const initialLedger = await ledger();
    send.mockClear();
    send.mockImplementation(never);
    expect(await review(true)).toMatchObject({ state: "pending", costCents: 0 });
    expect((await current()).judgeJson).toBe(failed.judgeJson);
    vi.stubEnv("APP_ENV", "qa");
    vi.stubEnv("PAYMENT_PROVIDER", "mock");
    vi.stubEnv("QA_IMAGE26_TRIAL", state.trial);
    vi.stubEnv("QA_IMAGE26_REVIEW_DIGESTS", sha256Bytes(reread!));
    await db.$transaction(tx => new PrismaRetainedPurchaseStore(tx).attachReviewGet(worldId, key, reread!));
    expect((await store.get(worldId, key))?.recoveredFromPayloadSha256).toBe(original?.payloadSha256);
    const trial = state.trial;
    state.trial += "different";
    try { expect(await correctedStructuredWire(db, gameId, worldId, prior.boardReview.dual)).toBeNull(); }
    finally { state.trial = trial; }
    if (mode === "pass") {
      const changed = vi.spyOn(background, "backgroundRoundOfKey").mockResolvedValueOnce({ ...before!,
        intent: { ...before!.intent, bodySha256: "b".repeat(64) } });
      try { expect(await review(true)).toMatchObject({ state: "pending", reason: "The original structured request changed", costCents: 0 }); }
      finally { changed.mockRestore(); }
      expect((await current()).judgeJson).toBe(failed.judgeJson);
    }
    expect(await tick()).toMatchObject({ claimed: true, pending: true, attention: null, outcomes: [] });
    const decided = await current(), receipt = JSON.parse(decided.judgeJson!);
    expect(decided).toMatchObject({ status: mode === "pass" ? "GENERATED" : "FAILED",
      attempts: failed.attempts, assetId: failed.assetId });
    expect(receipt.reviewHistory.at(-1)).toMatchObject({ supersededBy: STRUCTURED_WIRE_REPLAY,
      boardReview: prior.boardReview, lastError: failed.lastError, wireFault: "schema" });
    expect(receipt.boardReview).toMatchObject({ requestKey: key, evidenceReviewAttempt: 1,
      fingerprint: prior.boardReview.fingerprint, raw: JSON.parse(reread!.toString()).output[1].content[0].text });
    expect(receipt.qualityDisposition.state).toBe(mode === "pass" ? "acceptable" : "unresolved");
    if (mode === "missing") expect(receipt.boardReview.dual.quality.structuredFault.code).toBe("shape");
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: claim.childId } });
    expect(await hasLocalPatchPublicationPolicy(ctx, { gameId, hideId, sceneVersion: version, variantId: decided.id,
      attempts: decided.attempts, assetId: decided.assetId!, identityAssetId: child.identityAssetId!,
      identitySha256: receipt.boardReview.dual.identitySha256, imageSha256: receipt.judgedSha256,
      geometrySha256: receipt.geometrySha256, judgeJson: decided.judgeJson })).toBe(mode === "pass");
    expect(localPatchEvidenceRecovery(decided)?.retry).not.toBe(true);
    expect(structuredWireHide(decided)).toBeNull();
    await review(true);
    expect((await current()).judgeJson).toBe(decided.judgeJson);
    expect(await round()).toEqual(before);
    expect(await store.original(worldId, key)).toEqual(original);
    expect(await ledger()).toEqual(initialLedger);
    expect((await db.generationJob.findUniqueOrThrow({ where })).status).toBe("QUEUED");
    expect(send).not.toHaveBeenCalled();
    expect(never).not.toHaveBeenCalled();
  }, 90_000);

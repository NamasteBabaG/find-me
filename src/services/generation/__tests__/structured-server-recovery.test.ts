import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { MEDIUM_MISSING_GRACE_MS } from "../../../domain/generation/background-review-round";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";
import { OpenAiBackgroundReviews } from "../../../infra/generation/openai-background-review";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import { runGenerationPipeline } from "../pipeline";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { backgroundRoundOfKey } from "../continuity-background";
import { reviewLocalPatchBoard } from "../local-patch-board-review";
import { hasLocalPatchPublicationPolicy } from "../local-patch-publication-policy";
import { localPatchEvidenceRecovery } from "../local-patch-review-recovery";
import { localPatchPainterForGame, runLocalPatchWorldSlice, LOCAL_PATCH_NEEDS_RELEASE, STRUCTURED_REVIEW_HOLD_26 } from "../local-patch-world";
import { continueAdmittedReviewInterruptions, openAdmittedInterruptions } from "../subject-upgrade";
import { qaWorkerJobs, qaWorkerPreflight } from "../qa-generation-worker";
import { approvedSiblingReservations26 } from "../same-pixel-review";
import { STRUCTURED_SERVER_DIRECTION, structuredServerAdmission26, structuredServerFailure26, structuredServerReservation26, structuredServerRetry26 } from "../structured-server-recovery";
import { syntheticImage26Wire } from "./image26-complete-wire";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each([["journey", "server_error", 13], ["kingdom", "missing", 13],
  ["journey", "missing", 12], ["kingdom", "server_error", 12],
  ["journey", "lost", 13], ["kingdom", "partial", 12]] as const)(
  "continues one proven %s %s at v%i on identical pixels with the prior cost held", async (world, failure, version) => {
    const picture = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8755aa" } }).png().toBuffer();
    state.face = true;
    const { gameId, claim } = await prepare(picture, world, version === 13);
    const wire = syntheticImage26Wire(version), send = vi.fn(wire.send);
    vi.stubGlobal("fetch", send);
    const never = vi.fn(async () => { throw Error("Unexpected alternate dispatch"); });
    const transport = new OpenAiBackgroundReviews("synthetic-never-live", send);
    const ctx = { ...c, visualReview: { request: never }, backgroundReview: transport,
      avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) };
    const create = vi.spyOn(transport, "create");
    if (failure === "lost") create.mockRejectedValueOnce(new Error("Synthetic lost acknowledgment"));
    const retrieve = transport.retrieve.bind(transport);
    let first: string | undefined;
    vi.spyOn(transport, "retrieve").mockImplementation(async (responseId, structured) => {
      first ??= responseId;
      if (failure === "partial") return { status: "incomplete", reading: { responseId, model: "gpt-6.1-sol",
        serviceTier: "flex", finishReason: "incomplete", usage: null, raw: null } };
      if (failure === "missing" && first === responseId) return { status: "missing" };
      if (failure === "server_error" && first !== responseId) return retrieve(responseId, structured);
      return { status: "failed", reading: { responseId, model: "gpt-6.1-sol", serviceTier: "flex", finishReason: "failed",
        usage: null, raw: null, providerError: { code: "server_error", message: "Synthetic server failure" } } };
    });
    const where = { id: claim.jobId }, worldId = boardWizardWorldId(gameId);
    const job = () => db.generationJob.findUniqueOrThrow({ where });
    await db.game.update({ where: { id: gameId }, data: { status: "PAID" } });
    await db.generationJob.update({ where, data: { status: "QUEUED", attempts: 0, currentStep: null } });
    await runGenerationPipeline(ctx, gameId, { hardDeadlineAt: Date.now() + 290_000 });
    const painter = (await localPatchPainterForGame(ctx, gameId, version))!;
    expect(await runLocalPatchWorldSlice(ctx, painter, gameId, { maxHides: 1, diagnose: never }))
      .toMatchObject({ claimed: true, pending: true, attention: null });
    const current = () => db.targetVariantAsset.findFirstOrThrow({
      where: { assetId: { not: null }, targetInstance: { gameScene: { gameId } } }, include: { targetInstance: true } });
    const image = await current(), sceneId = image.targetInstance.gameSceneId;
    const hideId = JSON.parse(image.judgeJson!).hide;
    const review = () => reviewLocalPatchBoard(ctx, { gameId, sceneId }, { fence: async () => {} }, { onlyHideId: hideId });
    const budget = boardWizardBudgetOf(ctx), audit = () => budget.audit(worldId);
    const recover = () => continueAdmittedReviewInterruptions(ctx, gameId, {}, Date.now() + 290_000);
    await review();
    expect(create).toHaveBeenCalledTimes(1);
    if (failure === "missing") {
      await review();
      expect((await audit()).unknownRequestKeys).toHaveLength(0);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + MEDIUM_MISSING_GRACE_MS + 1000);
    }
    await review();
    const held = await audit();
    if (failure === "lost" || failure === "partial") {
      expect(held).toMatchObject({ held: false, pendingRequestKeys: [] });
      expect(held.unknownRequestKeys).toHaveLength(1);
      expect(held.reservedMicroUsd).toBeGreaterThan(0);
      const key = held.unknownRequestKeys[0]!;
      expect(await structuredServerFailure26(ctx, gameId, worldId, key)).toBe(false);
      expect(await recover()).toBe("none");
      const first = await backgroundRoundOfKey(db, gameId, worldId, key);
      expect(await approvedSiblingReservations26(db, gameId, first!.intent.binding)).toBe(false);
      const moved = await runLocalPatchWorldSlice(ctx, painter, gameId, { maxHides: 1, diagnose: never });
      expect(moved).toMatchObject({ claimed: true, pending: true, attention: null });
      expect(moved.outcomes.some(o => o.hideId !== hideId)).toBe(true);
      expect(create).toHaveBeenCalledTimes(1);
      expect((await audit()).reservedMicroUsd).toBeGreaterThanOrEqual(held.reservedMicroUsd);
      expect(await budget.readContinuationApproval(worldId, key)).toBeFalsy();
      expect(await backgroundRoundOfKey(db, gameId, worldId, key)).toEqual(first);
      return;
    }
    expect(held.held).toBe(true);
    expect(held.unknownRequestKeys).toHaveLength(1);
    const key = held.unknownRequestKeys[0]!;
    const reservation = await budget.readRequest(worldId, key);
    expect(reservation).toMatchObject({ state: "unknown", origin: "reserved", scope: "judge", reserveMicroUsd: held.reservedMicroUsd });
    const original = () => new PrismaRetainedPurchaseStore(db).original(worldId, key);
    const saved = await original(), round = await backgroundRoundOfKey(db, gameId, worldId, key);
    expect(await structuredServerFailure26(ctx, gameId, worldId, key)).toBe(true);
    expect(await structuredServerAdmission26(ctx, gameId, worldId, key)).toBe(false);
    expect(await structuredServerReservation26(ctx, gameId, worldId, key)).toBe(false);
    const trial = state.trial;
    state.trial += "different";
    try { expect(await structuredServerFailure26(ctx, gameId, worldId, key)).toBe(false); }
    finally { state.trial = trial; }
    const wrong = vi.spyOn(PrismaRetainedPurchaseStore.prototype, "original").mockResolvedValueOnce({
      ...saved!, bytes: Buffer.from(JSON.stringify({ ...JSON.parse(saved!.bytes.toString()), raw: "An existing assessment" })) });
    try { expect(await structuredServerFailure26(ctx, gameId, worldId, key)).toBe(false); }
    finally { wrong.mockRestore(); }
    if (failure === "server_error") {
      // The historical worker parked this proven failure without naming its
      // key. The regular scheduled worker must be able to discover and resume.
      await db.generationJob.update({ where, data: { status: "FAILED", currentStep: LOCAL_PATCH_NEEDS_RELEASE,
        lastError: STRUCTURED_REVIEW_HOLD_26 } });
      const jobs = qaWorkerJobs(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }, async () => true);
      expect((await jobs.discover()).recovery).toContain(gameId);
      await jobs.run(gameId, true);
      expect(await job()).toMatchObject({ status: "QUEUED", currentStep: "local-patch", lastError: null });
    } else expect(await recover()).toBe("done");
    expect(await recover()).toBe("none");
    const marked = await current();
    expect(structuredServerRetry26(marked)).toBe(true);
    expect(localPatchEvidenceRecovery(marked)).toMatchObject({ attempt: 1, nextAttempt: 2, retry: true });
    expect(await structuredServerAdmission26(ctx, gameId, worldId, key)).toBe(true);
    expect(await structuredServerReservation26(ctx, gameId, worldId, key)).toBe(true);
    expect(await audit()).toMatchObject({ held: false, reservedMicroUsd: held.reservedMicroUsd, unknownRequestKeys: [key] });
    expect(create).toHaveBeenCalledTimes(1);
    await review();
    expect(create).toHaveBeenCalledTimes(2);
    const [before, after] = create.mock.calls.map(([body]) => JSON.stringify(body));
    expect(after!.replace(JSON.stringify(STRUCTURED_SERVER_DIRECTION).slice(1, -1), ""))
      .toBe(before!.replace('"service_tier":"flex"', '"service_tier":"default"'));
    await review();
    const final = await current(), receipt = JSON.parse(final.judgeJson!);
    expect(final).toMatchObject({ assetId: image.assetId, attempts: image.attempts });
    expect(receipt.evidenceAttempts).toHaveLength(1);
    expect(receipt.reviewInterruption.requestKey).toBe(key);
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: claim.childId } });
    expect(await hasLocalPatchPublicationPolicy(ctx, { gameId, hideId, sceneVersion: version, variantId: final.id,
      attempts: final.attempts, assetId: final.assetId!, identityAssetId: child.identityAssetId!,
      identitySha256: receipt.boardReview.dual?.identitySha256 ?? receipt.reviewInterruption.identitySha256,
      imageSha256: receipt.judgedSha256, geometrySha256: receipt.geometrySha256, judgeJson: final.judgeJson }))
      .toBe(failure === "server_error");
    if (failure === "server_error") {
      expect(final.status).toBe("GENERATED");
      expect(await structuredServerAdmission26(ctx, gameId, worldId, key)).toBe(false);
      expect(await structuredServerReservation26(ctx, gameId, worldId, key)).toBe(true);
      const sibling = { hideId: "other", variantId: "different", imageSha256: "a".repeat(64) };
      expect(await approvedSiblingReservations26(db, gameId, sibling, await audit())).toBe(true);
      expect(await approvedSiblingReservations26(db, gameId, round!.intent.binding)).toBe(false);
      const grant = await db.auditLog.findUniqueOrThrow({ where: { id: receipt.reviewInterruption.recoveryId } });
      const edit = (metaJson: string | null) => db.auditLog.update({ where: { id: grant.id }, data: { metaJson } });
      await edit("{}");
      try {
        expect(await structuredServerReservation26(ctx, gameId, worldId, key)).toBe(false);
        expect(await approvedSiblingReservations26(db, gameId, sibling)).toBe(false);
        expect(await openAdmittedInterruptions(ctx, gameId)).toBe("blocked");
        await expect(budget.reserve(worldId, { scope: "judge", requestKey: "invalid-proof-sibling",
          operationFingerprint: "e".repeat(64), reserveMicroUsd: 12_000 })).rejects.toMatchObject({ code: "world_held" });
        expect(await budget.readRequest(worldId, "invalid-proof-sibling")).toBeFalsy();
      }
      finally { await edit(grant.metaJson); }
      expect(await qaWorkerPreflight(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }))
        .toMatchObject({ reservedMicroUsd: held.reservedMicroUsd });
      expect(receipt.boardReview.evidenceReviewAttempt).toBe(2);
      expect(receipt.boardReview.requestKey).not.toBe(key);
      expect(receipt.qualityDisposition.state).toBe("acceptable");
      expect(await audit()).toMatchObject({ held: false, reservedMicroUsd: held.reservedMicroUsd });
    } else {
      expect((await audit()).unknownRequestKeys).toHaveLength(2);
      const second = (await audit()).unknownRequestKeys.find(k => k !== key)!;
      expect(await structuredServerReservation26(ctx, gameId, worldId, second)).toBe(false);
      expect(await openAdmittedInterruptions(ctx, gameId)).toEqual(new Map());
      expect(await recover()).toBe("none");
      expect((await audit()).held).toBe(false);
      expect(await approvedSiblingReservations26(db, gameId, round!.intent.binding)).toBe(false);
      expect(await approvedSiblingReservations26(db, gameId, {
        hideId: 'other', variantId: 'other', imageSha256: 'a'.repeat(64) }, await audit())).toBe(true);
      expect((await audit()).reservedMicroUsd).toBeGreaterThan(held.reservedMicroUsd);
    }
    expect(await budget.readRequest(worldId, key)).toEqual(reservation);
    expect(await original()).toEqual(saved);
    expect(await backgroundRoundOfKey(db, gameId, worldId, key)).toEqual(round);
    expect(create).toHaveBeenCalledTimes(2);
    expect(wire.stats()).toMatchObject({ images: 2, reviews: 2, errors: [] });
    if (failure === "missing") {
      const before = await audit();
      const moved = await runLocalPatchWorldSlice(ctx, painter, gameId, { maxHides: 1, diagnose: never });
      expect(moved).toMatchObject({ claimed: true, pending: true, attention: null });
      expect(moved.outcomes.some(o => o.hideId !== hideId)).toBe(true);
      expect((await audit()).reservedMicroUsd).toBeGreaterThanOrEqual(before.reservedMicroUsd);
      expect(create).toHaveBeenCalledTimes(2);
    }
    expect(never).not.toHaveBeenCalled();
  }, 235_000);

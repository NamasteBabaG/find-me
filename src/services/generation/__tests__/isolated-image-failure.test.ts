import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from "../../../domain/generation/sunburst-painter";
import { auditWorldBudget } from "../../../domain/generation/world-budget";
import * as progress from "../../../domain/scene/local-patch-progress";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { OpenAiBackgroundReviews } from "../../../infra/generation/openai-background-review";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import { runGenerationPipeline } from "../pipeline";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { localPatchPainterForGame, runLocalPatchWorldSlice } from "../local-patch-world";
import { countIsolated, isolatedByGame, isolatedFailures } from "../isolated-failures";
import { qaWorkerJobs, qaWorkerPreflight } from "../qa-generation-worker";
import { singleMediumReviewPolicyOf } from "../single-medium-policy";
import { localPatchBudgetReadyForPublication } from "../local-patch-interruption-recovery";
import { syntheticImage26Wire } from "./image26-complete-wire";
import { QA_SPARES } from "../../../../content/detectives/spare-release";
import * as environment from "../../../lib/env";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";
import { readSpareChoice, SPARE_CHOICE } from "../spare-choice";
import { retainedPayloadDigest } from "../../../domain/generation/retained-purchase";
import { interruptedLocalPatchImageRequest } from "../../../domain/scene/local-patch-image-request";
import { verifiedEmptyImage } from "../local-patch-empty-image";
import { resolveLocalPatchBoardsForGame } from "../source-placement-release";
import { boardsOfWorlds } from "../../world-catalog.service";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const interruptions = [[12, "world"], [13, "world"], [13, "hide"]] as const;
it.each(interruptions)("isolates unpriced images at v%i after exhausting the %s allowance", async (version, limit) => {
  const picture = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8755aa" } }).png().toBuffer();
  state.face = true;
  const { gameId, claim } = await prepare(picture, "journey", version === 13);
  const wire = syntheticImage26Wire(version);
  const failures = limit === "world" ? 3 : 2;
  let paints = 0;
  const send: typeof fetch = async (url, init) => {
    if (new URL(String(url)).pathname === "/v1/images/edits" && init?.method === "POST" &&
      init.body instanceof FormData && init.body.get("quality") === "high" && ++paints <= failures)
      return Response.json({ error: { type: "server_error", code: "server_error", message: "Synthetic failure" } },
        { status: 500, headers: { "x-request-id": "req_synthetic_failure_" + paints } });
    return wire.send(url, init);
  };
  vi.stubGlobal("fetch", send);
  const never = vi.fn(async () => { throw Error("Unexpected alternate dispatch"); });
  const ctx = { ...c, visualReview: { request: never }, backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live", send),
    avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) };
  const where = { id: claim.jobId }, worldId = boardWizardWorldId(gameId);
  await db.game.update({ where: { id: gameId }, data: { status: "PAID" } });
  await db.generationJob.update({ where, data: { status: "QUEUED", attempts: 0, currentStep: null } });
  await runGenerationPipeline(ctx, gameId, { hardDeadlineAt: Date.now() + 290_000 });
  const painter = (await localPatchPainterForGame(ctx, gameId, version))!;
  const step = () => runLocalPatchWorldSlice(ctx, painter, gameId, { maxHides: 1, diagnose: never });
  const budget = boardWizardBudgetOf(ctx), audit = () => budget.audit(worldId);
  const interrupted = new Set<string>();
  // Journey grants at most one replacement per hide, on two distinct hides.
  // For the world limit use ordinary scheduling from start to finish.
  for (let i = 1; i <= failures; i++) {
    const attempt = limit === "hide" ? i : 1;
    if (attempt === 2) {
      // Put the one eligible, already granted replacement first for this
      // turn only. Do not fabricate its approval, request, charge or row.
      const order = progress.localPatchProgressOrder;
      vi.spyOn(progress, "localPatchProgressOrder").mockImplementationOnce(items =>
        order(items).sort((a, b) => b.served - a.served));
    }
    const turn = await step(), a = await audit();
    expect(turn).toMatchObject({ claimed: true, pending: true, attention: null });
    expect(turn.outcomes).toMatchObject([{ state: "stopped", attempt, assetId: null }]);
    const { hideId } = turn.outcomes[0]!;
    interrupted.add(hideId);
    expect(interrupted.size).toBe(limit === "world" ? i : 1);
    expect(paints).toBe(i);
    expect(a.unknownRequestKeys).toHaveLength(i);
    expect(a).toMatchObject({ held: false, pendingRequestKeys: [], reservedMicroUsd: i * SUNBURST_IMAGE_RESERVE_MICRO_USD });
    const key = a.unknownRequestKeys.find(key => key.startsWith(hideId + ":") && key.endsWith(":render:" + attempt))!;
    expect(await budget.readRequest(worldId, key)).toMatchObject({
      scope: "image", state: "unknown", origin: "reserved", reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD });
    const grant = await budget.readContinuationApproval(worldId, key);
    if (i < failures) expect(grant?.version).toBe("world-automatic-image-recovery/v1");
    else expect(grant).toBeFalsy();
  }
  expect(await singleMediumReviewPolicyOf(db, gameId)).toBeFalsy();
  const holds = await isolatedByGame(db, gameId);
  expect(holds.size).toBe(1);
  const [key, { subject }] = [...holds][0]!;
  const finalAttempt = limit === "world" ? 1 : 2;
  expect(key.endsWith(":render:" + finalAttempt)).toBe(true);
  expect(key.startsWith(subject.hideId + ":")).toBe(true);
  // The raw ledger must remain held. Isolation only covers another subject.
  const ledger = (await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId))!;
  expect(auditWorldBudget(ledger.snapshot, 6_000_000).held).toBe(true);
  expect(await countIsolated(db, ledger.snapshot, subject)).toEqual(new Set());
  expect(await countIsolated(db, ledger.snapshot, { scope: "image", requestKey: key.replace(/:1$/, ":2"),
    reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD, operationFingerprint: "f".repeat(64) })).toEqual(new Set());
  const scope = { mode: "authorized-qa" as const, commit: "a".repeat(40) };
  const jobs = qaWorkerJobs(ctx, scope, async () => true);
  const before = await audit();
  expect(await qaWorkerPreflight(ctx, scope)).toMatchObject({ verified: 1, reservedMicroUsd: before.reservedMicroUsd });
  const job = await db.generationJob.findUniqueOrThrow({ where });
  expect(job).toMatchObject({ status: "QUEUED", currentStep: "local-patch" });
  // Respect the persisted backoff. Advancing only Date leaves all claims,
  // payment checks, subject filters, CAS and provider guards intact.
  if (job.nextEligibleAt && job.nextEligibleAt.getTime() > Date.now()) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(job.nextEligibleAt.getTime() + 1);
  }
  expect(await jobs.discover()).toMatchObject({ generation: [gameId], failures: 0 });
  const next = await step(), after = await audit();
  expect(next).toMatchObject({ claimed: true, pending: true, attention: null });
  expect(next.outcomes).toMatchObject([{ state: "generated", attempt: 1, assetId: expect.any(String) }]);
  expect(interrupted.has(next.outcomes[0]!.hideId)).toBe(false);
  expect(paints).toBe(failures + 1);
  expect(wire.stats()).toMatchObject({ images: 2, portraits: 1, errors: [] });
  expect(never).not.toHaveBeenCalled();
  expect(after).toMatchObject({ held: false, unknownRequestKeys: before.unknownRequestKeys,
    reservedMicroUsd: before.reservedMicroUsd, overCapMicroUsd: 0, pendingRequestKeys: [] });
  expect(after.settledMicroUsd).toBeGreaterThan(before.settledMicroUsd);
  expect(await budget.readContinuationApproval(worldId, key)).toBeFalsy();
  expect(await isolatedByGame(db, gameId)).toEqual(holds);
  expect(await db.targetVariantAsset.findUniqueOrThrow({ where: { id: subject.variantId } }))
    .toMatchObject({ assetId: null, attempts: finalAttempt });
  expect(await localPatchBudgetReadyForPublication(budget, worldId, version, { reviewRecoveryV3: true })).toBe(false);
}, 180_000);

const thirdCases = [["ordinary third", "journey", 12], ["ordinary third", "kingdom", 12],
  ["ordinary third", "journey", 13], ["ordinary third", "kingdom", 13], ["spare third", "journey", 13]] as const;
it.each(thirdCases)("isolates only an authenticated unknown %s painting in %s v%i", async (route, world, version) => {
  const picture = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#6755aa" } }).png().toBuffer();
  state.face = true;
  const settings = environment.env;
  const spare = route === "spare third";
  const flag = spare ? vi.spyOn(environment, "env").mockImplementation(() => ({ ...settings(), LOCAL_PATCH_SPARE_SPOTS: "v1" })) : null;
  const { gameId, claim } = await prepare(picture, world, version === 13);
  flag?.mockRestore();
  const release = spare ? QA_SPARES.find(r => r.profile.boardId === "sydney")! : null;
  const context = await resolveLocalPatchBoardsForGame(db, gameId, version);
  const board = context.boards.find(b => b.board === (release?.profile.boardId ?? boardsOfWorlds([world])[0]))!;
  const hide = release ? board.hides.find(h => h.id === release.profile.hideId)! : board.hides[0]!;
  const hideId = hide.id;
  const key = [hideId, release?.profile.replacement.pose ?? hide.pose, "render", 3].join(":");
  const wire = syntheticImage26Wire(version, spare ? [hideId] : []);
  let failures = 0, rendering = "";
  const send: typeof fetch = async (url, init) => {
    if (rendering === key && new URL(String(url)).pathname === "/v1/images/edits" && init?.method === "POST" &&
      init.body instanceof FormData && init.body.get("quality") === "high")
      return Response.json({ error: { type: "server_error", code: "server_error", message: "Synthetic failure" } },
        { status: 500, headers: { "x-request-id": "req_synthetic_spare_failure_" + ++failures } });
    const response = await wire.send(url, init);
    if (!spare && init?.method === "GET" && new URL(String(url)).pathname.startsWith("/v1/responses/")) {
      const packet = await response.json(), text = packet.output[0].content[0], answer = JSON.parse(text.text);
      const subject = (answer.assessment.assessment ?? answer.assessment).subject;
      if (subject.hideId === hideId) {
        subject.checks.photoLikeness.status = "fail";
        subject.faults = [{ check: "photoLikeness", where: "Synthetic marker face has a different brow shape." }];
        text.text = JSON.stringify(answer);
      }
      return Response.json(packet);
    }
    return response;
  };
  vi.stubGlobal("fetch", send);
  const never = vi.fn(async () => { throw Error("Unexpected alternate dispatch"); });
  const ctx = { ...c, visualReview: { request: never }, backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live", send),
    avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) };
  const where = { id: claim.jobId }, worldId = boardWizardWorldId(gameId);
  await db.game.update({ where: { id: gameId }, data: { status: "PAID" } });
  await db.generationJob.update({ where, data: { status: "QUEUED", attempts: 0, currentStep: null } });
  await runGenerationPipeline(ctx, gameId, { hardDeadlineAt: Date.now() + 290_000 });
  const deps = (await localPatchPainterForGame(ctx, gameId, version))!;
  const painter: typeof deps = { ...deps, render: async input => {
    rendering = input.requestKey;
    try { return await deps.render(input); } finally { rendering = ""; }
  } };
  const step = () => runLocalPatchWorldSlice(ctx, painter, gameId, { maxHides: 1, diagnose: never });
  // Give this pilot hide first place whenever it is eligible. The production
  // renderer, judges, transaction fences and payment gates stay in the path.
  const order = progress.localPatchProgressOrder;
  const prioritize = (candidate: progress.ProgressCandidate) =>
    Number((candidate as { item?: { hide: { id: string } } }).item?.hide.id === hideId);
  const sort = vi.spyOn(progress, "localPatchProgressOrder").mockImplementation(items =>
    order(items).sort((a, b) => prioritize(b) - prioritize(a)));
  vi.useFakeTimers({ toFake: ["Date"] });
  for (let i = 0; i < 10 && !failures; i++) {
    const turn = await step();
    expect(turn).toMatchObject({ claimed: true, pending: true, attention: null });
    if (failures) expect(turn.outcomes).toMatchObject([{ hideId, attempt: 3, state: "stopped" }]);
    vi.setSystemTime(Date.now() + 65_000);
  }
  sort.mockRestore();
  expect(failures).toBe(1);
  expect(wire.stats()).toEqual({ images: 3, portraits: 1, portraitChecks: 1, reviews: 2, errors: [] });
  expect(interruptedLocalPatchImageRequest(key)).toBeNull();
  const choice = release ? (await readSpareChoice(db, gameId, release))! : null;
  if (spare) expect(choice?.requestKey).toBe(key);
  const row = await db.targetVariantAsset.findFirstOrThrow({ where: { variant: "A", targetInstance: {
    targetId: hide.targetId, gameScene: { gameId, sceneSlug: board.board } } } });
  const rowWhere = { id: row.id };
  expect(row).toMatchObject({ status: "PENDING", attempts: 3 });
  const prior = JSON.parse(row.judgeJson!);
  expect(prior.spareChoiceSha256).toBe(choice?.choiceSha256);
  if (!spare) expect(prior.boardReview.dual.subject.failedChecks).toEqual(["photoLikeness"]);
  const { snapshot } = (await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId))!;
  const request = snapshot.requests.find(r => r.requestKey === key)!;
  const budget = boardWizardBudgetOf(ctx);
  const before = await budget.audit(worldId);
  expect(before).toMatchObject({ held: false, unknownRequestKeys: [key], pendingRequestKeys: [],
    reservedMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD });
  expect(auditWorldBudget(snapshot, 6_000_000).held).toBe(true);
  expect(await budget.readContinuationApproval(worldId, key)).toBeFalsy();
  const subject = { hideId, variantId: row.id, imageSha256: prior.judgedSha256 };
  expect((await isolatedByGame(db, gameId)).get(key)?.subject).toEqual(subject);
  const other = { hideId: "other-hide", variantId: "other", imageSha256: "a".repeat(64) };
  expect(await countIsolated(db, snapshot, other)).toEqual(new Set([key]));
  for (const alias of [{ ...other, hideId }, { ...other, variantId: row.id }, { ...other, imageSha256: subject.imageSha256 }])
    expect(await countIsolated(db, snapshot, alias)).toEqual(new Set());
  for (const bill of [key, [hideId, hide.pose, "render", 1].join(":"), [hideId, hide.pose, "render", 2].join(":"),
      prior.boardReview.dual.quality.requestKey]) {
    const changed = { ...snapshot, requests: snapshot.requests.map(r => r.requestKey === bill
      ? { ...r, operationFingerprint: "c".repeat(64) } : r) };
    expect(await isolatedFailures(db, changed)).toEqual(new Map());
  }
  const changedUse = { ...snapshot, requests: snapshot.requests.map(r =>
    r.requestKey === (choice?.first.reviewRequestKey ?? prior.boardReview.dual.quality.requestKey) && r.state === "settled"
      ? { ...r, evidence: { ...r.evidence, amountMicroUsd: r.evidence.amountMicroUsd - 1 } } : r) };
  expect(await isolatedFailures(db, changedUse)).toEqual(new Map());
  expect(await isolatedFailures(db, { ...snapshot, requests: snapshot.requests.map(r => r.requestKey === key
    ? { ...r, reserveMicroUsd: r.reserveMicroUsd - 1 } : r) })).toEqual(new Map());

  // A valid no-output receipt for another crop, even with a fresh digest,
  // cannot explain this third purchase.
  const retained = (await new PrismaRetainedPurchaseStore(db).original(worldId, key))!;
  const envelope = JSON.parse(retained.bytes.toString());
  if (spare) expect(envelope.authoredReturn.crop).not.toEqual(prior.authoredReturn.crop);
  const bytes = Buffer.from(JSON.stringify({ ...envelope, authoredReturn: spare ? prior.authoredReturn : { ...prior.authoredReturn, crop: null } }));
  const ordinary = { ...retained, bytes, payloadSha256: retainedPayloadDigest(bytes) };
  expect(verifiedEmptyImage(request, ordinary)).toBe(true);
  const receipts = vi.spyOn(PrismaRetainedPurchaseStore.prototype, "original");
  receipts.mockResolvedValueOnce(ordinary);
  expect(await isolatedByGame(db, gameId)).toEqual(new Map());
  receipts.mockResolvedValueOnce(null);
  expect(await isolatedByGame(db, gameId)).toEqual(new Map());
  const possibleImage = Buffer.from(JSON.stringify({ ...envelope, bytesBase64: "AQ==" }));
  receipts.mockResolvedValueOnce({ ...retained, bytes: possibleImage, payloadSha256: retainedPayloadDigest(possibleImage) });
  expect(await isolatedByGame(db, gameId)).toEqual(new Map());
  receipts.mockRestore();

  // Changes are confined to the synthetic transaction and then rolled back.
  const rollback = new Error("rollback synthetic mutations");
  await expect(db.$transaction(async tx => {
    for (const change of [{ boardReview: undefined }, { spareChoiceSha256: "b".repeat(64) },
      { boardReview: { ...prior.boardReview, raw: "{}" } }, { selfRepair: { phase: "applying" } },
      { qualityDisposition: { state: "acceptable" } }, { wireFault: "schema" },
      { placementGuide: { ...prior.placementGuide, attempt: spare ? 2 : 3 } }, { measuredFraction: -1 }]) {
      await tx.targetVariantAsset.update({ where: rowWhere, data: { judgeJson: JSON.stringify({ ...prior, ...change }) } });
      expect(await isolatedFailures(tx, snapshot)).toEqual(new Map());
    }
    await tx.targetVariantAsset.update({ where: rowWhere, data: { judgeJson: null } });
    expect(await countIsolated(tx, snapshot, other)).toEqual(new Set());
    await tx.targetVariantAsset.update({ where: rowWhere, data: { judgeJson: row.judgeJson } });
    await tx.fileBlob.update({ where: { key: "game/" + row.assetId + ".png" }, data: { data: new Uint8Array([1]) } });
    expect(await isolatedFailures(tx, snapshot)).toEqual(new Map());
    throw rollback;
  }, { timeout: 30_000 })).rejects.toBe(rollback);
  if (spare) await expect(db.$transaction(async tx => {
    const seal = await tx.auditLog.findFirstOrThrow({ where: { entityId: gameId, action: SPARE_CHOICE } });
    await tx.auditLog.update({ where: { id: seal.id }, data: { id: "absent-synthetic-choice" } });
    expect(await isolatedFailures(tx, snapshot)).toEqual(new Map());
    throw rollback;
  }, { timeout: 30_000 })).rejects.toBe(rollback);
  expect((await qaWorkerJobs(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }, async () => true)
    .discover()).generation).toContain(gameId);
  const next = await step();
  expect(next).toMatchObject({ claimed: true, pending: true, attention: null });
  expect(next.outcomes).toMatchObject([{ state: "generated", attempt: 1, assetId: expect.any(String) }]);
  expect(next.outcomes[0]!.hideId).not.toBe(hideId);
  expect(failures).toBe(1);
  expect(never).not.toHaveBeenCalled();
  expect((await new PrismaRetainedPurchaseStore(db).original(worldId, key))?.payloadSha256).toBe(retained.payloadSha256);
  expect(await db.targetVariantAsset.findUniqueOrThrow({ where: rowWhere })).toEqual(row);
  expect(await budget.readRequest(worldId, key)).toEqual(request);
  expect(await budget.readContinuationApproval(worldId, key)).toBeFalsy();
  const after = await budget.audit(worldId);
  expect(after).toMatchObject({ unknownRequestKeys: [key], reservedMicroUsd: before.reservedMicroUsd, overCapMicroUsd: 0 });
  expect(after.settledMicroUsd).toBeGreaterThan(before.settledMicroUsd);
  expect(await localPatchBudgetReadyForPublication(budget, worldId, version, { reviewRecoveryV3: true })).toBe(false);
}, 300_000);

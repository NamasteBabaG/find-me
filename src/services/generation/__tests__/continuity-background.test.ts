import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../../lib/test-schema";
import { DbStorage } from "../../../infra/storage/db";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { retainedPurchaseKey } from "../../../infra/db/prisma-retained-purchase-store";
import { BackgroundReviewRefused, type BackgroundReviewState, type BackgroundReviewTransport } from "../../../infra/generation/types";
import type { Container } from "../../container";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { askContinuityInBackground, advanceContinuityInBackground, backgroundRoundIdOf, backgroundReviewWaiting, permanentFailureOnImage, reconcileRefusedBackgroundRound } from "../continuity-background";
import { WITHHELD_PROVIDER_ERROR_CODE } from "../../../domain/generation/background-provider-error";
import { BACKGROUND_CANCEL_AFTER_MS, MEDIUM_MISSING_GRACE_MS } from "../../../domain/generation/background-review-round";
import { SUNBURST_MIN_CAPACITY_MICRO_USD } from "../../../domain/generation/sunburst-painter";
import { WorldBudget } from "../world-budget";
import { LocalPatchRetainedPurchaseStore } from "../local-patch-lifecycle";
import { purchaseOnce, retainedPayloadDigest } from "../paid-operation";
import { prepareVisualReview, visualReviewMaxCharge } from "../visual-review";
import { OpenAiBackgroundReviews } from "../../../infra/generation/openai-background-review";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { DETECTIVES_OPERATIONAL_RELEASE } from "../../../domain/generation/detectives-operational-policy";
import { verifiedDualStage, structuredReceiptMatches, readQualityStage, CURRENT_QUALITY_READER } from "../local-patch-dual-evidence";
import { syntheticSydneyReview } from "./structured-medium-fixture";
import { image26EnrollmentOf, sealImage26 } from "../image26-enrollment";
import { pinIdentitySourceRelease } from "../identity-source-release";
import { pinDetectiveSourceScope, sealDetectiveSourceFamily } from "../source-family-scope";
import { DUAL_VISUAL_REVIEW_V3, pinVisualReviewRelease } from "../visual-review-release";
import * as interrupted26 from "../structured-server-recovery";
import { approvedSiblingReservations26 } from "../same-pixel-review";
import { providerFailureRefusal } from "../local-patch-review-interruption-recovery";
import { LOCAL_PATCH_LEAN_ACTION, LOCAL_PATCH_LEAN_RELEASE, leanReleaseAuditId, leanReleaseReceipt, pinLeanRelease } from "../lean-release";
import { LEAN_REVIEW_RECOVERY_ACTION, leanNewWorldRecoveryReceipt, leanReviewRecoveryAuditId } from "../../../domain/generation/lean-review-recovery";
import { bill, seedApprovedGame } from "./local-patch-fixtures";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../../domain/generation/single-visual-review";
import { recordSingleTransportFaults } from "../single-transport-continuation";
import { localPatchPainterAuditId, LOCAL_PATCH_PAINTER_ACTION, LOCAL_PATCH_SUNBURST_PAINTER, pinLocalPatchPainter, sunburstPainterReceipt } from "../painter-release";
import { pinKingdomGenerationRelease } from "../kingdom-generation-release";
import { boardsOfWorlds } from "../../world-catalog.service";
import { pinWorldCostRule, WORLD_COST_RULE } from "../world-cost-rule";
import { KINGDOM_DETECTIVE_SOURCE_PLACEMENT_RELEASE_SHA256 } from "../../../../content/detectives/kingdom/source-placement-release";

const trial = vi.hoisted(() => ({ active: false, id: "", source: "", testers: [] as string[] }));
vi.mock("../../../lib/env", () => ({ env: () => ({ APP_ENV: "qa", GENERATION_ENABLED: "on", GENERATION_DAILY_CENTS: 0, GENERATION_PROVIDER: "openai", KINGDOM_GENERATION_RELEASE: "v2",
  ...(trial.active ? { GENERATION_MODEL: 'gpt-image-2.6-sunburst', QA_IMAGE26_TRIAL: trial.id, QA_IMAGE26_SYNTHETIC_SHA256: trial.source,
    LOCAL_PATCH_IDENTITY_SOURCE: 'face-crop-v1', PAYMENT_PROVIDER: 'mock', GENERATION_QUALITY: 'medium', LOCAL_PATCH_PAINTER: 'sunburst-v1',
    QA_AUTO_APPROVE: 'false', QA_DELIVER_WITH_PROBLEMS: 'false', QA_WIZARD_MOCK: 'off', LOCAL_PATCH_PROMPT_RELEASE: 'v19',
    ALERT_EMAILS: 'ops@example.invalid', GENERATION_DAILY_CENTS: 1800 } : {}) }),
  spendGuard: () => ({ appEnv: "qa", realGeneration: true, testers: trial.testers }), flag: () => false, adminEmails: () => [] }));

let directory: string, db: PrismaClient, base: Container;
beforeAll(async () => {
  directory = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-sol-background-")));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(directory, "test.db").replaceAll("\\", "/")}` } } });
  await applyTestSchema(db);
  base = { db, storage: new DbStorage(db), appUrl: "http://localhost:3000", secret: "synthetic-background", analytics: { track: vi.fn() } } as unknown as Container;
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Live requests forbidden"); }));
}, 120_000);
afterAll(async () => {
  vi.unstubAllGlobals(); await db.$disconnect();
  if (path.dirname(directory) === realpathSync(tmpdir()) && path.basename(directory).startsWith("findme-sol-background-")) rmSync(directory, { recursive: true });
});

/** A fake provider whose create and polls answer exactly as scripted. */
function transport(create: () => Promise<{ responseId: string }>, polls: (() => Promise<BackgroundReviewState>)[] = []) {
  const calls = { create: 0, retrieve: 0, cancel: 0 };
  const fake: BackgroundReviewTransport = { namespace: "openai:find-me-existing",
    create: async () => { calls.create++; return create(); },
    retrieve: async () => { calls.retrieve++; const next = polls.shift(); if (!next) throw Error("no scripted poll"); return next(); },
    cancel: async () => { calls.cancel++; } };
  return { fake, calls };
}
async function setup(gameId: string, fake: BackgroundReviewTransport, prompt = "Synthetic continuity question", tier?: "flex" | "default", paidTrial = false) {
  const { email, userId } = await seedApprovedGame(base, db, { gameId, styleVersion: "local-patch-world-v1",
    ...(paidTrial ? { status: "DRAFT", approved: false, scenes: boardsOfWorlds(["journey"]).map(slug => ({ slug, version: 13 })) }
      : { status: "TARGETS_GENERATING" }) });
  // Each case owns a separate synthetic trial. Keep the unsealed draft available
  // for the negative test, then exercise the real pins, checkout seat and wallet.
  async function admit() {
    if (!paidTrial) throw Error("A historical question cannot enroll in this trial");
    trial.id = "syntheticreview26" + createHash("sha256").update(gameId).digest("hex").slice(0, 16);
    trial.source = createHash("sha256").update(await base.storage.get("private/photo-" + gameId + ".jpg")).digest("hex");
    trial.testers.push(email);
    trial.active = true;
    try {
      const child = { id: "chl-" + gameId };
      await db.$transaction(async tx => {
        await tx.childProfile.update({ where: child, data: { originalPhotoAssetId: null, identityAssetId: null } });
        await tx.game.update({ where: { id: gameId }, data: { searchLevel: "detectives" } });
        await pinVisualReviewRelease(tx, gameId, DUAL_VISUAL_REVIEW_V3);
        await pinLeanRelease(tx, gameId, LOCAL_PATCH_LEAN_RELEASE);
        await pinIdentitySourceRelease(tx, gameId);
        await pinDetectiveSourceScope(tx, gameId, DETECTIVES_OPERATIONAL_RELEASE, base.storage.id);
        await pinWorldCostRule(tx, gameId, WORLD_COST_RULE);
        await pinLocalPatchPainter(tx, gameId, LOCAL_PATCH_SUNBURST_PAINTER);
        await tx.game.update({ where: { id: gameId }, data: { status: "PACKAGE_SELECTED" } });
        await tx.childProfile.update({ where: child, data: { originalPhotoAssetId: "ast-photo-" + gameId,
          photoCropJson: JSON.stringify({ x: .25, y: .25, w: .5, h: .5 }) } });
      });
      await db.$transaction(async tx => {
        await sealDetectiveSourceFamily(tx, gameId);
        await sealImage26(tx, gameId, "mock");
        const paidAt = new Date();
        await tx.game.update({ where: { id: gameId }, data: { status: "TARGETS_GENERATING", paidAt } });
        await tx.order.create({ data: { id: gameId, gameId, userId, provider: "mock", packageTier: "ONE_WORLD", amountAgorot: 1,
          paymentStatus: "PAID", paidAt, events: { create: { id: gameId, kind: "PAID", provider: "mock", providerEventId: gameId, payloadJson: "{}" } } } });
        await tx.generationJob.create({ data: { id: "job_" + gameId, gameId, attempts: 1, currentStep: "local-patch", status: "RUNNING" } });
        await PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, boardWizardWorldId(gameId));
      });
      expect(await image26EnrollmentOf(db, gameId)).toMatchObject({ trial: trial.id, gameId, version: 13, world: "journey",
        level: "detectives", model: IMAGE26, source: "face-crop-v1", structuredReview: true, samePixelReview: "one-unreadable/v1" });
    } finally { trial.active = false; }
  }
  const c = { ...base, backgroundReview: fake } as Container;
  const question = prepareVisualReview({ role: "head-continuity", effort: "high", transport: "responses-background", ...(tier ? { tier } : {}), images: [Buffer.from("synthetic-png")],
    labels: ["CASE newyork-v12-1:people"], prompt: `${prompt}\nImmutable candidate binding: {"hideId":"newyork-v12-1"}. Evidence attempt: 1.` });
  const worldId = boardWizardWorldId(gameId), requestKey = `self-repair:board:newyork:${question.fingerprint}`;
  const ask = { gameId, worldId, requestKey, question, reserveMicroUsd: 66_000, fence: async () => {},
    binding: { hideId: "newyork-v12-1", variantId: "tva-synthetic", imageSha256: "a".repeat(64), geometrySha256: "b".repeat(64), identitySha256: "c".repeat(64) } };
  const budget = boardWizardBudgetOf(c), store = new LocalPatchRetainedPurchaseStore(c, gameId, budget);
  /** The dual review's own replay: it must never dispatch for a background key. */
  const replay = () => purchaseOnce({ ledger: budget, store }, { worldId, requestKey, scope: "judge", operationFingerprint: question.fingerprint,
    reserveMicroUsd: 66_000, buy: async () => { throw Error("a background question was bought synchronously"); } });
  return { c, ask, budget, store, worldId, requestKey, replay, admit };
}
const completed = (raw: string | null, usage: Record<string, unknown> | null = { input_tokens: 2000, output_tokens: 500 }): BackgroundReviewState =>
  ({ status: "completed", reading: { responseId: "resp_synthetic", raw, usage, model: "gpt-6.1-sol", finishReason: "stop", serviceTier: "default" } });

describe("Sol continuity in the background: one create, polled by id, every charge kept", () => {
  it.each(["unreadable", "binding", "reservation", "concurrent", "corrupt", "invalid-record"] as const)(
    "collects both intact responses before reporting a sibling's %s fault, including on restart", async fault => {
      let submissions = 0, collecting = false;
      let damageDuringRead: (() => Promise<void>) | undefined;
      const reads: string[] = [];
      const fake: BackgroundReviewTransport = {
        namespace: "openai:find-me-existing",
        async create() { return { responseId: "resp_sweep_" + (++submissions) }; },
        async retrieve(id) {
          if (!collecting) return { status: "in_progress" };
          reads.push(id);
          if (damageDuringRead) {
            await damageDuringRead();
            damageDuringRead = undefined;
          }
          const result = completed('{"cases":[]}');
          if (result.status !== "completed") throw Error("fixture");
          return { ...result, reading: { ...result.reading, responseId: id } };
        },
        async cancel() { throw Error("unexpected cancellation"); },
      };
      const { c, ask, budget, worldId, store } = await setup("bg-isolate-" + fault, fake);
      const questions = [0, 1, 2].map(i => {
        const question = prepareVisualReview({ ...ask.question, prompt: ask.question.prompt + " case " + i });
        return { ...ask, question, requestKey: "self-repair:board:newyork:" + question.fingerprint,
          binding: { ...ask.binding, variantId: "synthetic-" + i, imageSha256: String(i).repeat(64) } };
      });
      for (const q of questions) expect(await askContinuityInBackground(c, q)).toMatchObject({ kind: "waiting" });
      const first = questions[0]!;
      const id = "aud_sb_" + backgroundRoundIdOf(worldId, first.requestKey) + "_intent";
      const damagedBytes = fault === "corrupt" ? "{" : fault === "invalid-record" ? JSON.stringify({
        version: "retained-purchase/v1", worldId, requestKey: first.requestKey, operationFingerprint: first.question.fingerprint,
        scope: "judge", payloadSha256: "0".repeat(64), bytesBase64: "YQ==", evidence: null, unknownReason: "synthetic",
      }) : null;
      const blob = { key: retainedPurchaseKey(worldId, first.requestKey) };
      if (damagedBytes) {
        await db.fileBlob.create({ data: { ...blob, contentType: "application/vnd.findme.retained-purchase+json",
          data: new Uint8Array(Buffer.from(damagedBytes)) } });
        await db.auditLog.update({ where: { id }, data: { createdAt: new Date(1) } });
      }
      const doc = JSON.parse((await db.auditLog.findUniqueOrThrow({ where: { id } })).metaJson!);
      if (fault === "binding") doc.intent.bodySha256 = "invalid";
      if (fault === "reservation") doc.intent.reserveMicroUsd++;
      const damage = async () => {
        const corrupt = fault === "unreadable" || fault === "concurrent";
        await db.auditLog.update({ where: { id }, data: { metaJson: corrupt ? "{" : JSON.stringify(doc) } });
      };
      // In the concurrent case poll the third submission first. Its reply
      // arrives as the first round changes between the sweep's two reads.
      if (fault === "concurrent") damageDuringRead = damage;
      else await damage();
      collecting = true;
      for (const turn of [fault === "concurrent" ? 2 : 0, 1]) {
        await expect(advanceContinuityInBackground({ ...c }, ask.gameId, { turn })).rejects.toThrow(
          damagedBytes ? /RETAINED_PURCHASE/ : fault === "binding" ? /invalid recorded sweep binding/ :
            fault === "reservation" ? /no matching reservation/ : /cannot be read/);
        expect(reads.slice().sort()).toEqual(["resp_sweep_2", "resp_sweep_3"]);
        expect(submissions).toBe(3);
        expect(await budget.readRequest(worldId, first.requestKey)).toMatchObject({ state: "pending", reserveMicroUsd: 66_000 });
        if (damagedBytes) {
          await expect(store.get(worldId, first.requestKey)).rejects.toMatchObject({ code: fault });
          expect(Buffer.from((await db.fileBlob.findUniqueOrThrow({ where: blob })).data).toString()).toBe(damagedBytes);
        } else expect(await store.get(worldId, first.requestKey)).toBeFalsy();
        for (const [i, q] of questions.slice(1).entries()) {
          expect(await budget.readRequest(worldId, q.requestKey)).toMatchObject({ state: "settled" });
          expect(JSON.parse((await store.get(worldId, q.requestKey))!.bytes.toString()).requestId).toBe("resp_sweep_" + (i + 2));
        }
      }
      if (fault === "unreadable") await expect(backgroundReviewWaiting(db, ask.gameId)).rejects.toThrow(/cannot be read/);
    });
  it.each(["server_error", "expired"] as const)("protects the original %s hold across a single independently claimed structured retry", async mode => {
    const gameId = "qa-interrupted-sydney-" + mode;
    const { answer, target } = syntheticSydneyReview(gameId);
    const posts: string[] = [], gets: string[] = [];
    const fake = new OpenAiBackgroundReviews("synthetic", async (url, init) => {
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)).service_tier);
        return Response.json({ id: "resp_trial_" + posts.length, status: "queued" });
      }
      const id = String(url).split("/").at(-1);
      if (init?.method !== "GET" || !id) throw Error("unexpected transport operation");
      gets.push(id);
      if (id === "resp_trial_1") {
        if (mode === "expired") return Response.json({ error: { type: "invalid_request_error", param: "response_id",
          message: "No response found for resp_trial_1" } }, { status: 404 });
        return Response.json({ id, status: "failed", model: "gpt-6.1-sol", service_tier: "flex", usage: null, output: [],
          error: { code: "server_error", message: "synthetic" } });
      }
      return Response.json({ id, status: "completed", model: "gpt-6.1-sol", service_tier: "default",
        usage: { input_tokens: 2000, output_tokens: 500 },
        output: [{ type: "message", status: "completed", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(answer) }] }] });
    });
    const { c, ask, worldId, budget, store, admit } = await setup(gameId, fake, undefined, undefined, true);
    const original = prepareVisualReview({ role: "scene-quality", effort: "medium", transport: "responses-background",
      tier: "flex", judge: "gpt-6.1-sol", combined: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, prompt: "Synthetic MEDIUM assessment",
      images: [Buffer.from("89504e470d0a1a0a0000000d494844520000008000000080", "hex")], labels: ["synthetic-sydney"],
      structured: target });
    const prepare = (question: typeof original) => {
      const bound = visualReviewMaxCharge(question);
      if (!bound.ok) throw Error("unbounded synthetic question");
      return { ...ask, binding: { ...ask.binding, hideId: target.hideId, authoredReviewBinding: "7".repeat(64) }, question,
        requestKey: "self-repair:board:sydney:" + question.fingerprint, reserveMicroUsd: bound.microUsd };
    };
    const first = prepare(original);
    const retry = prepare(prepareVisualReview({ ...original, tier: "default", prompt: original.prompt + interrupted26.STRUCTURED_SERVER_DIRECTION }));
    await admit();
    const admission = vi.spyOn(interrupted26, "structuredServerAdmission26");
    const siblingProof = vi.spyOn(interrupted26, "structuredServerReservation26");
    trial.active = true;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      expect(await askContinuityInBackground(c, retry)).toMatchObject({ kind: "held" });
      const gate = await askContinuityInBackground(c, first);
      if (mode === "expired") {
        expect(gate).toMatchObject({ kind: "waiting", running: true });
        expect(await askContinuityInBackground(c, retry)).toMatchObject({ kind: "held" });
        await vi.advanceTimersByTimeAsync(MEDIUM_MISSING_GRACE_MS - 1);
        await advanceContinuityInBackground(c, gameId);
        expect(await budget.readRequest(worldId, first.requestKey)).toMatchObject({ state: "pending" });
        await vi.advanceTimersByTimeAsync(1);
        expect(await advanceContinuityInBackground(c, gameId)).toBe(1);
        expect(gets).toEqual(["resp_trial_1", "resp_trial_1", "resp_trial_1"]);
      } else expect(gate).toEqual({ kind: "proceed" });
      const held = (await budget.readRequest(worldId, first.requestKey))!;
      expect(held).toMatchObject({ state: "unknown", reserveMicroUsd: first.reserveMicroUsd });
      expect(await askContinuityInBackground(c, retry)).toMatchObject({ kind: "held" });
      expect(await budget.readRequest(worldId, retry.requestKey)).toBeFalsy();
      const kept = (await store.get(worldId, first.requestKey))!;
      expect(kept.evidence).toBeNull();
      const sibling = { hideId: "sydney-detectives-hide-2", variantId: "other-row", imageSha256: "8".repeat(64) };
      expect(await approvedSiblingReservations26(db, gameId, sibling)).toBe(false);
      // Stand in only for the separate marker proof. Exercise durable v5
      // approval, original reservation, admission, claim and polling together.
      const ledger = boardWizardBudgetOf(c, 1, { authorizeAutomaticReviewRecoveryV5: async () => true });
      await ledger.authorizeAutomaticReviewRecoveryV5(worldId, {
        approvalId: "synthetic-retry-" + mode, requestKey: first.requestKey, operationFingerprint: original.fingerprint,
        scope: "judge", reserveMicroUsd: first.reserveMicroUsd, unknownReasons: held.unknownReasons,
        grantSha256: "8".repeat(64), authorizationSha256: "9".repeat(64), authorizedAt: new Date().toISOString(),
        variantId: first.binding.variantId, imageSha256: first.binding.imageSha256, policyId: "single-sol-medium-transport-recovery/v1",
      });
      const audit = await budget.audit(worldId);
      // Even a matching ledger approval requires a verified, immutable SYSTEM record.
      expect(await approvedSiblingReservations26(db, gameId, sibling, audit)).toBe(false);
      siblingProof.mockResolvedValue(true);
      expect(await approvedSiblingReservations26(db, gameId, sibling, audit)).toBe(true);
      expect(siblingProof).toHaveBeenLastCalledWith({ db }, gameId, worldId, first.requestKey);
      for (const change of [{ variantId: first.binding.variantId }, { hideId: first.binding.hideId }, { imageSha256: first.binding.imageSha256 }])
        expect(await approvedSiblingReservations26(db, gameId, { ...sibling, ...change }, audit)).toBe(false);
      expect(await approvedSiblingReservations26(db, gameId, sibling, { ...audit, unknownRequestKeys: [] })).toBe(false);
      admission.mockResolvedValue(true);
      for (const changed of [
        { ...retry, binding: { ...retry.binding, authoredReviewBinding: "5".repeat(64) } },
        prepare(prepareVisualReview({ ...retry.question, tier: "flex" })),
        prepare(prepareVisualReview({ ...retry.question, prompt: "changed " + retry.question.prompt })),
        prepare(prepareVisualReview({ ...retry.question, labels: ["different"] })),
      ]) expect(await askContinuityInBackground(c, changed)).toMatchObject({ kind: "held" });
      if (mode === "expired") {
        // A single micro-dollar short of covering the next hide. Free just
        // that unit by settling unrelated work and keep the entire first hold.
        const fill = (await budget.audit(worldId)).remainingMicroUsd - SUNBURST_MIN_CAPACITY_MICRO_USD - retry.reserveMicroUsd + 1;
        await budget.reserve(worldId, { requestKey: "synthetic-filler", operationFingerprint: "6".repeat(64), scope: "image", reserveMicroUsd: fill });
        expect(await askContinuityInBackground(c, retry)).toMatchObject({ kind: "held" });
        expect(await budget.readRequest(worldId, retry.requestKey)).toBeFalsy();
        await budget.settle(worldId, "synthetic-filler", bill("synthetic-filler", fill - 1));
      }
      // Revocation after reservation but before the immutable claim.
      admission.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      expect(await askContinuityInBackground(c, retry)).toMatchObject({ kind: "held" });
      expect(await budget.readRequest(worldId, retry.requestKey)).toMatchObject({ state: "pending" });
      expect(posts).toEqual(["flex"]);
      await Promise.all([askContinuityInBackground(c, retry), askContinuityInBackground(c, retry)]);
      expect(await askContinuityInBackground(c, retry)).toEqual({ kind: "proceed" });
      expect(await askContinuityInBackground(c, first)).toEqual({ kind: "proceed" });
      expect(await advanceContinuityInBackground(c, gameId)).toBe(0);
      expect(await budget.readRequest(worldId, first.requestKey)).toEqual(held);
      expect(await store.get(worldId, first.requestKey)).toEqual(kept);
      expect(await budget.readRequest(worldId, retry.requestKey)).toMatchObject({ state: "settled", evidence: {
        providerRequestId: "resp_trial_2", amountMicroUsd: 10000 } });
      expect(await budget.audit(worldId)).toMatchObject({ reservedMicroUsd: first.reserveMicroUsd,
        pendingRequestKeys: [], unknownRequestKeys: [first.requestKey] });
      const third = prepare(prepareVisualReview({ ...retry.question, prompt: retry.question.prompt + interrupted26.STRUCTURED_SERVER_DIRECTION }));
      expect(await askContinuityInBackground(c, third)).toMatchObject({ kind: "held" });
      expect(posts).toEqual(["flex", "default"]);
      expect(await db.auditLog.count({ where: { entityId: gameId, id: { endsWith: "_claim" } } })).toBe(2);
    } finally { vi.useRealTimers(); trial.active = false; siblingProof.mockRestore(); admission.mockRestore(); }
  }, 30_000);

  it("rotates between submitted ids before terminal bookkeeping, even with another unknown charge", async () => {
    const reads: string[] = [];
    let creates = 0, slow = false;
    const fake: BackgroundReviewTransport = {
      namespace: "openai:find-me-existing", create: async () => ({ responseId: "resp_rotate_" + ++creates }),
      retrieve: async id => {
        reads.push(id);
        if (id === "resp_rotate_1") return { status: "completed", reading: { responseId: id, raw: "{}", model: "gpt-6.1-sol",
          usage: { input_tokens: 2000, output_tokens: 500 }, serviceTier: "default", finishReason: "stop" } };
        if (id === "resp_rotate_4") return { status: "missing" };
        if (slow) vi.setSystemTime(Date.now() + 5_000);
        return { status: "in_progress" };
      },
      cancel: async () => { throw Error("unexpected cancellation"); },
    };
    const { c, ask, budget, worldId } = await setup("bg-live-before-accounting", fake);
    for (let i = 0; i < 4; i++) {
      const question = prepareVisualReview({ ...ask.question, prompt: ask.question.prompt + i });
      const requestKey = "self-repair:board:newyork:" + question.fingerprint;
      await askContinuityInBackground(c, { ...ask, question, requestKey, binding: { ...ask.binding, variantId: "row-" + i } });
    }
    expect(await budget.audit(worldId)).toMatchObject({ held: true, reservedMicroUsd: 3 * 66_000 });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      reads.length = 0;
      slow = true;
      for (const turn of [0, 1]) {
        expect(await advanceContinuityInBackground(c, ask.gameId, { deadlineAt: Date.now() + 36_000, turn })).toBe(1);
      }
      expect(reads.sort()).toEqual(["resp_rotate_2", "resp_rotate_3"]);
      expect(creates).toBe(4);
    } finally { vi.useRealTimers(); }
  });

  it.each(['old', 'strict', 'refusal', 'revoked'] as const)('resumes the pinned %s MEDIUM wire and proves the retained bill once', async mode => {
    const gameId = 'qa-synthetic-sydney-' + mode, hideId = 'sydney-detectives-hide-1', id = 'resp_syd_' + mode;
    const { answer, target, proof } = syntheticSydneyReview(gameId);
    const raw = JSON.stringify(answer), text = { type: 'output_text', text: raw };
    const supplied = mode === 'refusal' ? [text, { type: 'refusal', refusal: 'synthetic-refusal' }] : [text];
    const requests: Record<string, unknown>[] = [];
    let polls = 0;
    const transport = new OpenAiBackgroundReviews('offline-synthetic', (async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') {
        requests.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ id, status: 'queued' }));
      }
      if (init?.method !== 'GET') throw Error('Unexpected dispatch');
      return new Response(JSON.stringify(++polls === 1 ? { id, status: 'in_progress' } :
        { id, status: 'completed', model: 'gpt-6.1-sol', service_tier: 'flex', usage: { input_tokens: 2000, output_tokens: 500 },
          output: [{ type: 'message', role: 'assistant', status: 'completed', content: supplied }] }));
    }) as typeof fetch);
    const { c, ask, budget, store, worldId, admit } = await setup(gameId, transport, undefined, undefined, mode !== 'old');
    const question = prepareVisualReview({ role: 'scene-quality', effort: 'medium', transport: 'responses-background',
      tier: 'flex', judge: 'gpt-6.1-sol', combined: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, prompt: 'Synthetic Sydney MEDIUM JSON',
      images: [Buffer.from('89504e470d0a1a0a0000000d494844520000008000000080', 'hex')], labels: ['synthetic-sydney'],
      ...(mode === 'old' ? {} : { structured: target }) });
    const bound = visualReviewMaxCharge(question);
    if (!bound.ok) throw Error('unbounded synthetic medium question');
    const requestKey = 'self-repair:board:sydney:' + question.fingerprint;
    const full = { ...ask, requestKey, question, reserveMicroUsd: bound.microUsd, binding: { ...ask.binding, hideId } };
    if (mode !== 'old') {
      await expect(askContinuityInBackground(c, full)).rejects.toThrow('unbound structured question');
      expect(await budget.readRequest(worldId, requestKey)).toBeFalsy();
      expect(requests).toHaveLength(0);
    }
    if (mode !== 'old') await admit();
    try {
      if (mode !== 'old') {
        await expect(askContinuityInBackground(c, ask)).rejects.toThrow('unbound structured question');
        await expect(askContinuityInBackground(c, { ...full, reserveMicroUsd: 1 })).rejects.toThrow('unbound structured question');
        await expect(askContinuityInBackground(c, { ...full, binding: { ...full.binding, hideId: 'another' } })).rejects.toThrow();
        await expect(askContinuityInBackground(c, { ...full, binding: { ...full.binding, imageSha256: 'f'.repeat(64) } })).rejects.toThrow();
        await expect(askContinuityInBackground(c, { ...full, requestKey: requestKey.replace('sydney', 'paris') })).rejects.toThrow();
        await expect(askContinuityInBackground(c, { ...full, question: prepareVisualReview({ ...question, structured: undefined }) })).rejects.toThrow();
        await expect(askContinuityInBackground(c, { ...full, question: { ...question, prompt: 'changed' } })).rejects.toThrow();
        expect(await askContinuityInBackground(c, full)).toMatchObject({ kind: 'held' });
        expect(requests).toHaveLength(0);
        trial.active = true;
      }
      if (mode === 'revoked') {
        const reserve = WorldBudget.prototype.reserve;
        const interrupt = vi.spyOn(WorldBudget.prototype, 'reserve').mockImplementation(async function(this: WorldBudget, world, input) {
          const result = await reserve.call(this, world, input);
          if (input.requestKey === requestKey) await db.order.update({ where: { id: gameId }, data: { refundedAt: new Date() } });
          return result;
        });
        try {
          expect(await askContinuityInBackground(c, full)).toMatchObject({ kind: 'held', reason: expect.stringContaining('financial authority') });
          expect(requests).toHaveLength(0);
          expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: 'pending', reserveMicroUsd: bound.microUsd });
        } finally { interrupt.mockRestore(); trial.active = false; }
        return;
      }
      expect(await askContinuityInBackground(c, full)).toMatchObject({ kind: 'waiting' });
      trial.active = false;
      expect(requests[0]).toMatchObject({ text: { format: mode === 'old' ? { type: 'json_object' } : { type: 'json_schema', strict: true } } });
      expect(await advanceContinuityInBackground(c, gameId)).toBe(1);
      expect(await askContinuityInBackground(c, full)).toMatchObject({ kind: 'proceed' });
      expect(requests).toHaveLength(1);
      expect(polls).toBe(2);
      expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: 'settled', evidence: { providerRequestId: id, amountMicroUsd: 5000 } });
      const kept = (await store.get(worldId, requestKey))!, wire = JSON.parse(kept.bytes.toString());
      const stage = { ...wire, ...proof, reader: CURRENT_QUALITY_READER, requestKey, attempt: 1, costMicroUsd: kept.evidence!.amountMicroUsd };
      const verified = await verifiedDualStage(db, worldId, stage, 'scene-quality', { allowSingle: true });
      if (mode === 'refusal') {
        expect(wire).toMatchObject({ raw: null, structuredIssue: 'refusal', wireFault: 'schema', providerError: { code: 'content_filter' } });
        expect(await permanentFailureOnImage(db, gameId, full.binding)).toContain('content_filter');
        expect(verified).toBeNull();
      } else {
        expect(wire).toMatchObject({ raw, wireFault: null, policy: question.policy, fingerprint: question.fingerprint });
        expect(verified?.bytes.equals(kept.bytes)).toBe(true);
        expect(readQualityStage(stage, hideId, 13)?.verdict).toBe('pass');
        expect(await verifiedDualStage(db, worldId, { ...stage, raw: '{}' }, 'scene-quality', { allowSingle: true })).toBeNull();
        if (mode === 'strict') {
          for (const extra of [{ responseId: 'resp_other' }, { structuredIssue: 'refusal' }, { providerStatus: 'incomplete' },
            { usage: null }, { verdict: 'pass' }, { servedServiceTier: 'unknown' }, { backgroundState: 'lost' }, { error: 'policy' }])
            expect(structuredReceiptMatches(Buffer.from(JSON.stringify({ ...wire, ...extra })), question.policy, question.fingerprint, id)).toBe(false);
        }
      }
    } finally { trial.active = false; }
  }, 30_000);
  it("retries a rolled-back receipt write after create without asking the provider twice", async () => {
    const { fake, calls } = transport(async () => ({ responseId: "resp_synthetic" }), [
      async () => ({ status: "in_progress" }), async () => completed("{\"cases\":[]}")]);
    const { c, ask, budget, worldId, requestKey } = await setup("bg-submission-conflict", fake);
    let aborts = 0;
    const fence = async () => {
      if (calls.create === 1 && calls.retrieve === 0 && aborts < 2) {
        aborts++;
        throw new Prisma.PrismaClientKnownRequestError("synthetic rollback", { code: "P2034", clientVersion: "test" });
      }
    };
    expect(await askContinuityInBackground(c, { ...ask, fence })).toMatchObject({ kind: "waiting" });
    expect(aborts).toBe(2);
    expect(await advanceContinuityInBackground(c, ask.gameId)).toBe(1);
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "settled", evidence: { providerRequestId: "resp_synthetic" } });
    expect(calls).toEqual({ create: 1, retrieve: 2, cancel: 0 });
  });
  it("polls an existing response even when no review picker selects its hide; it never creates from a sweep", async () => {
    const { fake, calls } = transport(async () => ({ responseId: "resp_synthetic" }), [
      async () => ({ status: "in_progress" }), async () => completed("{\"cases\":[]}")]);
    const { c, ask, budget, worldId, requestKey } = await setup("bg-sweep", fake);
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "waiting" });
    expect(await advanceContinuityInBackground(c, ask.gameId)).toBe(1);
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "settled", evidence: { providerRequestId: "resp_synthetic" } });
    expect(await advanceContinuityInBackground(c, ask.gameId)).toBe(0);
    expect(calls).toEqual({ create: 1, retrieve: 2, cancel: 0 });
  });
  it("keeps the round across failed polls and settles the genuine bill once the response is complete", async () => {
    const { fake, calls } = transport(async () => ({ responseId: "resp_synthetic" }), [
      async () => { throw Error("read timed out"); }, async () => ({ status: "in_progress" }), async () => completed("{\"cases\":[]}")]);
    const { c, ask, budget, worldId, requestKey, replay } = await setup("bg-poll", fake);
    // Created, its id recorded, and its first read failed: a failed GET is not a failed review.
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "waiting", reason: expect.stringContaining("read again later") });
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "pending", reserveMicroUsd: 66_000 });
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "waiting", reason: expect.stringContaining("in_progress") });
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "pending" });
    expect(await askContinuityInBackground(c, ask)).toEqual({ kind: "proceed" });
    expect(calls).toEqual({ create: 1, retrieve: 3, cancel: 0 });
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "settled", evidence: { providerRequestId: "resp_synthetic", amountMicroUsd: 10_000 } });
    const bought = await replay();
    expect(bought).toMatchObject({ kind: "bought", replayed: true });
    if (bought.kind === "bought") expect(JSON.parse(bought.bytes.toString())).toMatchObject({ raw: "{\"cases\":[]}", wireFault: null, costUnknown: false,
      requestId: "resp_synthetic", model: "gpt-6.1-sol", finishReason: "stop", policy: ask.question.policy, fingerprint: ask.question.fingerprint });
    expect(await askContinuityInBackground(c, ask)).toEqual({ kind: "proceed" });
    expect(calls.create).toBe(1);
  });
  it.each(["billed", "unpriced", "missing", "lost"] as const)(
    "finishes a terminal %s receipt after its accounting write was interrupted, without polling or changing evidence", async mode => {
      const terminal: BackgroundReviewState = mode === "missing" ? { status: "missing" } : mode === "unpriced"
        ? { status: "failed", reading: { responseId: "resp_synthetic", raw: null, usage: null, model: "gpt-6.1-sol",
          finishReason: null, serviceTier: "default", providerError: { code: "server_is_overloaded", message: "Synthetic capacity failure" } } }
        : completed("{\"cases\":[]}");
      const { fake, calls } = transport(async () => {
        if (mode === "lost") throw Error("synthetic lost create");
        return { responseId: "resp_synthetic" };
      }, [async () => ({ status: "in_progress" }), async () => terminal]);
      const { c, ask, budget, store, worldId, requestKey } = await setup(`bg-terminal-crash-${mode}`, fake);
      if (mode !== "lost") expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "waiting" });
      const stop = mode === "billed" ? vi.spyOn(WorldBudget.prototype, "settle").mockRejectedValueOnce(Error("accounting stopped"))
        : vi.spyOn(WorldBudget.prototype, "markUnknown").mockRejectedValueOnce(Error("accounting stopped"));
      try {
        await expect(mode === "lost" ? askContinuityInBackground(c, ask) : advanceContinuityInBackground(c, ask.gameId)).rejects.toThrow("accounting stopped");
      } finally { stop.mockRestore(); }
      expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "pending", reserveMicroUsd: 66_000 });
      const kept = (await store.get(worldId, requestKey))!;
      const events = await db.auditLog.findMany({ where: { entityId: ask.gameId, action: "generation:sol-background-review" }, orderBy: { id: "asc" } });
      // A sweep can finish local accounting even when its transport has been disabled.
      const offline = { ...c, backgroundReview: undefined };
      expect(await advanceContinuityInBackground(offline, ask.gameId)).toBe(1);
      const request = await budget.readRequest(worldId, requestKey);
      expect(request).toMatchObject(mode === "billed" ? { state: "settled", evidence: kept.evidence }
        : { state: "unknown", reserveMicroUsd: 66_000, unknownReasons: [mode === "lost"
          ? `${requestKey}: the background create's answer was lost; the charge is unknown and kept in full`
          : mode === "missing" ? `${requestKey}: background response resp_synthetic is no longer available; the charge is unknown and kept in full`
            : `${requestKey}: background response resp_synthetic ended failed (server_is_overloaded) without a charge that can be stated`] });
      const ledger = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } });
      expect(await askContinuityInBackground(offline, ask)).toEqual({ kind: "proceed" });
      expect(await advanceContinuityInBackground(offline, ask.gameId)).toBe(0);
      expect(await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } })).toEqual(ledger);
      expect(await store.get(worldId, requestKey)).toEqual(kept);
      expect(await db.auditLog.findMany({ where: { entityId: ask.gameId, action: "generation:sol-background-review" }, orderBy: { id: "asc" } })).toEqual(events);
      expect(calls).toEqual({ create: 1, retrieve: mode === "lost" ? 0 : 2, cancel: 0 });
    });
  it("also completes an interrupted terminal settlement when its exact question is asked again", async () => {
    const { fake, calls } = transport(async () => ({ responseId: "resp_synthetic" }), [
      async () => ({ status: "in_progress" }), async () => completed("{\"cases\":[]}")]);
    const { c, ask, budget, worldId, requestKey } = await setup("bg-terminal-asked-again", fake);
    await askContinuityInBackground(c, ask);
    const stop = vi.spyOn(WorldBudget.prototype, "settle").mockRejectedValueOnce(Error("accounting stopped"));
    try { await expect(advanceContinuityInBackground(c, ask.gameId)).rejects.toThrow("accounting stopped"); }
    finally { stop.mockRestore(); }
    expect(await askContinuityInBackground({ ...c, backgroundReview: undefined }, ask)).toEqual({ kind: "proceed" });
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "settled" });
    expect(calls).toEqual({ create: 1, retrieve: 2, cancel: 0 });
  });
  it.each(["operation", "policy", "response"] as const)("refuses terminal replay from a digest-valid receipt with a different %s", async changed => {
    const { fake, calls } = transport(async () => ({ responseId: "resp_synthetic" }), [
      async () => ({ status: "in_progress" }), async () => completed("{\"cases\":[]}")]);
    const { c, ask, worldId, requestKey } = await setup(`bg-terminal-mismatch-${changed}`, fake);
    await askContinuityInBackground(c, ask);
    const stop = vi.spyOn(WorldBudget.prototype, "settle").mockRejectedValueOnce(Error("accounting stopped"));
    try { await expect(advanceContinuityInBackground(c, ask.gameId)).rejects.toThrow("accounting stopped"); }
    finally { stop.mockRestore(); }
    // Keep a structurally valid retained envelope and its digest: replay must still prove its operation/response.
    const key = retainedPurchaseKey(worldId, requestKey), row = await db.fileBlob.findUniqueOrThrow({ where: { key } });
    const envelope = JSON.parse(Buffer.from(row.data).toString()), wire = JSON.parse(Buffer.from(envelope.bytesBase64, "base64").toString());
    if (changed === "operation") envelope.operationFingerprint = "e".repeat(64);
    else {
      if (changed === "policy") wire.policy = { ...wire.policy, model: "a-different-model" };
      else wire.responseId = "resp_someone_else";
      const bytes = Buffer.from(JSON.stringify(wire));
      envelope.bytesBase64 = bytes.toString("base64"); envelope.payloadSha256 = retainedPayloadDigest(bytes);
    }
    await db.fileBlob.update({ where: { key }, data: { data: new Uint8Array(Buffer.from(JSON.stringify(envelope))) } });
    const ledger = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } });
    await expect(advanceContinuityInBackground({ ...c, backgroundReview: undefined }, ask.gameId)).rejects.toThrow(/matching retained receipt|differs from its question|differs from its terminal record/);
    expect(await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } })).toEqual(ledger);
    expect(calls).toEqual({ create: 1, retrieve: 2, cancel: 0 });
  });
  it("holds a lost create as a full unknown charge in the exact no-response shape, and never sends it again", async () => {
    const { fake, calls } = transport(async () => { throw Error("socket hang up"); });
    const { c, ask, budget, store, worldId, requestKey, replay } = await setup("bg-lost", fake);
    expect(await askContinuityInBackground(c, ask)).toEqual({ kind: "proceed" });
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "unknown", reserveMicroUsd: 66_000 });
    const kept = await store.get(worldId, requestKey);
    expect(kept).toMatchObject({ evidence: null, unknownReason: "Grouped review charge could not be verified" });
    expect(JSON.parse(kept!.bytes.toString())).toMatchObject({ raw: null, usage: null, requestId: null, model: null, finishReason: null,
      wireFault: "timeout", costUnknown: true, backgroundState: "lost" });
    expect(await replay()).toMatchObject({ kind: "unresolved" });
    expect(await askContinuityInBackground(c, ask)).toEqual({ kind: "proceed" });
    expect(calls.create).toBe(1);
    expect((await budget.audit(worldId)).held).toBe(true);
  });
  it("holds a refusal (quota, credentials, policy) at zero and never asks again", async () => {
    const { fake, calls } = transport(async () => { throw new BackgroundReviewRefused(429, "insufficient_quota"); });
    const { c, ask, budget, worldId, requestKey, replay } = await setup("bg-refused", fake);
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "held" });
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "settled", evidence: { amountMicroUsd: 0, providerRequestId: expect.stringMatching(/^unsent\//) } });
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "held" });
    expect(calls.create).toBe(1);
    const bought = await replay();
    if (bought.kind === "bought") expect(JSON.parse(bought.bytes.toString())).toMatchObject({ wireFault: "http", raw: null });
  });
  it("records an expired response as unknown and held; an unpriced answer is never free", async () => {
    const missing = transport(async () => ({ responseId: "resp_synthetic" }), [async () => ({ status: "missing" })]);
    const lost = await setup("bg-missing", missing.fake);
    expect(await askContinuityInBackground(lost.c, lost.ask)).toEqual({ kind: "proceed" });
    expect(await lost.budget.readRequest(lost.worldId, lost.requestKey)).toMatchObject({ state: "unknown" });
    // A known response id is not the no-response shape: the interruption recovery will not continue it.
    expect(JSON.parse((await lost.store.get(lost.worldId, lost.requestKey))!.bytes.toString())).toMatchObject({ requestId: "resp_synthetic", backgroundState: "missing" });
    const unpriced = transport(async () => ({ responseId: "resp_synthetic" }), [async () => completed("{\"cases\":[]}", null)]);
    const free = await setup("bg-unpriced", unpriced.fake);
    expect(await askContinuityInBackground(free.c, free.ask)).toEqual({ kind: "proceed" });
    expect(await free.budget.readRequest(free.worldId, free.requestKey)).toMatchObject({ state: "unknown", reserveMicroUsd: 66_000 });
    expect(await free.replay()).toMatchObject({ kind: "unresolved" });
  });
  it("names only a response the provider has just said still runs (local-patch-slice-pacing/v1)", async () => {
    const key = `tva-synthetic:${"a".repeat(64)}`;
    let release!: () => void;
    const created = new Promise<void>(resolve => { release = resolve; });
    const { fake } = transport(async () => { await created; return { responseId: "resp_synthetic" }; },
      [async () => ({ status: "in_progress" }), async () => { throw Error("read timed out"); }, async () => ({ status: "in_progress" }),
        async () => completed("{\"cases\":[]}")]);
    const { c, ask } = await setup("bg-running", fake);
    const pass = async (deadlineAt?: number) => { const running = new Set<string>();
      await advanceContinuityInBackground(c, ask.gameId, { ...(deadlineAt === undefined ? {} : { deadlineAt }), running }); return running; };
    expect(await pass()).toEqual(new Set());
    // Claimed, its create still answering: the review that claimed it records the answer; nothing is named.
    const asked = askContinuityInBackground(c, ask);
    while (!await db.auditLog.count({ where: { entityId: ask.gameId, id: { endsWith: "_claim" } } })) await new Promise(resolve => setTimeout(resolve, 5));
    expect(await pass()).toEqual(new Set());
    release();
    expect(await asked).toMatchObject({ kind: "waiting" });
    // Created and running, but a pass with no room to read it names nothing, nor does a read that fails.
    expect(await pass(Date.now() + 1_000)).toEqual(new Set());
    expect(await pass()).toEqual(new Set());
    // A read that says it runs names it, by its appearance's current pixels.
    expect(await pass()).toEqual(new Set([key]));
    // Complete: its review decides it now.
    expect(await pass()).toEqual(new Set());
    // A lost create has finished as well.
    const lost = await setup("bg-running-lost", transport(async () => { throw Error("socket hang up"); }).fake);
    expect(await askContinuityInBackground(lost.c, lost.ask)).toEqual({ kind: "proceed" });
    const none = new Set<string>();
    await advanceContinuityInBackground(lost.c, lost.ask.gameId, { running: none });
    expect(none).toEqual(new Set());
  });

  it("names every appearance whose question has not ended, from the record alone, so its board asks its siblings first", async () => {
    const key = `tva-synthetic:${"a".repeat(64)}`;
    const { fake } = transport(async () => ({ responseId: "resp_synthetic" }), [async () => ({ status: "in_progress" }), async () => completed("{\"cases\":[]}")]);
    const { c, ask } = await setup("bg-waiting", fake);
    expect(await backgroundReviewWaiting(db, ask.gameId)).toEqual(new Set());
    // Created and not yet answered: named, by its appearance's current pixels, whether or not a pass has read it.
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "waiting" });
    expect(await backgroundReviewWaiting(db, ask.gameId)).toEqual(new Set([key]));
    expect(await backgroundReviewWaiting(db, ask.gameId, { inFlightOnly: true, withinDeadlineAt: Date.now() })).toEqual(new Set([key]));
    expect(await backgroundReviewWaiting(db, ask.gameId, { inFlightOnly: true,
      withinDeadlineAt: Date.now() + BACKGROUND_CANCEL_AFTER_MS + 60_000 })).toEqual(new Set());
    // Answered: its review decides it now.
    expect(await askContinuityInBackground(c, ask)).toEqual({ kind: "proceed" });
    expect(await backgroundReviewWaiting(db, ask.gameId)).toEqual(new Set());
    // A lost create and a refusal have ended too.
    const lost = await setup("bg-waiting-lost", transport(async () => { throw Error("socket hang up"); }).fake);
    expect(await askContinuityInBackground(lost.c, lost.ask)).toEqual({ kind: "proceed" });
    expect(await backgroundReviewWaiting(db, lost.ask.gameId)).toEqual(new Set());
    const refused = await setup("bg-waiting-refused", transport(async () => { throw new BackgroundReviewRefused(429, "insufficient_quota"); }).fake);
    expect(await askContinuityInBackground(refused.c, refused.ask)).toMatchObject({ kind: "held" });
    expect(await backgroundReviewWaiting(db, refused.ask.gameId)).toEqual(new Set());
    // A record that cannot be read is refused, not skipped.
    await db.auditLog.create({ data: { id: "aud_sb_not-a-round", actorType: "SYSTEM", action: "generation:sol-background-review",
      entityType: "Game", entityId: ask.gameId, metaJson: "{}" } });
    await expect(backgroundReviewWaiting(db, ask.gameId)).rejects.toThrow(/cannot be read/);
  });

  it("lets only one of two racing workers create the response", async () => {
    const { fake, calls } = transport(async () => { await new Promise(resolve => setTimeout(resolve, 50)); return { responseId: "resp_synthetic" }; },
      [async () => ({ status: "in_progress" }), async () => ({ status: "in_progress" })]);
    const { c, ask, budget, worldId, requestKey } = await setup("bg-race", fake);
    const gates = await Promise.all([askContinuityInBackground(c, ask), askContinuityInBackground(c, ask)]);
    expect(gates.every(gate => gate.kind === "waiting")).toBe(true);
    expect(calls.create).toBe(1);
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "pending", reserveMicroUsd: 66_000 });
    expect(await db.auditLog.count({ where: { entityId: "bg-race", action: "generation:sol-background-review" } })).toBe(3);
  });
  it("refuses another question under a key that already has a round", async () => {
    const { fake } = transport(async () => ({ responseId: "resp_synthetic" }), [async () => ({ status: "in_progress" })]);
    const { c, ask } = await setup("bg-intent", fake);
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "waiting" });
    const other = prepareVisualReview({ role: "head-continuity", effort: "high", transport: "responses-background", images: [Buffer.from("other-png")],
      labels: ["CASE newyork-v12-1:people"], prompt: "A different question" });
    await expect(askContinuityInBackground(c, { ...ask, question: other })).rejects.toThrow(/differs from its round's intent/);
  });
});

describe("a lean world's background questions (local-patch-lean/v1)", () => {
  const flexAnswer = (serviceTier: string | null): BackgroundReviewState => ({ status: "completed", reading: { responseId: "resp_synthetic", raw: "{\"cases\":[]}",
    usage: { input_tokens: 2000, output_tokens: 500 }, model: "gpt-6.1-sol", finishReason: "stop", serviceTier } });
  it("records its own policy, so the sweep reads its answer under it and prices it by the tier that served it", async () => {
    const { fake, calls } = transport(async () => ({ responseId: "resp_synthetic" }), [async () => ({ status: "in_progress" }), async () => flexAnswer("flex")]);
    const { c, ask, budget, worldId, requestKey, replay } = await setup("bg-lean", fake, "Synthetic lean continuity", "flex");
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "waiting", running: true });
    const intent = await db.auditLog.findFirstOrThrow({ where: { entityId: "bg-lean", id: { endsWith: "_intent" } } });
    expect(JSON.parse(intent.metaJson!).intent.policyVersion).toBe("visual-review-head-continuity-sol-high-background-flex/lean-v1");
    // The sweep, with no question in hand: the lean policy from the intent, the Flex half price from the response.
    expect(await advanceContinuityInBackground(c, ask.gameId)).toBe(1);
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "settled", evidence: { amountMicroUsd: 5_000 } });
    const bought = await replay();
    if (bought.kind !== "bought") throw Error("not replayed");
    expect(JSON.parse(bought.bytes.toString())).toMatchObject({ policy: ask.question.policy, wireFault: null, costUnknown: false });
    expect(calls).toEqual({ create: 1, retrieve: 2, cancel: 0 });
    // The historical round of another world records no policy: its bytes are as they always were.
    const historical = transport(async () => ({ responseId: "resp_synthetic" }), [async () => ({ status: "in_progress" })]);
    const plain = await setup("bg-plain", historical.fake);
    await askContinuityInBackground(plain.c, plain.ask);
    const plainIntent = await db.auditLog.findFirstOrThrow({ where: { entityId: "bg-plain", id: { endsWith: "_intent" } } });
    expect(JSON.parse(plainIntent.metaJson!).intent).not.toHaveProperty("policyVersion");
  });
  it.each(["flex", "default"] as const)("settles the retained lean %s bill after an interrupted accounting write, with no provider work or evidence changes", async tier => {
    const amountMicroUsd = tier === "flex" ? 5_000 : 10_000;
    const { fake, calls } = transport(async () => ({ responseId: "resp_synthetic" }), [
      async () => ({ status: "in_progress" }), async () => flexAnswer(tier)]);
    const { c, ask, budget, store, worldId, requestKey } = await setup(`bg-lean-terminal-${tier}`, fake, "Synthetic lean terminal settlement", tier);
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "waiting", running: true });
    const stop = vi.spyOn(WorldBudget.prototype, "settle").mockRejectedValueOnce(Error("lean accounting stopped"));
    try { await expect(advanceContinuityInBackground(c, ask.gameId)).rejects.toThrow("lean accounting stopped"); }
    finally { stop.mockRestore(); }
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "pending", reserveMicroUsd: 66_000 });
    const kept = (await store.get(worldId, requestKey))!;
    expect(kept).toMatchObject({ evidence: { amountMicroUsd, providerRequestId: "resp_synthetic", model: "gpt-6.1-sol" }, unknownReason: null });
    expect(JSON.parse(kept.bytes.toString())).toMatchObject({ policy: { ...ask.question.policy, serviceTier: tier },
      fingerprint: ask.question.fingerprint, transport: "openai-responses-background/v1", providerStatus: "completed", costUnknown: false });
    const events = await db.auditLog.findMany({ where: { entityId: ask.gameId, action: "generation:sol-background-review" }, orderBy: { id: "asc" } });
    const beforeCalls = { ...calls }, offline = { ...c, backgroundReview: undefined };
    expect(await advanceContinuityInBackground(offline, ask.gameId)).toBe(1);
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "settled", evidence: kept.evidence, unknownReasons: [], conflicts: [] });
    expect(await budget.audit(worldId)).toMatchObject({ pendingRequestKeys: [], unknownRequestKeys: [], reservedMicroUsd: 0, held: false });
    const ledger = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } });
    expect(await askContinuityInBackground(offline, ask)).toEqual({ kind: "proceed" });
    expect(await advanceContinuityInBackground(offline, ask.gameId)).toBe(0);
    expect(await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } })).toEqual(ledger);
    expect(await store.get(worldId, requestKey)).toEqual(kept);
    expect(await db.auditLog.findMany({ where: { entityId: ask.gameId, action: "generation:sol-background-review" }, orderBy: { id: "asc" } })).toEqual(events);
    expect(calls).toEqual(beforeCalls);
    expect(calls).toEqual({ create: 1, retrieve: 2, cancel: 0 });
  });
  it("holds an answer whose served tier is unstated or unknown as an unknown charge", async () => {
    for (const [gameId, tier] of [["bg-lean-null", null], ["bg-lean-priority", "priority"]] as const) {
      const { fake } = transport(async () => ({ responseId: "resp_synthetic" }), [async () => flexAnswer(tier)]);
      const { c, ask, budget, worldId, requestKey } = await setup(gameId, fake, "Synthetic lean continuity", "flex");
      expect(await askContinuityInBackground(c, ask)).toEqual({ kind: "proceed" });
      expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "unknown" });
    }
  });
  it.each([["after its refusal was recorded", "the round asked again"], ["after its zero receipt was kept", "the sweep"],
    ["after its refusal was recorded", "the fallback's own check"]] as const)(
    "finishes a refusal whose create stopped %s, by %s: never a pending reservation, and nothing sent again", async (moment, finisher) => {
      const gameId = `bg-refused-${moment.includes("receipt") ? "kept" : "recorded"}-${finisher.split(" ").at(-1)}`;
      const { fake, calls } = transport(async () => { throw new BackgroundReviewRefused(429, null); });
      const { c, ask, budget, worldId, requestKey, store } = await setup(gameId, fake, "Synthetic lean continuity", "flex");
      const stop = moment.includes("receipt") ? vi.spyOn(WorldBudget.prototype, "settle").mockRejectedValueOnce(Error("worker stopped"))
        : vi.spyOn(LocalPatchRetainedPurchaseStore.prototype, "put").mockRejectedValueOnce(Error("worker stopped"));
      await expect(askContinuityInBackground(c, ask)).rejects.toThrow("worker stopped");
      stop.mockRestore();
      expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "pending" });
      expect(!!await store.get(worldId, requestKey)).toBe(moment.includes("receipt"));
      if (finisher === "the sweep") await advanceContinuityInBackground(c, gameId);
      else if (finisher === "the round asked again") expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "held", reason: expect.stringContaining("refused (429)") });
      else expect(await reconcileRefusedBackgroundRound(c, gameId, worldId, requestKey)).toBe(true);
      expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "settled", evidence: { amountMicroUsd: 0, costBasis: "provider-billed",
        providerRequestId: expect.stringMatching(/^unsent\//) } });
      expect(await reconcileRefusedBackgroundRound(c, gameId, worldId, requestKey)).toBe(true);
      expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "held", reason: expect.stringContaining("refused (429)") });
      expect(calls.create).toBe(1);
    });
  it("records what the provider said about a failed response: its code on the outcome and in the unknown reason, never a free fallback (background-provider-error/v1)", async () => {
    const failed = (providerError?: unknown): BackgroundReviewState => ({ status: "failed", reading: { responseId: "resp_synthetic", raw: null, usage: null,
      model: "gpt-6.1-sol", finishReason: "failed", serviceTier: "flex", ...(providerError === undefined ? {} : { providerError } as object) } });
    const { fake, calls } = transport(async () => ({ responseId: "resp_synthetic" }), [async () => { throw Error("read timed out"); },
      async () => ({ status: "in_progress" }), async () => failed({ code: "server_error", message: `The server had an error at https://example.test/${"k".repeat(40)}` })]);
    const { c, ask, budget, store, worldId, requestKey, replay } = await setup("bg-failed-code", fake, "Synthetic lean continuity", "flex");
    // A failed read and a running response: the round waits, its reservation pending; nothing has ended.
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "waiting", reason: expect.stringContaining("read again later") });
    expect(await askContinuityInBackground(c, ask)).toMatchObject({ kind: "waiting", running: true });
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "pending", reserveMicroUsd: 66_000 });
    // Terminal failed: the whole reservation unknown, the code on the outcome and in the reason, the scrubbed error kept.
    expect(await askContinuityInBackground(c, ask)).toEqual({ kind: "proceed" });
    expect(await budget.readRequest(worldId, requestKey)).toMatchObject({ state: "unknown", reserveMicroUsd: 66_000,
      unknownReasons: [`${requestKey}: background response resp_synthetic ended failed (server_error) without a charge that can be stated`] });
    const outcome = await db.auditLog.findFirstOrThrow({ where: { entityId: "bg-failed-code", id: { endsWith: "_outcome" } } });
    expect(JSON.parse(outcome.metaJson!)).toMatchObject({ kind: "outcome", state: "unpriced", providerStatus: "failed", errorCode: "server_error" });
    const kept = JSON.parse((await store.get(worldId, requestKey))!.bytes.toString());
    expect(kept).toMatchObject({ providerStatus: "failed", raw: null, usage: null, providerError: { code: "server_error", message: "The server had an error at [url]" } });
    expect(await replay()).toMatchObject({ kind: "unresolved" });
    expect(await askContinuityInBackground(c, ask)).toEqual({ kind: "proceed" });
    expect(calls).toEqual({ create: 1, retrieve: 3, cancel: 0 });
    // A failure that says nothing is recorded exactly as every earlier one: no field, the same reason.
    const bare = await setup("bg-failed-bare", transport(async () => ({ responseId: "resp_synthetic" }), [async () => failed()]).fake, "Synthetic lean continuity", "flex");
    expect(await askContinuityInBackground(bare.c, bare.ask)).toEqual({ kind: "proceed" });
    const bareOutcome = await db.auditLog.findFirstOrThrow({ where: { entityId: "bg-failed-bare", id: { endsWith: "_outcome" } } });
    expect(JSON.parse(bareOutcome.metaJson!)).not.toHaveProperty("errorCode");
    expect(JSON.parse((await bare.store.get(bare.worldId, bare.requestKey))!.bytes.toString())).not.toHaveProperty("providerError");
    expect(await bare.budget.readRequest(bare.worldId, bare.requestKey)).toMatchObject({
      unknownReasons: [`${bare.requestKey}: background response resp_synthetic ended failed without a charge that can be stated`] });
  });
  it("continues a provider-declared failure by its recorded kind, and a pinned world's role only until its second default-tier failure on the same pixels", async () => {
    const codes = new Map<string, string>();
    let created = 0;
    const fake: BackgroundReviewTransport = { namespace: "openai:find-me-existing", create: async () => ({ responseId: `resp_round${++created}` }),
      retrieve: async (responseId): Promise<BackgroundReviewState> => ({ status: "failed", reading: { responseId, raw: null, usage: null, model: "gpt-6.1-sol",
        finishReason: "failed", serviceTier: null, ...(codes.has(responseId) ? { providerError: { code: codes.get(responseId)!, message: null } } : {}) } }),
      cancel: async () => {} };
    const world = async (gameId: string, pinned: boolean) => {
      await seedApprovedGame(base, db, { gameId, styleVersion: "local-patch-world-v1", status: "TARGETS_GENERATING" });
      await db.auditLog.create({ data: { id: leanReleaseAuditId(gameId), actorType: "SYSTEM", action: LOCAL_PATCH_LEAN_ACTION, entityType: "Game", entityId: gameId,
        metaJson: JSON.stringify(leanReleaseReceipt(gameId)) } });
      if (pinned) await db.auditLog.create({ data: { id: leanReviewRecoveryAuditId(gameId), actorType: "SYSTEM", action: LEAN_REVIEW_RECOVERY_ACTION,
        entityType: "Game", entityId: gameId, metaJson: JSON.stringify(leanNewWorldRecoveryReceipt(gameId)) } });
      const c = { ...base, backgroundReview: fake } as Container, worldId = boardWizardWorldId(gameId);
      /** One failed round: the continuity question of this evidence attempt, at this tier, about the same pixels. */
      const fail = async (attempt: number, tier: "flex" | "default", code?: string) => {
        const question = prepareVisualReview({ role: "head-continuity", effort: "high", transport: "responses-background", tier, images: [Buffer.from("synthetic-png")],
          labels: ["CASE newyork-v12-1:people"], prompt: `Synthetic lean continuity\nImmutable candidate binding: {"hideId":"newyork-v12-1"}. Evidence attempt: ${attempt}.` });
        const requestKey = `self-repair:board:newyork:${question.fingerprint}`;
        if (code) codes.set(`resp_round${created + 1}`, code);
        expect(await askContinuityInBackground(c, { gameId, worldId, requestKey, question, reserveMicroUsd: 120_000, fence: async () => {},
          binding: { hideId: "newyork-v12-1", variantId: "tva-synthetic", imageSha256: "a".repeat(64), geometrySha256: "b".repeat(64), identitySha256: "c".repeat(64) } }))
          .toEqual({ kind: "proceed" });
        // The unknown charge stays whole; a synthetic operator continuation only lets the next round of this test be sent.
        const held = (await boardWizardBudgetOf(c).readRequest(worldId, requestKey))!;
        await boardWizardBudgetOf(c, 1, { authorizeUnknownContinuation: async () => true }).authorizeUnknownContinuation(worldId, { approvalId: `operator-${attempt}`,
          requestKey, scope: "judge", operationFingerprint: question.fingerprint, reserveMicroUsd: 120_000, unknownReasons: held.unknownReasons,
          operatorId: "operator-synthetic", authorizationSha256: "e".repeat(64), authorizedAt: "2026-10-20T15:00:00.000Z" });
        return () => providerFailureRefusal(c, gameId, worldId, requestKey);
      };
      return { c, worldId, fail };
    };
    const pinned = await world("bg-bound-pinned", true);
    expect(await (await pinned.fail(1, "flex"))()).toBeNull();
    expect(await (await pinned.fail(2, "default"))()).toBeNull();
    const third = await pinned.fail(3, "default");
    expect(await third()).toMatch(/^self-repair:board:newyork:[0-9a-f]{64}: the provider ended 2 default-tier questions of this role about these pixels failed; this question is not asked again automatically$/);
    // A failure the provider names as the request's own, a flagged image or the account is never continued, at any count.
    for (const [attempt, code, kind] of [[4, "image_content_policy_violation", "content-policy"], [5, "invalid_image", "request-invalid"], [6, "insufficient_quota", "account"]] as const)
      expect(await (await pinned.fail(attempt, "flex", code))()).toContain(`the provider ended it failed (${kind}: ${code}); a ${kind} failure is never asked again automatically`);
    // Without the pin only the kind decides: every earlier world reads exactly as before.
    const plain = await world("bg-bound-plain", false);
    for (const attempt of [1, 2, 3]) expect(await (await plain.fail(attempt, "default"))()).toBeNull();
    expect(await (await plain.fail(4, "default", "image_content_policy_violation"))()).toContain("content-policy");
    // A round that has not ended is never a failure to continue.
    expect(await providerFailureRefusal(pinned.c, "bg-bound-pinned", pinned.worldId, `self-repair:board:newyork:${"d".repeat(64)}`)).toContain("recorded no outcome");
  });
  it("admits one same-image Default round when the Kingdom v2 tail fits, including replay of its own reserved create", async () => {
    let creates = 0;
    const fake: BackgroundReviewTransport = { namespace: "openai:find-me-existing",
      create: async () => ({ responseId: "resp_kingdom_tier_" + ++creates }),
      retrieve: async responseId => responseId.endsWith("_1")
        ? { status: "failed", reading: { responseId, raw: null, usage: null, model: "gpt-6.1-sol", finishReason: "failed",
          serviceTier: "flex", providerError: { code: "server_is_overloaded", message: null } } }
        : { status: "completed", reading: { responseId, raw: '{"cases":[]}', usage: { input_tokens: 2000, output_tokens: 500 },
          model: "gpt-6.1-sol", finishReason: "stop", serviceTier: "default" } },
      cancel: async () => {} };
    const gameId = "bg-kingdom-v2";
    const { c, ask, budget, worldId, requestKey } = await setup(gameId, fake, "Flex question about the paid candidate", "flex");
    await db.$transaction(async tx => {
      await tx.auditLog.createMany({ data: [
        { id: leanReleaseAuditId(gameId), actorType: "SYSTEM", action: LOCAL_PATCH_LEAN_ACTION, entityType: "Game", entityId: gameId,
          metaJson: JSON.stringify(leanReleaseReceipt(gameId)) },
        { id: localPatchPainterAuditId(gameId), actorType: "SYSTEM", action: LOCAL_PATCH_PAINTER_ACTION, entityType: "Game", entityId: gameId,
          metaJson: JSON.stringify(sunburstPainterReceipt(gameId)) },
        { id: "aud_source_family_" + gameId, actorType: "SYSTEM", action: "generation:source-family-policy", entityType: "Game", entityId: gameId,
          metaJson: JSON.stringify({ gameId, worldSlug: "kingdom", familyId: "kingdom-detectives/v1",
            manifestSha256: KINGDOM_DETECTIVE_SOURCE_PLACEMENT_RELEASE_SHA256 }) },
      ] });
      await pinKingdomGenerationRelease(tx, gameId);
    });
    expect(await askContinuityInBackground(c, ask)).toEqual({ kind: "proceed" });
    const unknown = (await budget.readRequest(worldId, requestKey))!;
    expect(unknown).toMatchObject({ state: "unknown", reserveMicroUsd: 66_000 });
    const another = (tier: "flex" | "default", prompt: string) => {
      const question = prepareVisualReview({ ...ask.question, tier, prompt });
      return { ...ask, question, requestKey: `self-repair:board:newyork:${question.fingerprint}` };
    };
    const newFlex = another("flex", "Other Flex question");
    const fallback = another("default", "Same candidate once on Default");
    expect(await askContinuityInBackground(c, newFlex)).toMatchObject({ kind: "held", reason: expect.stringContaining("Flex stopped") });
    expect(await askContinuityInBackground(c, fallback)).toMatchObject({ kind: "held", reason: expect.stringContaining("Default tail needs") });
    expect(await budget.readRequest(worldId, newFlex.requestKey)).toBeNull();
    expect(await budget.readRequest(worldId, fallback.requestKey)).toBeNull();
    expect(creates).toBe(1);

    // Synthetic tail for admission only. The engine's separate test verifies the real family, paint and review pipeline.
    const scene = await db.gameScene.findFirstOrThrow({ where: { gameId } });
    for (let i = 0; i < 27; i++) {
      await db.targetInstance.create({ data: { id: "target-bg-kingdom-" + i, gameSceneId: scene.id, targetId: "hide-" + i,
        targetType: "child", slotAId: "A", slotBId: "B", variants: { create: {
          id: i === 0 ? ask.binding.variantId : "variant-bg-kingdom-" + i, variant: "A", slotId: "A",
          provider: "local-patch", status: "GENERATED", assetId: "synthetic-drawing-" + i,
          judgeJson: i === 0 ? null : JSON.stringify({ reviewState: "board-review-complete", qualityDisposition: { state: "acceptable" },
            judgedSha256: "sent-image", boardReview: { dual: { subject: {}, imageSha256: "sent-image" } } }),
        } } } });
    }
    const approving = boardWizardBudgetOf(c, 1, { authorizeUnknownContinuation: async () => true });
    const terms = { requestKey, scope: "judge" as const, operationFingerprint: ask.question.fingerprint, reserveMicroUsd: 66_000 };
    await approving.authorizeUnknownContinuation(worldId, { ...terms, approvalId: "synthetic-kingdom-continuation",
      unknownReasons: unknown.unknownReasons, operatorId: "synthetic", authorizationSha256: "e".repeat(64),
      authorizedAt: "2026-11-17T12:00:00.000Z" });
    const fill = (await budget.audit(worldId)).remainingMicroUsd - 250_000;
    await budget.reserve(worldId, { requestKey: "synthetic-budget-fill", scope: "image", operationFingerprint: "f".repeat(64), reserveMicroUsd: fill });
    await budget.settle(worldId, "synthetic-budget-fill", bill("synthetic-kingdom-fill", fill));
    const reserve = WorldBudget.prototype.reserve;
    const crashed = vi.spyOn(WorldBudget.prototype, "reserve").mockImplementationOnce(async function (this: WorldBudget, ...args: Parameters<typeof reserve>) {
      await reserve.apply(this, args);
      throw Error("synthetic interruption after reserving the same Default question");
    });
    try {
      await expect(askContinuityInBackground(c, fallback)).rejects.toThrow("synthetic interruption");
    } finally { crashed.mockRestore(); }
    expect(creates).toBe(1);
    expect(await budget.readRequest(worldId, fallback.requestKey)).toMatchObject({ state: "pending", reserveMicroUsd: 66_000 });
    expect((await budget.audit(worldId)).remainingMicroUsd).toBe(184_000);
    expect(await askContinuityInBackground(c, fallback)).toEqual({ kind: "proceed" });
    expect(await askContinuityInBackground(c, fallback)).toEqual({ kind: "proceed" });
    expect(await askContinuityInBackground(c, another("default", "Unpermitted second opinion"))).toMatchObject({ kind: "held",
      reason: expect.stringContaining("already has a Default review round") });
    expect(creates).toBe(2);
    expect(await budget.readRequest(worldId, requestKey)).toEqual(unknown);
    expect(await budget.readRequest(worldId, fallback.requestKey)).toMatchObject({ state: "settled", evidence: { amountMicroUsd: 10_000 } });
    expect(await budget.audit(worldId)).toMatchObject({ capMicroUsd: 4_000_000, overCapMicroUsd: 0, unknownRequestKeys: [requestKey] });
  });
  it("stops every question about pixels the provider said can never succeed, whatever its charge: a settled bill stays settled, an unknown one unknown (Codex QA R1)", async () => {
    const pixels = { hideId: "newyork-v12-1", variantId: "tva-synthetic", imageSha256: "a".repeat(64), geometrySha256: "b".repeat(64), identitySha256: "c".repeat(64) };
    /** One round about those pixels, ended as `state` says: its ledger state, its outcome event and what the stop reads. */
    const ended = async (gameId: string, state: (responseId: string) => BackgroundReviewState) => {
      const fake: BackgroundReviewTransport = { namespace: "openai:find-me-existing", create: async () => ({ responseId: "resp_permanent" }),
        retrieve: async responseId => state(responseId), cancel: async () => {} };
      const { c, ask, budget, worldId, requestKey } = await setup(gameId, fake, "Synthetic lean continuity", "flex");
      expect(await askContinuityInBackground(c, ask)).toEqual({ kind: "proceed" });
      const outcome = JSON.parse((await db.auditLog.findFirstOrThrow({ where: { entityId: gameId, id: { endsWith: "_outcome" } } })).metaJson!);
      return { ledger: await budget.readRequest(worldId, requestKey), outcome, requestKey, stop: await permanentFailureOnImage(db, gameId, pixels),
        elsewhere: await permanentFailureOnImage(db, gameId, { ...pixels, imageSha256: "d".repeat(64) }) };
    };
    const reading = (responseId: string, status: "failed" | "incomplete", usage: Record<string, number> | null, code: string | null) =>
      ({ status, reading: { responseId, raw: null, usage, model: "gpt-6.1-sol", finishReason: status === "failed" ? "failed" : "content_filter",
        serviceTier: "flex", ...(code ? { providerError: { code, message: null } } : {}) } }) as BackgroundReviewState;
    const billed = { input_tokens: 2000, output_tokens: 500 };
    // Priced: the provider billed what it read before it refused. The bill is settled as it arrived; the stop holds anyway.
    const priced = await ended("bg-permanent-priced", id => reading(id, "failed", billed, "image_content_policy_violation"));
    expect(priced.ledger).toMatchObject({ state: "settled", evidence: { providerRequestId: "resp_permanent" } });
    expect(priced.outcome).toMatchObject({ state: "unusable", providerStatus: "failed", errorCode: "image_content_policy_violation" });
    expect(priced.stop).toBe(`${priced.requestKey}: the provider ended it failed (content-policy: image_content_policy_violation);`
      + " a content-policy failure is never asked again automatically; nothing more is asked about these pixels until a person decides");
    expect(priced.elsewhere).toBeNull();
    // Unpriced: unknown and reserved in full, never settled to reach the stop, and the same stop.
    const unpriced = await ended("bg-permanent-unpriced", id => reading(id, "failed", null, "invalid_image"));
    expect(unpriced.ledger).toMatchObject({ state: "unknown", reserveMicroUsd: 66_000 });
    expect(unpriced.outcome).toMatchObject({ state: "unpriced", errorCode: "invalid_image" });
    expect(unpriced.stop).toContain("the provider ended it failed (request-invalid: invalid_image)");
    // A response cut short by the provider's content filter, priced; and an account failure.
    expect((await ended("bg-permanent-filter", id => reading(id, "incomplete", billed, "content_filter"))).stop)
      .toContain("the provider ended it incomplete (content-policy: content_filter)");
    expect((await ended("bg-permanent-account", id => reading(id, "failed", billed, "insufficient_quota"))).stop).toContain("(account: insufficient_quota)");
    // A recoverable failure, priced or not, and a withheld code, stop nothing.
    for (const [gameId, usage, code] of [["bg-recoverable-priced", billed, "server_error"], ["bg-recoverable-unpriced", null, "rate_limit_exceeded"],
      ["bg-recoverable-withheld", null, WITHHELD_PROVIDER_ERROR_CODE]] as const)
      expect((await ended(gameId, id => reading(id, "failed", usage, code))).stop).toBeNull();
  });
  it("reconciles nothing for a round that was not refused", async () => {
    const { fake } = transport(async () => ({ responseId: "resp_synthetic" }), [async () => ({ status: "in_progress" })]);
    const { c, ask, worldId, requestKey } = await setup("bg-not-refused", fake, "Synthetic lean continuity", "flex");
    expect(await reconcileRefusedBackgroundRound(c, ask.gameId, worldId, requestKey)).toBe(false);
    await askContinuityInBackground(c, ask);
    expect(await reconcileRefusedBackgroundRound(c, ask.gameId, worldId, requestKey)).toBe(false);
  });
});


describe("authored v4 background attestation", () => {
  it("logs a failed single round only after its matching charge settles, never from a pending or UNKNOWN reservation",async()=>{
    const {fake,calls}=transport(async()=>({responseId:"resp_synthetic"}),[async()=>({status:"failed",reading:{responseId:"resp_synthetic",raw:null,
      usage:{input_tokens:0,output_tokens:0},model:"gpt-6.1-sol",finishReason:"failed",serviceTier:"flex",providerError:{code:"server_error",message:null}}})]);
    const s=await setup("bg-single-settlement-fence",fake),rowId="tva-single-settlement-fence";
    const question=prepareVisualReview({role:"scene-quality",effort:"medium",judge:"gpt-6.1-sol",transport:"responses-background",tier:"flex",
      combined:SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,images:[Buffer.from("synthetic-png")],labels:["CASE newyork-v12-1:people"],prompt:"Synthetic combined MEDIUM settlement check."});
    const ask={...s.ask,question,requestKey:`self-repair:board:newyork:${question.fingerprint}`,reserveMicroUsd:210000,binding:{...s.ask.binding,variantId:rowId}};
    expect(await askContinuityInBackground(s.c,ask)).toEqual({kind:"proceed"});
    const scene=await db.gameScene.findFirstOrThrow({where:{gameId:ask.gameId}});
    const instance=await db.targetInstance.create({data:{id:"tgt-single-settlement-fence",gameSceneId:scene.id,targetId:"synthetic-target",targetType:"child",slotAId:"synthetic-a",slotBId:"synthetic-b"}});
    const judgeJson=JSON.stringify({reviewState:"board-review-complete",verdict:null,wireFault:"http",judgedSha256:ask.binding.imageSha256,
      boardReview:{evidenceReviewAttempt:1,dual:{single:SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,imageSha256:ask.binding.imageSha256,quality:{requestKey:ask.requestKey,raw:null}}}});
    const row=await db.targetVariantAsset.create({data:{id:rowId,targetInstanceId:instance.id,variant:"A",slotId:"synthetic-a",provider:"openai",promptVersion:"synthetic",
      status:"FAILED",attempts:1,lastError:"quality-unresolved: integration-review-unreadable",judgeJson}});
    const ledger=await db.worldBudgetLedger.findUniqueOrThrow({where:{worldId:s.worldId}}),original=ledger.snapshotJson;
    expect(JSON.parse(original).requests.find((r:{requestKey:string})=>r.requestKey===ask.requestKey).state).toBe("settled");
    for(const mode of ["pending","unknown","missing","wrong-operation","wrong-response"]){
      const snapshot=JSON.parse(original),request=snapshot.requests.find((r:{requestKey:string})=>r.requestKey===ask.requestKey);
      if(mode==="pending"||mode==="unknown"){request.state=mode;delete request.evidence;if(mode==="unknown")request.unknownReasons=["Synthetic unresolved bill"];}
      else if(mode==="missing")snapshot.requests=snapshot.requests.filter((r:{requestKey:string})=>r.requestKey!==ask.requestKey);
      else if(mode==="wrong-operation")request.operationFingerprint="f".repeat(64);
      else request.evidence.providerRequestId="resp_different";
      const mutated=JSON.stringify(snapshot);await db.worldBudgetLedger.update({where:{worldId:s.worldId},data:{snapshotJson:mutated}});
      expect(await recordSingleTransportFaults(s.c,ask.gameId,[row],async()=>{}),mode).toBe(false);
      expect((await db.targetVariantAsset.findUniqueOrThrow({where:{id:rowId}})).judgeJson,mode).toBe(judgeJson);
      expect((await db.worldBudgetLedger.findUniqueOrThrow({where:{worldId:s.worldId}})).snapshotJson,mode).toBe(mutated);
    }
    await db.worldBudgetLedger.update({where:{worldId:s.worldId},data:{snapshotJson:original}});
    expect(await db.auditLog.count({where:{entityId:ask.gameId,action:"generation:single-transport-continuation/v1"}})).toBe(0);
    expect(await recordSingleTransportFaults(s.c,ask.gameId,[row],async()=>{})).toBe(true);
    const logged=await db.targetVariantAsset.findUniqueOrThrow({where:{id:rowId}});
    expect(await recordSingleTransportFaults(s.c,ask.gameId,[logged],async()=>{})).toBe(false);
    expect((await db.worldBudgetLedger.findUniqueOrThrow({where:{worldId:s.worldId}})).snapshotJson).toBe(original);
    expect(calls).toEqual({create:1,retrieve:1,cancel:0});
  });
  it.each([false,true])("pins the prospective MEDIUM Flex wait without rewriting a historical intent; historical=%s",async historical=>{
    vi.useFakeTimers({toFake:["Date"]});
    try {
      const {fake,calls}=transport(async()=>({responseId:"resp_synthetic"}),Array.from({length:6},()=>async()=>({status:"in_progress" as const})));
      const s=await setup(`bg-medium-wait-${historical}`,fake);
      const question=prepareVisualReview({role:"scene-quality",effort:"medium",judge:"gpt-6.1-sol",transport:"responses-background",tier:"flex",
        combined:SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,images:[Buffer.from("synthetic-png")],labels:["CASE newyork-v12-1:people"],prompt:"Synthetic combined MEDIUM question."});
      const ask={...s.ask,question,requestKey:`self-repair:board:newyork:${question.fingerprint}`,reserveMicroUsd:210000};
      expect(await askContinuityInBackground(s.c,ask)).toMatchObject({kind:"waiting"});
      const row=await db.auditLog.findFirstOrThrow({where:{entityId:ask.gameId,id:{endsWith:"_intent"}}});
      const meta=JSON.parse(row.metaJson!);
      expect(meta.intent.cancelPolicy).toBe("single-medium-flex-wait/v1");
      if(historical){delete meta.intent.cancelPolicy;await db.auditLog.update({where:{id:row.id},data:{metaJson:JSON.stringify(meta)}});}
      const frozen=(await db.auditLog.findUniqueOrThrow({where:{id:row.id}})).metaJson;
      await vi.advanceTimersByTimeAsync(11*60000);
      expect(await askContinuityInBackground(s.c,ask)).toMatchObject({kind:"waiting"});
      expect(calls.cancel).toBe(historical?1:0);expect(calls.create).toBe(1);
      expect((await db.auditLog.findUniqueOrThrow({where:{id:row.id}})).metaJson).toBe(frozen);
      if(!historical){await vi.advanceTimersByTimeAsync(15*60000);await askContinuityInBackground(s.c,ask);expect(calls.cancel).toBe(1);}
    } finally {vi.useRealTimers();}
  });
  it.each([false, true])("preserves the frozen intent through a poll-only sweep, authored=%s", async authored => {
    const { fake, calls } = transport(async () => ({ responseId: "resp_synthetic" }), [
      async () => ({ status: "in_progress" }), async () => completed("{\"cases\":[]}")]);
    const s = await setup(`bg-authored-attest-${authored}`, fake);
    const ask = { ...s.ask, binding: { ...s.ask.binding, ...(authored ? { authoredReviewBinding: "d".repeat(64) } : {}) } };
    expect(await askContinuityInBackground(s.c, ask)).toMatchObject({ kind: "waiting" });
    if (authored) await expect(askContinuityInBackground(s.c, { ...ask, binding: { ...ask.binding, authoredReviewBinding: "e".repeat(64) } }))
      .rejects.toThrow("question differs from its round");
    expect(await advanceContinuityInBackground(s.c, ask.gameId)).toBe(1);
    const kept = await s.store.get(s.worldId, s.requestKey), wire = JSON.parse(kept!.bytes.toString());
    expect(wire.authoredReviewBinding).toBe(authored ? "d".repeat(64) : undefined);
    expect(Object.hasOwn(wire, "authoredReviewBinding")).toBe(authored);
    expect(await s.replay()).toMatchObject({ kind: "bought", replayed: true });
    expect(calls).toEqual({ create: 1, retrieve: 2, cancel: 0 });
  });

  it.each(["flex", "default"] as const)("re-reads an early missing %s MEDIUM result without another create", async tier => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { fake, calls } = transport(async () => ({ responseId: "resp_synthetic" }), [
        async () => ({ status: "missing" }), async () => completed('{"cases":[]}')
      ]);
      const s = await setup("bg-early-missing-" + tier, fake);
      const question = prepareVisualReview({ role: "scene-quality", effort: "medium", judge: "gpt-6.1-sol",
        transport: "responses-background", tier, combined: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,
        images: [Buffer.from("synthetic-png")], labels: ["CASE newyork-v12-1:people"], prompt: "Synthetic combined MEDIUM question." });
      const ask = { ...s.ask, question, requestKey: "self-repair:board:newyork:" + question.fingerprint, reserveMicroUsd: 210000 };
      expect(await askContinuityInBackground(s.c, ask)).toMatchObject({ kind: "waiting" });
      expect((await s.budget.readRequest(ask.worldId, ask.requestKey))?.state).toBe("pending");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await advanceContinuityInBackground(s.c, ask.gameId)).toBe(1);
      expect((await s.budget.readRequest(ask.worldId, ask.requestKey))?.state).toBe("settled");
      await vi.advanceTimersByTimeAsync(12 * 60_000);
      await advanceContinuityInBackground(s.c, ask.gameId);
      expect(calls).toEqual({ create: 1, retrieve: 2, cancel: 0 });
      expect((await s.budget.audit(ask.worldId)).held).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});

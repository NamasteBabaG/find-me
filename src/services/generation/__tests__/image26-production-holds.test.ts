import { c, db, draft, state } from "./image26-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailMessage } from "../../../infra/email/types";
import { CHILD_PROVIDER_GRANT } from "../../../domain/generation/child-provider-grant";
import { PARENT_DELAY_OVERDUE_MS, PRODUCTION_PARK_GRACE_MS, PROVIDER_CAPACITY_NOTICE_MS, READY_MAIL_ALERT_AFTER } from "../../../domain/generation/production-hold";
import { QA_PLANNER_FAULT, QA_PLANNER_NO_PATH } from "../../../domain/generation/qa-generation-watch";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../../domain/generation/single-visual-review";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";
import { OpenAiBackgroundReviews } from "../../../infra/generation/openai-background-review";
import type { Container } from "../../container";
import { gameDelayedEmail } from "../../email/templates";
import { deleteGame } from "../../game.service";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { askContinuityInBackground } from "../continuity-background";
import { sealImage26 } from "../image26-enrollment";
import { OWNER_ART_STEP, ownerArtCheckpoint, storeOwnerArtRequest, updateOwnerArtRequest } from "../owner-art-choice-record";
import { collectProductionHeldReviews, noteProductionReadyMailRefusal, PRODUCTION_HOLD_CLEARED, PRODUCTION_HOLD_OPEN, watchProductionHolds, watchProductionWorld } from "../production-holds";
import { sealDetectiveSourceFamily } from "../source-family-scope";
import { LOCAL_PATCH_NEEDS_RELEASE, STRUCTURED_REVIEW_HOLD_26, UNBOUND_REVIEW_LEDGER } from "../structured-server-marker";
import { prepareVisualReview, visualReviewMaxCharge } from "../visual-review";
import * as capacityWatch from "../provider-capacity-watch";
import { syntheticSydneyReview } from "./structured-medium-fixture";

/**
 * image26-production/v1, enrollment step 9: a held production world is recorded with a named reason and told to the
 * alerts inbox once per hold episode, with its game id and codes only. Synthetic ids, photos and orders; no provider.
 */
beforeEach(() => {
  state.production = true;
  state.face = true;
  state.dailyLimit = 15_000;
  vi.stubEnv("GENERATION_PARENT_DELAY_EMAIL", "off");
  vi.stubEnv("LOCAL_PATCH_OWNER_ART_CHOICE", "off");
  vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function paidProduction(name: string, status = "TARGETS_GENERATING") {
  const f = await draft(name, "journey", true);
  await db.$transaction(async tx => { await sealDetectiveSourceFamily(tx, f.gameId); await sealImage26(tx, f.gameId, "payplus"); });
  await db.order.create({ data: { id: "ord-" + f.gameId, gameId: f.gameId, userId: f.userId, provider: "payplus", packageTier: "ONE_WORLD",
    paymentStatus: "PAID", amountAgorot: 2900, paidAt: new Date(), providerPaymentId: "pp-" + f.gameId,
    events: { create: { id: "evt-" + f.gameId, provider: "payplus", providerEventId: "pp-evt-" + f.gameId, kind: "PAID", payloadJson: "{}" } } } });
  await db.game.update({ where: { id: f.gameId }, data: { status, paidAt: new Date() } });
  await db.generationJob.create({ data: { id: "job_" + f.gameId, gameId: f.gameId, attempts: 3, status: "QUEUED", currentStep: "local-patch", stepsJson: "{}" } });
  return f;
}

function context(gameId?: string) {
  const mail = vi.fn(async (_message: EmailMessage) => ({ id: "synthetic-alert-receipt" }));
  const ctx = { ...c, payment: { id: "payplus" }, email: { id: "resend", send: mail }, adminEmails: [], alertEmails: ["ops@example.invalid"],
    financeEmails: [], emailFallbackTo: null, appUrl: "https://production.invalid" } as unknown as Container;
  const watch = () => gameId ? watchProductionWorld(ctx, gameId) : watchProductionHolds(ctx, { deadlineAt: Date.now() + 60_000 });
  const alerts = () => mail.mock.calls.map(([m]) => m).filter(m => m.tag === "admin-alert");
  const delays = () => mail.mock.calls.map(([m]) => m).filter(m => m.tag === "game-delayed");
  return { ctx, mail, watch, alerts, delays };
}
const holdsOf = async (gameId: string) => (await db.auditLog.findMany({ where: { entityType: "Game", entityId: gameId,
  action: { in: [PRODUCTION_HOLD_OPEN, PRODUCTION_HOLD_CLEARED] } }, orderBy: { createdAt: "asc" } }))
  .map(row => ({ action: row.action, ...JSON.parse(row.metaJson!) as { reason: string; detail: string; episode: number } }))
  .map(({ action, reason, detail, episode }) => ({ action, reason, detail, episode }));

describe("holds and alerts of a production world (enrollment step 9)", () => {
  it("records a withdrawn authority once per episode, alerts once each time, and clears it when the grant returns", async () => {
    const f = await paidProduction("prod-hold-authority");
    const { watch, alerts } = context();
    expect((await watch()).opened).toBe(0);
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    expect((await watch()).opened).toBe(1);
    await watch(); await watch();
    expect(await holdsOf(f.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "production-authority-not-live", detail: "authority", episode: 0 }]);
    expect(alerts()).toHaveLength(1);
    const [notice] = alerts();
    const all = notice!.subject + notice!.text + notice!.html;
    expect(notice!.to).toBe("ops@example.invalid");
    expect(all).toContain(f.gameId);
    expect(all).toContain("production-authority-not-live");
    for (const pii of ["Yuval", f.email]) expect(all).not.toContain(pii);
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    expect((await watch()).cleared).toBe(1);
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    await watch();
    expect((await holdsOf(f.gameId)).map(h => [h.action, h.episode])).toEqual([[PRODUCTION_HOLD_CLEARED, 0], [PRODUCTION_HOLD_OPEN, 1]]);
    expect(alerts()).toHaveLength(2);
  });

  it("closes a recovered provider hold and alerts once for a distinct later wait", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubEnv("GENERATION_PARENT_DELAY_EMAIL", "on");
    const f = await paidProduction("prod-provider-capacity-wait");
    const { watch, mail, alerts } = context();
    let waitStarted: number | null = Date.now();
    vi.spyOn(capacityWatch, "providerCapacitySince").mockImplementation(async (_db, gameId) =>
      gameId === f.gameId ? waitStarted : null);
    vi.setSystemTime(Date.now() + PROVIDER_CAPACITY_NOTICE_MS);
    expect((await watch()).opened).toBe(1);
    expect((await watch()).opened).toBe(0);
    expect(alerts()).toHaveLength(1);
    waitStarted = null;
    vi.setSystemTime(Date.now() + 1_000);
    expect((await watch()).cleared).toBe(1);
    waitStarted = Date.now();
    vi.setSystemTime(Date.now() + PROVIDER_CAPACITY_NOTICE_MS);
    expect((await watch()).opened).toBe(1);
    expect((await holdsOf(f.gameId)).map(h => [h.action, h.reason, h.episode])).toEqual([
      [PRODUCTION_HOLD_CLEARED, "provider-capacity-wait", 0],
      [PRODUCTION_HOLD_OPEN, "provider-capacity-wait", 1],
    ]);
    expect(mail.mock.calls.map(([m]) => [m.tag,m.to])).toEqual([
      ["admin-alert", "ops@example.invalid"], ["admin-alert", "ops@example.invalid"],
    ]);
    expect(await db.generationJob.findUnique({ where: { id: "job_" + f.gameId } })).toMatchObject({ status: "QUEUED" });
  });

  it("names a planner stop, an identity hold and a parked job no production lane serves", async () => {
    const planner = await paidProduction("prod-hold-planner");
    await db.generationJob.update({ where: { id: "job_" + planner.gameId }, data: { status: "FAILED", currentStep: QA_PLANNER_NO_PATH } });
    const identity = await paidProduction("prod-hold-identity", "MANUAL_REVIEW");
    await db.game.update({ where: { id: identity.gameId }, data: {
      lastError: "board-wizard: identity-new-photo-needed; retained evidence requires reconciliation; no automatic repurchase" } });
    const parked = await paidProduction("prod-hold-parked");
    await db.generationJob.update({ where: { id: "job_" + parked.gameId }, data: { status: "FAILED", currentStep: "local-patch:needs-release" } });
    const { watch, alerts, delays } = context();
    await watch();
    expect(await holdsOf(planner.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "planner-stop", detail: "NO_PATH", episode: 0 }]);
    expect(await holdsOf(identity.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "identity-held", detail: "identity-new-photo-needed", episode: 0 }]);
    // A parked job is a hold only after the grace period with no lane touching it.
    expect(await holdsOf(parked.gameId)).toEqual([]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + PRODUCTION_PARK_GRACE_MS + 1_000);
    await watch();
    vi.useRealTimers();
    expect(await holdsOf(parked.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "recovery-lane-unavailable",
      detail: "local-patch:needs-release", episode: 0 }]);
    expect(alerts().map(m => m.text.includes(planner.gameId) ? "planner" : m.text.includes(identity.gameId) ? "identity" : "parked").sort())
      .toEqual(["identity", "parked", "planner"]);
    expect(delays()).toEqual([]);
  });

  it("adds the submitted reviews of a held world", async () => {
    const f = await paidProduction("prod-hold-reviews");
    await db.worldBudgetLedger.create({ data: { worldId: f.gameId + ":board-wizard", snapshotJson: JSON.stringify({ worldId: f.gameId + ":board-wizard",
      requests: [{ requestKey: "board-review:synthetic", scope: "judge", operationFingerprint: "a".repeat(64), reserveMicroUsd: 60_000,
        origin: "reserved", unknownReasons: [], conflicts: [], state: "pending" }] }) } });
    const { watch } = context();
    await watch();
    expect(await holdsOf(f.gameId)).toEqual([]);
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    await watch();
    expect((await holdsOf(f.gameId)).map(h => [h.reason, h.detail])).toEqual([["production-authority-not-live", "authority"],
      ["reviews-in-held-world", "judge=1"]]);
  });

  it.each(["live", "refund while reading", "structured hold", "unsent paint"] as const)("collects an existing review in a production hold (%s)", async condition => {
    const { gameId } = await paidProduction("prod-mixed-" + condition.replaceAll(" ", "-"));
    const { ctx, watch, alerts } = context();
    const worldId = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(ctx);
    await db.worldBudgetLedger.create({ data: { worldId, snapshotJson: JSON.stringify({ worldId, requests: [] }) } });
    const questions = [1, 2].map(n => {
      const hideId = "sydney-detectives-hide-" + n, imageSha256 = String(n).repeat(64);
      const { target, answer } = syntheticSydneyReview(gameId, imageSha256);
      const question = prepareVisualReview({ role: "scene-quality", effort: "medium", transport: "responses-background",
        tier: "flex", judge: "gpt-6.1-sol", combined: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,
        prompt: "Synthetic assessment of " + hideId, images: [Buffer.from("89504e470d0a1a0a0000000d494844520000008000000080", "hex")],
        labels: ["synthetic-" + n], structured: { ...target, hideId } });
      const bound = visualReviewMaxCharge(question);
      if (!bound.ok) throw Error("Unbounded synthetic question");
      return { gameId, worldId, question, requestKey: "self-repair:board:sydney:" + question.fingerprint, reserveMicroUsd: bound.microUsd,
        fence: async () => {}, binding: { hideId, variantId: "mock-variant-" + n, imageSha256, geometrySha256: "b".repeat(64),
          identitySha256: "c".repeat(64), authoredReviewBinding: "7".repeat(64) },
        text: JSON.stringify(answer).replaceAll(target.hideId, hideId) };
    });
    let sent = 0, failedFirst = false, parked = false;
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      if (!parked && init?.method === "POST") return Response.json({ id: "resp_synthetic_" + ++sent, status: "queued" });
      const id = String(url).split("/").at(-1);
      expect(init?.method).toBe("GET");
      if (!parked && id === "resp_synthetic_1" && failedFirst) return Response.json({ id, status: "failed",
        model: "gpt-6.1-sol", service_tier: "flex", usage: null, output: [], error: { code: "server_error", message: "Synthetic failure" } });
      if (!parked) return Response.json({ id, status: "in_progress" });
      expect(id).toBe("resp_synthetic_2");
      if (condition === "refund while reading") await db.order.update({ where: { id: "ord-" + gameId },
        data: { paymentStatus: "REFUNDED", refundedAt: new Date() } });
      return Response.json({ id, status: "completed", model: "gpt-6.1-sol", service_tier: "flex",
        usage: { input_tokens: 2000, output_tokens: 500 }, output: [
          { type: "reasoning", summary: [], content: [] },
          { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", annotations: [], text: questions[1]!.text }] },
        ] });
    });
    ctx.backgroundReview = new OpenAiBackgroundReviews("synthetic", transport);
    for (const question of questions) expect(await askContinuityInBackground(ctx, question)).toMatchObject({ kind: "waiting", running: true });
    expect(sent).toBe(2);
    failedFirst = true;
    await askContinuityInBackground(ctx, questions[0]!);
    const where = { id: "job_" + gameId };
    const hold = condition === "structured hold" ? { currentStep: LOCAL_PATCH_NEEDS_RELEASE, lastError: STRUCTURED_REVIEW_HOLD_26 }
      : { currentStep: QA_PLANNER_FAULT, lastError: condition === "unsent paint" ? "FAULT UNSENT_PAINT_BLOCKED guard" : UNBOUND_REVIEW_LEDGER };
    const held = await db.generationJob.update({ where, data: { status: "FAILED", ...hold } });
    parked = true;
    transport.mockClear();
    const [unknown, pending] = questions.map(q => q.requestKey) as [string, string];
    const receipts = new PrismaRetainedPurchaseStore(db);
    expect(await budget.audit(worldId)).toMatchObject({ unknownRequestKeys: [unknown], pendingRequestKeys: [pending] });
    const before = await receipts.original(worldId, unknown);
    expect(before).toMatchObject({ evidence: null });
    const collect = () => collectProductionHeldReviews(ctx, { deadlineAt: Date.now() + 55_000 });
    const refunded = condition === "refund while reading";
    await watch();
    expect(await collect()).toBe(refunded ? 1 : 0);
    expect(await collect()).toBe(0);
    await watch();
    expect(transport.mock.calls.map(([url, init]) => [String(url).split("/").at(-1), init?.method])).toEqual([["resp_synthetic_2", "GET"]]);
    expect(await receipts.original(worldId, unknown)).toEqual(before);
    expect(await budget.audit(worldId)).toMatchObject({ unknownRequestKeys: [unknown], pendingRequestKeys: refunded ? [pending] : [] });
    const recovered = await receipts.original(worldId, pending);
    if (refunded) expect(recovered).toBeNull();
    else expect(recovered?.evidence?.providerRequestId).toBe("resp_synthetic_2");
    expect(await db.generationJob.findUniqueOrThrow({ where })).toEqual(held);
    expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ status: "TARGETS_GENERATING", readyAt: null, deliveredAt: null });
    expect(alerts()).toHaveLength(condition === "structured hold" ? 0 : 2);
  });

  it("names the refusal of a painted world's publication, and an unresolved request in its ledger, after the grace", async () => {
    const f = await paidProduction("prod-hold-publication");
    // 27 painted and reviewed hides: the engine's own publication is the next step.
    const scene = await db.gameScene.findFirstOrThrow({ where: { gameId: f.gameId }, orderBy: { orderIndex: "asc" } });
    for (let i = 0; i < 27; i++) await db.targetInstance.create({ data: { id: `ti-${f.gameId}-${i}`, gameSceneId: scene.id,
      targetId: "hold-" + i, targetType: "child", slotAId: "a", slotBId: "b", variants: { create: { id: `tva-${f.gameId}-${i}`,
        variant: "A", slotId: "a", status: "GENERATED", assetId: `ast-${f.gameId}-${i}`,
        judgeJson: JSON.stringify({ reviewState: "board-review-complete", qualityDisposition: { state: "acceptable" } }) } } } });
    const { watch, alerts } = context();
    await watch();
    expect(await holdsOf(f.gameId)).toEqual([]);
    const later = (minutes: number) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + minutes * 60_000); };
    later(16);
    const ledgerOf = (requests: unknown[]) => db.worldBudgetLedger.upsert({ where: { worldId: f.gameId + ":board-wizard" },
      create: { worldId: f.gameId + ":board-wizard", snapshotJson: JSON.stringify({ worldId: f.gameId + ":board-wizard", requests }) },
      update: { snapshotJson: JSON.stringify({ worldId: f.gameId + ":board-wizard", requests }) } });
    const open = async () => (await holdsOf(f.gameId)).filter(h => h.action === PRODUCTION_HOLD_OPEN).map(h => [h.reason, h.detail, h.episode]);
    // Painted 16 minutes ago and still unpublished: the publication's refusal is named.
    await watch();
    expect(await open()).toEqual([["publication-refused", "ledger-missing", 0]]);
    // A complete ledger and a private photo: the world may publish, so it is not held.
    await ledgerOf([]);
    await watch();
    expect(await open()).toEqual([]);
    // The photo is required to publish.
    await db.childProfile.update({ where: { id: f.claim.childId }, data: { originalPhotoAssetId: null } });
    await watch();
    expect(await open()).toEqual([["publication-refused", "photo", 1]]);
    // A request still pending in the world's ledger is its own reason: production has no isolated-failure allowance.
    await ledgerOf([{ requestKey: "image:synthetic", scope: "image", operationFingerprint: "b".repeat(64), reserveMicroUsd: 200_000,
      origin: "reserved", unknownReasons: [], conflicts: [], state: "pending" }]);
    await watch();
    expect(await open()).toEqual([["ledger-unresolved", "pending=1 unknown=0 conflicts=0", 0]]);
    vi.useRealTimers();
    expect(alerts().map(m => m.text.match(/(publication-refused|ledger-unresolved): [a-z0-9= -]+/)?.[0])).toEqual([
      "publication-refused: ledger-missing", "publication-refused: photo", "ledger-unresolved: pending=1 unknown=0 conflicts=0"]);
  });

  it("counts the refusals of a published world's ready mail and holds it after the count", async () => {
    const f = await paidProduction("prod-hold-mail", "READY");
    const { ctx, watch, alerts } = context();
    for (let i = 0; i < READY_MAIL_ALERT_AFTER - 1; i++) await noteProductionReadyMailRefusal(ctx, f.gameId);
    await watch();
    expect(await holdsOf(f.gameId)).toEqual([]);
    await noteProductionReadyMailRefusal(ctx, f.gameId);
    await watch();
    expect(await holdsOf(f.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "ready-mail-retrying", detail: "attempts=0 refusals=3", episode: 0 }]);
    expect(alerts()).toHaveLength(1);
  });

  it("holds a production world whose authorized deletion failed, and not a refused caller's", async () => {
    const f = await paidProduction("prod-hold-delete");
    const { ctx, alerts } = context();
    expect(await deleteGame(ctx, f.gameId, { type: "USER", id: "someone-else" }, "someone-else")).toBe(false);
    expect(await holdsOf(f.gameId)).toEqual([]);
    // A corrupt inventory: a candidate record that names another child.
    await db.auditLog.create({ data: { id: "aud_corrupt_" + f.gameId, actorType: "SYSTEM", action: "identity-best-of-two:candidate",
      entityType: "Game", entityId: f.gameId, metaJson: JSON.stringify({ childId: "chl-another" }) } });
    await expect(deleteGame(ctx, f.gameId, { type: "USER", id: f.userId }, f.userId)).rejects.toThrow("LOCAL_PATCH_DELETE");
    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).toMatchObject({ deletedAt: null });
    expect(await holdsOf(f.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "deletion-failed", detail: "LOCAL_PATCH_DELETE", episode: 0 }]);
    expect(alerts()).toHaveLength(1);
    // The watch never clears a failed deletion while the world is still there.
    const { watch } = context();
    await watch();
    expect((await holdsOf(f.gameId)).map(h => h.action)).toEqual([PRODUCTION_HOLD_OPEN]);
  });

  it("reads and writes nothing for a QA world, and nothing outside production", async () => {
    state.production = false;
    const f = await draft("qa-hold-untouched", "journey", true);
    await f.checkout();
    await db.game.update({ where: { id: f.gameId }, data: { status: "TARGETS_GENERATING", paidAt: new Date() } });
    await db.generationJob.create({ data: { id: "job_" + f.gameId, gameId: f.gameId, status: "FAILED", currentStep: QA_PLANNER_NO_PATH, stepsJson: "{}" } });
    const { ctx, watch, alerts } = context();
    expect(await watch()).toEqual({ watched: 0, opened: 0, cleared: 0, failed: 0 });
    await noteProductionReadyMailRefusal(ctx, f.gameId);
    state.production = true; // a production deployment still never reads a QA trial world as a production one
    await watch();
    expect(await db.auditLog.count({ where: { entityId: f.gameId, action: { startsWith: "production-hold" } } })).toBe(0);
    expect(alerts()).toEqual([]);
  });
});

async function parkPlanner(gameId: string, step: string = QA_PLANNER_NO_PATH) {
  await db.generationJob.update({ where: { id: "job_" + gameId }, data: { status: "FAILED", currentStep: step } });
}

async function parkOwnerChoice(gameId: string) {
  const scene = await db.gameScene.findFirstOrThrow({ where: { gameId }, select: { id: true } });
  const hide = await db.targetInstance.create({ data: { id: "tgt-" + gameId, gameSceneId: scene.id,
    targetId: "hide-1", targetType: "child", slotAId: "A", slotBId: "B" } });
  const variant = await db.targetVariantAsset.create({ data: { id: "tva-" + gameId, targetInstanceId: hide.id,
    variant: "A", slotId: "A", attempts: 2, status: "FAILED" } });
  const now = Date.now();
  const request = await storeOwnerArtRequest(db, { gameId, variantId: variant.id, hideId: hide.targetId, sceneVersion: 13,
    identitySha256: "1".repeat(64), attempts: 2, stoppedShotSha256: ownerArtCheckpoint(variant), issuedAt: now,
    recipientSha256: "2".repeat(64), candidates: [{ attempt: 1, assetId: "ast_lp_" + "3".repeat(24),
      imageSha256: "4".repeat(64), geometrySha256: "5".repeat(64), shotSha256: "6".repeat(64), reason: "seam" }] });
  await db.generationJob.update({ where: { id: "job_" + gameId }, data: { currentStep: OWNER_ART_STEP, updatedAt: new Date(now),
    nextEligibleAt: new Date(now + 24 * 60 * 60_000) } });
  if (!request) throw Error("Missing synthetic owner request");
  return request;
}

describe("parent delay mail for a paid production game", () => {
  beforeEach(() => vi.stubEnv("GENERATION_PARENT_DELAY_EMAIL", "on"));

  it.each([[QA_PLANNER_NO_PATH, "he"], [QA_PLANNER_FAULT, "en"]] as const)(
    "sends one %s notice in %s per verified order even across concurrent watches and a reopened hold", async (step, locale) => {
      const f = await paidProduction("parent-delay-" + locale);
      await db.game.update({ where: { id: f.gameId }, data: { locale } });
      await db.order.create({ data: { id: "declined-" + f.gameId, gameId: f.gameId, userId: f.userId,
        provider: "payplus", packageTier: "ONE_WORLD", paymentStatus: "FAILED", amountAgorot: 2900 } });
      await parkPlanner(f.gameId, step);
      const { watch, delays, alerts } = context(f.gameId);
      await Promise.all([watch(), watch()]);
      await watch();
      expect(delays()).toEqual([{ ...gameDelayedEmail(f.email, locale), idempotencyKey: expect.stringMatching(/^aud_production_delay_/) }]);
      expect(alerts()).toHaveLength(1);
      await db.generationJob.update({ where: { id: "job_" + f.gameId }, data: { status: "QUEUED", currentStep: "local-patch" } });
      expect((await watch()).cleared).toBe(1);
      await parkPlanner(f.gameId, step);
      expect((await watch()).opened).toBe(1);
      expect(delays()).toHaveLength(1);
      expect(alerts()).toHaveLength(2);
    });

  it("retries the same provider key and payload when an accepted send loses its response", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await paidProduction("parent-delay-lost-receipt");
    await parkPlanner(f.gameId);
    const { watch, mail, delays } = context(f.gameId);
    const accepted = new Map<string, EmailMessage>();
    mail.mockImplementation(async message => {
      if (message.tag !== "game-delayed") return { id: "synthetic-admin-receipt" };
      const key = message.idempotencyKey!;
      if (!accepted.has(key)) {
        accepted.set(key, message);
        throw Error("Synthetic receipt lost after acceptance");
      }
      expect(message).toEqual(accepted.get(key));
      return { id: "synthetic-parent-receipt" };
    });
    await watch(); await watch();
    expect(delays()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 61_000);
    await watch(); await watch();
    expect(delays()).toEqual([delays()[0], delays()[0]]);
    expect(accepted.size).toBe(1);
    expect(await db.auditLog.findUnique({ where: { id: delays()[0]!.idempotencyKey! } })).toMatchObject({
      action: "generation:production-delay-sent/v1",
    });
  });

  it.each(["refund", "delivery", "resume"] as const)("rechecks authority when %s lands after claiming the notice", async outcome => {
    const f = await paidProduction("parent-delay-race-" + outcome);
    await parkPlanner(f.gameId);
    const { ctx, delays } = context();
    let revoked = false;
    const racingDb = db.$extends({ query: { auditLog: { async updateMany({ args, query }) {
      const result = await query(args);
      if (revoked || result.count !== 1 || args.where?.action !== "generation:production-delay-pending/v1") return result;
      revoked = true;
      if (outcome === "refund") await db.order.update({ where: { id: "ord-" + f.gameId },
        data: { paymentStatus: "REFUNDED", refundedAt: new Date() } });
      if (outcome === "delivery") await db.game.update({ where: { id: f.gameId },
        data: { status: "DELIVERED", deliveredAt: new Date() } });
      if (outcome === "resume") await db.generationJob.update({ where: { id: "job_" + f.gameId },
        data: { status: "QUEUED", currentStep: "local-patch" } });
      return result;
    } } } });
    await watchProductionWorld({ ...ctx, db: racingDb as unknown as Container["db"] }, f.gameId);
    expect(revoked).toBe(true);
    expect(delays()).toEqual([]);
  });

  it("requires a verified paid event and leaves an owner-art wait alone", async () => {
    const unproven = await paidProduction("parent-delay-without-webhook");
    await parkPlanner(unproven.gameId);
    await db.paymentEvent.delete({ where: { id: "evt-" + unproven.gameId } });
    const awaitingOwner = await paidProduction("parent-delay-awaiting-owner");
    await db.generationJob.update({ where: { id: "job_" + awaitingOwner.gameId },
      data: { currentStep: "local-patch:awaiting-owner-art", nextEligibleAt: new Date(Date.now() + 60_000) } });
    const { ctx, delays } = context();
    await watchProductionWorld(ctx, unproven.gameId);
    await watchProductionWorld(ctx, awaitingOwner.gameId);
    expect(delays()).toEqual([]);
  });

  it.each(["TARGETS_GENERATING", "AVATAR_GENERATING", "MANUAL_REVIEW", "GENERATION_FAILED"])(
    "tells the parent once when a paid world in %s is not ready 90 minutes after payment", async status => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const start = Date.now();
      const f = await paidProduction("parent-delay-overdue-" + status.toLowerCase(), status);
      const { watch, delays } = context(f.gameId);
      vi.setSystemTime(start + PARENT_DELAY_OVERDUE_MS - 1_000);
      await watch();
      expect(delays()).toEqual([]);
      vi.setSystemTime(start + PARENT_DELAY_OVERDUE_MS + 1_000);
      await Promise.all([watch(), watch()]);
      await parkPlanner(f.gameId);
      await watch();
      expect(delays()).toHaveLength(1);
    });

  it("never tells a parent no photo is needed when one is, and never writes about a finished or refunded world", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const photo = await paidProduction("parent-delay-new-photo", "NEEDS_NEW_PHOTO");
    const identity = await paidProduction("parent-delay-identity-photo", "MANUAL_REVIEW");
    await db.game.update({ where: { id: identity.gameId }, data: { lastError: "board-wizard: identity-new-photo-needed" } });
    const ready = await paidProduction("parent-delay-ready", "READY");
    const refunded = await paidProduction("parent-delay-refunded");
    await db.order.update({ where: { id: "ord-" + refunded.gameId }, data: { refundedAt: new Date(start) } });
    const { ctx, delays } = context();
    vi.setSystemTime(start + 2 * PARENT_DELAY_OVERDUE_MS);
    for (const f of [photo, identity, ready, refunded]) await watchProductionWorld(ctx, f.gameId);
    expect(delays()).toEqual([]);
  });

  it("counts 30 minutes at the owner step and shares the same key with a later planner stop", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await paidProduction("parent-delay-owner-grace");
    await db.game.update({ where: { id: f.gameId }, data: { locale: "he" } });
    const start = Date.now();
    await parkOwnerChoice(f.gameId);
    const { watch, delays } = context(f.gameId);
    vi.stubEnv("LOCAL_PATCH_OWNER_ART_CHOICE", "v1");
    vi.setSystemTime(start + 30 * 60_000 - 1);
    await watch();
    expect(delays()).toEqual([]);
    vi.setSystemTime(start + 30 * 60_000);
    await Promise.all([watch(), watch()]);
    expect(delays()).toEqual([{ ...gameDelayedEmail(f.email, "he"), idempotencyKey: expect.stringMatching(/^aud_production_delay_/) }]);
    await parkPlanner(f.gameId);
    await watch();
    expect(delays()).toHaveLength(1);
  });

  it("cancels an owner wait notice when the owner selects a picture after claim, with the job step still stale", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await paidProduction("parent-delay-owner-race");
    const start = Date.now();
    const request = await parkOwnerChoice(f.gameId);
    vi.setSystemTime(start + 30 * 60_000);
    const { ctx, delays } = context();
    await watchProductionWorld(ctx, f.gameId);
    expect(delays()).toEqual([]);
    vi.stubEnv("LOCAL_PATCH_OWNER_ART_CHOICE", "v1");
    let answered = false;
    const racingDb = db.$extends({ query: { auditLog: { async updateMany({ args, query }) {
      const result = await query(args);
      if (answered || result.count !== 1 || args.where?.action !== "generation:production-delay-pending/v1") return result;
      answered = await updateOwnerArtRequest(db, request.metaJson, { ...request.choice,
        decision: { action: 1, at: Date.now(), waitStartedAt: start } });
      return result;
    } } } });
    await watchProductionWorld({ ...ctx, db: racingDb as unknown as Container["db"] }, f.gameId);
    expect(answered).toBe(true);
    expect(await db.generationJob.findUnique({ where: { id: "job_" + f.gameId } })).toMatchObject({ currentStep: OWNER_ART_STEP });
    await watchProductionWorld(ctx, f.gameId);
    expect(delays()).toEqual([]);
  });
});

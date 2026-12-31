import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { DETECTIVES_OPERATIONAL_RELEASE } from "../../../domain/generation/detectives-operational-policy";
import { EXPLORERS_OPERATIONAL_RELEASE } from "../../../domain/generation/explorers-operational-policy";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { PLAYER_ART_FINAL_CHOICE_V3 } from "../../../domain/generation/player-art-faults";
import { QA_AVATAR_CAPACITY_EXPIRED, QA_PROVIDER_WAIT_DISCOUNT_MS } from "../../../domain/generation/qa-generation-watch";
import { localPatchBoardsForVersion } from "../../../domain/scene/local-patch-catalog";
import { cropOf } from "../../../domain/scene/local-patch-hides";
import type { EmailMessage } from "../../../infra/email/types";
import { selectedFacePng } from "../../../infra/generation/openai-identity26";
import { LEGAL_VERSION } from "../../../domain/legal";
import { verifiedRetryOrder } from "../../../domain/spend-policy";
import { MockPaymentProvider } from "../../../infra/payment/mock";
import { mockPhotoSafety } from "../../../infra/photo-safety/types";
import { DbStorage } from "../../../infra/storage/db";
import { applyTestSchema } from "../../../lib/test-schema";
import type { Container } from "../../container";
import { attachPhoto, createDraft, searchLevelTerms, selectWorlds } from "../../create-flow.service";
import { updateGift } from "../../game.service";
import { chooseDraftChild } from "../../family.service";
import { handlePaymentWebhook, startCheckout } from "../../order.service";
import { boardsOfWorlds } from "../../world-catalog.service";
import { sha256Bytes } from "../fixed-sprite";
import { image26EnrollmentOf, image26TrialGameIds } from "../image26-enrollment";
import { readPlayerArtReviewPin } from "../identity-source-release";
import { LOCAL_PATCH_LEAN_RELEASE } from "../lean-release";
import { LOCAL_PATCH_SUNBURST_PAINTER } from "../painter-release";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { localPatchPainterForGame, runLocalPatchWorldSlice } from "../local-patch-world";
import { OpenAiBackgroundReviews } from "../../../infra/generation/openai-background-review";
import { syntheticImage26Wire, TIME_RESTORED } from "./image26-complete-wire";
import { qaWorkerJobs, qaWorkerPreflight } from "../qa-generation-worker";
import { decideOwnerArtChoice, ownerArtBytes, pendingOwnerArtChoices, readOwnerArtChoice } from "../owner-art-choice";
import { deliverOwnerArtChoices } from "../owner-art-notices";
import { OWNER_ART_DECIDED, OWNER_ART_STEP, ownerArtId } from "../owner-art-choice-record";
import { FINAL_ART_CHOICE_ACTION } from "../player-art-final-receipt";
import { runGenerationPipeline } from "../pipeline";
import { IMAGE_CAPACITY_WAIT_ACTION } from "../local-patch-image-capacity";
import { qaTrialProgress, qaTrialStopped, qaTrialStopReason } from "../qa-trial-stop";
import { nextPendingGame } from "../queue";
import { DUAL_VISUAL_REVIEW_V3 } from "../visual-review-release";
import { WORLD_COST_RULE, worldCeilingMicroUsdOf } from "../world-cost-rule";

import { spareSlot } from "../../../domain/scene/spare-placement";
import { QA_SPARES, QA_FLOWERS_SHA256 } from "../../../../content/detectives/spare-release";
import { resolveLocalPatchBoardsForGame } from "../source-placement-release";
import { SPARE_CHOICE, SPARE_FIRST } from "../spare-choice";
const state = vi.hoisted(() => ({ spares: "off", source: "", email: "synthetic-wizard@example.invalid", trial: "syntheticwizardtrial26",
  dailyLimit: 1800, ownerArt: "" as "" | "v1" | "v2" }));
vi.mock("../../../lib/env", () => ({
  env: () => ({ APP_ENV: "qa", SEARCH_LEVEL_CHOICE: "on", GENERATION_ENABLED: "on", GENERATION_DAILY_CENTS: state.dailyLimit,
    QA_AUTO_APPROVE: "false", QA_DELIVER_WITH_PROBLEMS: "false", PAYMENT_PROVIDER: "mock", QA_WIZARD_MOCK: "off",
    GENERATION_PROVIDER: "openai", OPENAI_API_KEY: "synthetic-never-live", GENERATION_MODEL: "gpt-image-2.6-sunburst", GENERATION_QUALITY: "medium",
    LOCAL_PATCH_VISUAL_REVIEW: "dual-high-v3", LOCAL_PATCH_LEAN: "lean-v1", LOCAL_PATCH_PAINTER: "sunburst-v1",
    LOCAL_PATCH_PROMPT_RELEASE: "v19", LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", KINGDOM_GENERATION_RELEASE: "v8",
    ...(state.ownerArt ? { LOCAL_PATCH_OWNER_ART_CHOICE: state.ownerArt, LOCAL_PATCH_PLAYER_ART_VIEW: PLAYER_ART_FINAL_CHOICE_V3,
      LOCAL_PATCH_IDENTITY_REVIEW: "soft-v2", LOCAL_PATCH_PAINT_WIDTH: "3",
      GENERATION_RECOVERY_OWNER_EMAIL: "ops@example.invalid", SESSION_SECRET: "synthetic-owner-art-secret-no-real-access" } : {}),
    ALERT_EMAILS: "ops@example.invalid", LOCAL_PATCH_SPARE_SPOTS: state.spares, QA_IMAGE26_TRIAL: state.trial, QA_IMAGE26_SYNTHETIC_SHA256: state.source }),
  spendGuard: () => ({ appEnv: "qa", realGeneration: true, testers: [state.email] }), flag: () => false, adminEmails: () => [],
}));

// A fresh private SQLite database per case. No direct writes to game, payment, job or enrollment rows.
let directory: string, db: PrismaClient, c: Container, payment: MockPaymentProvider, photo: Buffer;
const forbidden = vi.fn(async () => { throw Error("External action forbidden"); });
const screen = vi.fn(mockPhotoSafety.prepare);
beforeAll(async () => {
  const center = await sharp({ create: { width: 288, height: 288, channels: 3, background: "#62b5a7" } }).png().toBuffer();
  photo = await sharp({ create: { width: 480, height: 480, channels: 3, background: "#bf2289" } })
    .composite([{ input: center, top: 96, left: 96 }]).png().toBuffer();
  state.source = sha256Bytes(photo);
});
beforeEach(async () => {
  state.dailyLimit = 1800;
  state.ownerArt = "";
  vi.stubGlobal("fetch", forbidden);
  forbidden.mockClear();
  screen.mockClear();
  directory = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "fm-wizard-product26-")));
  db = new PrismaClient({ datasources: { db: { url: "file:" + path.join(directory, "test.db").replaceAll("\\", "/") } } });
  await applyTestSchema(db);
  const appUrl = "https://wizard.invalid";
  payment = new MockPaymentProvider(appUrl, randomUUID());
  c = { db, storage: new DbStorage(db), payment, appUrl, analytics: { track: vi.fn() }, adminEmails: [],
    photoSafety: { prepare: screen, check: mockPhotoSafety.check }, email: { send: forbidden }, jobs: { enqueue: forbidden },
    avatars: { createCharacter: forbidden, createAvatar: forbidden }, visualReview: { request: forbidden },
    backgroundReview: { namespace: "openai:find-me-existing", create: forbidden, retrieve: forbidden, cancel: forbidden },
    pinDualVisualReview: true, dualVisualReviewRelease: DUAL_VISUAL_REVIEW_V3, leanRelease: LOCAL_PATCH_LEAN_RELEASE,
    localPatchPainter: LOCAL_PATCH_SUNBURST_PAINTER, detectivesOperationalRelease: DETECTIVES_OPERATIONAL_RELEASE,
    explorersOperationalRelease: EXPLORERS_OPERATIONAL_RELEASE, worldCostRule: WORLD_COST_RULE } as unknown as Container;
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await db.$disconnect();
  if (path.dirname(directory) === realpathSync(tmpdir()) && path.basename(directory).startsWith("fm-wizard-product26-"))
    rmSync(directory, { recursive: true });
  expect(forbidden).not.toHaveBeenCalled();
});

async function startWizard(level: "explorers" | "detectives") {
  const terms = await searchLevelTerms(c, null);
  expect(terms.allowedLevels).toContain(level);
  const draft = await createDraft(c, null, "he", { askSearchLevel: terms.asked, searchLevel: level });
  expect(await chooseDraftChild(db, { ...draft, actorId: null, familyChildId: null, name: "Asterfixture", ageYears: 8,
    searchLevel: level })).toEqual({ ok: true });
  return draft;
}

async function paidWizard(world: "journey" | "kingdom" | "time-travel", level: "explorers" | "detectives") {
  const { gameId, draftToken } = await startWizard(level);
  const crop = { x: .2, y: .2, w: .6, h: .6 };
  expect(await attachPhoto(c, gameId, { buffer: photo, mimeType: "image/png", crop })).toEqual({ ok: true });
  expect(await selectWorlds(c, gameId, [world])).toEqual({ ok: true });
  expect(await image26TrialGameIds(db)).toHaveLength(0);
  const checkout = await startCheckout(c, { gameId, currency: "ILS", email: state.email,
    legalVersion: LEGAL_VERSION, access: { draftToken, userId: null } });
  if (!checkout.ok) throw Error("Checkout rejected: " + checkout.code);
  const order = await db.order.findFirstOrThrow({ where: { gameId } });
  expect(order).toMatchObject({ userId: checkout.userId, provider: "mock", packageTier: "ONE_WORLD",
    currency: "ILS", paymentStatus: "PENDING", paidAt: null });
  expect(order.amountAgorot).toBeGreaterThan(0);
  expect(new URL(checkout.checkoutUrl).searchParams.get("orderId") === order.id).toBe(true);
  const enrolled = await image26EnrollmentOf(db, gameId);
  const version = level === "detectives" ? 13 : 12;
  expect(enrolled).toMatchObject({ gameId, world, level, version, model: IMAGE26, contract: "identity-sheet/sunburst-2.6/face-v1",
    source: "face-crop-v1", painter: LOCAL_PATCH_SUNBURST_PAINTER, structuredReview: true, trial: state.trial,
    kingdomRelease: world === "kingdom" && level === "detectives" ? "kingdom-generation/v8" : null });
  expect(await worldCeilingMicroUsdOf(db, gameId)).toBe(6_000_000);
  expect(await image26TrialGameIds(db)).toEqual([gameId]);
  expect(await nextPendingGame(c)).toBeNull();

  const raw = JSON.stringify({ orderId: order.id, eventId: "synthetic_payment", kind: "PAID",
    amountAgorot: order.amountAgorot, currency: order.currency });
  expect((await handlePaymentWebhook(c, raw, {})).status).toBe(400);
  expect(await nextPendingGame(c)).toBeNull();
  const headers = { "x-mock-signature": payment.sign(raw) };
  expect(await handlePaymentWebhook(c, raw, headers)).toMatchObject({ status: 200, body: "ok" });
  expect((await handlePaymentWebhook(c, raw, headers)).status).toBe(200);
  const paid = await db.game.findUniqueOrThrow({ where: { id: gameId }, include: {
    childProfile: true, scenes: { orderBy: { orderIndex: "asc" } }, orders: { include: { events: true } } } });
  expect(paid).toMatchObject({ status: "PAID", ownerId: checkout.userId, styleVersion: "local-patch-world-v1",
    childProfile: { ownerId: checkout.userId, identityAssetId: null, avatarAssetId: null, photoCropJson: JSON.stringify(crop) } });
  expect(paid.paidAt).not.toBeNull();
  expect(paid.scenes.map(s => [s.sceneSlug, s.sceneVersion])).toEqual(boardsOfWorlds([world]).map(slug => [slug, version]));
  expect(verifiedRetryOrder(paid.orders, paid.ownerId, "mock")).toBe(true);
  expect(paid.orders[0]!.events).toHaveLength(1);
  expect(await image26EnrollmentOf(db, gameId)).toEqual(enrolled);
  expect(await image26TrialGameIds(db)).toEqual([gameId]);
  // The payment receiver queues by durable PAID status. A job row is created only when a worker claims it.
  expect(await nextPendingGame(c)).toBe(gameId);
  expect(await db.generationJob.count({ where: { gameId } })).toBe(0);
  expect(await db.worldBudgetLedger.count()).toBe(0);
  return { gameId, version };
}

const ownerRehearsalPaintDir = process.env.FINDME_OWNER_ART_REPLAY_PAINT_DIR;
it.runIf(!!ownerRehearsalPaintDir)("rehearses case A to one actionable owner request at 26 of 27", async () => {
  if (!ownerRehearsalPaintDir) throw Error("The rehearsal needs its two saved synthetic paints");
  const target = localPatchBoardsForVersion(12).find(board => board.board === "greatwall")!.hides.find(h => h.id === "greatwall-v12-3")!;
  const primaryCrop = cropOf(target);
  // This opt-in rehearsal reads its private synthetic fixture outside the repository.
  const saved = await Promise.all([1, 2].map(async attempt => {
    const paint = await readFile(path.join(ownerRehearsalPaintDir, `saved-candidate-${attempt}.png`));
    expect(await sharp(paint).metadata()).toMatchObject({ format: "png", width: 512, height: 768 });
    return paint;
  }));
  expect(sha256Bytes(saved[0]!)).not.toBe(sha256Bytes(saved[1]!));
  let reused = 0;
  const wire = syntheticImage26Wire(12, [], 2, false, "owner-choice", crop => {
    if (crop.left !== primaryCrop.left || crop.top !== primaryCrop.top ||
        crop.width !== primaryCrop.width || crop.height !== primaryCrop.height) return undefined;
    const paint = saved[reused++];
    if (!paint) throw Error("Missing archived paint for the rehearsal edit");
    return paint;
  });
  state.ownerArt = "v1";
  state.spares = "v2";
  const { gameId } = await paidWizard("journey", "explorers").finally(() => { state.spares = "off"; });
  expect(await readPlayerArtReviewPin(db, gameId)).toMatchObject({ context: PLAYER_ART_FINAL_CHOICE_V3 });
  vi.stubGlobal("fetch", wire.send);
  const send = vi.fn(async (_message: EmailMessage) => ({ id: "synthetic-owner-art-message" }));
  const ctx: Container = { ...c, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }),
    backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live", wire.send),
    secret: randomUUID(), email: { id: "resend", send }, alertEmails: ["ops@example.invalid"], emailFallbackTo: null };

  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (let turn = 0; turn < 150; turn++) {
      const jobs = qaWorkerJobs(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }, async () => true);
      const work = await jobs.discover();
      expect(work.failures).toBe(0);
      const recovery = work.recovery.includes(gameId);
      if (work.generation.includes(gameId) || recovery) await jobs.run(gameId, recovery);
      const job = await db.generationJob.findUnique({ where: { id: "job_" + gameId }, select: { currentStep: true } });
      if (job?.currentStep === OWNER_ART_STEP || work.notices.includes(gameId) || wire.stats().errors.length) break;
      vi.setSystemTime(Date.now() + 65_000);
    }
    expect(wire.stats().errors).toEqual([]);
    expect(reused).toBe(2);
    const choices = await pendingOwnerArtChoices(db, gameId);
    expect(choices).toHaveLength(1);
    const choice = choices[0]!;
    expect(choice).toMatchObject({ hideId: target.id, attempts: 3, spareChoiceSha256: expect.any(String) });
    expect(choice.candidates.length).toBeGreaterThan(0);
    expect(choice.decision).toBeUndefined();
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    expect(game).toMatchObject({ status: "TARGETS_GENERATING", readyAt: null, deliveredAt: null, configJson: null });
    expect(await db.generationJob.findUnique({ where: { id: "job_" + gameId } })).toMatchObject({ status: "QUEUED", currentStep: OWNER_ART_STEP });
    const rows = await db.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } } });
    expect(rows).toHaveLength(27);
    expect(rows.filter(row => row.status === "GENERATED" && JSON.parse(row.judgeJson ?? "null")?.qualityDisposition?.state === "acceptable"))
      .toHaveLength(26);
    expect(await db.auditLog.count({ where: { entityId: gameId, action: OWNER_ART_DECIDED } })).toBe(0);
    const notices = send.mock.calls.map(([message]) => message);
    expect(notices.map(message => [message.tag, message.to])).toEqual([["owner-art-choice", "ops@example.invalid"]]);
    const notice = notices[0]!;
    expect(notice.attachments).toHaveLength(choice.candidates.length);
    for (const candidate of choice.candidates) {
      expect(await ownerArtBytes(db, gameId, game.ownerId!, candidate)).toBeInstanceOf(Buffer);
      expect(notice.html).toContain(`cid:owner-art-choice-${candidate.attempt}`);
    }
  } finally {
    vi.useRealTimers();
  }
}, 360_000);

/** The first world to reach its owner's question. The other answers start from a copy of it, so it is painted once. */
let waitingWorld: { gameId: string; now: number; bytes: Buffer } | undefined;
type Level = "explorers" | "detectives";
const timeHides = (level: Level) => ["time-mammoth", "time-moon-orchard", "time-moon-orchard"].map((board, i) => `${board}-${level}-hide-${[2, 1, 2][i]}`);
const TIME_HIDES = timeHides("explorers");

/** One paid synthetic world, worked by the ordinary QA worker until it waits for its owner. */
async function ownerWorld(world: "journey" | "kingdom" | "time-travel" = "journey", level: Level = "explorers", loseAttempt = 0,
    bad?: { hides: readonly string[]; broken: boolean }) {
  const plain = world === "journey" && !bad;
  const file = path.join(directory, "test.db"), saved = plain ? waitingWorld : undefined;
  const wire = syntheticImage26Wire(level === "detectives" ? 13 : 12, [], 2, false, "owner-open", undefined,
    // Three hides paint twice, and two of them once more at their drawing's spare.
    plain ? undefined : { imageLimit: 46, bodyRefusals: new Map(bad?.broken ? bad.hides.map(hide => [hide, 3]) : []) },
    saved ? 1_000 : 0, plain ? undefined : bad ? bad.broken ? [] : bad.hides : timeHides(level));
  state.ownerArt = "v2";
  let gameId: string;
  if (saved) {
    gameId = saved.gameId;
    await db.$disconnect();
    await writeFile(file, saved.bytes);
    vi.setSystemTime(saved.now);
  } else {
    state.spares = plain ? "v2" : "v3";
    ({ gameId } = await paidWizard(world, level).finally(() => { state.spares = "off"; }));
  }
  // The provider paints the first hide of this ordinal that was refused before, and its answer never arrives.
  // Hides are painted side by side, so the call names its own hide: the crop it sends. The ledger only gives its ordinal.
  const lost: string[] = [];
  const paintingOf = async (body: unknown) => {
    const placement = /^AUTHORITATIVE PLACEMENT DATA: (.+?)\.?$/m.exec(String((body as FormData).get("prompt")))?.[1];
    const crop = placement && JSON.stringify(JSON.parse(placement).crop);
    const { boards } = await resolveLocalPatchBoardsForGame(db, gameId, level === "detectives" ? 13 : 12);
    const hides = boards.flatMap(board => board.hides).filter(hide => JSON.stringify(cropOf(hide)) === crop);
    if (hides.length !== 1) return undefined;
    const ledger = await db.worldBudgetLedger.findUnique({ where: { worldId: boardWizardWorldId(gameId) } });
    // One hide is never painted twice at once: its newest painting is this call.
    return [...new Set(JSON.stringify(ledger).match(/[a-z0-9-]+:[a-z-]+:render:\d/g) ?? [])]
      .filter(key => key.startsWith(hides[0]!.id + ":")).sort((a, b) => Number(a.at(-1)) - Number(b.at(-1))).at(-1);
  };
  vi.stubGlobal("fetch", async (...call: Parameters<typeof fetch>) => {
    if (!loseAttempt || lost.length || !String(call[0]).endsWith("/v1/images/edits")) return wire.send(...call);
    const key = await paintingOf(call[1]?.body);
    const answer = await wire.send(...call);
    if (!key?.endsWith(":render:" + loseAttempt) || lost.length) return answer;
    lost.push(key);
    throw new TypeError("fetch failed");
  });
  const send = vi.fn(async (_message: EmailMessage) => ({ id: "synthetic-owner-art-message" }));
  const ctx: Container = { ...c, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }),
    backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live", wire.send),
    secret: randomUUID(), email: { id: "resend", send }, alertEmails: ["ops@example.invalid"], emailFallbackTo: null };
  const jobs = qaWorkerJobs(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }, async () => true);
  const step = async () => (await db.generationJob.findUnique({ where: { id: "job_" + gameId }, select: { currentStep: true } }))?.currentStep;
  const status = async () => (await db.game.findUniqueOrThrow({ where: { id: gameId } })).status;
  /** Work until the world waits for its owner or leaves production. */
  const work = async () => {
    for (let turn = 0; turn < 150; turn++) {
      const due = await jobs.discover();
      expect(due.failures).toBe(0);
      const recovery = due.recovery.includes(gameId);
      if (due.generation.includes(gameId) || recovery) await jobs.run(gameId, recovery);
      if (await step() === OWNER_ART_STEP || wire.stats().errors.length || await status() !== "TARGETS_GENERATING" && turn > 3) break;
      // Rows are stamped by the real clock. A world of many slices must not look idle to the trial's stall watch.
      vi.setSystemTime(Date.now() + (bad ? 30_000 : 65_000));
    }
    // Nor may its owner answer before the real stamp of the question.
    if (bad) vi.setSystemTime(Math.max(Date.now(), Math.ceil(performance.timeOrigin + performance.now())) + 1_000);
    expect(wire.stats().errors).toEqual([]);
  };
  const notices = () => send.mock.calls.map(([message]) => message).filter(message => message.tag === "owner-art-choice");
  const remind = () => deliverOwnerArtChoices(ctx, { gameId, deadlineAt: Date.now() + 60_000 });
  /** The signed link of one action in the newest notice, as a person would press it. */
  const link = (action: string, id = "") => {
    const text = notices().filter(message => message.text!.includes(id)).at(-1)!.text!;
    const tokens = [...text.matchAll(/token=(\S+)/g)].map(match => decodeURIComponent(match[1]!));
    const token = tokens.find(value => value.split(".")[1] === action);
    if (!token) throw Error("The notice has no such action");
    return token;
  };
  if (!saved) {
    await work();
    expect(await step()).toBe(OWNER_ART_STEP);
    if (!plain) return { gameId, wire, ctx, step, status, work, notices, remind, link, lost };
    expect(notices()).toHaveLength(1);
    await db.$disconnect();
    waitingWorld = { gameId, now: Date.now(), bytes: await readFile(file) };
  }
  // The owner is away for a few hours. The reminder carries the same question, and the wait itself is never a stall.
  send.mockClear();
  vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
  await remind();
  expect(notices()).toHaveLength(1);
  return { gameId, wire, ctx, step, status, work, notices, remind, link, lost };
}

it("waits for days on a doubt the review cannot settle, then ships the picture its owner approved", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const world = await ownerWorld();
    const [choice] = await pendingOwnerArtChoices(db, world.gameId);
    expect(choice).toMatchObject({ hideId: "greatwall-v12-3", open: "owner-art-open/v1" });
    expect(choice!.candidates.map(candidate => candidate.reason)).toEqual(choice!.candidates.map(() => "likeness"));
    expect(choice!.candidates).toHaveLength(choice!.attempts);
    expect(await db.targetVariantAsset.count({ where: { status: "GENERATED", targetInstance: { gameScene: { gameId: world.gameId } } } })).toBe(26);
    const first = world.link(String(choice!.candidates[0]!.attempt));

    vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
    await world.remind();
    await world.remind();
    expect(world.notices()).toHaveLength(2);
    expect(new Set(world.notices().map(message => message.idempotencyKey)).size).toBe(2);
    await world.work();
    expect(await world.step()).toBe(OWNER_ART_STEP);

    expect(await readOwnerArtChoice(world.ctx, first)).toMatchObject({ state: "pending" });
    const images = world.wire.stats().images;
    const answers = await Promise.all([decideOwnerArtChoice(world.ctx, first), decideOwnerArtChoice(world.ctx, first)]);
    expect(answers.filter(answer => answer?.resumed)).toHaveLength(1);
    await world.work();
    expect(["READY", "DELIVERED"]).toContain(await world.status());
    expect(world.wire.stats().images).toBe(images);
  } finally { vi.useRealTimers(); }
}, 360_000);

it("asks again, and never pays twice, when the answer to the owner's one more try is lost", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const world = await ownerWorld();
    const budget = boardWizardBudgetOf(world.ctx), worldId = boardWizardWorldId(world.gameId);
    const images = world.wire.stats().images, before = await budget.audit(worldId);
    expect(before).toMatchObject({ held: false, unknownRequestKeys: [] });
    // The provider takes the order and paints. Its answer never arrives.
    let lost = 0;
    vi.stubGlobal("fetch", async (...call: Parameters<typeof fetch>) => {
      const answer = await world.wire.send(...call);
      if (!String(call[0]).endsWith("/v1/images/edits")) return answer;
      lost++;
      throw new TypeError("fetch failed");
    });
    const warned = vi.spyOn(console, "warn");
    expect(await decideOwnerArtChoice(world.ctx, world.link("retry"))).toMatchObject({ state: "retrying", resumed: true });
    await world.work();
    expect(lost).toBe(1);
    // The press is carried out at once. Nobody prepares the same question over it.
    expect(warned.mock.calls.flat().filter(text => String(text).includes("[owner-art-choice]"))).toEqual([]);
    warned.mockRestore();
    // Not a stop: the same question comes back, with the paintings there are.
    expect(await world.step()).toBe(OWNER_ART_STEP);
    const spent = await budget.audit(worldId);
    expect(spent).toMatchObject({ held: false, pendingRequestKeys: [], unknownRequestKeys: [expect.stringMatching(/:render:4$/)] });
    expect(spent.reservedMicroUsd).toBe(before.reservedMicroUsd + 150_000);
    const [again] = await pendingOwnerArtChoices(db, world.gameId);
    expect(again).toMatchObject({ attempts: 4, candidates: [{ attempt: 1 }, { attempt: 2 }, { attempt: 3 }] });

    // A cold turn, hours later, finds the same one reserve and buys nothing.
    vi.setSystemTime(Date.now() + 6 * 60 * 60_000);
    const painter = await localPatchPainterForGame(world.ctx, world.gameId, 12);
    await runLocalPatchWorldSlice(world.ctx, painter!, world.gameId, { hardDeadlineAt: Date.now() + 290_000 });
    await world.work();
    expect(world.wire.stats().images).toBe(images + 1);
    expect(await budget.audit(worldId)).toEqual(spent);
    // Nothing was approved in the owner's name.
    expect(await world.status()).toBe("TARGETS_GENERATING");
    const row = await db.targetVariantAsset.findFirstOrThrow({ where: { status: { not: "GENERATED" }, targetInstance: { gameScene: { gameId: world.gameId } } } });
    expect(row).toMatchObject({ status: "FAILED", attempts: 4 });
    // The lost painting's row says nothing about the one before it.
    expect(JSON.parse(row.judgeJson!)).toMatchObject({ verdict: null, renderFault: expect.stringMatching(/^image-interruption:/) });
    expect(JSON.parse(row.judgeJson!).boardReview).toBeUndefined();

    expect(await decideOwnerArtChoice(world.ctx, world.link("1"))).toMatchObject({ state: "approved", resumed: true });
    await world.work();
    expect(["READY", "DELIVERED"]).toContain(await world.status());
    expect(world.wire.stats().images).toBe(images + 1);
    expect((await budget.audit(worldId)).unknownRequestKeys).toEqual(spent.unknownRequestKeys);
  } finally { vi.useRealTimers(); }
}, 600_000);

it.each(["pass", "refuse"] as const)("buys exactly one more painting per press, then %ss it", async outcome => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const world = await ownerWorld();
    const [choice] = await pendingOwnerArtChoices(db, world.gameId);
    expect(choice).toMatchObject({ hideId: "greatwall-v12-3", attempts: 3 });
    const retry = world.link("retry"), approve = world.link("1");
    const images = world.wire.stats().images;
    expect(await readOwnerArtChoice(world.ctx, retry)).toMatchObject({ state: "pending", action: "retry", costMicroUsd: 400_000 });
    // Reading the screen, even twice, buys nothing.
    expect(world.wire.stats().images).toBe(images);

    if (outcome === "pass") world.wire.settleOwnerHide();
    const answers = await Promise.all([decideOwnerArtChoice(world.ctx, retry), decideOwnerArtChoice(world.ctx, retry)]);
    expect(answers.map(answer => answer?.state)).toEqual(["retrying", "retrying"]);
    expect(answers.filter(answer => answer?.resumed)).toHaveLength(1);
    // The first answer wins on every device.
    expect(await decideOwnerArtChoice(world.ctx, approve)).toMatchObject({ state: "retrying" });
    await world.work();
    expect(world.wire.stats().images).toBe(images + 1);

    if (outcome === "pass") {
      expect(["READY", "DELIVERED"]).toContain(await world.status());
      expect(world.notices()).toHaveLength(1);
      return;
    }
    expect(await world.step()).toBe(OWNER_ART_STEP);
    const [again] = await pendingOwnerArtChoices(db, world.gameId);
    expect(again).toMatchObject({ attempts: 4, candidates: [{ attempt: 1 }, { attempt: 2 }, { attempt: 3 }, { attempt: 4 }] });
    expect(world.notices()).toHaveLength(2);
    expect(await readOwnerArtChoice(world.ctx, approve)).toMatchObject({ state: "superseded" });
    expect(await decideOwnerArtChoice(world.ctx, approve)).toMatchObject({ state: "superseded" });
    // The last press buys the fifth painting. It can be approved, and there is no sixth.
    expect(await decideOwnerArtChoice(world.ctx, world.link("retry"))).toMatchObject({ state: "retrying", resumed: true });
    await world.work();
    expect(world.wire.stats().images).toBe(images + 2);
    expect((await pendingOwnerArtChoices(db, world.gameId))[0]).toMatchObject({ attempts: 5, candidates: [1, 2, 3, 4, 5].map(attempt => ({ attempt })) });
    expect(() => world.link("retry")).toThrow("no such action");
    expect(await decideOwnerArtChoice(world.ctx, world.link("5"))).toMatchObject({ state: "approved", resumed: true });
    await world.work();
    expect(["READY", "DELIVERED"]).toContain(await world.status());
    expect(world.wire.stats().images).toBe(images + 2);
  } finally { vi.useRealTimers(); }
}, 600_000);

it.each([["detectives", 2], ["explorers", 3]] as const)(
  "delivers a Time Travel %s world after losing painting %s, and after its owner goes back to an older painting", async (level, attempt) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  (await import("../time-travel-bootstrap")).installReleasedTimeTravel();
  vi.stubEnv("TIME_TRAVEL_OFFER", "v1"); vi.stubEnv("TIME_TRAVEL_RENDER", "storybook-v3"); vi.stubEnv("TIME_TRAVEL_PLACEMENT", "listener-v1");
  try {
    const world = await ownerWorld("time-travel", level, attempt);
    expect(world.lost).toEqual([expect.stringMatching(new RegExp(`:render:${attempt}$`))]);
    const budget = boardWizardBudgetOf(world.ctx), worldId = boardWizardWorldId(world.gameId);
    expect(await budget.audit(worldId)).toMatchObject({ held: false, pendingRequestKeys: [], unknownRequestKeys: world.lost });
    const asked = await pendingOwnerArtChoices(db, world.gameId);
    expect(asked.map(choice => choice.hideId).sort()).toEqual(timeHides(level).sort());
    // The lost painting is spent. It is not offered, and nothing was bought in its place.
    const spent = asked.find(choice => world.lost[0]!.startsWith(choice.hideId + ":"))!;
    expect(spent.attempts).toBe(attempt);
    expect(spent.candidates.map(candidate => candidate.attempt)).toEqual(attempt === 2 ? [1] : [1, 2]);

    const images = world.wire.stats().images;
    const press = async (choice: typeof spent, action: string) => (await decideOwnerArtChoice(world.ctx, world.link(action, ownerArtId(choice))))?.state;
    // One more try at a hide that already had its spare. In one level its answer is lost too, in the other it is refused.
    const third = asked.find(choice => choice !== spent && choice.attempts === 3)!;
    let extra = 0;
    const send = globalThis.fetch;
    if (level === "detectives") vi.stubGlobal("fetch", async (...call: Parameters<typeof fetch>) => {
      const answer = await send(...call);
      if (!String(call[0]).endsWith("/v1/images/edits") || extra++) return answer;
      throw new TypeError("fetch failed");
    });
    expect(await press(third, "retry")).toBe("retrying");
    await world.work();
    expect(world.wire.stats().images).toBe(images + 1);
    const open = await pendingOwnerArtChoices(db, world.gameId);
    // Asked again at once, beside the questions that were already open.
    expect(open).toHaveLength(3);
    const again = open.find(choice => choice.hideId === third.hideId)!;
    expect(again.attempts).toBe(4);
    expect(again.candidates.map(candidate => candidate.attempt)).toEqual(level === "detectives" ? [1, 2, 3] : [1, 2, 3, 4]);
    for (const choice of open) expect(await press(choice, "1")).toBe("approved");
    await world.work();
    expect(["READY", "DELIVERED"]).toContain(await world.status());
    expect(world.wire.stats().images).toBe(images + 1);
    // Every lost charge is still reserved in full.
    expect((await budget.audit(worldId)).unknownRequestKeys).toHaveLength(level === "detectives" ? 2 : 1);
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); }
}, 900_000);

it("delivers a Time Travel world whichever painting its owner approves, at the first position or the spare one", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  (await import("../time-travel-bootstrap")).installReleasedTimeTravel();
  vi.stubEnv("TIME_TRAVEL_OFFER", "v1");
  try {
    const world = await ownerWorld("time-travel");
    const asked = await pendingOwnerArtChoices(db, world.gameId);
    expect(asked.map(choice => choice.hideId).sort()).toEqual([...TIME_HIDES].sort());
    const alone = asked.find(choice => choice.hideId === TIME_HIDES[0])!;
    const [first, spare] = asked.filter(choice => choice !== alone).sort((a, b) => a.attempts - b.attempts);
    // One spare position per drawing: the neighbour that lost it has only its two paintings.
    expect([alone.attempts, first!.attempts, spare!.attempts]).toEqual([3, 2, 3]);
    const images = world.wire.stats().images;
    const press = (choice: typeof alone, action: string) => decideOwnerArtChoice(world.ctx, world.link(action, ownerArtId(choice)));
    expect(await press(alone, "1")).toMatchObject({ state: "approved" });
    expect(await press(spare!, "3")).toMatchObject({ state: "approved" });
    expect(await press(first!, "retry")).toMatchObject({ state: "retrying" });
    await world.work();
    expect(world.wire.stats().images).toBe(images + 1);
    const [again] = await pendingOwnerArtChoices(db, world.gameId);
    expect(again).toMatchObject({ hideId: first!.hideId, attempts: 3 });
    expect(again!.spareChoiceSha256).toBeUndefined();
    expect(await press(again!, "3")).toMatchObject({ state: "approved" });
    await world.work();
    expect(["READY", "DELIVERED"]).toContain(await world.status());
    expect(world.wire.stats().images).toBe(images + 1);
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); }
}, 900_000);

/** One spare position per drawing, and more than one bad hide in it. */
it.each([
  { world: "journey", level: "explorers", kind: "broken", count: 2 },
  { world: "journey", level: "detectives", kind: "broken", count: 2 },
  { world: "kingdom", level: "explorers", kind: "doubted", count: 3 },
] as const)(
  "delivers a $world $level world with $count $kind hides in one drawing", async ({ world: slug, level, kind, count }) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const board = slug === "journey" ? "greatwall" : "sweetworkshop";
    const hides = localPatchBoardsForVersion(level === "detectives" ? 13 : 12).find(entry => entry.board === board)!.hides.map(h => h.id).slice(0, count);
    const world = await ownerWorld(slug, level, 0, { hides, broken: kind === "broken" });
    const asked = await pendingOwnerArtChoices(db, world.gameId);
    expect(asked.map(choice => choice.hideId).sort()).toEqual([...hides].sort());
    // One hide took the spare. The others stop at two paintings.
    expect(asked.map(choice => choice.attempts).sort()).toEqual([...Array(count - 1).fill(2), 3]);
    for (const choice of asked) expect(choice.candidates).toHaveLength(kind === "broken" ? 0 : choice.attempts);
    const images = world.wire.stats().images;
    let bought = 0;
    for (let round = 0; round < 4; round++) {
      const open = await pendingOwnerArtChoices(db, world.gameId);
      if (!open.length) break;
      // Doubtful paintings are answered one at a time: the questions left open hold the world and stay answerable.
      if (kind === "doubted") expect(open).toHaveLength(count - round);
      for (const choice of kind === "doubted" ? open.slice(0, 1) : open) {
        const action = String(choice.candidates.at(-1)?.attempt ?? "retry");
        const pressed = await decideOwnerArtChoice(world.ctx, world.link(action, ownerArtId(choice)));
        expect(pressed?.state).toBe(action === "retry" ? "retrying" : "approved");
        if (action === "retry") bought++;
      }
      await world.work();
    }
    expect(["READY", "DELIVERED"]).toContain(await world.status());
    expect(world.wire.stats().images).toBe(images + bought);
    expect(bought).toBe(kind === "broken" ? 3 : 0);
  } finally { vi.useRealTimers(); }
}, 900_000);

it.each([
  ["journey", "explorers", true], ["journey", "detectives", true], ["kingdom", "explorers", true],
  ["kingdom", "detectives", true], ["journey", "explorers", false],
] as const)(
  "enrolls %s %s through one verified payment and runs the empty identity retry (recovered %s)", async (world, level, recover) => {
    const { gameId, version } = await paidWizard(world, level);

    // Run the same queued job against the shipped board catalogs and fake the
    // image and judge HTTP boundaries. Exercise successful recovery and
    // a second empty completion. Neither branch may buy a third attempt.
    const ctx = { ...c, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) };
    let sent = 0, verdicts = 0;
    const output = (await sharp({ create: { width: 1024, height: 1024, channels: 3, background: "#9278aa" } })
      .png().toBuffer()).toString("base64");
    const wire = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url) === "https://api.openai.com/v1/chat/completions") {
        const body = JSON.parse(String(init?.body));
        if (sent !== 2 || !recover || body.model !== "gpt-6.1-sol" || body.reasoning_effort !== "high" ||
          body.messages[0].content.filter((item: { type: string }) => item.type === "image_url").length !== 3)
          throw Error("Unexpected review");
        verdicts++;
        return Response.json({ model: body.model, usage: { prompt_tokens: 2000, completion_tokens: 400 },
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ checks: {
            identity: "pass", age: "pass", paintedStyle: "pass", sheetLayout: "pass", sourceFaceVisible: "pass",
            facialVolume: "pass", viewConsistency: "pass" }, reason: "Synthetic review for routing only" }) } }] },
          { headers: { "x-request-id": "req_synthetic_check" } });
      }
      if (String(url) !== "https://api.openai.com/v1/images/edits" || init?.method !== "POST" ||
        !(init.body instanceof FormData) || init.body.get("model") !== IMAGE26 || init.body.getAll("image[]").length !== 2)
        throw Error("Unexpected synthetic transport");
      return Response.json({ model: IMAGE26, status: "completed", data: recover && sent === 1 ? [{ b64_json: output }] : [],
        usage: { input_tokens_details: { text_tokens: 3, image_tokens: 100 }, input_tokens: 103, output_tokens: 11, total_tokens: 114 } },
        { headers: { "x-request-id": "req_synthetic_" + ++sent } });
    });
    vi.stubGlobal("fetch", wire);
    const job = () => db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
    if (world === "journey" && level === "detectives") {
      await runGenerationPipeline(ctx, gameId, { hardDeadlineAt: Date.now() + 60_000 });
      expect((await job()).status).toBe("QUEUED");
      expect(wire).not.toHaveBeenCalled();
      const empty = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: boardWizardWorldId(gameId) } });
      expect(empty.revision).toBe(0);
      expect(JSON.parse(empty.snapshotJson).requests).toEqual([]);
      expect(await qaWorkerPreflight(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }))
        .toMatchObject({ verified: 1, settledMicroUsd: 0, reservedMicroUsd: 0, unavailableMicroUsd: 0 });
    }
    for (const round of [1, 2]) {
      await runGenerationPipeline(ctx, gameId, { hardDeadlineAt: Date.now() + 290_000 });
      expect(wire).toHaveBeenCalledTimes(round + (round === 2 && recover ? 1 : 0));
      expect(sent).toBe(round);
      const charge = await boardWizardBudgetOf(ctx).readRequest(boardWizardWorldId(gameId), "wizard:identity:" + round);
      expect(charge).toMatchObject({ state: "settled", evidence: { model: IMAGE26, amountMicroUsd: 1145 } });
      if (round === 1) {
        expect((await job()).status).toBe("QUEUED");
        expect(JSON.parse((await job()).stepsJson).firstIdentityRetry).toMatchObject({ attempt: 2 });
      }
    }
    if (recover) {
      expect(verdicts).toBe(1);
      expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({
        status: "TARGETS_GENERATING", readyAt: null, configJson: null });
      expect(await db.asset.count({ where: { type: "IDENTITY_SHEET", visibility: "PRIVATE" } })).toBe(1);
      // Keep the real enrollment, evidence, reserve and transport adapter. Stop
      // precisely at the first provider busy response without accepting pixels.
      const paint = vi.fn<typeof fetch>(async () => Response.json({ error: { code: "rate_limit_exceeded", type: "rate_limit_error" } },
        { status: 429, headers: { "x-request-id": "req_busy", "retry-after": "30" } }));
      vi.stubGlobal("fetch", paint);
      const painter = await localPatchPainterForGame(ctx, gameId, version);
      expect(painter).not.toBeNull();
      const slice = await runLocalPatchWorldSlice(ctx, painter!, gameId, { maxHides: 1, hardDeadlineAt: Date.now() + 290_000 });
      expect(slice.claimed).toBe(true);
      const step = await job();
      expect({ status: step.status, step: step.currentStep, pending: slice.pending, attention: !!slice.attention })
        .toMatchObject({ status: "QUEUED", pending: true, attention: false });
      expect(paint).toHaveBeenCalledTimes(1);
      const [endpoint, init] = paint.mock.calls[0]!;
      expect(endpoint).toBe("https://api.openai.com/v1/images/edits");
      expect((init?.body as FormData).get("model")).toBe(IMAGE26);
      expect((init?.body as FormData).get("quality")).toBe("high");
      expect((init?.body as FormData).get("complexity")).toBe("low");
      return;
    }
    expect((await job()).status).not.toBe("QUEUED");
    expect(await nextPendingGame(ctx)).toBeNull();
    expect(await db.asset.count({ where: { type: "IDENTITY_SHEET" } })).toBe(0);
  }, 90_000);

it("refuses an unlisted PNG before screening or storing it", async () => {
  const { gameId } = await startWizard("explorers");
  const other = await sharp(photo).negate().png().toBuffer();
  expect((await attachPhoto(c, gameId, { buffer: other, mimeType: "image/png", crop: null })).ok).toBe(false);
  expect(screen).not.toHaveBeenCalled();
  expect(await db.asset.count()).toBe(0);
  expect(await db.order.count()).toBe(0);
  expect(await nextPendingGame(c)).toBeNull();
});

it.each([
  { delaySeconds: 90, outcome: "resumes at Retry-After" },
  { delaySeconds: 7 * 60 * 60, outcome: "holds only the QA seat at six hours" },
])("$outcome after a $delaySeconds second wizard identity refusal on a cold worker", async ({ delaySeconds }) => {
  const { gameId } = await paidWizard("journey", "explorers");
  const world = boardWizardWorldId(gameId), where = { id: "job_" + gameId };
  const wire = syntheticImage26Wire();
  const forms: FormData[] = [];
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.body instanceof FormData) {
      forms.push(init.body);
      if (forms.length === 1) return Response.json({ error: { code: "rate_limit_exceeded", type: "rate_limit_error" } },
        { status: 429, headers: { "retry-after": String(delaySeconds) } });
    }
    return wire.send(url, init);
  });
  const ctx = (client: PrismaClient) => ({ ...c, db: client, storage: new DbStorage(client),
    avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) });
  const original = ctx(db), scope = { mode: "authorized-qa", commit: "a".repeat(40) } as const;
  const cold = new PrismaClient({ datasources: { db: { url: "file:" + path.join(directory, "test.db").replaceAll("\\", "/") } } });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const started = Date.now();
    const retryAt = started + delaySeconds * 1000;
    const expiresAt = started + QA_PROVIDER_WAIT_DISCOUNT_MS;
    await qaWorkerJobs(original, scope, async () => true).run(gameId, false);
    expect(forms).toHaveLength(1);
    const job = await db.generationJob.findUniqueOrThrow({ where });
    expect(job).toMatchObject({ status: "QUEUED", nextEligibleAt: new Date(retryAt) });
    expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ status: "AVATAR_GENERATING" });
    const reserved = await boardWizardBudgetOf(original).readRequest(world, "wizard:identity:1");
    expect(reserved).toMatchObject({ state: "pending", scope: "identity", reserveMicroUsd: 500_000 });
    const replacement = ctx(cold), jobs = qaWorkerJobs(replacement, scope, async () => true);
    vi.setSystemTime(Math.min(retryAt, expiresAt) - 1);
    expect((await jobs.discover()).generation).toEqual([]);
    await runGenerationPipeline(replacement, gameId, { hardDeadlineAt: Date.now() + 270_000 });
    expect(forms).toHaveLength(1);
    expect(await db.generationJob.findUniqueOrThrow({ where })).toEqual(job);
    expect(await qaTrialStopped(cold, state.trial, gameId)).toBe(false);
    if (retryAt > expiresAt) {
      vi.setSystemTime(expiresAt);
      expect((await jobs.discover()).generation).toEqual([]);
      expect(await qaTrialStopReason(cold, state.trial, gameId)).toBe(QA_AVATAR_CAPACITY_EXPIRED);
      expect(await qaTrialStopReason(cold, state.trial)).toBeNull();
      vi.setSystemTime(retryAt);
      expect(await jobs.run(gameId, false)).toBe(false);
      expect(forms).toHaveLength(1);
      expect(await boardWizardBudgetOf(replacement).readRequest(world, "wizard:identity:1")).toEqual(reserved);
      expect(await boardWizardBudgetOf(replacement).readRequest(world, "wizard:identity:2")).toBeNull();
      expect(await db.generationJob.findUniqueOrThrow({ where })).toEqual(job);
      return;
    }
    vi.setSystemTime(retryAt);
    expect((await jobs.discover()).generation).toEqual([gameId]);
    await jobs.run(gameId, false);
    expect(forms).toHaveLength(2);
    for (const field of ["model", "prompt", "quality", "complexity", "size"])
      expect(forms[1]!.get(field)).toBe(forms[0]!.get(field));
    const imageDigests = (form: FormData) => Promise.all((form.getAll("image[]") as File[])
      .map(async file => sha256Bytes(Buffer.from(await file.arrayBuffer()))));
    expect(await imageDigests(forms[1]!)).toEqual(await imageDigests(forms[0]!));
    const paid = await boardWizardBudgetOf(replacement).readRequest(world, "wizard:identity:1");
    expect(paid).toMatchObject({ state: "settled", scope: "identity", operationFingerprint: reserved?.operationFingerprint,
      reserveMicroUsd: reserved?.reserveMicroUsd });
    expect(await boardWizardBudgetOf(replacement).readRequest(world, "wizard:identity:2")).toBeNull();
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    expect(game.status).toBe("TARGETS_GENERATING");
    expect(await qaTrialProgress(cold, gameId, game.ownerId!, game.paidAt!.getTime())).toMatchObject({ identityApproved: true, progress: retryAt });
    expect(await qaTrialStopped(cold, state.trial, gameId)).toBe(false);
  } finally { vi.useRealTimers(); await cold.$disconnect(); }
}, 75_000);

it.each(["veto", "ambiguous"] as const)("does not send another wizard identity edit after a %s 429", async outcome => {
  const { gameId } = await paidWizard("journey", "explorers");
  const request = vi.fn(async () => Response.json({ error: { code: "rate_limit_exceeded", type: "rate_limit_error" },
    ...(outcome === "ambiguous" ? { id: "synthetic-accepted-response" } : {}) }, {
    status: 429, headers: outcome === "veto" ? { "x-should-retry": "false" } : {},
  }));
  vi.stubGlobal("fetch", request);
  const ctx = { ...c, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) };
  const jobs = qaWorkerJobs(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }, async () => true);
  const job = () => db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
  const reservation = () => boardWizardBudgetOf(ctx).readRequest(boardWizardWorldId(gameId), "wizard:identity:1");
  const probe = 30 * 60_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const started = Date.now();
    await jobs.run(gameId, false);
    if (outcome === "veto") {
      expect(await job()).toMatchObject({ status: "QUEUED", nextEligibleAt: new Date(started + probe) });
      for (const offset of [probe, 2 * probe]) {
        vi.setSystemTime(started + offset);
        expect((await jobs.discover()).generation).toEqual([gameId]);
        await jobs.run(gameId, false);
        expect(await job()).toMatchObject({ status: "QUEUED", nextEligibleAt: new Date(started + offset + probe) });
      }
      expect(await reservation()).toMatchObject({ state: "pending", reserveMicroUsd: 500_000 });
    } else {
      expect(await job()).toMatchObject({ status: "DONE", nextEligibleAt: null });
      expect(await reservation()).toMatchObject({ state: "unknown", reserveMicroUsd: 500_000 });
      vi.setSystemTime(started + probe);
      expect((await jobs.discover()).generation).toEqual([]);
      expect(await jobs.run(gameId, false)).toBe(false);
    }
    expect(request).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
}, 75_000);

it("resumes only the verified funded wizard identity at the exact daily ceiling", async () => {
  const { gameId } = await paidWizard("journey", "explorers");
  state.dailyLimit = 50;
  const wire = syntheticImage26Wire();
  let edits = 0;
  const request: typeof fetch = async (url, init) => {
    if (init?.body instanceof FormData && ++edits === 1)
      return Response.json({ error: { code: "rate_limit_exceeded", type: "rate_limit_error" } },
        { status: 429, headers: { "retry-after": "60" } });
    return wire.send(url, init);
  };
  vi.stubGlobal("fetch", request);
  const ctx = { ...c, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) };
  const jobs = qaWorkerJobs(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }, async () => true);
  const world = boardWizardWorldId(gameId), budget = boardWizardBudgetOf(ctx);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const wake = new Date(Date.now() + 60_000);
    await jobs.run(gameId, false);
    expect(await budget.audit(world)).toMatchObject({ reservedMicroUsd: 500_000, settledMicroUsd: 0 });
    const before = await budget.readRequest(world, "wizard:identity:1");
    const receipt = await db.auditLog.findFirstOrThrow({ where: { entityId: gameId, action: IMAGE_CAPACITY_WAIT_ACTION } });
    const where = { id: receipt.id };
    vi.setSystemTime(wake);

    state.dailyLimit = 49;
    await jobs.run(gameId, false);
    expect(edits).toBe(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("today's spending ceiling (49 cents) is reached"));

    state.dailyLimit = 50;
    await db.auditLog.update({ where, data: { metaJson: JSON.stringify({ ...JSON.parse(receipt.metaJson!),
      operationFingerprint: "f".repeat(64) }) } });
    await jobs.run(gameId, false);
    expect(edits).toBe(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("today's spending ceiling (50 cents) is reached"));
    expect(await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } }))
      .toMatchObject({ status: "QUEUED", nextEligibleAt: wake });
    expect(await budget.readRequest(world, "wizard:identity:1")).toEqual(before);

    await db.auditLog.update({ where, data: { metaJson: receipt.metaJson } });
    await jobs.run(gameId, false);
    expect(edits).toBe(2);
    expect(await budget.readRequest(world, "wizard:identity:1")).toMatchObject({ state: "settled",
      operationFingerprint: before?.operationFingerprint, reserveMicroUsd: 500_000 });
    expect(await budget.readRequest(world, "wizard:identity:2")).toBeNull();
  } finally { warn.mockRestore(); vi.useRealTimers(); }
}, 75_000);

it("takes a paid Image 2.6 wizard order through the automatic scheduler and retries an unchanged notice after purge and gift edit", async () => {
  const { gameId } = await paidWizard("journey", "explorers");
  const wire = syntheticImage26Wire();
  const cropped = await selectedFacePng(photo, { x: .2, y: .2, w: .6, h: .6 });
  const judgeFace = await sharp(cropped).resize(768, 768).png().toBuffer();
  const paintFace = await sharp(judgeFace).resize(384, 384, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
  const sent = { edits: 0, judges: 0, privacyFailure: false };
  const checked: typeof fetch = async (url, init) => {
    const form = init?.body instanceof FormData ? init.body : null;
    const text = form ? JSON.stringify([...form.entries()].map(([k,v]) => [k, typeof v === "string" ? v : v.name])) : String(init?.body);
    if (text.includes("Asterfixture") || text.includes(photo.toString("base64")) || text.includes("full-photo-context"))
      sent.privacyFailure = true;
    if (form) {
      sent.edits++;
      const files = form.getAll("image[]") as File[], portrait = form.get("quality") === "medium";
      const reference = portrait ? files[0] : files.find(file => file.name === "reference-1.png");
      if (form.get("model") !== IMAGE26 || !reference ||
          !Buffer.from(await reference.arrayBuffer()).equals(portrait ? cropped : paintFace)) sent.privacyFailure = true;
    } else if (init?.method === "POST") {
      const data = JSON.parse(text);
      if (data.store !== false || data.messages && data.messages[0].content.filter((i: {type:string}) => i.type === "image_url").length !== 3 ||
          data.input && !text.includes(judgeFace.toString("base64"))) sent.privacyFailure = true;
      sent.judges++;
    }
    return wire.send(url, init);
  };
  vi.stubGlobal("fetch", checked);
  const send = vi.fn(async (_message: { idempotencyKey?: string }) => ({ id: "synthetic-mail-receipt" }))
    .mockRejectedValueOnce(Error("simulated failed ready notice"));
  const ctx = { ...c, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }),
    backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live", checked),
    secret: randomUUID(), email: { id: "resend", send }, deliverWithProblems: false, autoApprove: false,
    opsEmails: [], financeEmails: [], emailFallbackTo: null } as Container;
  const jobs = qaWorkerJobs(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }, async () => true);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    let idle = 0;
    for (let turn = 0; turn < 110; turn++) {
      const work = await jobs.discover();
      expect(work.failures).toBe(0);
      const recover = work.recovery.includes(gameId);
      if (work.notices.includes(gameId)) {
        const ready = await db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
        expect(ready.childProfile?.originalPhotoAssetId).toBeNull();
        expect(ready.status).toBe("READY");
        expect(send).toHaveBeenCalledTimes(1);
        expect(await jobs.run(gameId, false)).toBe(false);
        const allowed = state.source;
        try {
          state.source = "0".repeat(64);
          expect(await jobs.deliver(gameId)).toBe(false);
          expect(send).toHaveBeenCalledTimes(1);
        } finally { state.source = allowed; }
        expect(await updateGift(ctx, gameId, ready.ownerId!, { message: "Synthetic dedication" })).toBe(true);
        await jobs.deliver(gameId);
      } else if (work.generation.includes(gameId) || recover) {
        idle = 0;
        await jobs.run(gameId, recover);
      } else if (++idle >= 8) break;
      const g = await db.game.findUniqueOrThrow({ where: { id: gameId }, select: { status: true } });
      if (g.status === "DELIVERED" || wire.stats().errors.length) break;
      vi.setSystemTime(Date.now() + 65_000);
    }
    expect(wire.stats()).toEqual({ images: 28, portraits: 1, portraitChecks: 1, reviews: 27, errors: [] });
    expect(sent).toEqual({ edits: 28, judges: 28, privacyFailure: false });
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    expect(game.status).toBe("DELIVERED");
    const config = JSON.parse(game.configJson!);
    expect(config.scenes).toHaveLength(9);
    expect(config.scenes.every((scene: {targets:unknown[]}) => scene.targets.length === 3)).toBe(true);
    expect((await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId))).reservedMicroUsd).toBe(0);
    expect(await db.shareLink.count({ where: { gameId, active: true, revokedAt: null } })).toBeGreaterThan(0);
    await jobs.deliver(gameId);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![0].idempotencyKey).toBeTruthy();
    expect(send.mock.calls[1]![0]).toEqual(send.mock.calls[0]![0]);
  } finally { vi.useRealTimers(); }
}, 900_000);

it.each(["v1", "v2"])("keeps pinned Detectives placements through simulated delivery, release %s", async releaseName => {
  state.spares = releaseName;
  const { gameId } = await paidWizard("journey", "detectives").finally(() => { state.spares = "off"; });
  const initial = await resolveLocalPatchBoardsForGame(db,gameId,13);
  const first = releaseName === "v2" ? QA_SPARES[0] : undefined;
  const reserves = QA_SPARES.filter(r => r !== first);
  expect(initial.primaryPlacement).toEqual(first);
  expect(initial.spares?.map(r => r.release)).toEqual(reserves);
  if (first) {
    const { profile: p } = first;
    const board = initial.boards.find(b => b.board === p.boardId)!;
    expect(board.hides.find(h => h.id === p.hideId)).toEqual({ id: p.hideId, targetId: p.targetId, ...p.replacement });
  }
  expect(initial.spares?.every(s => !s.choice)).toBe(true);
  const wire = syntheticImage26Wire(13, reserves.map(s => s.profile.hideId));
  vi.stubGlobal("fetch", wire.send);
  const send = vi.fn(async () => ({ id: "synthetic-mail-receipt" }));
  const ctx = { ...c, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }),
    backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live", wire.send),
    secret: randomUUID(), email: { id: "resend", send }, deliverWithProblems: false, autoApprove: false,
    opsEmails: [], financeEmails: [], emailFallbackTo: null } as Container;
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    let idle = 0;
    for (let turn = 0; turn < 150; turn++) {
      // Start a fresh runner on each turn. No in-memory selection may be needed.
      const jobs = qaWorkerJobs(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }, async () => true);
      const work = await jobs.discover();
      expect(work.failures).toBe(0);
      const recover = work.recovery.includes(gameId);
      if (work.notices.includes(gameId)) await jobs.deliver(gameId);
      else if (work.generation.includes(gameId) || recover) {
        idle = 0;
        await jobs.run(gameId, recover);
      } else if (++idle >= 8) break;
      const g = await db.game.findUniqueOrThrow({ where: { id: gameId }, select: { status: true } });
      if (g.status === "DELIVERED" || wire.stats().errors.length) break;
      vi.setSystemTime(Date.now() + 65_000);
    }
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    expect(wire.stats()).toEqual({ images: 28 + reserves.length * 2, portraits: 1, portraitChecks: 1, reviews: 27 + reserves.length * 2, errors: [] });
    expect(game.status).toBe("DELIVERED");
    const config = JSON.parse(game.configJson!);
    expect(config.scenes).toHaveLength(9);
    expect(config.scenes.every((scene: {targets:unknown[]}) => scene.targets.length === 3)).toBe(true);
    const reopened = await resolveLocalPatchBoardsForGame(db,gameId,13);
    expect(reopened.primaryPlacement).toEqual(first);
    if (first) {
      const p = first.profile;
      const scene = config.scenes.find((s:{slug:string}) => s.slug === p.boardId);
      const target = scene.targets.find((t:{id:string}) => t.id === p.targetId);
      const { x,y,scale,hintZone } = spareSlot(p);
      expect(target.slots).toHaveLength(2);
      for (const slot of target.slots) expect(slot).toMatchObject({x,y,scale,hintZone,hintText:p.replacement.hint.he});
      const row = await db.targetVariantAsset.findFirstOrThrow({ where: { variant: "A",
        targetInstance: { targetId: p.targetId, gameScene: { gameId, sceneSlug: p.boardId } } } });
      expect(row.attempts).toBe(1);
      const receipt = JSON.parse(row.judgeJson!);
      expect(receipt.spareChoiceSha256).toBeUndefined();
      expect(receipt.authoredReturn.sourcePlacement.manifestSha256).toBe(QA_FLOWERS_SHA256);
      const keys = JSON.parse((await db.worldBudgetLedger.findUniqueOrThrow({
        where: { worldId: boardWizardWorldId(gameId) }
      })).snapshotJson).requests.map((r:{requestKey:string}) => r.requestKey);
      expect(keys.filter((key:string) => key.startsWith(p.hideId + ":"))).toEqual([p.hideId + ":standing:render:1"]);
    }
    for (const {release, choice} of reopened.spares!) {
      const p = release.profile;
      expect(choice?.first.attempt).toBe(1);
      expect(choice?.second.attempt).toBe(2);
      expect(choice?.second.kind).toBe(p.boardId === "sydney" ? "neighbor-ground" : "seam");
      const row = await db.targetVariantAsset.findUniqueOrThrow({where:{id:choice!.second.rowId}});
      expect(row.attempts).toBe(3);
      const receipt = JSON.parse(row.judgeJson!);
      expect(receipt.spareChoiceSha256).toBe(choice!.choiceSha256);
      expect(receipt.qualityDisposition.state).toBe("acceptable");
      expect(receipt.judgedSha256).not.toBe(choice!.second.imageSha256);
      const scene = config.scenes.find((s:{slug:string}) => s.slug === p.boardId);
      const target = scene.targets.find((t:{id:string}) => t.id === p.targetId);
      expect(target.slots.map((s:{hintText:string})=>s.hintText)).toEqual([p.replacement.hint.he,p.replacement.hint.he]);
    }
    for (const action of [SPARE_CHOICE, SPARE_FIRST]) expect(await db.auditLog.count({where:{entityId:gameId,action}})).toBe(reserves.length);
    const audit = await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId));
    expect(audit.reservedMicroUsd).toBe(0);
    expect(audit.committedMicroUsd).toBeLessThanOrEqual(6_000_000);
    expect(send).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
}, 900_000);

it.each(["explorers", "detectives"] as const)("Time Travel sale through verified wizard payment and withdrawal / %s", async level => {
  const { installReleasedTimeTravel } = await import("../time-travel-bootstrap");
  const { worldsForDraft } = await import("../../create-flow.service");
  const { carouselWorlds } = await import("../../../app/home/worlds-data");
  const { allWorlds, findWorld } = await import("../../../../content/worlds");
  const worlds = async () => (await worldsForDraft(c, "local-patch-world-v1", level)).map(w=>w.slug);
  const previous = state.spares;
  state.ownerArt="v1";
  state.spares="v3";
  try {
    installReleasedTimeTravel();
    vi.stubEnv("TIME_TRAVEL_OFFER", undefined);
    expect(await worlds()).not.toContain("time-travel");
    vi.stubEnv("TIME_TRAVEL_OFFER", "v1");
    const available=await worlds();
    expect(available).toEqual(["journey","kingdom","time-travel"]);
    expect(allWorlds().filter(w=>w.name.he==="מסע בזמן")).toHaveLength(1);
    for(const locale of ["he","en"] as const){
      const card=carouselWorlds(locale,[],{available}).find(w=>w.slug==="time-travel");
      expect(card).toMatchObject({available:true,name:findWorld("time-travel")!.name[locale]});
      expect(card!.tiles).toHaveLength(9);
      for (const tile of card!.tiles)expect(tile.label).not.toBe(tile.key);
    }
    const {gameId,version}=await paidWizard("time-travel",level);
    vi.stubEnv("TIME_TRAVEL_OFFER", "off");
    expect(await worlds()).not.toContain("time-travel");
    expect((await resolveLocalPatchBoardsForGame(db,gameId,version)).boards).toHaveLength(9);
    expect(await image26EnrollmentOf(db,gameId)).toMatchObject({world:"time-travel",level});
  } finally {state.spares=previous; state.ownerArt="";vi.unstubAllEnvs();}
},60000);

it.each(["explorers", "detectives"] as const)("delivers Time Travel when the engine goes back to an earlier painting after a spent spare / %s", async level => {
  const { hideId, best } = TIME_RESTORED[level], sceneVersion = level === "detectives" ? 13 : 12;
  (await import("../time-travel-bootstrap")).installReleasedTimeTravel();
  vi.stubEnv("TIME_TRAVEL_OFFER", "v1");
  const wire = syntheticImage26Wire(sceneVersion, [], 2, false, "v3-restored");
  state.ownerArt = "v1";
  state.spares = "v3";
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { gameId } = await paidWizard("time-travel", level);
    vi.stubGlobal("fetch", wire.send);
    const send = vi.fn(async (_message: EmailMessage) => ({ id: "synthetic-ready-message" }));
    const ctx: Container = { ...c, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }),
      backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live", wire.send),
      secret: randomUUID(), email: { id: "resend", send }, alertEmails: ["ops@example.invalid"], emailFallbackTo: null };
    const jobs = qaWorkerJobs(ctx, { mode: "authorized-qa", commit: "a".repeat(40) }, async () => true);
    const status = async () => (await db.game.findUniqueOrThrow({ where: { id: gameId } })).status;
    for (let turn = 0; turn < 150 && !["READY", "DELIVERED"].includes(await status()); turn++) {
      const due = await jobs.discover();
      expect(due.failures).toBe(0);
      const recovery = due.recovery.includes(gameId);
      if (due.generation.includes(gameId) || recovery) await jobs.run(gameId, recovery);
      expect(wire.stats().errors).toEqual([]);
      vi.setSystemTime(Date.now() + 65_000);
    }
    expect(["READY", "DELIVERED"]).toContain(await status());
    const row = await db.targetVariantAsset.findFirstOrThrow({ where: { judgeJson: { contains: `"hide":"${hideId}"` } } });
    expect(row).toMatchObject({ status: "GENERATED", attempts: 3 });
    const receipt = JSON.parse(row.judgeJson!), proof = receipt.boardReview.dual;
    const saved = await db.auditLog.findMany({ where: { entityId: gameId, action: FINAL_ART_CHOICE_ACTION } });
    expect(saved.map(entry => JSON.parse(entry.metaJson!))).toMatchObject([{ hideId, selectedAttempt: best, attempts: 3 }]);
    // The spare stays spent. The picture, its hints and its publication are the first position's.
    const placement = await resolveLocalPatchBoardsForGame(db, gameId, sceneVersion);
    const spare = placement.spares!.find(entry => entry.release.profile.hideId === hideId)!;
    expect(spare).toMatchObject({ restoredPrimary: true, choice: { second: { rowId: row.id } } });
    expect(receipt.authoredReturn.sourcePlacement.manifestSha256).not.toBe(spare.release.sha256);
    const { localPatchForegroundPublishable } = await import("../local-patch-publication-policy");
    const binding = { gameId, sceneVersion, variantId: row.id, hideId, attempts: 3,
      identitySha256: proof.identitySha256, identityAssetId: "unused", assetId: row.assetId!,
      judgeJson: row.judgeJson, geometrySha256: proof.geometrySha256, imageSha256: proof.imageSha256 };
    expect(await localPatchForegroundPublishable(db, binding)).toBe(true);
    for (const wrong of [{ attempts: 1 }, { attempts: 4 }, { variantId: "another-row" }, { identitySha256: "0".repeat(64) }])
      expect(await localPatchForegroundPublishable(db, { ...binding, ...wrong })).toBe(false);
  } finally { vi.useRealTimers(); state.ownerArt = ""; state.spares = "off"; vi.unstubAllEnvs(); }
}, 900_000);

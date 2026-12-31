import { c, db, draft, sqliteCheckoutWriter, state } from "./image26-fixture";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { EmailMessage } from "../../../infra/email/types";
import { deleteGame } from "../../game.service";
import { identityGateReceiptOf } from "../board-wizard-identity-gate";
import { image26PublicationAllowed } from "../image26-publication";
import { LocalPatchRetainedPurchaseStore } from "../local-patch-lifecycle";
import * as subjectGuard from "../local-patch-subject-review";
import { productionReviewReservesConfirmed } from "../structured-server-recovery";
import { SAME_PIXEL_DIRECTION } from "../../../domain/generation/structured-medium-review";
import { isPlannerDelayed } from "../../../domain/generation-health";
import { OWNER_ART_STEP, ownerArtId } from "../owner-art-choice-record";
import { decideOwnerArtChoice, pendingOwnerArtChoices } from "../owner-art-choice";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHILD_PROVIDER_GRANT, grantedRoute, type GrantCall } from "../../../domain/generation/child-provider-grant";
import { PLAYER_ART_FINAL_CHOICE, PLAYER_ART_FINAL_CHOICE_V3, PLAYER_ART_FINAL_FABRIC } from "../../../domain/generation/player-art-faults";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { QA_PLANNER_FAULT } from "../../../domain/generation/qa-generation-watch";
import { MEDIUM_MISSING_GRACE_MS } from "../../../domain/generation/background-review-round";
import { IDENTITY_FEATURES, SHEET_CHECKS, SOFT_IDENTITY_POLICY_V2, softIdentityPrompt } from "../../../domain/generation/identity-sheet-decision";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import { OpenAiBackgroundReviews } from "../../../infra/generation/openai-background-review";
import { DbStorage } from "../../../infra/storage/db";
import { grantedChildRouteId } from "../../../infra/generation/child-transport";
import { DETECTIVES_OPERATIONAL_RELEASE } from "../../../domain/generation/detectives-operational-policy";
import { EXPLORERS_OPERATIONAL_RELEASE } from "../../../domain/generation/explorers-operational-policy";
import type { Container } from "../../container";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { image26EnrollmentOf, sealImage26 } from "../image26-enrollment";
import { LOCAL_PATCH_LEAN_RELEASE } from "../lean-release";
import { LOCAL_PATCH_SUNBURST_PAINTER } from "../painter-release";
import { readPaintWidth } from "../paint-width-release";
import { runScheduledGeneration, scheduledGenerationGames, scheduledRecoveryGames } from "../queue";
import { sealDetectiveSourceFamily } from "../source-family-scope";
import { DUAL_VISUAL_REVIEW_V3 } from "../visual-review-release";
import { WORLD_COST_RULE } from "../world-cost-rule";
import { FABRIC_FINAL_HIDE, FIRST_IDENTITY_DEFECT, IDENTITY_SPARE_HIDE, SECOND_IDENTITY_DEFECT, syntheticImage26Wire, type SyntheticFinalArt } from "./image26-complete-wire";
import { FINAL_ART_CHOICE_ACTION, FINAL_ART_SHOT_ACTION, readFinalArtShot, type FinalArtDecision } from "../player-art-final-receipt";
import { resolveLocalPatchBoardsForGame } from "../source-placement-release";
import { readSpareIdentityCorrection, SPARE_IDENTITY_CORRECTION } from "../spare-choice";
import { assertRestoredPlacement } from "./image26-restored-placement";
import { collectProductionHeldReviews, observeProductionWorld, watchProductionWorld } from "../production-holds";
import { LOCAL_PATCH_NEEDS_RELEASE, STRUCTURED_REVIEW_HOLD_26, UNBOUND_REVIEW_LEDGER } from "../structured-server-marker";
import { boundHide } from "./local-patch-dual-fixtures";
import * as retainedReview from "../local-patch-dual-evidence";
import { GIZA_FOOTWEAR_AUTHORING } from "../../../../content/detectives/giza-footwear-return-v1";
import { gizaFootwearHold, scheduledGizaFootwearGames } from "../giza-footwear-recovery";
import { GIZA_FOOTWEAR_ACTION } from "../giza-footwear-record";
import { pinUnstartedTokyoSpareWindow, TOKYO_SPARE_WINDOW_ACTION } from "../tokyo-spare-window";
import { retainedPurchaseKey } from "../../../infra/db/prisma-retained-purchase-store";
import { localPatchForegroundPublishable, localPatchPublicationGeometryHash } from "../local-patch-publication-policy";
import { sourcePlacementSha256 as placementHash } from "../../../domain/scene/source-placement-release";
import { spareSlot } from "../../../domain/scene/spare-placement";
import type { GameConfig } from "../../../domain/game/config";
import * as parkedArt from "../parked-player-art-recovery";
import * as painting from "../local-patch-hide";

/**
 * image26-production/v1, enrollment steps 6 and 7 (painting, reviews and recovery): a production world sealed at
 * checkout under PayPlus, PAID through the webhook after a declined card, runs on the scheduled worker turn (the
 * Vercel cron's `runScheduledGeneration`) through its identity sheet, all 27 paintings and their structured reviews,
 * and stops at the publication boundary that enrollment step 8 opens. Synthetic ids, photos and orders only. Every
 * provider POST must match an approved route of the child grant; Anthropic and the plain-fetch visual review are
 * never reached.
 */
const face = { x: .25, y: .25, w: .5, h: .5 };
beforeEach(() => {
  state.production = true;
  state.face = true;
  state.dailyLimit = 15_000;
  vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function paidProduction(name: string, image: Buffer, world: "journey" | "kingdom" = "journey", journeyWindows = false, version: 12 | 13 = 13) {
  const f = await draft(name, world, version === 13, journeyWindows);
  // The shared seed also stores a sheet for an already approved game; a draft never links it, and this engine paints
  // its own. Removed so that every private byte this world leaves in the database is one the engine itself wrote.
  await db.asset.delete({ where: { id: "ast-sheet-" + name } });
  await db.fileBlob.delete({ where: { key: "private/sheet-" + name + ".png" } });
  await db.fileBlob.update({ where: { key: "private/photo-" + f.gameId + ".jpg" }, data: { data: new Uint8Array(image) } });
  await db.asset.update({ where: { id: f.claim.photoAssetId }, data: { bytes: image.length } });
  await db.childProfile.update({ where: { id: f.claim.childId }, data: { photoCropJson: JSON.stringify(face) } });
  await db.$transaction(async tx => { await sealDetectiveSourceFamily(tx, f.gameId); await sealImage26(tx, f.gameId, "payplus"); });
  const order = (id: string, status: "FAILED" | "PAID") => db.order.create({ data: { id: "ord-" + id + "-" + f.gameId, gameId: f.gameId,
    userId: f.userId, provider: "payplus", packageTier: "ONE_WORLD", paymentStatus: status, amountAgorot: 2900,
    ...(status === "PAID" ? { paidAt: new Date(), providerPaymentId: "pp-sale-" + f.gameId } : {}),
    events: { create: { id: "evt-" + id + "-" + f.gameId, provider: "payplus", providerEventId: "pp-" + id + "-" + f.gameId,
      kind: status, payloadJson: "{}" } } } });
  await order("declined", "FAILED");
  await order("paid", "PAID");
  await db.game.update({ where: { id: f.gameId }, data: { status: "PAID", paidAt: new Date() } });
  return f;
}

/** Trial seats and QA stop records that name this game: a production world holds none. */
const qaRows = (gameId: string) => db.auditLog.count({ where: { action: { in: ["generation:trial26-seat/v1",
  "generation:trial26-purchases-stopped/v1"] }, metaJson: { contains: gameId } } });

const softAnswer = JSON.stringify({ sourcePhoto: { visibility: "clear", note: "Synthetic routing only." },
  features: Object.fromEntries(IDENTITY_FEATURES.map(k => [k, { source: "synthetic " + k, sheet: "synthetic " + k, match: "same" }])),
  checks: Object.fromEntries(SHEET_CHECKS.map(k => [k, { severity: "none", note: "synthetic " + k }])), fixes: [], reason: "Synthetic routing only." });
/** The same answer with the hair colour read as different: a major feature, so the soft decision repaints the sheet. */
const repaintAnswer = JSON.stringify({ ...JSON.parse(softAnswer), features: { ...JSON.parse(softAnswer).features,
  hairColour: { source: "synthetic hairColour", sheet: "synthetic other hairColour", match: "different" } },
  fixes: ["Paint the hair colour as in the photo."] });
const interruptedHide = "antarctica-detectives-hide-2", pendingHide = "tokyo-detectives-hide-3";

/**
 * A declined-then-paid production world, from the scheduled worker turn to the parent's ready mail (enrollment steps 6
 * to 8): every provider POST is matched against the grant, the mailer is the mock Resend sender.
 */
const lossCases = ["second-look", "server", "rate", "replacement-look", "paint-503",
  "journey-12", "kingdom-12", "kingdom-13", "unproven",
  "replacement-small", "replacement-glaring", "replacement-identity", "replacement-occupied",
  "replacement-noticeable", "replacement-spare-small", "replacement-both-wrong"] as const;
type LossCase = typeof lossCases[number];

async function deliveredProductionWorld(name: string, options: { repaintFirstSheet?: boolean; alertEmails?: string[]; loss?: LossCase;
    finalArt?: SyntheticFinalArt; world?: "journey" | "kingdom"; maxTurns?: number; lostCreate?: boolean; observedProductionHold?: "available" | "expired";
    finishIndependent?: boolean; gizaReviewTransport?: boolean; observeCall?: (url: string, init?: RequestInit) => void;
    /** The owner is asked about these hides, answers through `answer`, and the answer of each painting in `lose` ("hide:ordinal") is lost. */
    owner?: { hides: readonly string[]; lose: string[]; answer: (ctx: Container, gameId: string, sent: readonly EmailMessage[]) => Promise<void> } } = {}) {
    const image = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } }).png().toBuffer();
    const blobsBefore = new Set((await db.fileBlob.findMany({ select: { key: true } })).map(b => b.key));
    const gizaScenario = options.finalArt?.startsWith("giza-footwear") === true;
    const gizaHide = GIZA_FOOTWEAR_AUTHORING.hideId;
    const version = options.loss?.endsWith("-12") ? 12 : 13;
    const f = await paidProduction(name, image, options.world,
      options.finalArt?.startsWith("giza-") === true || options.finalArt === "paris-ranked-spare" || options.finalArt === "v3-first" && options.world === "journey", version);
    const gameId = f.gameId;
    const wire = syntheticImage26Wire(version, [], 2, false, options.finalArt, undefined,
      options.owner && { imageLimit: 46, bodyRefusals: new Map() }, 0, options.owner?.hides);
    let lostKey = "", affected = "", responseId = "", extraQuestions = 0, firstPaintFailed = false;
    const loss = options.loss;
    const lossTarget = "newyork-detectives-hide-3";
    const marked = loss?.startsWith("replacement-") && loss !== "replacement-look";
    if (loss === "replacement-occupied") wire.lossReadings.set("newyork-detectives-hide-1", "occupied");
    if (loss === "unproven" || loss === "paint-503") {
      // Force the ordering under test: all three reservations exist, one
      // reply is lost, then the other two reach the real pre-send fence.
      const guard = subjectGuard.productionPaintGuard;
      let arrivals = 0;
      vi.spyOn(subjectGuard, "productionPaintGuard").mockImplementation(async (...args) => {
        const check = await guard(...args);
        return async capture => {
          const n = ++arrivals;
          const until = performance.now() + 15_000;
          while (n <= 3 && (arrivals < 3 || n > 1 && !(await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId))).held)) {
            if (performance.now() > until) throw Error("Missed synthetic pre-send barrier");
            await new Promise(resolve => setTimeout(resolve, 40));
          }
          return check(capture);
        };
      });
    }
    const cut = new Error("Synthetic interrupted paint retention");
    if (loss && loss !== "paint-503" && loss !== "unproven") {
      const put = LocalPatchRetainedPurchaseStore.prototype.put;
      vi.spyOn(LocalPatchRetainedPurchaseStore.prototype, "put").mockImplementation(async function (
          this: LocalPatchRetainedPurchaseStore, worldId, key, value) {
        if (!lostKey && worldId === boardWizardWorldId(gameId) && value.scope === "image" && key.endsWith(":render:1") &&
            (!marked || key.startsWith(lossTarget + ":"))) {
          lostKey = key;
          if (marked) wire.lossReadings.set(lossTarget, loss === "replacement-small" ? "small" :
            loss === "replacement-identity" ? "identity" : loss === "replacement-noticeable" ? "noticeable" :
            loss === "replacement-spare-small" ? "spare-small" : loss === "replacement-both-wrong" ? "both-wrong" : "glaring");
          throw cut;
        }
        return put.call(this, worldId, key, value);
      });
    }
    const routes = new Map<string, number>(), ungranted: string[] = [];
    const firstResponses = new Map<string, string>();
    const reviewTiers = new Map<string, string[]>();
    let parkedFixture = false;
    let softReviews = 0;
    let afterOriginalGizaHold = false;
    let interruptedFootwear: string | undefined;
    const footwearTiers: string[] = [];
    const sleeveScenario = options.finalArt === "giza-sleeve";
    if (gizaScenario || sleeveScenario) {
      const paint = painting.runLocalPatchHide;
      // Preserve the incident's dispatch order before either spare is reserved.
      // A fake provider 429 here would retain a reservation that the real hold did not have.
      vi.spyOn(painting, "runLocalPatchHide").mockImplementation(async (ctx, deps, input) => {
        if (input.gameId === gameId && input.finalRepair &&
            (sleeveScenario ? input.hide.id === gizaHide && await db.auditLog.count({ where: {
              entityId: gameId, action: "local-patch:published-by-policy",
            } }) < 26 : input.hide.id === gizaHide && (!parkedFixture || !await retainedTokyoRefusal(gameId)) ||
             input.hide.id === pendingHide && !afterOriginalGizaHold && !(options.finishIndependent &&
               wire.reviewed(gizaHide).some(review => review.attempts === 3)))) {
          return { boardId: input.board.board, hideId: input.hide.id, targetId: input.hide.targetId, state: "stopped",
            reason: "Synthetic pre-reservation scheduling delay", attempt: 3, attempts: 2, assetId: null,
            geometry: null, geometryBasis: null, renderCents: 0, judgeCents: 0, costUnknown: false, replayed: false,
            capacityRetryAt: Date.now() + 65_000 };
        }
        return paint(ctx, deps, input);
      });
    }
    const paintingHide = new AsyncLocalStorage<string>();
    if (options.owner) {
      const paint = painting.runLocalPatchHide;
      vi.spyOn(painting, "runLocalPatchHide").mockImplementation((ctx, deps, input) => paintingHide.run(input.hide.id, () => paint(ctx, deps, input)));
    }
    const send: typeof fetch = async (url, init) => {
      options.observeCall?.(url instanceof Request ? url.url : String(url), init);
      if (init?.method === "POST" || init?.body != null) {
        const route = grantedChildRouteId(url, init);
        if (!route) ungranted.push(String(url));
        else routes.set(route, (routes.get(route) ?? 0) + 1);
      }
      if (String(url).endsWith("/chat/completions")) {
        const body = JSON.parse(String(init?.body));
        // Production asks the soft question, never the synthetic "fictional character" one.
        expect(body.messages[0].content[0].text).toBe(softIdentityPrompt(8, "face-crop", SOFT_IDENTITY_POLICY_V2));
        softReviews++;
        // An identity retry: the first sheet's hair colour is read as different (a major feature), so a second is painted.
        const content = options.repaintFirstSheet && softReviews === 1 ? repaintAnswer : softAnswer;
        return Response.json({ model: body.model, usage: { prompt_tokens: 2000, completion_tokens: 400 },
          choices: [{ finish_reason: "stop", message: { content } }] }, { headers: { "x-request-id": "req_synthetic_prod_" + softReviews } });
      }
      const path = new URL(String(url)).pathname;
      if ((loss === "paint-503" || loss === "unproven") && !firstPaintFailed &&
          init?.body instanceof FormData && init.body.get("quality") === "high") {
        firstPaintFailed = true;
        if (loss === "unproven") return Response.json({ error: { type: "server_error" } }, { status: 503 });
        return Response.json({ error: { type: "server_error", code: "server_error" } },
          { status: 503, headers: { "x-request-id": "req_1100aabb22ff" } });
      }
      if (loss && lostKey && !loss.endsWith("-12") && !loss.endsWith("-13") && path === "/v1/responses" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)), prompt = body.input[0].content[0].text as string;
        const { hideId } = boundHide(prompt);
        if (prompt.includes(SAME_PIXEL_DIRECTION)) extraQuestions++;
        const replacement = hideId === lostKey.split(":")[0];
        if (!affected && (loss.startsWith("replacement-") ? replacement : !replacement &&
            (await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId))).unknownRequestKeys.includes(lostKey))) {
          affected = hideId;
          if (loss === "rate") return Response.json({ error: { code: "rate_limit_exceeded", type: "rate_limit_error" } },
            { status: 429, headers: { "retry-after": "1", "x-request-id": "req_synthetic_rate" } });
          const ack = await wire.send(url, init);
          responseId = (await ack.clone().json()).id;
          return ack;
        }
      }
      if (responseId && init?.method === "GET" && path === "/v1/responses/" + responseId) {
        if (loss === "server") return Response.json({ id: responseId, status: "failed", model: "gpt-6.1-sol",
          service_tier: "flex", usage: null, output: [], error: { code: "server_error", message: "Synthetic server failure" } });
        if (loss === "replacement-look" || loss === "second-look") {
          const body = await (await wire.send(url, init)).json();
          body.output[0].content[0].text = "{}";
          return Response.json(body);
        }
      }
      if (options.lostCreate && init?.method === "POST" && path === "/v1/responses") {
        const body = JSON.parse(String(init.body));
        const { hideId } = boundHide(body.input[0].content[0].text);
        const ack = await wire.send(url, init);
        const tiers = [...(reviewTiers.get(hideId) ?? []), body.service_tier];
        reviewTiers.set(hideId, tiers);
        if (hideId === interruptedHide && tiers.length === 1) throw new Error("Acknowledgement lost after acceptance");
        return ack;
      }
      if (options.observedProductionHold && path === "/v1/responses" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        const prompt = body.input[0].content[0].text as string;
        const { hideId } = boundHide(prompt);
        const ack = await wire.send(url, init);
        if (prompt.includes("GIZA FOOTWEAR RETURN.")) {
          footwearTiers.push(body.service_tier);
          if (options.gizaReviewTransport && !interruptedFootwear) interruptedFootwear = (await ack.clone().json()).id;
        }
        if (hideId === interruptedHide || hideId === pendingHide) {
          if (!firstResponses.has(hideId)) firstResponses.set(hideId, (await ack.clone().json()).id);
          reviewTiers.set(hideId, [...(reviewTiers.get(hideId) ?? []), body.service_tier]);
        }
        return ack;
      }
      if (options.observedProductionHold && init?.method === "GET" && path.startsWith("/v1/responses/")) {
        const id = path.split("/").at(-1)!;
        if (id === interruptedFootwear) return Response.json({ id, status: "failed", model: "gpt-6.1-sol",
          service_tier: "flex", usage: null, output: [], error: { code: "server_error", message: "Synthetic footwear transport failure" } });
        if (id === firstResponses.get(interruptedHide)) return firstResponses.has(pendingHide)
          ? Response.json({ id, status: "failed", model: "gpt-6.1-sol", service_tier: "flex", usage: null, output: [],
            error: { code: "server_error", message: "Synthetic transport failure" } })
          : Response.json({ id, status: "in_progress" });
        if (id === firstResponses.get(pendingHide)) {
          if (!parkedFixture) return Response.json({ id, status: "in_progress" });
          if (options.observedProductionHold === "expired") return Response.json({ error: { type: "invalid_request_error",
            code: "response_not_found", param: "response_id" } }, { status: 404 });
        }
      }
      if (options.owner && path === "/v1/images/edits") {
        // Several second paintings are out at once, and which one is lost decides who gets the board's spare. So the call is
        // matched to its own hide, never to the order in which the calls arrive.
        const hideId = paintingHide.getStore();
        const ledger = JSON.stringify(await db.worldBudgetLedger.findUnique({ where: { worldId: boardWizardWorldId(gameId) } }));
        const ordinal = Math.max(...[...ledger.matchAll(/([a-z0-9-]+):[a-z-]+:render:(\d)/g)].filter(match => match[1] === hideId).map(match => Number(match[2])));
        const answer = await wire.send(url, init), lost = hideId + ":" + ordinal;
        if (!options.owner.lose.includes(lost)) return answer;
        options.owner.lose = options.owner.lose.filter(key => key !== lost);
        throw new TypeError("fetch failed");
      }
      return wire.send(url, init);
    };
    vi.stubGlobal("fetch", send);
    const forbidden = vi.fn(async () => { throw Error("Not in the production grant"); });
    let readyChecked = false;
    const mail = vi.fn(async (message: unknown) => {
      if (loss && (message as EmailMessage).tag === "game-ready") {
        const audit = await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId));
        readyChecked = (await db.asset.findUniqueOrThrow({ where: { id: f.claim.photoAssetId } })).status === "DELETED" &&
          audit.unknownRequestKeys.length > 0 && await productionReviewReservesConfirmed(db, gameId, audit.unknownRequestKeys);
      }
      return { id: "synthetic-mail-receipt" };
    });
    const ctx = { ...c, payment: { id: "payplus" },
      avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }),
      backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live"),
      // Anthropic is not in the grant: neither the batch channel nor the plain-fetch visual review may be reached.
      qualityBatch: { create: forbidden, retrieve: forbidden, results: forbidden, cancel: forbidden },
      visualReview: { request: forbidden },
      secret: randomUUID(), email: { id: "resend", send: mail }, deliverWithProblems: false, autoApprove: false,
      alertEmails: options.alertEmails ?? [], financeEmails: [], emailFallbackTo: null, appUrl: "https://production.invalid",
      pinDualVisualReview: true, dualVisualReviewRelease: DUAL_VISUAL_REVIEW_V3, leanRelease: LOCAL_PATCH_LEAN_RELEASE,
      localPatchPainter: LOCAL_PATCH_SUNBURST_PAINTER, detectivesOperationalRelease: DETECTIVES_OPERATIONAL_RELEASE,
      explorersOperationalRelease: EXPLORERS_OPERATIONAL_RELEASE, worldCostRule: WORLD_COST_RULE } as unknown as Container;

    vi.useFakeTimers({ toFake: ["Date"] });
    let idle = 0, failure: unknown = null;
    for (let turn = 0; turn < (options.maxTurns ?? 120); turn++) {
      if (parkedFixture) await collectProductionHeldReviews(ctx, { deadlineAt: Date.now() + 55_000 });
      const generation = await scheduledGenerationGames(ctx);
      const recovery = (await scheduledRecoveryGames(ctx)).games;
      if (generation.includes(gameId) || recovery.includes(gameId)) {
        idle = 0;
        try { await runScheduledGeneration(ctx, gameId, 30_000, 270_000, !generation.includes(gameId)); }
        catch (error) {
          if (error === cut) { vi.setSystemTime(Date.now() + 650_000); continue; }
          failure = error; break;
        }
      } else if (++idle >= 8) break;
      if (options.observedProductionHold && !parkedFixture && firstResponses.size === 2) {
        const audit = await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId));
        if (audit.unknownRequestKeys.some(key => key.startsWith("self-repair:board:antarctica:")) &&
            audit.pendingRequestKeys.some(key => key.startsWith("self-repair:board:tokyo:"))) {
          // Freeze the exact persisted state of the previous release. Every
          // recovery turn after this point is a normal production cron turn.
          const hold = options.observedProductionHold === "expired" ? { currentStep: QA_PLANNER_FAULT, lastError: UNBOUND_REVIEW_LEDGER }
            : { currentStep: LOCAL_PATCH_NEEDS_RELEASE, lastError: STRUCTURED_REVIEW_HOLD_26 };
          await db.generationJob.update({ where: { id: f.claim.jobId }, data: { ...hold, status: "FAILED", nextEligibleAt: null } });
          parkedFixture = true;
          if (options.observedProductionHold === "expired") vi.setSystemTime(Date.now() + MEDIUM_MISSING_GRACE_MS);
        }
      }
      if (wire.stats().errors.length || ungranted.length) break;
      if (options.owner && (await db.generationJob.findUniqueOrThrow({ where: { id: f.claim.jobId } })).currentStep === OWNER_ART_STEP)
        await options.owner.answer(ctx, gameId, mail.mock.calls.map(([message]) => message as EmailMessage));
      if (gizaScenario && gizaFootwearHold(await db.generationJob.findUnique({ where: { id: f.claim.jobId } }) ?? undefined)) {
        afterOriginalGizaHold = true;
        break;
      }
      if ((await db.game.findUniqueOrThrow({ where: { id: gameId } })).status === "DELIVERED") break;
      vi.setSystemTime(Date.now() + 65_000);
    }
    vi.useRealTimers();
    return { f, gameId, image, ctx, wire, routes, ungranted, softReviews: () => softReviews, forbidden, mail, failure, blobsBefore,
      lostKey, affected, extraQuestions, firstPaintFailed, readyChecked,
      parkedFixture, reviewTiers, footwearTiers };
}

async function retainedTokyoRefusal(gameId: string) {
  const shots = await db.auditLog.findMany({ where: { action: FINAL_ART_SHOT_ACTION, entityId: gameId }, select: { metaJson: true } });
  return shots.some(row => {
    const shot = JSON.parse(row.metaJson ?? "null");
    if (shot?.attempt !== 2 || typeof shot.judgeJson !== "string") return false;
    const receipt = JSON.parse(shot.judgeJson);
    return receipt.hide === pendingHide && receipt.qualityDisposition?.state === "retry";
  });
}

/** The request as the child grant reads it (the same canonical form `grantedChildRouteId` takes), or null. */
function grantCallOf(url: string, init?: RequestInit): GrantCall | null {
  const method = init?.method ?? "GET";
  if (typeof init?.body === "string") {
    try {
      const body = JSON.parse(init.body);
      return JSON.stringify(body) === init.body ? { url, method, kind: "json", body } : null;
    } catch { return null; }
  }
  if (init?.body instanceof FormData) return { url, method, kind: "multipart",
    fields: [...init.body.entries()].map(([field, value]) => ({ name: field, value: typeof value === "string" ? value : null })) };
  return null;
}

/**
 * Enrollment step 11's golden check of a production world's wire: every outbound request carrying a body matches
 * exactly one route of CHILD_PROVIDER_GRANT (provider, method, endpoint, model and body kind), carries store:false
 * wherever the route requires it, and went through the child transport (which pins redirect:"error"); the only
 * bodiless request is the retrieval of a submitted background review. Anything else is listed.
 */
function goldenWire() {
  const deployment = { appEnv: "production", grantVersion: CHILD_PROVIDER_GRANT.version };
  const outcome = { foreign: [] as string[], plain: [] as string[], unmatched: [] as string[], ambiguous: [] as string[],
    store: [] as string[], routes: new Map<string, number>(), retrievals: 0 };
  const check = (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET", where = method + " " + url;
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.hostname !== "api.openai.com") { outcome.foreign.push(where); return; }
    if (init?.redirect !== "error") outcome.plain.push(where);
    if (init?.body == null) {
      if (method === "GET" && /^\/v1\/responses\/[A-Za-z0-9_-]+$/.test(parsed.pathname) && !parsed.search) outcome.retrievals++;
      else outcome.unmatched.push(where);
      return;
    }
    const call = grantCallOf(url, init);
    const matches = call ? CHILD_PROVIDER_GRANT.routes.filter(route =>
      grantedRoute({ ...CHILD_PROVIDER_GRANT, routes: [route] }, deployment, call) !== null) : [];
    if (matches.length !== 1) { (matches.length ? outcome.ambiguous : outcome.unmatched).push(where); return; }
    const route = matches[0]!;
    const model = call!.kind === "json" ? (call!.body as { model?: unknown }).model : call!.fields.find(field => field.name === "model")?.value;
    if (route.provider !== "openai" || route.method !== method || route.endpoint !== url || route.body !== call!.kind || route.model !== model)
      outcome.unmatched.push(where + " (" + route.id + ")");
    if (route.required.store === false && (call!.kind !== "json" || (call!.body as { store?: unknown }).store !== false))
      outcome.store.push(where + " (" + route.id + ")");
    outcome.routes.set(route.id, (outcome.routes.get(route.id) ?? 0) + 1);
  };
  return { check, outcome };
}

describe("painting, reviews and delivery of a production world (enrollment steps 6 to 8)", () => {
  it.each(lossCases)("protects a declined-then-paid world after paint loss plus %s", async loss => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    state.paintWidth = "3";
    state.spareSpots = "v3";
    const { f, gameId, ctx, wire, mail, failure, ungranted, lostKey, affected, extraQuestions, firstPaintFailed, readyChecked } =
      await deliveredProductionWorld("prod-reserve-" + loss, { loss, finalArt: "v3-first",
        world: loss.startsWith("kingdom") ? "kingdom" : "journey",
        ...(loss === "unproven" ? { maxTurns: 5, alertEmails: ["ops@example.invalid"] } :
          loss === "replacement-occupied" || loss === "replacement-both-wrong" ? { alertEmails: ["ops@example.invalid"] } : {}) });
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: f.claim.jobId } });
    const audit = await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId));
    if (loss === "unproven") {
      expect({ step: job.currentStep, reason: job.lastError, stats: wire.stats(), audit }).toMatchObject({
        step: QA_PLANNER_FAULT, reason: expect.stringMatching(/^FAULT (UNRESOLVED_CHARGE_OR_ADMISSION|UNBOUND_REVIEW_LEDGER)$/),
        stats: { images: 1, reviews: 0, errors: [] } });
      expect(firstPaintFailed).toBe(true);
      expect(audit.unknownRequestKeys).toHaveLength(1);
      expect(audit.reservedMicroUsd).toBe(450_000);
      await watchProductionWorld(ctx, gameId);
      await watchProductionWorld(ctx, gameId);
      const alerts = mail.mock.calls.map(([m]) => m as EmailMessage).filter(m => m.tag === "admin-alert");
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.text).toMatch(/planner|charge|fault/i);
      return;
    }
    if (loss === "replacement-occupied" || loss === "replacement-both-wrong") {
      const occupied = loss === "replacement-occupied";
      expect(job.status).toBe("FAILED");
      expect(game.deliveredAt).toBeNull();
      if (occupied) expect(wire.reviewed("newyork-detectives-hide-1").map(r => r.attempts)).toEqual([1, 2, 3]);
      expect(wire.reviewed(affected).map(r => r.attempts)).toEqual(occupied ? [2] : [2, 3]);
      expect(wire.stats().images).toBe(occupied ? 31 : 30);
      expect(audit.unknownRequestKeys).toEqual([lostKey]);
      expect(audit.committedMicroUsd).toBeLessThanOrEqual(6_000_000);
      await watchProductionWorld(ctx, gameId);
      await watchProductionWorld(ctx, gameId);
      expect(mail.mock.calls.filter(([m]) => (m as EmailMessage).tag === "admin-alert")).toHaveLength(1);
      return;
    }
    expect({ status: game.status, step: job.currentStep, error: job.lastError, failure: failure ? String(failure) : null,
      ungranted, lostKey, affected, extraQuestions, stats: wire.stats() }, JSON.stringify({ step: job.currentStep,
      error: job.lastError, stats: wire.stats(), attempts: wire.reviewed(affected).map(r => r.attempts) })).toMatchObject({
      status: "DELIVERED", failure: null, ungranted: [], stats: { errors: [] } });
    expect(firstPaintFailed).toBe(loss === "paint-503");
    const spare = loss === "replacement-glaring" || loss === "replacement-identity" ||
      loss === "replacement-noticeable" || loss === "replacement-spare-small";
    expect(wire.stats().images).toBe(spare ? 30 : firstPaintFailed ? 28 : 29);
    if (!firstPaintFailed) {
      expect(lostKey).toMatch(/:render:1$/);
      expect(audit.unknownRequestKeys).toContain(lostKey);
    }
    if (!firstPaintFailed && !loss.endsWith("-12") && !loss.endsWith("-13")) {
      expect(affected).toBeTruthy();
      expect(affected === lostKey.split(":")[0]).toBe(loss.startsWith("replacement-"));
      const reviews = wire.reviewed(affected);
      expect(reviews).toHaveLength(loss === "rate" || loss === "replacement-small" ? 1 : 2);
      if (spare) {
        expect(reviews.map(r => r.attempts)).toEqual([2, 3]);
        const placement = await resolveLocalPatchBoardsForGame(db, gameId, 13);
        const choice = placement.spares!.find(s => s.release.profile.hideId === affected)!.choice!;
        expect(choice.first).toMatchObject({ kind: "interrupted-first/v1", attempt: 1, renderRequestKey: lostKey,
          imageSha256: null, reviewRequestKey: null });
        const selected = await db.targetVariantAsset.findUniqueOrThrow({ where: { id: choice.second.rowId } });
        expect(selected).toMatchObject({ status: "GENERATED", attempts: 3 });
        expect(JSON.parse(selected.judgeJson!)).toMatchObject({ hide: affected, spareChoiceSha256: choice.choiceSha256 });
        if (loss === "replacement-spare-small") {
          const { readFinalArtDecision } = await import("../player-art-final-receipt");
          const decision = await readFinalArtDecision(db, { gameId, variantId: selected.id });
          expect(decision).toMatchObject({ reason: "spare-failed", selectedAttempt: 3, shots: [{ attempt: 2 }, { attempt: 3 }] });
        }
      } else if (reviews.length === 2) expect(reviews[0]).toEqual(reviews[1]);
      if (loss === "replacement-look") expect(reviews.map(r => r.attempts)).toEqual([2, 2]);
    }
    expect(extraQuestions).toBe(loss.endsWith("look") ? 1 : 0);
    expect(audit.pendingRequestKeys).toEqual([]);
    expect(audit.unknownRequestKeys).toHaveLength(loss === "server" ? 2 : 1);
    expect(audit.reservedMicroUsd).toBeGreaterThanOrEqual(150_000);
    expect(audit.committedMicroUsd).toBeLessThanOrEqual(6_000_000);
    expect(JSON.parse(game.configJson!).scenes.flatMap((s: { targets: unknown[] }) => s.targets)).toHaveLength(27);
    expect(await db.asset.findUniqueOrThrow({ where: { id: f.claim.photoAssetId } })).toMatchObject({ status: "DELETED" });
    expect(readyChecked).toBe(true);
    expect(await productionReviewReservesConfirmed(db, gameId, audit.unknownRequestKeys.filter(k => k.endsWith(":render:1")))).toBe(true);
    expect(mail.mock.calls.filter(([message]) => (message as EmailMessage).tag === "game-ready")).toHaveLength(1);
  }, 900_000);

  it("asks the owner after losing a second painting and the one more try, then delivers the paid world", async () => {
    Object.assign(state, { playerArtView: PLAYER_ART_FINAL_CHOICE_V3, paintWidth: "3", spareSpots: "v3", ownerChoice: "v2" });
    const hides = ["castlegate-detectives-hide-2", FABRIC_FINAL_HIDE];
    const asked: { hideId: string; attempts: number; offered: number[] }[][] = [];
    const { gameId, ctx, wire, mail, failure, ungranted } = await deliveredProductionWorld("prod-owner-loss", { finalArt: "owner-open", world: "kingdom",
      alertEmails: ["ops@example.invalid"], owner: { hides, lose: ["sweetworkshop-detectives-hide-1:2", "castlegate-detectives-hide-2:4"], answer: async (ctx, gameId, sent) => {
        const open = await pendingOwnerArtChoices(db, gameId);
        asked.push(open.map(choice => ({ hideId: choice.hideId, attempts: choice.attempts, offered: choice.candidates.map(c => c.attempt) })));
        const press = async (choice: typeof open[number], action: string) => {
          const token = sent.filter(m => m.tag === "owner-art-choice" && m.text!.includes(ownerArtId(choice)))
            .flatMap(m => [...m.text!.matchAll(/token=(\S+)/g)].map(match => decodeURIComponent(match[1]!))).filter(t => t.split(".")[1] === action).at(-1)!;
          return (await decideOwnerArtChoice(ctx, token))?.state;
        };
        const retry = asked.length === 1 && open.find(choice => choice.attempts === 3);
        if (retry) expect(await press(retry, "retry")).toBe("retrying");
        else for (const choice of open) expect(await press(choice, String(choice.candidates[0]!.attempt))).toBe("approved");
      } } });
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
    const audit = await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId));
    expect({ status: game.status, step: job.currentStep, error: job.lastError, failure: failure ? String(failure) : null, ungranted, lost: [...audit.unknownRequestKeys].sort((a, b) => a.at(-1)!.localeCompare(b.at(-1)!)), asked,
      stats: wire.stats() }).toMatchObject({ status: "DELIVERED", failure: null, ungranted: [], stats: { errors: [] },
      lost: [expect.stringMatching(/^sweetworkshop-detectives-hide-1:.*:render:2$/), expect.stringMatching(/^castlegate-detectives-hide-2:.*:render:4$/)] });
    expect(asked).toHaveLength(2);
    // The lost paintings are never offered, and their charges stay reserved in full after delivery.
    for (const key of audit.unknownRequestKeys) {
      const choice = asked[1]!.find(entry => key.startsWith(entry.hideId + ":"))!;
      expect(choice.offered.length).toBeGreaterThan(0);
      expect(choice.offered).not.toContain(Number(key.at(-1)));
    }
    expect(audit).toMatchObject({ held: false, pendingRequestKeys: [], reservedMicroUsd: 300_000 });
    expect(audit.committedMicroUsd).toBeLessThanOrEqual(6_000_000);
    expect(JSON.parse(game.configJson!).scenes.flatMap((s: { targets: unknown[] }) => s.targets)).toHaveLength(27);
    expect(mail.mock.calls.filter(([message]) => (message as EmailMessage).tag === "game-ready")).toHaveLength(1);
  }, 900_000);

  it("alerts on a production identity capacity delay and lets two workers claim its funded retry only once", async () => {
    const image = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } }).png().toBuffer();
    const f = await paidProduction("prod-identity-capacity", image);
    const gameId = f.gameId, world = boardWizardWorldId(gameId), wire = syntheticImage26Wire(13);
    const mail = vi.fn(async (_message: EmailMessage) => ({ id: "synthetic-capacity-alert" }));
    let edits = 0, reviews = 0;
    const headers = { "retry-after": "25200" };
    const refused = () => Response.json({ error: { code: "rate_limit_exceeded", type: "rate_limit_error" } }, { status: 429, headers });
    vi.stubGlobal("fetch", (async (url, init) => {
      if (init?.body instanceof FormData && ++edits === 1) return refused();
      if (String(url).endsWith("/chat/completions")) {
        if (++reviews === 1) return refused();
        return Response.json({ model: "gpt-6.1-sol", usage: { prompt_tokens: 2000, completion_tokens: 400 },
          choices: [{ finish_reason: "stop", message: { content: softAnswer } }] }, { headers: { "x-request-id": "req_prod_capacity_review" } });
      }
      return wire.send(url, init);
    }) as typeof fetch);
    const context = (database: typeof db) => ({ ...c, db: database, payment: { id: "payplus" }, storage: new DbStorage(database),
      avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }),
      email: { id: "resend", send: mail }, appUrl: "https://production.invalid", secret: randomUUID(),
      alertEmails: ["ops@example.invalid"], adminEmails: [], financeEmails: [], emailFallbackTo: null } as unknown as Container);
    const other = sqliteCheckoutWriter(), primary = context(db), replacement = context(other), budget = boardWizardBudgetOf(primary);
    const run = (ctx: Container) => runScheduledGeneration(ctx, gameId, 30_000, 270_000);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const started = Date.now(), period = 7 * 60 * 60_000;
      await run(primary);
      expect(edits).toBe(1);
      const pending = await budget.readRequest(world, "wizard:identity:1");
      expect(pending).toMatchObject({ state: "pending", reserveMicroUsd: 500_000 });
      vi.setSystemTime(started + 20 * 60_000);
      expect(await watchProductionWorld(primary, gameId)).toEqual({ opened: 1, cleared: 0 });
      expect(mail).toHaveBeenCalledOnce();
      expect(mail.mock.calls[0]![0]).toMatchObject({ tag: "admin-alert", to: "ops@example.invalid" });
      expect((await observeProductionWorld(primary, gameId))?.providerWaitDetail).toBe("identity-image:retry-scheduled");
      vi.setSystemTime(started + period - 1);
      await run(replacement);
      expect(edits).toBe(1);

      vi.setSystemTime(started + period);
      await Promise.all([run(primary), run(replacement)]);
      expect([edits, reviews]).toEqual([2, 1]);
      expect(await budget.readRequest(world, "wizard:identity:1")).toMatchObject({ state: "settled",
        operationFingerprint: pending?.operationFingerprint });
      expect(await budget.readRequest(world, "wizard:identity:2")).toBeNull();
      vi.setSystemTime(started + period + 20 * 60_000);
      expect((await observeProductionWorld(primary, gameId))?.providerWaitDetail).toBe("identity-review:retry-scheduled");
      expect(await watchProductionWorld(primary, gameId)).toEqual({ opened: 0, cleared: 0 });
      expect(mail).toHaveBeenCalledOnce();

      vi.setSystemTime(started + 2 * period);
      await run(replacement);
      expect([edits, reviews]).toEqual([2, 2]);
      expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ status: "TARGETS_GENERATING" });
      expect(await watchProductionWorld(primary, gameId)).toEqual({ opened: 0, cleared: 1 });
      expect(await qaRows(gameId)).toBe(0);
    } finally { vi.useRealTimers(); await other.$disconnect(); }
  }, 90_000);

  it("paints, reviews, publishes and delivers a declined-then-paid production world, on granted routes only", async () => {
    // Enrollment step 11: the golden run takes the identity retry too (the first sheet is read as different hair colour).
    // Enrollment step 11, the golden wire: every request the world sent, read at the platform fetch.
    const { check, outcome: golden } = goldenWire();
    const { f, gameId, ctx, wire, routes, ungranted, softReviews, forbidden, mail, failure } =
      await deliveredProductionWorld("prod-paint-run", { repaintFirstSheet: true, observeCall: check });
    expect.soft({ foreign: golden.foreign, plain: golden.plain, unmatched: golden.unmatched, ambiguous: golden.ambiguous,
      store: golden.store }).toEqual({ foreign: [], plain: [], unmatched: [], ambiguous: [], store: [] });
    expect.soft(Object.fromEntries(golden.routes)).toEqual({ "openai-images-edits-sunburst": 29, "openai-chat-sol61-review": 2,
      "openai-responses-sol61-background-review": 27 });
    expect.soft(golden.retrievals).toBeGreaterThanOrEqual(27);
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: f.claim.jobId } });
    const rows = await db.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } },
      select: { status: true, assetId: true, judgeJson: true } });
    const reviewed = rows.filter(row => {
      const receipt = JSON.parse(row.judgeJson ?? "null");
      return row.status === "GENERATED" && row.assetId && receipt?.reviewState === "board-review-complete" &&
        receipt.qualityDisposition?.state === "acceptable";
    });
    expect({ status: game.status, error: game.lastError, job: [job.status, job.currentStep, job.lastError],
      errors: wire.stats().errors, ungranted, reviewed: reviewed.length, failure: failure ? String(failure) : null })
      .toMatchObject({ status: "DELIVERED", errors: [], ungranted: [], reviewed: 27, failure: null });
    expect(wire.stats()).toMatchObject({ images: 29, reviews: 27, errors: [] });
    expect(softReviews()).toBe(2);
    expect([...routes.keys()].sort()).toEqual(["openai-chat-sol61-review", "openai-images-edits-sunburst",
      "openai-responses-sol61-background-review"]);
    expect(forbidden).not.toHaveBeenCalled();
    // Enrollment step 8: published and delivered on the same outbox path as a production world of the old engine.
    expect(game.readyAt).not.toBeNull();
    expect(game.deliveredAt).not.toBeNull();
    expect(JSON.parse(game.configJson!).scenes.flatMap((s: { targets: unknown[] }) => s.targets)).toHaveLength(27);
    const sent = mail.mock.calls.map(([message]) => message as EmailMessage);
    const ready = sent.filter(message => message.tag === "game-ready");
    expect(ready).toHaveLength(1);
    expect(ready[0]!.to).toBe(f.email);
    expect(ready[0]!.text).toContain("https://production.invalid/play/");
    expect(sent.map(message => message.subject).filter(subject => subject.includes("[Find Me QA]"))).toEqual([]);
    expect(await db.auditLog.count({ where: { entityType: "Game", entityId: gameId, action: "local-patch:notification-sent" } }))
      .toBeGreaterThanOrEqual(1);
    // Enrollment step 10: the private source photo is gone after delivery, in the publication commit.
    const child = await db.childProfile.findUniqueOrThrow({ where: { id: f.claim.childId } });
    expect(child.originalPhotoAssetId).toBeNull();
    expect(await db.asset.findUniqueOrThrow({ where: { id: f.claim.photoAssetId } })).toMatchObject({ status: "DELETED" });
    expect(await db.fileBlob.count({ where: { key: "private/photo-" + gameId + ".jpg" } })).toBe(0);
    expect(await db.auditLog.count({ where: { entityType: "Asset", entityId: child.identityAssetId!,
      action: "local-patch:photo-purged-after-approval" } })).toBe(1);
    const audit = await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId));
    expect(audit.reservedMicroUsd).toBe(0);
    expect(audit.committedMicroUsd).toBeLessThanOrEqual(6_000_000);
    expect((await image26EnrollmentOf(db, gameId))!.authority.kind).toBe("production");
    expect(await qaRows(gameId)).toBe(0);
  }, 900_000);

  it("delivers after a lost first review acknowledgement with one distinct retry and the full unknown reserve", async () => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    const { gameId, ctx, wire, failure, mail, ungranted, reviewTiers } =
      await deliveredProductionWorld("prod-lost-create", { lostCreate: true });
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
    expect({ status: game.status, step: job.currentStep, error: job.lastError, failure: failure ? String(failure) : null,
      ungranted, stats: wire.stats() }).toMatchObject({ status: "DELIVERED", failure: null,
        ungranted: [], stats: { images: 28, reviews: 28, errors: [] } });
    const attempts = wire.reviewed(interruptedHide);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toEqual(attempts[1]);
    expect(reviewTiers.get(interruptedHide)).toEqual(["flex", "default"]);
    expect(JSON.parse(game.configJson!).scenes.flatMap((scene: { targets: unknown[] }) => scene.targets)).toHaveLength(27);
    expect(mail.mock.calls.filter(([message]) => (message as EmailMessage).tag === "game-ready")).toHaveLength(1);
    const budget = boardWizardBudgetOf(ctx), worldId = boardWizardWorldId(gameId);
    const audit = await budget.audit(worldId);
    expect(audit.unknownRequestKeys).toEqual([expect.stringContaining("self-repair:board:antarctica:")]);
    const key = audit.unknownRequestKeys[0]!;
    expect(await budget.readRequest(worldId,key)).toMatchObject({state:"unknown",scope:"judge",reserveMicroUsd:audit.reservedMicroUsd});
    expect(audit.pendingRequestKeys).toEqual([]);
    expect(audit.reservedMicroUsd).toBeGreaterThan(0);
    expect(audit.reservedMicroUsd).toBeLessThanOrEqual(250_000);
    expect(audit.committedMicroUsd).toBeLessThanOrEqual(6_000_000);
  }, 900_000);

  it.each(["available", "expired"] as const)("delivers a parked production game when its submitted sibling is %s", async sibling => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    const { gameId, ctx, wire, failure, mail, parkedFixture, ungranted, reviewTiers } =
      await deliveredProductionWorld("prod-review-ledger-" + sibling, { observedProductionHold: sibling });
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    const audit = await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId));
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
    expect({ parkedFixture, status: game.status, step: job.currentStep, error: job.lastError, failure: failure ? String(failure) : null,
      ungranted, stats: wire.stats() }).toMatchObject({ parkedFixture: true, status: "DELIVERED", failure: null,
      ungranted: [], stats: { images: 28, reviews: sibling === "available" ? 28 : 29, errors: [] } });
    const interrupted = wire.reviewed(interruptedHide), pending = wire.reviewed(pendingHide);
    expect(interrupted).toHaveLength(2);
    expect(interrupted[0]).toEqual(interrupted[1]);
    expect(reviewTiers.get(interruptedHide)).toEqual(["flex", "default"]);
    expect(pending).toHaveLength(sibling === "available" ? 1 : 2);
    expect(reviewTiers.get(pendingHide)).toEqual(sibling === "available" ? ["flex"] : ["flex", "default"]);
    if (sibling === "expired") expect(pending[0]).toEqual(pending[1]);
    expect(JSON.parse(game.configJson!).scenes.flatMap((scene: { targets: unknown[] }) => scene.targets)).toHaveLength(27);
    expect(mail.mock.calls.filter(([message]) => (message as EmailMessage).tag === "game-ready")).toHaveLength(1);
    expect(audit).toMatchObject({ held: false, pendingRequestKeys: [], unknownRequestKeys: expect.arrayContaining([
      expect.stringContaining("self-repair:board:antarctica:"),
      ...(sibling === "expired" ? [expect.stringContaining("self-repair:board:tokyo:")] : []),
    ]) });
    expect(audit.unknownRequestKeys).toHaveLength(sibling === "available" ? 1 : 2);
    expect(audit.reservedMicroUsd).toBeGreaterThan(0);
    expect(audit.committedMicroUsd).toBeLessThanOrEqual(6_000_000);
  }, 900_000);

  it("refills an unused review slot with the next first paint in a pinned wide Kingdom Detectives world", async () => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE;
    state.paintWidth = "3";
    const events: ("paint" | "review" | "answer")[] = [];
    const answers = new Set<string>();
    const { gameId, ctx, failure, ungranted, wire } = await deliveredProductionWorld("prod-kingdom-refill", {
      world: "kingdom", maxTurns: 10, observeCall(url, init) {
        if (init?.body instanceof FormData && init.body.get("quality") === "high") events.push("paint");
        if (url.endsWith("/responses") && init?.method === "POST") {
          expect(JSON.parse(String(init.body)).service_tier).toBe("default");
          events.push("review");
        }
        if (init?.method === "GET" && new URL(url).pathname.startsWith("/v1/responses/") && !answers.has(url)) {
          answers.add(url);
          events.push("answer");
        }
      },
    });
    expect(failure).toBeNull();
    expect(ungranted).toEqual([]);
    expect(wire.stats().errors).toEqual([]);
    expect(await image26EnrollmentOf(db, gameId)).toMatchObject({ world: "kingdom", level: "detectives",
      kingdomRelease: "kingdom-generation/v8", authority: { kind: "production" } });
    expect(await readPaintWidth(db, gameId)).toBe(3);
    const firstReview = events.indexOf("review");
    const thirdReview = events.flatMap((event, index) => event === "review" ? [index] : [])[2];
    expect(events.slice(0, firstReview)).toEqual(["paint", "paint", "paint"]);
    expect(thirdReview).toBeDefined();
    expect(events.slice(0, thirdReview).filter(event => event === "paint").length).toBeGreaterThanOrEqual(4);

    let owed = 0, maxOwed = 0;
    for (const event of events) {
      if (event === "paint") maxOwed = Math.max(maxOwed, ++owed);
      if (event === "answer") owed--;
    }
    expect(maxOwed).toBe(3);
    const worldId = boardWizardWorldId(gameId);
    const ledger = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } });
    const purchases = (JSON.parse(ledger.snapshotJson).requests as { requestKey: string; state: string }[])
      .filter(({ requestKey }) => requestKey.includes(":render:"));
    expect(purchases).toHaveLength(events.filter(event => event === "paint").length);
    expect(purchases.every(({ requestKey, state }) => requestKey.endsWith(":render:1") && state === "settled")).toBe(true);
    expect(new Set(purchases.map(({ requestKey }) => requestKey)).size).toBe(purchases.length);
    expect((await boardWizardBudgetOf(ctx).audit(worldId)).unknownRequestKeys).toEqual([]);
  }, 180_000);

  it.each(["deliver", "wrong-child"] as const)("runs final-choice case %s under production enrollment", async finalArt => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE;
    const { gameId, failure, ungranted, wire, mail } = await deliveredProductionWorld("prod-final-art-" + finalArt, {
      finalArt, world: "kingdom",
    });
    expect(failure).toBeNull();
    expect(ungranted).toEqual([]);
    expect(wire.stats().errors).toEqual([]);
    expect((await image26EnrollmentOf(db, gameId))?.authority.kind).toBe("production");
    expect(await qaRows(gameId)).toBe(0);
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId }, include: { jobs: true } });
    const choices = (await db.auditLog.findMany({ where: { entityId: gameId, action: FINAL_ART_CHOICE_ACTION } }))
      .map(row => JSON.parse(row.metaJson!) as FinalArtDecision);
    const restored = choices.find(choice => choice.reason === "spare-failed");
    expect(restored?.hideId).toBe("sweetworkshop-detectives-hide-1");
    expect(restored?.selectedAttempt).toBeLessThan(3);
    const placement = await resolveLocalPatchBoardsForGame(db, gameId, 13);
    const claim = placement.spares?.find(entry => entry.choice?.choiceSha256 === restored?.spareChoiceSha256);
    expect(claim?.restoredPrimary).toBe(true);

    if (finalArt === "wrong-child") {
      expect(game.jobs[0]?.lastError).toBe("NO_PATH EXHAUSTED_APPROVED_ROUTES sweetworkshop-detectives-hide-2=spent");
      expect(game.configJson).toBeNull();
      expect(choices.some(choice => choice.hideId === "sweetworkshop-detectives-hide-2")).toBe(false);
      expect(mail.mock.calls.some(([message]) => (message as EmailMessage).tag === "game-ready")).toBe(false);
    } else {
      expect(game.status).toBe("DELIVERED");
      expect(choices.find(choice => choice.hideId === "sweetworkshop-detectives-hide-2")?.reason).toBe("spare-unavailable");
      const shot = await readFinalArtShot(db, restored!, restored!.selectedAttempt);
      assertRestoredPlacement(JSON.parse(game.configJson!), claim!.release, shot!, game.locale === "he" ? "he" : "en");
    }
  }, 900_000);

  it("chooses between two finish-only refusals before using the Kingdom spare, then delivers the full game", async () => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    const hideId = "sweetworkshop-detectives-hide-1";
    const { gameId, failure, ungranted, wire, mail } = await deliveredProductionWorld("prod-final-art-finish-only", {
      finalArt: "finish-only", world: "kingdom",
    });
    expect(failure).toBeNull();
    expect(ungranted).toEqual([]);
    expect(wire.stats().errors).toEqual([]);
    expect(wire.reviewed(hideId).map(review => review.attempts)).toEqual([1, 2]);
    const row = await db.auditLog.findFirstOrThrow({ where: { entityId: gameId, action: FINAL_ART_CHOICE_ACTION } });
    expect(JSON.parse(row.metaJson!)).toMatchObject({ hideId, policy: PLAYER_ART_FINAL_CHOICE_V3,
      reason: "compare-primary-paints", attempts: 2 });
    expect(await db.targetVariantAsset.count({ where: {
      status: "GENERATED", targetInstance: { gameScene: { gameId } },
    } })).toBe(27);
    expect((await db.game.findUniqueOrThrow({ where: { id: gameId } })).status).toBe("DELIVERED");
    expect(mail.mock.calls.map(([message]) => (message as EmailMessage).tag)).toEqual(["game-ready"]);
  }, 900_000);

  it("delivers the revised Sweet Workshop spare with its own foreground, hint and tap", async () => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    state.spareSpots = "v3";
    const armRule = "reaching forearm must be fully hidden";
    let askedPainter = false, askedJudge = false;
    const { gameId, failure, ungranted, wire, mail } = await deliveredProductionWorld("prod-sweet-floor", {
      finalArt: "sweet-flour-pass", world: "kingdom", maxTurns: 190,
      observeCall: (_url, init) => {
        const body = init?.body;
        if (body instanceof FormData && String(body.get("prompt")).includes(armRule)) askedPainter = true;
        if (typeof body === "string" && body.includes(armRule) && body.includes("neighborsIntact")) askedJudge = true;
      },
    });
    expect({ failure, ungranted, errors: wire.stats().errors }).toEqual({ failure: null, ungranted: [], errors: [] });
    expect(wire.reviewed(FABRIC_FINAL_HIDE).map(review => review.attempts)).toEqual([1, 2, 3]);
    expect({ askedPainter, askedJudge }).toEqual({ askedPainter: true, askedJudge: true });
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    expect(game.status).toBe("DELIVERED");
    state.spareSpots = "v1";
    const placement = await resolveLocalPatchBoardsForGame(db, gameId, 13);
    const { choice, release } = placement.spares!.find(s => s.release.profile.hideId === FABRIC_FINAL_HIDE)!;
    expect(release.profile.placementId).toBe("sweetworkshop-v13-flour-floor-hide-2-v2");
    const row = await db.targetVariantAsset.findUniqueOrThrow({ where: { id: choice!.second.rowId } });
    expect(row).toMatchObject({ attempts: 3, status: "GENERATED" });
    expect(JSON.parse(row.judgeJson!)).toMatchObject({
      foreground: { hideId: FABRIC_FINAL_HIDE, version: "local-patch-foreground/v2" },
      authoredReturn: { sourcePlacement: { manifestSha256: release.sha256 } },
    });
    const config: GameConfig = JSON.parse(game.configJson!);
    expect(config.scenes.flatMap(scene => scene.targets)).toHaveLength(27);
    const target = config.scenes.find(s => s.slug === release.profile.boardId)?.targets.find(t => t.id === release.profile.targetId);
    expect(target?.sprite).toMatchObject({ rect: JSON.parse(row.rectJson!), hitRect: JSON.parse(row.hitRectJson!),
      anchor: JSON.parse(row.headAnchorJson!) });
    expect(target?.slots[0]?.hintZone).toEqual(spareSlot(release.profile).hintZone);
    expect(mail.mock.calls.map(([message]) => (message as EmailMessage).tag)).toEqual(["game-ready"]);
  }, 900_000);

  it.each(["journey", "kingdom", "kingdom-second", "kingdom-restored"] as const)(
    "publishes the signed v3 primary in %s", async scenario => {
      state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
      state.spareSpots = "v3";
      const restored = scenario === "kingdom-restored", second = scenario === "kingdom-second";
      const { gameId, failure, ungranted, wire, mail } = await deliveredProductionWorld("prod-primary-" + scenario, {
        world: scenario === "journey" ? "journey" : "kingdom",
        finalArt: restored ? "v3-restored" : second ? "v3-second" : "v3-first", maxTurns: 190,
      });
      expect({ failure, ungranted, errors: wire.stats().errors }).toEqual({ failure: null, ungranted: [], errors: [] });
      const live = await resolveLocalPatchBoardsForGame(db, gameId, 13);
      expect(live.completion).toBeTruthy();
      const rows = await db.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } } });
      expect(rows).toHaveLength(27);
      const { SWEET_BAKER } = await import("../../../../content/detectives/kingdom/sweet-workshop-v3");
      const { localPatchForegroundPublishable } = await import("../local-patch-publication-policy");
      for (const row of rows) {
        const receipt = JSON.parse(row.judgeJson!);
        expect(row.status).toBe("GENERATED");
        const baker = receipt.hide === SWEET_BAKER.hideId;
        expect(row.attempts, receipt.hide).toBe(baker && restored ? 3 : baker && second ? 2 : 1);
        if (!baker) continue;
        const proof = receipt.boardReview.dual;
        expect(proof.authoredReturn.sourcePlacement.manifestSha256).toBe(SWEET_BAKER.sha256);
        expect(receipt.foreground.imageSha256).toBe(proof.imageSha256);
        const binding = { gameId, sceneVersion: 13, variantId: row.id, hideId: receipt.hide, attempts: row.attempts,
          identitySha256: proof.identitySha256, identityAssetId: "unused", assetId: row.assetId!,
          judgeJson: row.judgeJson, geometrySha256: proof.geometrySha256, imageSha256: proof.imageSha256 };
        expect(await localPatchForegroundPublishable(db, binding)).toBe(true);
        expect(await localPatchForegroundPublishable(db, { ...binding, attempts: restored ? 1 : 3 })).toBe(false);
        expect(await localPatchForegroundPublishable(db, { ...binding, imageSha256: "0".repeat(64) })).toBe(false);
        expect(await localPatchForegroundPublishable(db, { ...binding,
          judgeJson: JSON.stringify({ ...receipt, foreground: undefined }) })).toBe(false);
        if (restored) {
          const saved = await db.auditLog.findFirstOrThrow({ where: { entityId: gameId, action: FINAL_ART_CHOICE_ACTION } });
          expect(JSON.parse(saved.metaJson!)).toMatchObject({ hideId: receipt.hide, selectedAttempt: 1, attempts: 3 });
          expect(await localPatchForegroundPublishable(db, { ...binding, identitySha256: "0".repeat(64) })).toBe(false);
        }
      }
      if (scenario !== "journey") expect(wire.reviewed(SWEET_BAKER.hideId).map(r => r.attempts))
        .toEqual(restored ? [1, 2, 3] : second ? [1, 2] : [1]);
      expect((await db.game.findUniqueOrThrow({ where: { id: gameId } })).status).toBe("DELIVERED");
      expect(mail.mock.calls.map(([message]) => (message as EmailMessage).tag)).toEqual(["game-ready"]);
    }, 900_000);

  it.each(["giza-compare", "giza-ranked-spare", "paris-ranked-spare", "sweet-ranked-spare"] as const)("authenticates the first paint at publication on %s", async scenario => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    const sweet = scenario === "sweet-ranked-spare";
    const special = sweet || scenario === "paris-ranked-spare";
    const hideId = sweet ? "sweetworkshop-detectives-hide-3" : scenario === "paris-ranked-spare" ? "paris-detectives-hide-1" : GIZA_FOOTWEAR_AUTHORING.hideId;
    let verifiedRanking = false;
    if (special) {
      state.spareSpots = "v3";
      // Exercise the real reader while paint 3 is still active, before the durable decision restores the primary.
      const publication = await import("../local-patch-dual-publication");
      const read = publication.allowedDualSubject;
      vi.spyOn(publication, "allowedDualSubject").mockImplementation(async (...args) => {
        const [tx, world, identity, proof, input, lean, single, claim] = args;
        if (claim && input.attempts === 1 && input.hideId === hideId && !verifiedRanking) {
          expect(await read(tx, world, identity, proof, input, lean, single)).toBe(false);
          expect(await read(tx, world, identity, proof, input, lean, single, "not-the-claim")).toBe(false);
          expect(await read(tx, world, identity, proof, { ...input, attempts: 2 }, lean, single, claim)).toBe(false);
          expect(await read(tx, world, identity, proof, { ...input, variantId: "different-row" }, lean, single, claim)).toBe(false);
          expect(await read(tx, world, identity, { ...proof, quality: { ...proof.quality, fingerprint: "0".repeat(64) } },
            input, lean, single, claim)).toBe(false);
          verifiedRanking = true;
        }
        return read(...args);
      });
    }
    const { gameId, failure, ungranted, wire, mail } = await deliveredProductionWorld("prod-" + scenario, {
      finalArt: scenario, world: sweet ? "kingdom" : "journey", maxTurns: 190,
    });
    expect(failure).toBeNull();
    expect(ungranted).toEqual([]);
    expect(wire.stats().errors).toEqual([]);
    const choice = await db.auditLog.findFirstOrThrow({ where: { entityId: gameId, action: FINAL_ART_CHOICE_ACTION } });
    const pair = scenario === "giza-compare";
    const decision = JSON.parse(choice.metaJson!);
    expect(decision).toMatchObject({ hideId, selectedAttempt: 1, attempts: pair ? 2 : 3,
      reason: pair ? "compare-primary-paints" : "spare-failed" });
    expect(decision.fabric).toBeUndefined();
    const shot = await db.auditLog.findMany({ where: { entityId: gameId, action: "local-patch:player-art-final-shot/v1" } });
    const original = shot.map(r => JSON.parse(r.metaJson!)).find(s => s.attempt === 1 && JSON.parse(s.judgeJson).hide === hideId);
    const receipt = JSON.parse(original.judgeJson);
    if (special) {
      const { QA_FLOWERS_SHA256 } = await import("../../../../content/detectives/spare-release");
      expect(verifiedRanking).toBe(true);
      expect(receipt.sourceBodyBirth).toBeUndefined();
      const { KINGDOM_FALLBACK_PLACEMENT_SHA256 } = await import("../../../../content/detectives/kingdom/fallback-placement-v1");
      expect(receipt.boardReview.dual.authoredReturn.sourcePlacement.manifestSha256).toBe(sweet ? KINGDOM_FALLBACK_PLACEMENT_SHA256 : QA_FLOWERS_SHA256);
      const placement = await resolveLocalPatchBoardsForGame(db, gameId, 13);
      const entry = placement.spares?.find(s => s.choice?.choiceSha256 === decision.spareChoiceSha256);
      expect(entry?.restoredPrimary).toBe(true);
      expect(entry?.choice?.first).toMatchObject({ rowId: decision.variantId, hideId, imageSha256: receipt.judgedSha256 });
      const row = await db.targetVariantAsset.findUniqueOrThrow({ where: { id: decision.variantId } });
      expect(row).toMatchObject({ status: "GENERATED", assetId: original.assetId, rectJson: original.rectJson, attempts: 3 });
    } else {
      expect(receipt.sourceBodyBirth.attempt).toBe(1);
      const { sourceBodyBirthPublicationAuthorized } = await import("../detectives-operational-policy");
      const binding = { gameId, variantId: decision.variantId, hideId, attempts: 1, sceneVersion: 13 };
      expect(await sourceBodyBirthPublicationAuthorized(db, { ...binding, judgeJson: original.judgeJson })).toBe(true);
      receipt.sourceBodyBirth.attempt = 2;
      expect(await sourceBodyBirthPublicationAuthorized(db, { ...binding, judgeJson: JSON.stringify(receipt) })).toBe(false);
    }
    expect((await db.game.findUniqueOrThrow({ where: { id: gameId } })).status).toBe("DELIVERED");
    expect(mail.mock.calls.map(([message]) => (message as EmailMessage).tag)).toEqual(["game-ready"]);
  }, 900_000);

  it.each(["fabric-remnant", "giza-sleeve"] as const)("resumes a paid last-hide hold by selecting the bound fabric shot and sends one ready mail with zero new provider calls (%s)", async scenario => {
    const sleeve = scenario === "giza-sleeve";
    const hide = sleeve ? GIZA_FOOTWEAR_AUTHORING.hideId : FABRIC_FINAL_HIDE;
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    const previousDecision = vi.spyOn(retainedReview, "readFinalPlayerArtFabric").mockReturnValue(null);
    let providerCalls = 0;
    const { ctx, gameId, failure, ungranted, wire, mail } = await deliveredProductionWorld("prod-parked-" + scenario, {
      finalArt: scenario, world: sleeve ? "journey" : "kingdom", maxTurns: 190, observeCall: () => { providerCalls++; },
    });
    previousDecision.mockRestore();
    expect(failure).toBeNull();
    expect(ungranted).toEqual([]);
    expect(wire.stats().errors).toEqual([]);
    const parked = await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
    expect(parked.lastError).toBe("NO_PATH SPARE_ALREADY_REJECTED " + hide);
    expect(await db.targetVariantAsset.count({ where: {
      status: "GENERATED", targetInstance: { gameScene: { gameId } },
    } })).toBe(26);
    if (sleeve) expect(await db.auditLog.count({ where: { entityId: gameId, action: "local-patch:published-by-policy" } })).toBe(26);
    expect(mail).not.toHaveBeenCalled();
    const ledgerBefore = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: boardWizardWorldId(gameId) } });
    const callsBefore = providerCalls;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(parked.updatedAt.getTime() + 65_000);
    expect((await scheduledRecoveryGames(ctx)).games).toContain(gameId);
    await runScheduledGeneration(ctx, gameId, 30_000, 270_000, true);
    expect((await scheduledRecoveryGames(ctx)).games).not.toContain(gameId);
    for (let turn = 0; turn < 4; turn++) {
      await runScheduledGeneration(ctx, gameId, 30_000, 270_000);
      vi.setSystemTime(Date.now() + 65_000);
    }
    const choice = await db.auditLog.findFirstOrThrow({ where: { entityId: gameId, action: FINAL_ART_CHOICE_ACTION } });
    const decision = JSON.parse(choice.metaJson!);
    expect(sleeve ? [1, 2] : [1]).toContain(decision.selectedAttempt);
    expect(decision).toMatchObject({ hideId: hide, reason: "spare-failed", fabric: {
      policy: PLAYER_ART_FINAL_FABRIC, originalVerdict: "fail", width: sleeve ? 7 : 73,
      height: sleeve ? 11 - decision.selectedAttempt : 55, imageSha256: wire.reviewed(hide)[decision.selectedAttempt - 1]!.imageSha256,
    } });
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    expect(game.status).toBe("DELIVERED");
    expect(JSON.parse(game.configJson!).scenes.flatMap((scene: { targets: unknown[] }) => scene.targets)).toHaveLength(27);
    expect(mail.mock.calls.map(([message]) => (message as EmailMessage).tag)).toEqual(["game-ready"]);
    expect(providerCalls).toBe(callsBefore);
    expect((await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId: boardWizardWorldId(gameId) } })).snapshotJson)
      .toBe(ledgerBefore.snapshotJson);
  }, 900_000);

  it.each(["giza-footwear", "giza-footwear-fail", "giza-footwear-transport", "giza-footwear-tokyo-fail"] as const)("settles the explicit paid-source case %s without repainting Giza", async scenario => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    const gizaReviewTransport = scenario === "giza-footwear-transport";
    const refused = scenario === "giza-footwear-fail", tokyoRefused = scenario === "giza-footwear-tokyo-fail";
    const protectedPaints: string[] = [];
    const { ctx, gameId, failure, ungranted, wire, mail, parkedFixture, footwearTiers } = await deliveredProductionWorld("prod-" + scenario, {
      finalArt: gizaReviewTransport ? "giza-footwear" : scenario, world: "journey", observedProductionHold: "available", maxTurns: 190, gizaReviewTransport,
      observeCall: (_url, init) => {
        if (!(init?.body instanceof FormData)) return;
        const prompt = init.body.get("prompt");
        if (typeof prompt === "string" && prompt.includes("Keep the board's left table leg")) protectedPaints.push(prompt);
      },
    });
    expect(failure).toBeNull();
    expect(ungranted).toEqual([]);
    expect(wire.stats().errors).toEqual([]);
    expect(parkedFixture).toBe(true);
    const job = () => db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
    const held = await job();
    expect(gizaFootwearHold(held), [held.status, held.currentStep, held.lastError].join(" ")).toBe(true);
    expect(await scheduledGizaFootwearGames(ctx)).toContain(gameId);
    expect(await retainedTokyoRefusal(gameId)).toBe(true);
    expect(wire.reviewed(pendingHide).map(review => review.attempts)).toEqual([1, 2]);
    const worldId = boardWizardWorldId(gameId);
    const budget = boardWizardBudgetOf(ctx);
    const placement = await resolveLocalPatchBoardsForGame(db, gameId, 13);
    const tokyoBefore = placement.spares?.find(spare => spare.release.profile.hideId === pendingHide);
    const tokyoSpare = tokyoBefore?.choice;
    expect(tokyoSpare).toBeTruthy();
    expect(tokyoBefore?.projected).toBeUndefined();
    expect(await db.targetVariantAsset.findUniqueOrThrow({ where: { id: tokyoSpare!.second.rowId } }))
      .toMatchObject({ status: "FAILED", attempts: 2 });
    expect(await budget.readRequest(worldId, tokyoSpare!.requestKey)).toBeNull();
    const before = await budget.audit(worldId);
    expect(before.unknownRequestKeys).toHaveLength(1);
    expect(before.pendingRequestKeys).toHaveLength(0);
    const beforeImageRequests = wire.stats().images, beforeReviewRequests = wire.stats().reviews;
    const gizaSiblings = ["giza-detectives-hide-1", "giza-detectives-hide-3"];
    const beforeSiblingReviews = gizaSiblings.map(hide => wire.reviewed(hide).length);
    if (scenario === "giza-footwear") {
      const unchanged = new Error("roll back the synthetic old render receipt");
      await expect(db.$transaction(async tx => {
        const { ownerId } = await tx.game.findUniqueOrThrow({ where: { id: gameId }, select: { ownerId: true } });
        await tx.fileBlob.create({ data: { key: retainedPurchaseKey(worldId, tokyoSpare!.requestKey),
          contentType: "application/json", data: Buffer.from("synthetic existing receipt") } });
        expect(await pinUnstartedTokyoSpareWindow(tx, { gameId, ownerId: ownerId!, identitySha256: tokyoSpare!.second.identitySha256,
          selected: tokyoBefore!.release, choice: tokyoSpare! })).toBe(false);
        expect(await tx.auditLog.count({ where: { action: TOKYO_SPARE_WINDOW_ACTION, entityId: gameId } })).toBe(0);
        throw unchanged;
      })).rejects.toBe(unchanged);
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(held.updatedAt.getTime() + 65_000);
    expect((await scheduledGenerationGames(ctx)).includes(gameId)).toBe(false);
    await runScheduledGeneration(ctx, gameId, 30_000, 270_000);
    expect((await job()).status).toBe("FAILED");
    expect(await budget.readRequest(worldId, tokyoSpare!.requestKey)).toBeNull();
    expect((await scheduledRecoveryGames(ctx)).games).toContain(gameId);
    await runScheduledGeneration(ctx, gameId, 30_000, 270_000, true);
    expect((await job()).status).toBe("QUEUED");
    const pinned = (await resolveLocalPatchBoardsForGame(db, gameId, 13)).spares?.find(spare => spare.release.profile.hideId === pendingHide);
    expect(pinned?.choice).toEqual(tokyoSpare);
    expect(pinned?.release.sha256).toBe(tokyoBefore!.release.sha256);
    expect(pinned?.projected?.sha256).not.toBe(pinned?.release.sha256);
    expect(pinned?.projected?.profile.replacement).toMatchObject({
      left: 1340, top: 1392, mask: { left: 289, top: 356, width: 186, height: 372 },
      returnRect: { left: 253, top: 320, width: 258, height: 444 },
    });
    expect(protectedPaints).toHaveLength(0);
    const staleBoard = placement.boards.find(item => item.board === "tokyo")!;
    const staleHide = staleBoard.hides.find(hide => hide.id === pendingHide)!;
    const staleRender = vi.fn<Parameters<typeof painting.runLocalPatchHide>[1]["render"]>(async () => { throw Error("old recipe bought again"); });
    await expect(painting.runLocalPatchHide(ctx, { render: staleRender, renderPolicySha256: "stale", fence: async () => {} },
      { gameId, board: staleBoard, hide: staleHide, finalRepair: true })).rejects.toThrow(/placement|return/i);
    expect(staleRender).not.toHaveBeenCalled();
    expect(await budget.readRequest(worldId, tokyoSpare!.requestKey)).toBeNull();
    expect(wire.stats().images).toBe(beforeImageRequests);
    expect(wire.stats().reviews).toBe(beforeReviewRequests);
    expect(await budget.audit(worldId)).toEqual(before);
    for (let turn = 0; turn < 36; turn++) {
      vi.setSystemTime(Date.now() + 65_000);
      await runScheduledGeneration(ctx, gameId, 30_000, 270_000);
      if ((await job()).status !== "QUEUED") break;
    }
    const proof = await db.auditLog.findFirstOrThrow({ where: { entityId: gameId, action: GIZA_FOOTWEAR_ACTION } });
    expect(JSON.parse(proof.metaJson!)).toMatchObject({ sourceAttempt: 2, attempts: 3, hideId: GIZA_FOOTWEAR_AUTHORING.hideId });
    expect(wire.reviewed(GIZA_FOOTWEAR_AUTHORING.hideId).map(r => r.attempts)).toEqual(gizaReviewTransport ? [1, 2, 3, 3, 3] : [1, 2, 3, 3]);
    expect(footwearTiers).toEqual(gizaReviewTransport ? ["flex", "default"] : ["flex"]);
    expect(gizaSiblings.map(hide => wire.reviewed(hide).length)).toEqual(beforeSiblingReviews);
    const after = await budget.audit(worldId);
    expect(after.unknownRequestKeys).toHaveLength(gizaReviewTransport ? 2 : 1);
    expect(after.unknownRequestKeys).toEqual(expect.arrayContaining(before.unknownRequestKeys));
    expect(after.overCapMicroUsd).toBe(0);
    expect(wire.stats().errors).toEqual([]);
    expect(wire.stats().reviews).toBe(beforeReviewRequests + (refused ? 1 : 2) + Number(gizaReviewTransport));
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    const corrected = pinned!.projected!;
    if (!refused) {
      expect(wire.reviewed(pendingHide).filter(r => r.attempts === 3)).toHaveLength(1);
      expect(wire.stats().images).toBe(beforeImageRequests + 1);
      expect(protectedPaints).toHaveLength(1);
      expect(protectedPaints[0]?.includes("Keep the existing blue-shirt boy's knee and the original hands exactly where they are.")).toBe(true);
      const third = await db.targetVariantAsset.findUniqueOrThrow({ where: { id: tokyoSpare!.second.rowId } });
      const reviewed = JSON.parse(third.judgeJson!);
      expect(third.attempts).toBe(3);
      expect(reviewed.authoredReturn.sourcePlacement.manifestSha256).toBe(corrected.sha256);
      expect(reviewed.spareChoiceSha256).toBe(tokyoSpare!.choiceSha256);
      expect(reviewed.foreground).toMatchObject({ hideId: pendingHide, version: "local-patch-foreground/v2" });
      expect(await budget.readRequest(worldId, tokyoSpare!.requestKey)).toMatchObject({ state: "settled" });
      if (tokyoRefused) {
        expect(third.status).toBe("FAILED");
        expect(reviewed.boardReview.dual.quality.raw).toContain("The shoes are complete and visible in RAW");
        expect((await job()).lastError).toBe("NO_PATH SPARE_ALREADY_REJECTED " + pendingHide);
        expect(game.configJson).toBeNull();
        expect(mail.mock.calls.some(([message]) => (message as EmailMessage).tag === "game-ready")).toBe(false);
      } else {
        expect(game.status).toBe("DELIVERED");
        const config: GameConfig = JSON.parse(game.configJson!);
        expect(config.scenes.flatMap(scene => scene.targets)).toHaveLength(27);
        const slot = spareSlot(corrected.profile), oldSlot = spareSlot(tokyoBefore!.release.profile);
        const published = config.scenes.find(scene => scene.slug === "tokyo")?.targets.find(target => target.id === "hide-3");
        expect(published?.sprite).toMatchObject({ kind: "image", rect: JSON.parse(third.rectJson!),
          hitRect: JSON.parse(third.hitRectJson!), anchor: JSON.parse(third.headAnchorJson!) });
        expect(published?.slots[0]?.hintZone).toEqual(slot.hintZone);
        expect(published?.slots[0]?.hintZone).not.toEqual(oldSlot.hintZone);
        const identityAssetId = (await db.game.findUniqueOrThrow({ where: { id: gameId },
          include: { childProfile: true } })).childProfile?.identityAssetId;
        expect(identityAssetId).toBeTruthy();
        const binding = { gameId, variantId: third.id, hideId: pendingHide, sceneVersion: 13, attempts: 3,
          identityAssetId: identityAssetId!, identitySha256: tokyoSpare!.second.identitySha256, assetId: third.assetId!,
          imageSha256: reviewed.judgedSha256, geometrySha256: localPatchPublicationGeometryHash(third), judgeJson: third.judgeJson };
        expect(await localPatchForegroundPublishable(db, binding)).toBe(true);
        expect(await localPatchForegroundPublishable(db, { ...binding,
          judgeJson: JSON.stringify({ ...reviewed, foreground: undefined }) })).toBe(false);
        expect(mail.mock.calls.map(([message]) => (message as EmailMessage).tag)).toEqual(["game-ready"]);
      }
      const auditBeforeReplay = await budget.audit(worldId);
      const callCounts = [wire.stats().images, wire.stats().reviews, mail.mock.calls.length];
      vi.setSystemTime(Date.now() + 65_000);
      await runScheduledGeneration(ctx, gameId, 30_000, 270_000);
      await runScheduledGeneration(ctx, gameId, 30_000, 270_000, true);
      expect(await budget.audit(worldId)).toEqual(auditBeforeReplay);
      expect([wire.stats().images, wire.stats().reviews, mail.mock.calls.length]).toEqual(callCounts);
      const rows = await db.auditLog.findMany({ where: { action: TOKYO_SPARE_WINDOW_ACTION, entityId: gameId } });
      expect(rows).toHaveLength(1);
      expect(JSON.parse(rows[0]!.metaJson!)).toMatchObject({ parentSha256: tokyoBefore!.release.sha256,
        projectedSha256: placementHash(corrected.profile), requestKey: tokyoSpare!.requestKey });
    } else {
      expect((await job()).lastError).toContain("GIZA_FOOTWEAR_REVIEW_REFUSED");
      expect(game.configJson).toBeNull();
      expect(wire.stats().images).toBe(beforeImageRequests);
      expect(mail.mock.calls.some(([message]) => (message as EmailMessage).tag === "game-ready")).toBe(false);
    }
  }, 900_000);

  it("finishes the independent Tokyo spare before parking the rejected Giza spare on new drafts", async () => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    state.spareSpots = "v3";
    const { gameId, ctx, wire, mail, failure, ungranted, parkedFixture } = await deliveredProductionWorld("prod-finish-independent", {
      finalArt: "giza-footwear", world: "journey", observedProductionHold: "available", maxTurns: 190, finishIndependent: true,
    });
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
    expect({ failure, ungranted, parkedFixture, errors: wire.stats().errors }).toEqual({
      failure: null, ungranted: [], parkedFixture: true, errors: [],
    });
    expect(gizaFootwearHold(job), [job.status, job.currentStep, job.lastError].join(" ")).toBe(true);
    state.spareSpots = "v1";
    expect(await scheduledGizaFootwearGames(ctx)).not.toContain(gameId);
    const placement = await resolveLocalPatchBoardsForGame(db, gameId, 13);
    expect(placement.completion).toBe("finish-independent-work/v1");
    const giza = placement.spares!.find(entry => entry.release.profile.hideId === GIZA_FOOTWEAR_AUTHORING.hideId)!;
    expect(giza.release.profile.placementId).toBe("giza-v13-camel-path-hide-2-v2");
    expect(giza.choice?.requestKey).toContain(":kneeling:render:3");
    const tokyo = placement.spares!.find(entry => entry.release.profile.hideId === pendingHide)!;
    expect(tokyo.projected).toBeUndefined();
    expect(tokyo.release.profile.placementId).toBe("tokyo-v13-toy-car-table-hide-3-v2");
    const budget = boardWizardBudgetOf(ctx);
    const worldId = boardWizardWorldId(gameId);
    for (const hideId of [GIZA_FOOTWEAR_AUTHORING.hideId, pendingHide]) {
      const spare = placement.spares!.find(entry => entry.release.profile.hideId === hideId)!.choice!;
      const row = await db.targetVariantAsset.findUniqueOrThrow({ where: { id: spare.second.rowId } });
      expect(row).toMatchObject({ attempts: 3, status: hideId === pendingHide ? "GENERATED" : "FAILED" });
      expect(wire.reviewed(hideId).map(review => review.attempts)).toEqual([1, 2, 3]);
      expect(await budget.readRequest(worldId, spare.requestKey)).toMatchObject({ state: "settled" });
    }
    expect((await budget.audit(worldId)).remainingMicroUsd).toBeGreaterThanOrEqual(0);
    expect((await db.game.findUniqueOrThrow({ where: { id: gameId } })).configJson).toBeNull();
    expect(mail.mock.calls.some(([message]) => (message as EmailMessage).tag === "game-ready")).toBe(false);
  }, 900_000);

  it("delivers both new spares with the camel path tap and hint without a recovery projection", async () => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    state.spareSpots = "v3";
    const { gameId, ctx, wire, mail, failure, ungranted } = await deliveredProductionWorld("prod-camel-path", {
      finalArt: "giza-footwear-spare-pass", world: "journey", observedProductionHold: "available", maxTurns: 190, finishIndependent: true,
    });
    expect({ failure, ungranted, errors: wire.stats().errors }).toEqual({ failure: null, ungranted: [], errors: [] });
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
    expect(game.status, [job.status, job.currentStep, job.lastError].join(" ")).toBe("DELIVERED");
    const config: GameConfig = JSON.parse(game.configJson!);
    expect(config.scenes.flatMap(scene => scene.targets)).toHaveLength(27);
    // The reader deployment must also resolve a delivered game after rollback.
    state.spareSpots = "v1";
    const placement = await resolveLocalPatchBoardsForGame(db, gameId, 13);
    const { childProfile } = await db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
    const budget = boardWizardBudgetOf(ctx);
    const worldId = boardWizardWorldId(gameId);
    for (const hideId of [GIZA_FOOTWEAR_AUTHORING.hideId, pendingHide]) {
      const { release, projected, choice } = placement.spares!.find(entry => entry.release.profile.hideId === hideId)!;
      expect(projected).toBeUndefined();
      const p = release.profile;
      expect(p.placementId).toBe(hideId === pendingHide ? "tokyo-v13-toy-car-table-hide-3-v2" : "giza-v13-camel-path-hide-2-v2");
      const row = await db.targetVariantAsset.findUniqueOrThrow({ where: { id: choice!.second.rowId } });
      expect(row).toMatchObject({ attempts: 3, status: "GENERATED" });
      const receipt = JSON.parse(row.judgeJson!);
      expect(receipt.authoredReturn.sourcePlacement.manifestSha256).toBe(release.sha256);
      expect(receipt.foreground).toMatchObject({ hideId, version: "local-patch-foreground/v2" });
      const binding = { gameId, variantId: row.id, hideId, sceneVersion: 13, attempts: 3,
        identityAssetId: childProfile!.identityAssetId!, identitySha256: choice!.second.identitySha256, assetId: row.assetId!,
        imageSha256: receipt.judgedSha256, geometrySha256: localPatchPublicationGeometryHash(row), judgeJson: row.judgeJson };
      expect(await localPatchForegroundPublishable(db, binding)).toBe(true);
      expect(await localPatchForegroundPublishable(db, { ...binding,
        judgeJson: JSON.stringify({ ...receipt, foreground: undefined }) })).toBe(false);
      expect(await localPatchForegroundPublishable(db, { ...binding, variantId: "unrelated-synthetic-row" })).toBe(false);
      const target = config.scenes.find(scene => scene.slug === p.boardId)?.targets.find(t => t.id === p.targetId);
      expect(target?.sprite).toMatchObject({ rect: JSON.parse(row.rectJson!), hitRect: JSON.parse(row.hitRectJson!),
        anchor: JSON.parse(row.headAnchorJson!) });
      expect(target?.slots[0]?.hintZone).toEqual(spareSlot(p).hintZone);
      expect(Object.values(p.replacement.hint)).toContain(target?.slots[0]?.hintText);
      expect(wire.reviewed(hideId).map(review => review.attempts)).toEqual([1, 2, 3]);
      expect(await budget.readRequest(worldId, choice!.requestKey)).toMatchObject({ state: "settled" });
    }
    expect((await budget.audit(worldId)).remainingMicroUsd).toBeGreaterThanOrEqual(0);
    expect(mail.mock.calls.filter(([message]) => (message as EmailMessage).tag === "game-ready")).toHaveLength(1);
  }, 900_000);

  it("keeps the fabric route reachable when a Giza hold has no footwear proof", async () => {
    const image = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } }).png().toBuffer();
    const { gameId } = await paidProduction("prod-giza-fabric-routing", image, "journey", true);
    await db.game.update({ where: { id: gameId }, data: { status: "TARGETS_GENERATING" } });
    const hold = await db.generationJob.upsert({ where: { id: "job_" + gameId }, create: { id: "job_" + gameId, gameId,
      status: "FAILED", currentStep: "local-patch:planner-no-path", lastError: "NO_PATH SPARE_ALREADY_REJECTED " + GIZA_FOOTWEAR_AUTHORING.hideId },
      update: { status: "FAILED", currentStep: "local-patch:planner-no-path", lastError: "NO_PATH SPARE_ALREADY_REJECTED " + GIZA_FOOTWEAR_AUTHORING.hideId } });
    const eligibleFabric = vi.spyOn(parkedArt, "scheduledParkedFinalArtGames").mockResolvedValue([gameId]);
    const recoverFabric = vi.spyOn(parkedArt, "resumeParkedFinalArt").mockResolvedValue(true);
    const ctx = { ...c, storage: new DbStorage(db) };
    expect((await scheduledRecoveryGames(ctx)).games).toContain(gameId);
    expect(eligibleFabric.mock.calls[0]?.[0] === ctx).toBe(true);
    await expect(runScheduledGeneration(ctx, gameId, 30_000, 270_000, true)).resolves.toMatchObject({ pending: true });
    expect(recoverFabric).toHaveBeenCalledOnce();
    expect(recoverFabric.mock.calls[0]?.[1]).toMatchObject({ gameId, lastError: hold.lastError, updatedAt: hold.updatedAt });
    expect(await db.auditLog.count({ where: { entityId: gameId, action: GIZA_FOOTWEAR_ACTION } })).toBe(0);
  });

  it.each(["identity-spare", "wrong-child-at-spare"] as const)("carries the second paint's confirmed identity correction into %s", async finalArt => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE;
    const paints: string[] = [];
    const { f, ctx, gameId, failure, ungranted, wire, mail } = await deliveredProductionWorld("prod-" + finalArt, {
      finalArt, world: "kingdom",
      observeCall: (_url, init) => {
        if (!(init?.body instanceof FormData)) return;
        const prompt = String(init.body.get("prompt"));
        if (prompt.includes(`for ${IDENTITY_SPARE_HIDE}.`)) paints.push(prompt);
      },
    });
    expect(failure).toBeNull();
    expect(ungranted).toEqual([]);
    expect(wire.stats().errors).toEqual([]);
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId }, include: { jobs: true } });
    const placement = await resolveLocalPatchBoardsForGame(db, gameId, 13);
    const selected = placement.spares?.find(entry => entry.release.profile.hideId === IDENTITY_SPARE_HIDE);
    expect(selected?.choice).toBeTruthy();
    expect(selected?.restoredPrimary).toBeFalsy();
    const choice = selected!.choice!;
    // Bind to the judge's actual inputs. Wrong-identity pictures need not be captured by final-art ranking.
    const reviewed = wire.reviewed(IDENTITY_SPARE_HIDE);
    expect(reviewed.map(c => c.attempts)).toEqual([1, 2, 3]);
    expect(new Set(reviewed.map(c => c.imageSha256)).size).toBe(3);
    expect(choice.first.imageSha256).toBe(reviewed[0]!.imageSha256);
    expect(choice.second.imageSha256).toBe(reviewed[1]!.imageSha256);
    expect(await readSpareIdentityCorrection(db, gameId, selected!.release, choice, choice.second.identitySha256)).toEqual({ imageSha256: reviewed[1]!.imageSha256,
      reviewFingerprint: choice.second.reviewFingerprint, codes: ["canonicalAgreement"],
      located: [`canonicalAgreement: ${SECOND_IDENTITY_DEFECT}`] });
    expect(paints).toHaveLength(3);
    expect(paints[1]).toContain(FIRST_IDENTITY_DEFECT);
    expect(paints[2]).toContain(SECOND_IDENTITY_DEFECT);
    expect(paints[2]).not.toContain(FIRST_IDENTITY_DEFECT);
    expect(paints[2]).toContain(selected!.release.profile.replacement.placement.support);
    const accepted = mail.mock.calls.filter(([message]) => (message as EmailMessage).tag === "game-ready");
    if (finalArt === "identity-spare") {
      expect(game.status).toBe("DELIVERED");
      expect(JSON.parse(game.configJson!).scenes.flatMap((scene: { targets: unknown[] }) => scene.targets)).toHaveLength(27);
      expect(accepted).toHaveLength(1);
      expect(await deleteGame(ctx, gameId, { type: "USER", id: f.userId }, f.userId)).toBe(true);
      expect(await db.auditLog.findFirst({ where: { entityType: "Game", entityId: gameId, action: SPARE_IDENTITY_CORRECTION } }))
        .toMatchObject({ metaJson: null });
    } else {
      expect(game.jobs[0]?.lastError).toBe(`NO_PATH SPARE_ALREADY_REJECTED ${IDENTITY_SPARE_HIDE}`);
      expect(isPlannerDelayed(game.status, game.jobs[0])).toBe(true);
      expect(game.configJson).toBeNull();
      expect(accepted).toHaveLength(0);
    }
  }, 900_000);

  it("deletes everything child-derived the engine wrote when the parent deletes a delivered production world", async () => {
    state.playerArtView = PLAYER_ART_FINAL_CHOICE;
    const { f, gameId, image, ctx, failure, blobsBefore } = await deliveredProductionWorld("prod-delete-run", { finalArt: "deliver" });
    expect(failure).toBeNull();
    expect((await db.game.findUniqueOrThrow({ where: { id: gameId } })).status).toBe("DELIVERED");
    // Fingerprints of the child, read before the deletion: the photo, the identity sheet and every shipped patch.
    const profile = await db.childProfile.findUniqueOrThrow({ where: { id: f.claim.childId } });
    const receipt = await identityGateReceiptOf(db, profile.identityAssetId!);
    const patches = (await db.targetVariantAsset.findMany({ where: { targetInstance: { gameScene: { gameId } } }, select: { judgeJson: true } }))
      .map(row => JSON.parse(row.judgeJson ?? "null")?.judgedSha256).filter((value): value is string => typeof value === "string");
    expect(patches.length).toBeGreaterThanOrEqual(27);
    const fingerprints = new Set([createHash("sha256").update(image).digest("hex"), receipt!.sheetSha256, receipt!.provenance.photoSha256, ...patches]);
    const written = (await db.fileBlob.findMany({ select: { key: true } })).map(b => b.key).filter(key => !blobsBefore.has(key));
    expect(written.length).toBeGreaterThan(27);

    // The ready-mail boundary fails closed. Rewound to READY (the mail not yet sent), it admits exactly the owner's mail.
    const delivered = await db.game.findUniqueOrThrow({ where: { id: gameId } });
    await db.game.update({ where: { id: gameId }, data: { status: "READY", deliveredAt: null } });
    const readyMail = (over: Partial<{ recipient: string; viaFallback: boolean }> = {}) => image26PublicationAllowed(ctx, db, gameId,
      { kind: "ready-mail", ownerId: f.userId, recipient: f.email, viaFallback: false, configJson: delivered.configJson!, ...over });
    expect(await readyMail()).toBe(true);
    expect(await readyMail({ viaFallback: true })).toBe(false);
    expect(await readyMail({ recipient: "someone-else@example.invalid" })).toBe(false);
    expect(await image26PublicationAllowed(ctx, db, gameId, { kind: "publish", ownerId: f.userId })).toBe(false);
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    expect(await readyMail()).toBe(false);
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    expect(await image26PublicationAllowed({ ...ctx, payment: { id: "mock" } } as unknown as Container, db, gameId,
      { kind: "ready-mail", ownerId: f.userId, recipient: f.email, viaFallback: false, configJson: delivered.configJson! })).toBe(false);
    const refund = await db.order.findFirstOrThrow({ where: { gameId, paymentStatus: "PAID" } });
    await db.order.update({ where: { id: refund.id }, data: { refundedAt: new Date() } });
    expect(await readyMail()).toBe(false);
    await db.order.update({ where: { id: refund.id }, data: { refundedAt: null } });
    expect(await readyMail()).toBe(true);
    await db.game.update({ where: { id: gameId }, data: { status: delivered.status, deliveredAt: delivered.deliveredAt } });

    const ownTargets = new Set((await db.targetInstance.findMany({ where: { gameScene: { gameId } }, select: { id: true } })).map(t => t.id));
    expect(ownTargets.size).toBe(27);
    const artAudits = { entityType: "Game", entityId: gameId, action: { in: [FINAL_ART_CHOICE_ACTION, FINAL_ART_SHOT_ACTION] } };
    const finalArtRecords = await db.auditLog.findMany({ where: artAudits });
    const selected = finalArtRecords.find(r => r.action === FINAL_ART_CHOICE_ACTION);
    expect(JSON.parse(selected?.metaJson ?? "null")).toMatchObject({
      policy: PLAYER_ART_FINAL_CHOICE, hideId: "amazon-detectives-hide-3", attempts: 2, reason: "compare-primary-paints",
    });
    expect(finalArtRecords.filter(r => r.action === FINAL_ART_SHOT_ACTION)).toHaveLength(2);
    expect(await deleteGame(ctx, gameId, { type: "USER", id: f.userId }, f.userId)).toBe(true);

    expect.soft(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ status: "DELETED", configJson: null });
    expect.soft((await db.fileBlob.findMany({ where: { key: { in: written } }, select: { key: true } })).map(b => b.key)).toEqual([]);
    expect.soft(await db.asset.findMany({ where: { ownerId: f.userId, status: { not: "DELETED" } }, select: { id: true, type: true } })).toEqual([]);
    expect.soft(await db.childProfile.findUniqueOrThrow({ where: { id: f.claim.childId } })).toMatchObject({
      identityAssetId: null, avatarAssetId: null, originalPhotoAssetId: null, photoCropJson: null });
    expect.soft(await db.targetVariantAsset.count({ where: { targetInstance: { gameScene: { gameId } },
      OR: [{ assetId: { not: null } }, { judgeJson: { not: null } }, { usageJson: { not: null } }, { rejectedAssetIdsJson: { not: null } }] } })).toBe(0);
    expect.soft(await db.shareLink.count({ where: { gameId, active: true } })).toBe(0);
    expect.soft(await db.auditLog.count({ where: { ...artAudits, metaJson: { not: null } } })).toBe(0);
    // No row anywhere still names the photo, the sheet or a patch by its bytes. The synthetic wire paints the same bytes
    // for every world, so a row of another game in this database (an earlier test's world) is not this world's.
    const tables = await db.$queryRawUnsafe<{ name: string }[]>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_prisma%' AND name <> 'FileBlob'");
    const assetOwners = new Map((await db.asset.findMany({ select: { id: true, ownerId: true } })).map(a => [a.id, a.ownerId]));
    // A budget ledger uses worldId instead of gameId. Include this game's ledger
    // and every unrecognized world in the privacy scan.
    const otherWorlds = new Set((await db.game.findMany({ where: { id: { not: gameId } }, select: { id: true } }))
      .map(other => boardWizardWorldId(other.id)));
    const foreign = (name: string, row: Record<string, unknown>) =>
      name === "TargetVariantAsset" ? !ownTargets.has(String(row.targetInstanceId))
      : name === "WorldBudgetLedger" ? otherWorlds.has(String(row.worldId))
      : row.entityType === "Game" ? row.entityId !== gameId
      : row.entityType === "Asset" ? assetOwners.has(String(row.entityId)) && assetOwners.get(String(row.entityId)) !== f.userId
      : typeof row.gameId === "string" ? row.gameId !== gameId
      : typeof row.ownerId === "string" ? row.ownerId !== f.userId : false;
    const hits: string[] = [];
    const pageSize = 24;
    for (const { name } of tables) {
      const table = name.replaceAll('"', '""');
      // Scan the same stable SQLite fixture without decoding an entire table's private metadata in one Prisma result.
      for (let offset = 0; ; offset += pageSize) {
        const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(
          `SELECT * FROM "${table}" ORDER BY rowid LIMIT ? OFFSET ?`, pageSize, offset);
        for (const row of rows) {
          if (foreign(name, row)) continue;
          const serialized = JSON.stringify(row, (_key, value) => typeof value === "bigint" ? String(value) : value instanceof Uint8Array ? null : value);
          for (const fingerprint of fingerprints) {
            if (serialized.includes(fingerprint)) hits.push(name + ":" + String(row.action ?? row.id ?? row.worldId ?? "?"));
          }
        }
        if (rows.length < pageSize) break;
      }
    }
    expect.soft([...new Set(hits)].sort()).toEqual([]);
  }, 900_000);

  it("pauses painting with a named hold, and spends nothing, while the authority is withdrawn; resumes when it returns", async () => {
    const image = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } }).png().toBuffer();
    const f = await paidProduction("prod-paint-withdrawn", image);
    const wire = syntheticImage26Wire(13);
    const send = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/chat/completions")) {
        const body = JSON.parse(String(init?.body));
        return Response.json({ model: body.model, usage: { prompt_tokens: 2000, completion_tokens: 400 },
          choices: [{ finish_reason: "stop", message: { content: softAnswer } }] }, { headers: { "x-request-id": "req_synthetic_prod_w" } });
      }
      return wire.send(url, init);
    });
    vi.stubGlobal("fetch", send);
    const forbidden = vi.fn(async () => { throw Error("Not in the production grant"); });
    const ctx = { ...c, payment: { id: "payplus" },
      avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }),
      backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live"),
      qualityBatch: { create: forbidden, retrieve: forbidden, results: forbidden, cancel: forbidden }, visualReview: { request: forbidden },
      secret: randomUUID(), email: { id: "resend", send: vi.fn() }, deliverWithProblems: false, autoApprove: false,
      alertEmails: [], financeEmails: [], emailFallbackTo: null, appUrl: "https://production.invalid",
      pinDualVisualReview: true, dualVisualReviewRelease: DUAL_VISUAL_REVIEW_V3, leanRelease: LOCAL_PATCH_LEAN_RELEASE,
      localPatchPainter: LOCAL_PATCH_SUNBURST_PAINTER, detectivesOperationalRelease: DETECTIVES_OPERATIONAL_RELEASE,
      explorersOperationalRelease: EXPLORERS_OPERATIONAL_RELEASE, worldCostRule: WORLD_COST_RULE } as unknown as Container;
    const turn = () => runScheduledGeneration(ctx, f.gameId, 30_000, 270_000, false);
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let i = 0; i < 6 && (await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).status !== "TARGETS_GENERATING"; i++) {
      await turn(); vi.setSystemTime(Date.now() + 65_000);
    }
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).status).toBe("TARGETS_GENERATING");
    const warn = vi.spyOn(console, "warn");
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    const sent = send.mock.calls.length, painted = wire.stats().images;
    for (let i = 0; i < 2; i++) { await turn(); vi.setSystemTime(Date.now() + 65_000); }
    expect(send).toHaveBeenCalledTimes(sent);
    expect(warn.mock.calls.some(([m]) => String(m).includes("production-authority-not-live"))).toBe(true);
    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).toMatchObject({ status: "TARGETS_GENERATING", configJson: null });
    expect((await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(f.gameId))).reservedMicroUsd).toBe(0);
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    await turn();
    vi.useRealTimers();
    expect(wire.stats().images).toBeGreaterThan(painted);
    expect(wire.stats().errors).toEqual([]);
    expect(await qaRows(f.gameId)).toBe(0);
  }, 300_000);
});

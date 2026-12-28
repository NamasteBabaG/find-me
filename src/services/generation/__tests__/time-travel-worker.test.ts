import { c, db, state } from "./image26-fixture";
import { installReleasedTimeTravel, pinTimeTravelDraft } from "../time-travel-bootstrap";
import { PLAYER_ART_FINAL_CHOICE_V3 } from "@/domain/generation/player-art-faults";
import { pinTimelineOption, sealSelectedSource } from "../time-travel-scope";
import { pinLocalPatchSourceFamily, localPatchSourceSelectionAllowed } from "../source-placement-release";
import { pinDetectiveSourceScope } from "../source-family-scope";
import { pinBoardSpareRelease } from "../board-spare-release";
import { timelineForSale } from "../../../../content/time-travel/registry";
import { resolveLocalPatchBoardsForGame, sourcePlacementReleaseOf } from "../source-placement-release";
import { nativeDetailPaintDirection, nativeDetailReviewDirection } from "@/domain/generation/native-detail";
import { TIME_RENDER } from "@/domain/generation/time-render";
import { sourcePlacementCanonical } from "@/domain/scene/source-placement-release";
import { timelineId } from "../time-travel-runtime";
import { timeEntry } from "../../../../content/time-travel/registry";
import { expect, it, afterEach, vi } from "vitest";
import * as subjectGuard from "../local-patch-subject-review";
import * as paid from "../paid-operation";
import { GenerationPaused } from "../board-conditioned-wizard";
import { ImageCapacityRefusal } from "@/domain/generation/image-capacity";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import * as enrollment from "../image26-enrollment";
import { sourcePlacementSha256 as hash } from "@/domain/scene/source-placement-release";
import { deleteGame } from "../../game.service";
import { retainedPurchaseKey } from "@/infra/db/prisma-retained-purchase-store";
import { BOARD_SPARE_CHOICE, readSpareChoices } from "../spare-choice";
import * as claims from "../spare-choice";
import { LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION } from "../local-patch-prompt";
import { foregroundRecord } from "../local-patch-foreground";
import { localPatchForegroundPublishable, type LocalPatchPublicationBinding } from "../local-patch-publication-policy";
import { seedApprovedGame } from "./local-patch-fixtures";
import { pinIdentitySourceRelease, readPlayerArtReviewPin } from "../identity-source-release";
import { pinVisualReviewRelease, DUAL_VISUAL_REVIEW_V3 } from "../visual-review-release";
import { pinLeanRelease, LOCAL_PATCH_LEAN_RELEASE } from "../lean-release";
import { pinLocalPatchPainter, LOCAL_PATCH_SUNBURST_PAINTER } from "../painter-release";
import { pinWorldCostRule, WORLD_COST_RULE } from "../world-cost-rule";
import { pinExplorersOperationalPolicy } from "../explorers-operational-policy";
import { DETECTIVES_OPERATIONAL_RELEASE } from "@/domain/generation/detectives-operational-policy";
import { EXPLORERS_OPERATIONAL_RELEASE } from "@/domain/generation/explorers-operational-policy";
import { pinPaintWidth } from "../paint-width-release";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { sha256Bytes } from "../fixed-sprite";
import { OpenAiBackgroundReviews } from "@/infra/generation/openai-background-review";
import { syntheticImage26Wire } from "./image26-complete-wire";
import { CHILD_PROVIDER_GRANT } from "@/domain/generation/child-provider-grant";
import { OpenAiAvatarProvider } from "@/infra/generation/openai";
import { IMAGE26 } from "@/domain/generation/planner/image26";
import { scheduledGenerationGames, runScheduledGeneration, scheduledRecoveryGames } from "../queue";
import type { Container } from "../../container";
import { GameConfigSchema } from "@/domain/game/config";
import { afterplay } from "@/domain/game/afterplay";
import { adoptFinds, emptyProgress } from "@/domain/game/progress";
import { spareSlot } from "@/domain/scene/spare-placement";
import { contains } from "@/domain/adventure/content";

type Level = "explorers" | "detectives";
const outages = ["busy", "server", "timeout", "restart", "dropped"] as const;
type Outage = (typeof outages)[number];

// The synthetic provider keeps its own request log across worker instances.
// Losing a client acknowledgement must not erase a request already accepted.
function interruptedWire(wire: ReturnType<typeof syntheticImage26Wire>, mode: Outage | undefined) {
  const accepted = new Set<string>();
  let duplicates = 0,
    posts = 0,
    reads = 0,
    injected = 0,
    first = "";
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (init?.method === "POST" && path === "/v1/responses") {
      posts++;
      if (posts === 1 && mode === "busy") {
        injected++;
        return Response.json(
          { error: { type: "tokens", code: "rate_limit_exceeded", message: "Synthetic capacity" } },
          { status: 429 },
        );
      }
      const digest = sha256Bytes(Buffer.from(String(init.body)));
      if (accepted.has(digest)) duplicates++;
      accepted.add(digest);
      const result = await wire.send(url, init);
      if (!first) {
        first = (await result.clone().json()).id;
        if (mode === "timeout") {
          injected++;
          throw new DOMException("Synthetic acknowledgement timeout", "TimeoutError");
        }
      }
      return result;
    }
    if (first && path === "/v1/responses/" + first && init?.method === "GET") {
      reads++;
      if (mode === "server") {
        injected = 1;
        return Response.json({
          id: first,
          status: "failed",
          model: "gpt-6.1-sol",
          service_tier: "flex",
          usage: null,
          output: [],
          error: { code: "server_error", message: "Synthetic server failure" },
        });
      }
      const response = await wire.send(url, init);
      if (mode === "dropped" && reads === 1) {
        const reply = await response.json();
        if (reply.status !== "completed") throw Error("expected completed provider result");
        injected++;
        throw Error("Synthetic collector lost result before persistence");
      }
      return response;
    }
    return wire.send(url, init);
  };
  return { send, stats: () => ({ posts, accepted: accepted.size, reads, duplicates, injected }) };
}

// Derive the before-set independently from the bytes written and the ledger.
// Enumerating current catalogs here could hide the exact leak under test.
async function proveParentDeletion(ctx: Container, gameId: string, before: ReadonlySet<string>, disable: boolean) {
  const game = await db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
  const owner = game.ownerId,
    child = game.childProfile;
  if (game.status !== "DELIVERED" || !owner || !child?.identityAssetId) throw Error("missing delivered identity");
  const identity = await db.asset.findUniqueOrThrow({ where: { id: child.identityAssetId } });
  const worldId = boardWizardWorldId(gameId);
  const ledger = await db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } });
  const requests = (JSON.parse(ledger.snapshotJson).requests as { requestKey: string }[]).map((r) => r.requestKey);
  const written = (await db.fileBlob.findMany({ select: { key: true } })).map((b) => b.key).filter((k) => !before.has(k));
  expect(written).toContain(identity.storagePath);
  const answers = requests
    .filter((key) => key.startsWith("self-repair:board:time-"))
    .map((key) => retainedPurchaseKey(worldId, key));
  expect(answers.length).toBeGreaterThanOrEqual(27);
  expect(answers.every((key) => written.includes(key))).toBe(true);
  const variants = { targetInstance: { gameScene: { gameId } } };
  const images = await db.targetVariantAsset.findMany({
    where: { ...variants, variant: "A" },
    select: { attempts: true, assetId: true },
  });
  expect(images).toHaveLength(27);
  expect(images.filter((v) => v.attempts === 3)).toHaveLength(9);
  const paths = await db.asset.findMany({
    where: { id: { in: images.map((v) => v.assetId!) } },
    select: { storagePath: true },
  });
  expect(paths).toHaveLength(27);
  expect(paths.every((p) => written.includes(p.storagePath))).toBe(true);
  const claims = { entityType: "Game", entityId: gameId, action: BOARD_SPARE_CHOICE, metaJson: { not: null } };
  expect(await db.auditLog.count({ where: claims })).toBe(9);

  if (disable) {
    vi.stubEnv("TIME_TRAVEL_OFFER", undefined);
    expect(timelineForSale()).toBe(false);
    expect(timeEntry(13)).toBeDefined();
  }
  expect(await deleteGame(ctx, gameId, { type: "USER", id: "different-owner" }, "different-owner")).toBe(false);
  expect(await db.fileBlob.count({ where: { key: { in: written } } })).toBe(written.length);
  expect(await deleteGame(ctx, gameId, { type: "USER", id: owner }, owner)).toBe(true);
  expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ status: "DELETED", configJson: null });
  expect(await db.childProfile.findUniqueOrThrow({ where: { id: child.id } })).toMatchObject({
    identityAssetId: null,
    avatarAssetId: null,
    originalPhotoAssetId: null,
    photoCropJson: null,
  });
  expect(await db.asset.count({ where: { ownerId: owner, status: { not: "DELETED" } } })).toBe(0);
  expect(
    await db.targetVariantAsset.count({
      where: {
        ...variants,
        OR: [
          { assetId: { not: null } },
          { judgeJson: { not: null } },
          { usageJson: { not: null } },
          { rejectedAssetIdsJson: { not: null } },
        ],
      },
    }),
  ).toBe(0);
  expect(await db.auditLog.count({ where: claims })).toBe(0);
  expect(await db.shareLink.count({ where: { gameId, active: true } })).toBe(0);
  expect(await db.fileBlob.count({ where: { key: { in: answers } } })).toBe(0);
  expect(await db.fileBlob.count({ where: { key: identity.storagePath } })).toBe(0);
  const after = new Set((await db.fileBlob.findMany({ select: { key: true } })).map((b) => b.key));
  expect(after).toEqual(before);
  expect(await db.worldBudgetLedger.count({ where: { worldId } })).toBe(1);
  console.log("Time deletion", {
    disabled: disable,
    answers: answers.length,
    blobs: written.length,
    remaining: after.size - before.size,
  });
}

type Run = "clean" | "spares" | "deleteoff" | "refused" | "guard-spares" | "guard-server" | "guard-waits" | Outage;
function register(level: Level) {
  vi.stubEnv("TIME_TRAVEL_OFFER", "v1");
  installReleasedTimeTravel();
  return timeEntry(level === "explorers" ? 12 : 13)!;
}

async function start(level: Level, run: Run | "binding" | "seal") {
  // New style on all three paint paths. Other runs keep the legacy recipe.
  vi.stubEnv("TIME_TRAVEL_RENDER", run === "spares" ? "modelled-v1" : undefined);
  const gameId = "time-" + level + "-" + run;
  const { family, pin } = register(level);
  const boards = family.boards;
  const version = pin.sceneVersion;
  state.production = true;
  state.face = true;
  vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
  state.dailyLimit = 15000;
  state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
  state.spareSpots = "v3";
  state.paintWidth = "3";
  const explorer = level === "explorers";
  const seeded = await seedApprovedGame(c, db, {
    gameId,
    approved: false,
    styleVersion: "local-patch-world-v1",
    status: "DRAFT",
    withJob: false,
    scenes: boards.map((board) => ({ slug: board.board, version })),
  });
  await db.game.update({ where: { id: gameId }, data: { searchLevel: level } });
  state.testers.push(seeded.email);
  await db.childProfile.update({
    where: { id: "chl-" + gameId },
    data: { originalPhotoAssetId: null, identityAssetId: null },
  });
  await db.$transaction(async (tx) => {
    await pinVisualReviewRelease(tx, gameId, DUAL_VISUAL_REVIEW_V3);
    await pinLeanRelease(tx, gameId, LOCAL_PATCH_LEAN_RELEASE);
    await pinLocalPatchPainter(tx, gameId, LOCAL_PATCH_SUNBURST_PAINTER);
    await pinIdentitySourceRelease(tx, gameId);
    expect((await readPlayerArtReviewPin(tx, gameId))?.context).toBe(PLAYER_ART_FINAL_CHOICE_V3);
    await pinPaintWidth(tx, gameId);
    await pinBoardSpareRelease(tx, gameId, level);
    if (explorer) {
      await pinLocalPatchSourceFamily(tx, gameId, { sceneVersion: version, searchLevel: level });
      await pinExplorersOperationalPolicy(tx, gameId, EXPLORERS_OPERATIONAL_RELEASE, c.storage.id);
    } else await pinDetectiveSourceScope(tx, gameId, DETECTIVES_OPERATIONAL_RELEASE, c.storage.id);
    await pinWorldCostRule(tx, gameId, WORLD_COST_RULE);
    const scenes = await tx.gameScene.findMany({ where: { gameId } });
    expect(
      await localPatchSourceSelectionAllowed(tx, { id: gameId, styleVersion: "local-patch-world-v1" }, level, scenes),
    ).toBe(false);
    await pinTimelineOption(tx, gameId, version);
    vi.stubEnv("TIME_TRAVEL_RENDER", undefined); // rollback between draft and checkout
    expect(
      await localPatchSourceSelectionAllowed(tx, { id: gameId, styleVersion: "local-patch-world-v1" }, level, scenes),
    ).toBe(true);
  });
  const image = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } })
    .png()
    .toBuffer();
  const f = { ...seeded, claim: { photoAssetId: "ast-photo-" + gameId, childId: "chl-" + gameId } };
  const face = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
  await db.childProfile.update({ where: { id: "chl-" + gameId }, data: { originalPhotoAssetId: "ast-photo-" + gameId } });
  await db.asset.delete({ where: { id: "ast-sheet-" + gameId } });
  await db.fileBlob.delete({ where: { key: "private/sheet-" + gameId + ".png" } });
  await db.fileBlob.update({ where: { key: "private/photo-" + f.gameId + ".jpg" }, data: { data: new Uint8Array(image) } });
  await db.asset.update({ where: { id: f.claim.photoAssetId }, data: { bytes: image.length } });
  await db.childProfile.update({ where: { id: f.claim.childId }, data: { photoCropJson: JSON.stringify(face) } });
  await db.game.update({ where: { id: gameId }, data: { status: "PACKAGE_SELECTED" } });
  await db.$transaction(async (tx) => {
    await sealSelectedSource(tx, gameId, await tx.gameScene.findMany({ where: { gameId } }));
    await enrollment.sealImage26(tx, gameId, "payplus");
  });
  const order = (id: string, status: "FAILED" | "PAID") =>
    db.order.create({
      data: {
        id: "ord-" + id + "-" + f.gameId,
        gameId: f.gameId,
        userId: f.userId,
        provider: "payplus",
        packageTier: "ONE_WORLD",
        paymentStatus: status,
        amountAgorot: 2900,
        ...(status === "PAID" ? { paidAt: new Date(), providerPaymentId: "pp-sale-" + f.gameId } : {}),
        events: {
          create: {
            id: "evt-" + id + "-" + f.gameId,
            provider: "payplus",
            providerEventId: "pp-" + id + "-" + f.gameId,
            kind: status,
            payloadJson: "{}",
          },
        },
      },
    });
  await order("declined", "FAILED");
  await order("paid", "PAID");
  await db.game.update({ where: { id: f.gameId }, data: { status: "PAID", paidAt: new Date() } });
  // A sale switch must never strand an order that was already paid.
  if (run === "deleteoff" || run === "restart") vi.stubEnv("TIME_TRAVEL_OFFER", undefined);
  return { family, pin, gameId };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
it("refuses a re-pin after payment, a mixed selection, modified spare catalog and substituted birth authority", async () => {
  const { gameId, pin } = await start("explorers", "seal");
  await expect(db.$transaction((tx) => pinTimeTravelDraft(tx, gameId, 12))).rejects.toThrow(/fresh local draft/);
  const selection = await db.gameScene.findFirstOrThrow({ where: { gameId } });
  const scene = { where: { id: selection.id } };
  await db.gameScene.update({ ...scene, data: { sceneVersion: 13 } });
  await expect(resolveLocalPatchBoardsForGame(db, gameId, 12)).rejects.toThrow(/selection/);
  await db.gameScene.update({ ...scene, data: { sceneVersion: pin.sceneVersion } });
  const where = { id: timelineId(gameId) };
  const { metaJson } = await db.auditLog.findUniqueOrThrow({ where });
  vi.stubEnv("TIME_TRAVEL_RENDER", "modelled-v1");
  const changed = JSON.parse(metaJson!);
  expect(changed.render).toBeUndefined();
  // A canonical recipe for a new game is still invalid for this old draft.
  await db.auditLog.update({ where, data: { metaJson: sourcePlacementCanonical({ ...changed, render: TIME_RENDER }) } });
  await expect(sourcePlacementReleaseOf(db, gameId)).rejects.toThrow(/authority/);
  changed.sparesSha256 = hash("another");
  await db.auditLog.update({ where, data: { metaJson: JSON.stringify(changed) } });
  await expect(sourcePlacementReleaseOf(db, gameId)).rejects.toThrow(/mismatched/);
  await db.auditLog.update({ where, data: { metaJson } });
  vi.stubEnv("TIME_TRAVEL_OFFER", undefined);
  expect(await sourcePlacementReleaseOf(db, gameId)).toMatchObject({ worldSlug: "time-travel" });
  await db.auditLog.update({ where: { id: "aud_timeline_scope_" + gameId }, data: { metaJson: "{}" } });
  await expect(sourcePlacementReleaseOf(db, gameId)).rejects.toThrow(/authority/);
});
for (const level of ["explorers", "detectives"] as const)
  for (const run of [
    "clean",
    "spares",
    "refused",
    ...outages,
    ...(level === "detectives" ? (["deleteoff", "guard-spares", "guard-server", "guard-waits"] as const) : []),
  ] as const)
    it(
      "time worker " + level + " " + run,
      async () => {
        const spareRun = run === "spares" || run === "deleteoff" || run === "guard-spares";
        const before = spareRun ? new Set((await db.fileBlob.findMany({ select: { key: true } })).map((b) => b.key)) : null;
        const { gameId, pin, family } = await start(level, run);
        const outage = run === "guard-server" ? "server" : outages.find((entry) => entry === run);
        const guardCase = run === "guard-spares" || run === "guard-server";
        let checks = 0;
        if (guardCase) {
          const realGuard = subjectGuard.productionPaintGuard;
          vi.spyOn(subjectGuard, "productionPaintGuard").mockImplementation(async (...args) => {
            const check = await realGuard(...args);
            return async capture => {
              await check(capture);
              if (args[2].requestKey === "time-turtle-island-detectives-hide-1:crouching:render:1" && ++checks === 1)
                throw Object.assign(new Error("synthetic transaction conflict before send"), { code: "P2034" });
            };
          });
        }
        const waitKeys = new Map<string, number>();
        let windows = 0, waitStart = 0, resumedAt = 0;
        if (run === "guard-waits") {
          // Simulate the window closing after reserve (or after a claimed retry)
          // without changing the time seen by other hides in the same turn.
          const buy = paid.purchaseOnce;
          let lastKey: string | undefined;
          vi.spyOn(paid, "purchaseOnce").mockImplementation((deps, input) => {
            if (!input.imageCapacity || !input.dispatchWindow || windows === 3 ||
                input.requestKey !== (lastKey ??= input.requestKey)) return buy(deps, input);
            const window = input.dispatchWindow;
            let observed = false;
            return buy(deps, { ...input, dispatchWindow: { ...window, get deadlineAt() {
              if (!observed) { observed = true; return window.deadlineAt; }
              windows++;
              return Date.now();
            } } });
          });
          const gate = subjectGuard.productionPaintGuard;
          vi.spyOn(subjectGuard, "productionPaintGuard").mockImplementation(async (...args) => {
            const check = await gate(...args);
            return async capture => {
              await check(capture);
              const key = args[2].requestKey;
              const n = waitKeys.get(key) ?? 0;
              waitKeys.set(key, n + 1);
              const slot = [...waitKeys.keys()].indexOf(key);
              if (slot === 0) {
                waitStart ||= Date.now();
                // Same signal as deferUnsentPaint while a sibling's charge is being proved.
                if (Date.now() - waitStart < 600_000) throw new ImageCapacityRefusal(0);
                resumedAt = Date.now();
              }
              if (slot === 1 && n < 3) throw new GenerationPaused("daily-ceiling");
              if (slot === 2 && n < 3) throw new GenerationPaused("kill-switch");
              if (slot === 3 && n < 3) throw new GenerationPaused("production-authority");
              if (slot === 4 && n < 3) throw Object.assign(Error("synthetic admission"), { code: "P2024" });
            };
          });
        }
        const clean = run === "clean" || run === "guard-waits";
        const refused = family.boards.flatMap((b, i) =>
          clean || outage ? [] : spareRun ? [b.hides[i % 3]!.id] : b.hides.map((h) => h.id),
        );
        const wire = syntheticImage26Wire(pin.sceneVersion, [], 2, false, undefined, undefined, {
          imageLimit: run === "refused" ? 64 : spareRun ? 46 : 28,
          bodyRefusals: new Map(refused.map((id) => [id, run === "refused" ? 3 : 2])),
        });
        const incident = interruptedWire(wire, outage);
        const native = { paints: 0, reviews: 0, conflicts: 0 };
        const styles = { sheets: 0, judges: 0, paints: 0, reviews: 0 };
        const verifiedSend: typeof fetch = async (url, init) => {
          const body = init?.body;
          if (init?.method === "POST") {
            const form = body instanceof FormData;
            const key = form ? body.get("quality") === "medium" ? "sheets" : "paints" :
              String(url).endsWith("/responses") ? "reviews" : "judges";
            const text = form ? String(body.get("prompt")) : String(body);
            if (text.includes("TIME TRAVEL (modelled-v1)")) styles[key]++;
            if (run === "spares") {
              // Inspect the final transport, including guidance appended after the base recipe.
              if (key === "paints" && text.includes(nativeDetailPaintDirection(TIME_RENDER))) native.paints++;
              if (key === "reviews" && text.includes(JSON.stringify(nativeDetailReviewDirection(TIME_RENDER)).slice(1, -1))) native.reviews++;
              if (/micro-hairs|grouped painted shapes|matte planes|group the paint and hair strokes|matte paint shapes/i.test(text)) native.conflicts++;
            }
          }
          return incident.send(url, init);
        };
        vi.stubGlobal("fetch", verifiedSend);
        const forbidden = vi.fn(async () => {
          throw Error("Not in the production grant");
        });
        const mail = vi.fn(async (_message: unknown) => ({ id: "synthetic-mail-receipt" }));
        const newWorker = () =>
          ({
            ...c,
            payment: { id: "payplus" },
            avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }),
            backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live"),
            // Anthropic is not in the grant: neither the batch channel nor the plain-fetch visual review may be reached.
            qualityBatch: { create: forbidden, retrieve: forbidden, results: forbidden, cancel: forbidden },
            visualReview: { request: forbidden },
            secret: randomUUID(),
            email: { id: "resend", send: mail },
            deliverWithProblems: false,
            autoApprove: false,
            alertEmails: [],
            financeEmails: [],
            emailFallbackTo: null,
            appUrl: "https://production.invalid",
            pinDualVisualReview: true,
            dualVisualReviewRelease: DUAL_VISUAL_REVIEW_V3,
            leanRelease: LOCAL_PATCH_LEAN_RELEASE,
            localPatchPainter: LOCAL_PATCH_SUNBURST_PAINTER,
            detectivesOperationalRelease: DETECTIVES_OPERATIONAL_RELEASE,
            explorersOperationalRelease: EXPLORERS_OPERATIONAL_RELEASE,
            worldCostRule: WORLD_COST_RULE,
          }) as unknown as Container;
        let ctx = newWorker(),
          restarted = false;
        vi.useFakeTimers({ toFake: ["Date"] });
        let idle = 0;
        for (let turn = 0; turn < 112; turn++) {
          const generation = await scheduledGenerationGames(ctx);
          const discovery = await scheduledRecoveryGames(ctx);
          if (discovery.discoveryFailed) throw Error("recovery discovery failed");
          const recovery = discovery.games;
          if (generation.includes(gameId) || recovery.includes(gameId)) {
            idle = 0;
            await runScheduledGeneration(ctx, gameId, 30000, 270000, !generation.includes(gameId));
            if (outage === "restart" && !restarted && wire.stats().reviews > 0) {
              expect(wire.stats().reviews).toBeLessThan(27);
              await db.$disconnect();
              ctx = newWorker();
              restarted = true;
              vi.setSystemTime(Date.now() + 360_000);
            }
          } else if (++idle > (outage === "server" || outage === "timeout" ? 15 : 3)) {
            if (outage) {
              const held = await db.generationJob.findUnique({ where: { id: "job_" + gameId } });
              if (held?.nextEligibleAt && held.nextEligibleAt.getTime() > Date.now() && idle < 10) {
                vi.setSystemTime(held.nextEligibleAt.getTime() + 1);
                continue;
              }
              console.log(
                "Idle hold",
                held?.currentStep,
                held?.lastError,
                (await (await import("../structured-parked-wake")).structuredHoldKeys26(ctx, gameId))?.length,
                (await (await import("../local-patch-parked-wake")).nextParkedWake(ctx, Date.now(), gameId))?.attempt,
              );
            }
            break;
          }
          if (
            (await db.game.findUniqueOrThrow({ where: { id: gameId } })).status === "DELIVERED" ||
            wire.stats().errors.length
          )
            break;
          vi.setSystemTime(Date.now() + 65_000);
        }
        vi.useRealTimers();
        const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
        const job = await db.generationJob.findUnique({ where: { id: "job_" + gameId } });
        const rows = await db.targetVariantAsset.findMany({
          where: { variant: "A", targetInstance: { gameScene: { gameId } } },
          include: { targetInstance: { include: { gameScene: true } } },
        });
        const selections = await readSpareChoices(db, gameId, family.spares);
        const budget = await boardWizardBudgetOf(ctx).audit(boardWizardWorldId(gameId));
        const ready = mail.mock.calls.filter(([message]) => (message as { tag?: string }).tag === "game-ready");
        const stats = wire.stats();
        if (run === "spares") {
          expect(styles).toMatchObject({ sheets: 1, judges: 1, paints: 45 });
          expect(styles.reviews).toBeGreaterThanOrEqual(45);
          expect(native).toEqual({ paints: styles.paints, reviews: styles.reviews, conflicts: 0 });
        }
        console.log(
          "Time worker result",
          JSON.stringify({
            level,
            run,
            status: game.status,
            job: job?.status,
            reason: job?.lastError,
            step: job?.currentStep,
            spares: selections.size,
            approved: rows.filter((v) => v.status === "GENERATED").length,
            attempts: rows.reduce((a, r) => a + r.attempts, 0),
            ready: ready.length,
            ...stats,
            ...incident.stats(),
            restarted,
            pending: budget.pendingRequestKeys.length,
            unknown: budget.unknownRequestKeys.length,
          }),
        );
        if (guardCase) expect(checks).toBe(2);
        if (run === "guard-waits") {
          expect(windows).toBe(3);
          expect(resumedAt - waitStart).toBeGreaterThanOrEqual(600_000);
          expect([...waitKeys.values()].slice(1, 5)).toEqual([4, 4, 4, 4]);
        }
        expect(stats.errors).toEqual([]);
        expect(forbidden).not.toHaveBeenCalled();
        expect(stats.portraits).toBe(1);
        expect(stats.portraitChecks).toBe(1);
        expect(budget.pendingRequestKeys).toEqual([]);
        const replay = outage === "timeout" || outage === "server";
        const observed = incident.stats();
        if (outage) {
          expect(observed.duplicates).toBe(0);
          expect(observed.accepted).toBe(stats.reviews);
          expect(observed.posts).toBe(observed.accepted + (outage === "busy" ? 1 : 0));
          expect(outage === "restart" ? Number(restarted) : observed.injected).toBe(1);
          if (outage === "dropped") expect(observed.reads).toBeGreaterThanOrEqual(2);
          if (replay) {
            expect(budget.unknownRequestKeys).toHaveLength(1);
            expect(budget.reservedMicroUsd).toBeGreaterThan(0);
          }
        }
        if (!replay) expect(budget.unknownRequestKeys).toEqual([]);
        expect(budget.overCapMicroUsd).toBe(0);
        if (outage === "timeout") {
          // The first POST may be billable. Keep it in full through the sole new question.
          const key = budget.unknownRequestKeys[0]!;
          const held = await boardWizardBudgetOf(ctx).readRequest(boardWizardWorldId(gameId), key);
          expect(held?.unknownReasons).toContain(
            key + ": the background create's answer was lost; the charge is unknown and kept in full",
          );
          expect(held?.reserveMicroUsd).toBe(budget.reservedMicroUsd);
          expect(observed.accepted).toBe(28);
          expect(rows.every((r) => r.attempts === 1)).toBe(true);
        }
        expect(rows).toHaveLength(27);
        if (level === "explorers" && run === "clean") {
          expect(wire.outputCaps("time-mammoth-explorers-hide-3")).toEqual([8000]);
          expect(wire.outputCaps("time-cave-paintings-explorers-hide-3")).toEqual([10000]);
        }
        const choices = family.spares.flatMap((s) =>
          selections.has(s.sha256) ? [{ hideId: s.profile.hideId, sha256: s.sha256 }] : [],
        );
        const { rows: projected } = family.project(choices);
        for (const r of projected) {
          const attempts = wire.reviewed(r.hide.id);
          const history = replay && attempts.length === 2 ? attempts.slice(1) : attempts;
          if (history !== attempts) expect(attempts[0]).toEqual(attempts[1]);
          const variant = rows.find(
            (v) => v.targetInstance.targetId === r.hide.targetId && v.targetInstance.gameScene.sceneSlug === r.boardId,
          )!;
          expect(variant.attempts, r.hide.id).toBe(r.isSpare ? 3 : refused.includes(r.hide.id) ? 2 : 1);
          expect(
            history.map((a) => a.attempts),
            r.hide.id,
          ).toEqual(Array.from({ length: variant.attempts }, (_, i) => i + 1));
          expect(new Set(history.map((a) => a.imageSha256)).size, r.hide.id).toBe(history.length);
          const record = JSON.parse(variant.judgeJson!);
          expect(record.judgedSha256).toBe(history.at(-1)!.imageSha256);
          if (r.isSpare) {
            const selection = selections.get(choices.find((s) => s.hideId === r.hide.id)!.sha256)!;
            expect(record.spareChoiceSha256).toBe(selection.choiceSha256);
            expect(selection.second.rowId).toBe(variant.id);
            expect(history.slice(0, 2).map((a) => a.imageSha256)).toEqual([
              selection.first.imageSha256,
              selection.second.imageSha256,
            ]);
          }
        }
        expect(stats.images).toBe(1 + rows.reduce((sum, r) => sum + r.attempts, 0));
        expect(stats.reviews).toBe(stats.images - 1 + (replay ? 1 : 0));
        expect(selections.size).toBe(clean || outage ? 0 : 9);
        if (run === "refused") {
          expect(game.configJson).toBeNull();
          expect(game.readyAt).toBeNull();
          expect(game.deliveredAt).toBeNull();
          expect(ready).toHaveLength(0);
          expect(rows.every((r) => r.status === "FAILED")).toBe(true);
          expect(await db.gameScene.count({ where: { gameId, configJson: { not: null } } })).toBe(0);
          expect(await db.auditLog.count({ where: { entityId: gameId, action: "local-patch:published-by-policy" } })).toBe(
            0,
          );
          expect(job?.status).toBe("FAILED");
          return;
        }
        expect(game.status).toBe("DELIVERED");
        expect(job?.status).toBe("DONE");
        expect(game.deliveredAt).not.toBeNull();
        expect(ready).toHaveLength(1);
        expect(await db.auditLog.count({ where: { entityId: gameId, action: "local-patch:published-by-policy" } })).toBe(27);
        const config = GameConfigSchema.parse(JSON.parse(game.configJson!));
        expect(config.scenes).toHaveLength(9);
        const finds = config.scenes.flatMap((scene) =>
          scene.targets.map((t) => ({ boardSlug: scene.slug, targetId: t.id, variant: "A" as const })),
        );
        const final = adoptFinds(emptyProgress(gameId), config, finds).progress;
        const shelf = afterplay(config, config.worlds![0]!, final)?.shelf;
        expect(shelf?.boards).toHaveLength(9);
        let tall = 0;
        for (const r of projected) {
          const scene = config.scenes.find((s) => s.slug === r.boardId)!;
          const t = scene.targets.find((target) => target.id === r.hide.targetId)!;
          const v = rows.find(
            (item) => item.targetInstance.targetId === t.id && item.targetInstance.gameScene.sceneSlug === r.boardId,
          )!;
          expect(v.status).toBe("GENERATED");
          expect(JSON.parse(v.judgeJson!).reviewState).toBe("board-review-complete");
          const asset = await db.asset.findUniqueOrThrow({ where: { id: v.assetId! } });
          expect(sha256Bytes(await ctx.storage.get(asset.storagePath))).toBe(wire.reviewed(r.hide.id).at(-1)!.imageSha256);
          const sprite = t.sprite;
          if (sprite.kind !== "image" || !sprite.rect || !sprite.hitRect) throw Error("missing image or tap geometry");
          const { crop } = r.contract.effective;
          const { width, height } = r.contract.source;
          expect(sprite.rect).toEqual({
            x: crop.left / width,
            y: crop.top / height,
            w: crop.width / width,
            h: crop.height / height,
          });
          expect(sprite.hitRect).toEqual(JSON.parse(v.hitRectJson!));
          expect(contains(sprite.rect, sprite.hitRect)).toBe(true);
          const spot = shelf?.boards.find((b) => b.id === r.boardId)?.spots.find((s) => s.id === r.hide.targetId);
          expect(spot?.clue).toBe(t.slots[0].hintText);
          if (!r.isSpare) continue;
          const profile = family.spares.find((s) => s.profile.hideId === r.hide.id)!.profile;
          const { x, y, scale, hintZone } = spareSlot(profile);
          if (scale > 0.25) tall++;
          if (scale > 0.25) expect(Math.round(scale * height)).toBe(profile.replacement.placement.standingHeightPx);
          for (const slot of t.slots)
            expect(slot).toMatchObject({ x, y, scale, hintZone, hintText: profile.replacement.hint![config.locale] });
        }
        expect(tall).toBe(clean || outage ? 0 : level === "explorers" ? 5 : 1);
        if (before) await proveParentDeletion(ctx, gameId, before, run === "deleteoff");
      },
      1800000,
    );

// Isolate the publication guard as well as checking it in ordinary deliveries.
// This double supplies an already verified claim. The six orders above exercise
// the real persisted claim and the independent review ledger.
for (const level of ["explorers", "detectives"] as const) {
  it("binds a time spare foreground to its claim and reviewed image / " + level, async () => {
    const { gameId, family, pin } = await start(level, "binding");
    const release = family.spares.find((s) => {
      const at = family.project([{ hideId: s.profile.hideId, sha256: s.sha256 }]);
      return at.rows.find((row) => row.isSpare)!.foreground() !== null;
    })!;
    const hideId = release.profile.hideId;
    const row = family.project([{ hideId, sha256: release.sha256 }]).rows.find((r) => r.isSpare)!;
    const imageSha256 = hash("image"),
      identitySha256 = hash("sheet"),
      variantId = "third";
    const choice = { second: { rowId: variantId, identitySha256 } } as unknown as claims.SpareChoice;
    const decisions = new Map([[release.sha256, choice]]);
    vi.spyOn(claims, "readSpareChoices").mockResolvedValue(decisions);
    const reader = {
      game: db.game,
      auditLog: db.auditLog,
      targetVariantAsset: { findUnique: async () => ({ promptVersion: LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION }) },
    };
    const foreground = foregroundRecord(row.foreground()!, 200, imageSha256);
    const receipt = (manifestSha256: string, mask?: unknown) =>
      JSON.stringify({ foreground: mask, authoredReturn: { sourcePlacement: { manifestSha256 } } });
    const input = {
      gameId,
      variantId,
      hideId,
      sceneVersion: pin.sceneVersion,
      attempts: 3,
      identitySha256,
      imageSha256,
      assetId: "asset",
      identityAssetId: "sheet",
      geometrySha256: row.placementSha256,
      judgeJson: receipt(release.sha256, foreground),
    };
    const verify = (delta: Partial<LocalPatchPublicationBinding>) =>
      localPatchForegroundPublishable(reader as unknown as Parameters<typeof localPatchForegroundPublishable>[0], {
        ...input,
        ...delta,
      });
    expect(await verify({})).toBe(true);
    for (const delta of [
      { variantId: "another" },
      { identitySha256: hash("different") },
      { attempts: 2 },
      { imageSha256: hash("stale") },
      { judgeJson: receipt(pin.sha256, foreground) },
      { judgeJson: receipt(release.sha256) },
      { judgeJson: receipt(release.sha256, { ...foreground, alphaSha256: hash("stale") }) },
    ]) {
      expect(await verify(delta)).toBe(false);
    }
    decisions.clear();
    expect(await verify({})).toBe(false);
  });
}

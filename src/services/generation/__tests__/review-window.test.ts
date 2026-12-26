import { c, db, draft, state } from "./image26-fixture";
import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { PLAYER_ART_FINAL_CHOICE_V3 } from "@/domain/generation/player-art-faults";
import { sealSelectedSource } from "../time-travel-scope";
import { sealImage26 } from "../image26-enrollment";
import { DUAL_VISUAL_REVIEW_V3 } from "../visual-review-release";
import { LOCAL_PATCH_LEAN_RELEASE } from "../lean-release";
import { LOCAL_PATCH_SUNBURST_PAINTER } from "../painter-release";
import { WORLD_COST_RULE } from "../world-cost-rule";
import { DETECTIVES_OPERATIONAL_RELEASE } from "@/domain/generation/detectives-operational-policy";
import { EXPLORERS_OPERATIONAL_RELEASE } from "@/domain/generation/explorers-operational-policy";
import { OpenAiBackgroundReviews } from "@/infra/generation/openai-background-review";
import { syntheticImage26Wire } from "./image26-complete-wire";
import { CHILD_PROVIDER_GRANT } from "@/domain/generation/child-provider-grant";
import { OpenAiAvatarProvider } from "@/infra/generation/openai";
import { IMAGE26 } from "@/domain/generation/planner/image26";
import { scheduledGenerationGames, runScheduledGeneration, scheduledRecoveryGames } from "../queue";
import type { Container } from "../../container";
import { BOARD_SPARES_V3 } from "../board-spare-release";
import { timeTravelPin, timeTravelPlacements } from "../time-travel-placement";
import { spareSceneVersion } from "@/domain/scene/spare-placement";
import { sourceNeighborReviewContext } from "@/domain/scene/local-patch-review-context";

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it("contains every registered spare head without changing any previously usable context", () => {
  const changed: string[] = [];
  const source = { width: 3840, height: 2160 };
  const time = (["explorers", "detectives"] as const).flatMap(level => timeTravelPlacements(timeTravelPin(level)).spares);
  const releases = [...BOARD_SPARES_V3, ...time];
  expect(releases).toHaveLength(162);
  for (const { profile: p } of releases) {
    const version = spareSceneVersion(p);
    const mode = p.boardId.startsWith("time-") ? "fit-source-heads/v1" : undefined;
    const { left, top } = p.replacement;
    const crop = { left, top, width: 512, height: 768 };
    const heads = p.neighbors.map(n => n.head);
    const before = sourceNeighborReviewContext(crop, source, heads, version, mode);
    const after = sourceNeighborReviewContext(crop, source, heads, version, mode, true);
    for (const h of heads) {
      expect(h.left >= after.left && h.top >= after.top &&
        h.left + h.width <= after.left + after.width && h.top + h.height <= after.top + after.height, p.hideId).toBe(true);
    }
    if (after.height !== before.height || after.width !== before.width) {
      changed.push(p.hideId);
      expect(after.top + after.height).toBe(1722);
      expect(before.top + before.height).toBe(1720);
    } else expect(after).toEqual(before);
    if (version === 12 && !mode) {
      const o = p.originalCrop;
      // No selection, even if passed a distant head. Keep the legacy frame.
      const x = Math.max(0, o.left - 192), y = Math.max(0, o.top - 192);
      expect(sourceNeighborReviewContext(o, source, heads, version, mode, false)).toEqual({
        left: x, top: y, width: Math.min(source.width, o.left + o.width + 192) - x,
        height: Math.min(source.height, o.top + o.height + 192) - y,
      });
    }
  }
  expect(changed.sort()).toEqual([1, 2, 3].map(slot => "giantlibrary-v12-" + slot));
});

it.each([1, 2, 3])("delivers Giant Library Explorers spare after two rejections at slot %i", async slot => {
  state.production = true;
  state.face = true;
  state.dailyLimit = 15000;
  state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
  state.spareSpots = "v3";
  state.paintWidth = "3";
  vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
  const gameId = "library-window-" + slot;
  const f = await draft(gameId, "kingdom", false);
  const image = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } }).png().toBuffer();
  await db.asset.delete({ where: { id: "ast-sheet-" + gameId } });
  await db.fileBlob.delete({ where: { key: "private/sheet-" + gameId + ".png" } });
  await db.fileBlob.update({ where: { key: "private/photo-" + gameId + ".jpg" }, data: { data: new Uint8Array(image) } });
  await db.asset.update({ where: { id: f.claim.photoAssetId }, data: { bytes: image.length } });
  await db.$transaction(async tx => {
    await sealSelectedSource(tx, gameId, await tx.gameScene.findMany({ where: { gameId } }));
    await sealImage26(tx, gameId, "payplus");
  });
  await db.order.create({ data: { id: "order-" + gameId, gameId, userId: f.userId, provider: "payplus", packageTier: "ONE_WORLD",
    paymentStatus: "PAID", amountAgorot: 2900, paidAt: new Date(), providerPaymentId: "pp-sale-" + gameId,
    events: { create: { id: "evt-" + gameId, provider: "payplus", providerEventId: "pp-" + gameId, kind: "PAID", payloadJson: "{}" } } } });
  await db.game.update({ where: { id: gameId }, data: { status: "PAID", paidAt: new Date() } });
  const hideId = "giantlibrary-v12-" + slot;
  const wire = syntheticImage26Wire(12, [], 2, false, undefined, undefined, { imageLimit: 46, bodyRefusals: new Map([[hideId, 2]]) });
  const forbidden = vi.fn(async () => { throw Error("Not in the production grant"); });
  const mail = vi.fn(async (_message: unknown) => ({ id: "synthetic-mail-receipt" }));
  const ctx = { ...c, payment: { id: "payplus" },
    avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }),
    backgroundReview: new OpenAiBackgroundReviews("synthetic-never-live"),
    qualityBatch: { create: forbidden, retrieve: forbidden, results: forbidden, cancel: forbidden },
    visualReview: { request: forbidden }, secret: randomUUID(), email: { id: "resend", send: mail },
    deliverWithProblems: false, autoApprove: false, alertEmails: [], financeEmails: [], emailFallbackTo: null,
    appUrl: "https://production.invalid", pinDualVisualReview: true, dualVisualReviewRelease: DUAL_VISUAL_REVIEW_V3,
    leanRelease: LOCAL_PATCH_LEAN_RELEASE, localPatchPainter: LOCAL_PATCH_SUNBURST_PAINTER,
    detectivesOperationalRelease: DETECTIVES_OPERATIONAL_RELEASE, explorersOperationalRelease: EXPLORERS_OPERATIONAL_RELEASE,
    worldCostRule: WORLD_COST_RULE } as unknown as Container;
  vi.stubGlobal("fetch", wire.send);
  vi.useFakeTimers({ toFake: ["Date"] });
  for (let turn = 0; turn < 140; turn++) {
    const generation = await scheduledGenerationGames(ctx);
    const recovery = await scheduledRecoveryGames(ctx);
    if (generation.includes(gameId) || recovery.games.includes(gameId))
      await runScheduledGeneration(ctx, gameId, 30_000, 270_000, !generation.includes(gameId));
    if ((await db.game.findUniqueOrThrow({ where: { id: gameId } })).status === "DELIVERED" || wire.stats().errors.length) break;
    vi.setSystemTime(Date.now() + 65_000);
  }
  expect(wire.stats().errors).toEqual([]);
  expect(forbidden).not.toHaveBeenCalled();
  expect(wire.reviewed(hideId).map(r => r.attempts)).toEqual([1, 2, 3]);
  expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({ status: "DELIVERED" });
  expect(mail.mock.calls.filter(([message]) => (message as { tag?: string }).tag === "game-ready")).toHaveLength(1);
}, 1800000);

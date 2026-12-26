import { c, db, state } from "./image26-fixture";
import { expect, it, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { timeTravelPlacements, timeTravelPin } from "../time-travel-placement";
import * as placements from "../source-placement-release";
import * as sceneCatalog from "../../scene-catalog.service";
import * as worldCatalog from "../../world-catalog.service";
import * as catalog from "@/domain/scene/local-patch-catalog";
import * as worlds from "../../../../content/worlds";
import * as integrated from "../../../../content/adventures/wizard-integrated-release";
import * as identityCatalog from "../local-patch-identity-catalog";
import * as detective from "../../../../content/detectives/families";
import * as spareCatalog from "../board-spare-release";
import * as collectionArt from "../collection-art";
import * as art from "../local-patch-art";
import * as scenery from "@/domain/scene/local-patch-foreground";
import * as enrollment from "../image26-enrollment";
import { sourcePlacementSha256 as hash } from "@/domain/scene/source-placement-release";
import { FINISH_INDEPENDENT_WORK } from "@/domain/generation/planner/decide";
import { readSpareChoices } from "../spare-choice";
import * as claims from "../spare-choice";
import { LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION } from "../local-patch-prompt";
import { foregroundRecord } from "../local-patch-foreground";
import { localPatchForegroundPublishable, type LocalPatchPublicationBinding } from "../local-patch-publication-policy";
import { seedApprovedGame } from "./local-patch-fixtures";
import { pinIdentitySourceRelease, readIdentitySourcePin } from "../identity-source-release";
import { pinVisualReviewRelease, DUAL_VISUAL_REVIEW_V3 } from "../visual-review-release";
import { pinLeanRelease, LOCAL_PATCH_LEAN_RELEASE } from "../lean-release";
import { pinLocalPatchPainter, LOCAL_PATCH_SUNBURST_PAINTER } from "../painter-release";
import { pinWorldCostRule, WORLD_COST_RULE } from "../world-cost-rule";
import { pinExplorersOperationalPolicy } from "../explorers-operational-policy";
import * as detectivePolicy from "../detectives-operational-policy";
import { detectivesOperationalReceiptSchema } from "@/domain/generation/detectives-operational-policy";
import { SINGLE_VISUAL_REVIEW_VERSION } from "@/domain/generation/single-visual-review";
import { DETECTIVES_OPERATIONAL_RELEASE } from "@/domain/generation/detectives-operational-policy";
import { EXPLORERS_OPERATIONAL_RELEASE } from "@/domain/generation/explorers-operational-policy";
import { pinPaintWidth } from "../paint-width-release";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { sha256Bytes } from "../fixed-sprite";
import { OpenAiBackgroundReviews } from "@/infra/generation/openai-background-review";
import { syntheticImage26Wire } from "./image26-complete-wire";
import * as style from "../board-wizard-identity-style";
import { CHILD_PROVIDER_GRANT } from "@/domain/generation/child-provider-grant";
import { FACE_IDENTITY26, FACE_CROP } from "@/domain/generation/child-image-policy";
import { OpenAiAvatarProvider } from "@/infra/generation/openai";
import * as eligibility from "@/domain/generation/planner/image26";
import { IMAGE26 } from "@/domain/generation/planner/image26";
import { scheduledGenerationGames, runScheduledGeneration, scheduledRecoveryGames } from "../queue";
import type { Container } from "../../container";
import { GameConfigSchema } from "@/domain/game/config";
import { afterplay } from "@/domain/game/afterplay";
import { adoptFinds, emptyProgress } from "@/domain/game/progress";
import { spareSlot } from "@/domain/scene/spare-placement";
import { contains } from "@/domain/adventure/content";

type Level = "explorers" | "detectives";
const outages = ["busy","server","timeout","restart","dropped"] as const;
type Outage = typeof outages[number];

// The synthetic provider keeps its own request log across worker instances.
// Losing a client acknowledgement must not erase a request already accepted.
function interruptedWire(wire: ReturnType<typeof syntheticImage26Wire>, mode: Outage | undefined) {
  const accepted = new Set<string>();
  let duplicates = 0, posts = 0, reads = 0, injected = 0, first = "";
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (init?.method === "POST" && path === "/v1/responses") {
      posts++;
      if (posts === 1 && mode === "busy") {
        injected++;
        return Response.json({error:{type:"tokens",code:"rate_limit_exceeded",message:"Synthetic capacity"}},{status:429});
      }
      const digest = sha256Bytes(Buffer.from(String(init.body)));
      if (accepted.has(digest)) duplicates++;
      accepted.add(digest);
      const result = await wire.send(url,init);
      if (!first) {
        first = (await result.clone().json()).id;
        if (mode === "timeout") {
          injected++;
          throw new DOMException("Synthetic acknowledgement timeout", "TimeoutError");
        }
      }
      return result;
    }
    if (first && path === "/v1/responses/"+first && init?.method==="GET") {
      reads++;
      if (mode === "server") {
        injected=1;
        return Response.json({id:first,status:"failed",model:"gpt-6.1-sol",service_tier:"flex",usage:null,output:[],
          error:{code:"server_error",message:"Synthetic server failure"}});
      }
      const response = await wire.send(url,init);
      if (mode==="dropped" && reads===1) {
        const reply = await response.json();
        if (reply.status !== "completed") throw Error("expected completed provider result");
        injected++;
        throw Error("Synthetic collector lost result before persistence");
      }
      return response;
    }
    return wire.send(url,init);
  };
  return {send,stats:()=>({posts,accepted:accepted.size,reads,duplicates,injected})};
}

type Run = "clean" | "spares" | "refused" | Outage;
type Context = placements.TrustedSourcePlacementContext;
type Family = ReturnType<typeof timeTravelPlacements>;
type Projection = ReturnType<Family["project"]>;

// Only this test file supplies the closed catalog. No runtime or environment
// switch, real URL, credentials, or content under the app's public root.
function installCatalog(gameId: string, level: Level) {
  const pin = timeTravelPin(level),
    family = timeTravelPlacements(pin);
  const version = pin.sceneVersion;
  const base = family.project([]);
  const ids = family.scenes.map((s) => s.slug);
  const boards = (p: Projection) =>
    family.boards.map((b) => ({ ...b, hides: p.rows.filter((r) => r.boardId === b.board).map((r) => r.hide) }));
  const originals = boards(base);
  const known = new WeakMap<Context, { digest: string; projection: Projection }>();
  const resolve = (context: Context) => {
    const item = known.get(context);
    if (!item || context.gameId !== gameId || hash(context) !== item.digest) throw Error("Unrecognised test placement");
    return item.projection;
  };
  const rowOf = (ctx: Context, id: string) => resolve(ctx).rows.find((r) => r.hide.id === id) ?? null;
  let current = base;
  const localPin = { ...pin, baseSceneVersion: version, worldSlug: family.world.slug, manifestSha256: pin.sha256, gameId };
  vi.spyOn(placements, "sourcePlacementReleaseOf").mockImplementation(async (reader, id) => {
    const row = await reader.auditLog.findUnique({ where: { id: placements.sourcePlacementReleaseAuditId(id) } });
    if (!row) return null;
    if (id !== gameId || row.metaJson !== JSON.stringify(pin)) throw Error("test source changed");
    return localPin as unknown as placements.SourcePlacementReleasePin;
  });
  vi.spyOn(placements, "resolveLocalPatchBoardsForGame").mockImplementation(async (reader, id, v) => {
    if (id !== gameId || v !== version) throw Error("Wrong test world");
    const found = await readSpareChoices(reader, id, family.spares);
    const spares = family.spares.map((release) => ({ release, choice: found.get(release.sha256) ?? null }));
    const projected = family.project(
      spares.flatMap((s) => (s.choice ? [{ hideId: s.release.profile.hideId, sha256: s.release.sha256 }] : [])),
    );
    const ctx = {
      gameId,
      reviewContext: pin.reviewContext,
      sceneVersion: version,
      boards: boards(projected),
      manifestSha256: pin.sha256,
      release: localPin,
      spares,
      completion: FINISH_INDEPENDENT_WORK,
    } as unknown as Context;
    known.set(ctx, { digest: hash(ctx), projection: projected });
    current = projected;
    return ctx;
  });
  vi.spyOn(placements, "assertTrustedSourcePlacementContext").mockImplementation((value) => {
    resolve(value as Context);
  });
  vi.spyOn(placements, "sourcePlacementForHide").mockImplementation((ctx, id) => rowOf(ctx, id)?.contract ?? null);
  vi.spyOn(placements, "sourcePlacementManifestForHide").mockImplementation(
    (ctx, id) => placements.selectedSpare(ctx, id)?.release.sha256 ?? ctx.manifestSha256,
  );
  vi.spyOn(placements, "selectedSpare").mockImplementation(
    (ctx, id) => (resolve(ctx), ctx.spares!.find((s) => s.choice && s.release.profile.hideId === id) ?? null),
  );
  vi.spyOn(placements, "effectiveReplacement").mockImplementation(
    (ctx, id) => placements.selectedSpare(ctx, id)?.release ?? null,
  );
  for (const key of [
    "sourceBodyForHide",
    "sourceBodyBirthForHide",
    "kingdomGenerationWindowForHide",
    "kingdomFallbackRecoveryFrom",
    "kingdomReviewEvidenceForContext",
    "gizaFootwearPrimary",
  ] as const)
    vi.spyOn(placements, key).mockReturnValue(null);
  vi.spyOn(placements, "usesKingdomFallbackPrimary").mockReturnValue(false);
  vi.spyOn(placements, "isKingdomAlternate").mockReturnValue(false);
  vi.spyOn(placements, "retainedPrimaryBoard").mockImplementation(
    (ctx, id) => originals.find((b) => b.board === rowOf(ctx, id)?.boardId) ?? null,
  );
  vi.spyOn(spareCatalog, "REGISTERED_BOARD_SPARES", "get").mockReturnValue(family.spares);
  vi.spyOn(spareCatalog, "boardSpareSelectionOf").mockResolvedValue({
    releases: family.spares,
    completion: FINISH_INDEPENDENT_WORK,
  });
  vi.spyOn(spareCatalog, "boardSpareReleasesOf").mockResolvedValue(family.spares);
  vi.spyOn(catalog, "localPatchBoardsForVersion").mockImplementation((v) => (v === version ? originals : []));
  vi.spyOn(catalog, "localPatchBoardForVersion").mockImplementation((slug, v) =>
    v === version ? (originals.find((b) => b.board === slug) ?? null) : null,
  );
  vi.spyOn(worldCatalog, "worldsOwned").mockImplementation((slugs) =>
    ids.length === slugs.length && ids.every((s) => slugs.includes(s)) ? [family.world] : [],
  );
  vi.spyOn(worldCatalog, "worldForBoard").mockImplementation((slug) => (ids.includes(slug) ? family.world : undefined));
  vi.spyOn(sceneCatalog, "sceneBySlug").mockImplementation((slug, v) => {
    const scene = family.scenes.find((s) => s.slug === slug && s.version === v);
    if (!scene || scene.active || scene.artStatus !== "draft") throw Error("Unbound test scene " + slug + "@" + v);
    return { ...scene, artStatus: "final" };
  });
  vi.spyOn(worlds, "worldOfBoard").mockImplementation((slug) => (ids.includes(slug) ? family.world : undefined));
  vi.spyOn(integrated, "INTEGRATED_WIZARD_CATALOG", "get").mockReturnValue(base.adventure);
  vi.spyOn(scenery, "authoredLocalPatchFixedScenery").mockImplementation(
    (id) => current.rows.find((r) => r.hide.id === id)?.foreground()?.scenery ?? null,
  );
  vi.spyOn(art, "readPinnedLocalPatchArt").mockImplementation(async (file, digest) => {
    const src = base.rows.find((r) => r.contract.source.art === file)?.contract.source;
    if (!src || src.sha256 !== digest) throw Error("Unregistered art");
    const bytes = await readFile(join(process.cwd(), "content/time-travel/v1", src.art));
    if (sha256Bytes(bytes) !== digest) throw Error("Art changed");
    return bytes;
  });
  vi.spyOn(collectionArt, "readCollectionArt").mockImplementation((file, digest) =>
    art.readPinnedLocalPatchArt(file, digest),
  );
  vi.spyOn(identityCatalog, "identityStyleCatalogSha256").mockImplementation(async (slug, v) => {
    if (!ids.includes(slug) || v !== version) throw Error("wrong style");
    return pin.sha256;
  });
  vi.spyOn(detective, "detectiveFamilyForBoard").mockImplementation((slug) => {
    if (version !== 13 || !ids.includes(slug)) throw Error("wrong family");
    return {
      worldSlug: family.world.slug,
      boards: originals,
      adventure: base.adventure,
      styleSha256: pin.sha256,
    } as unknown as ReturnType<typeof detective.detectiveFamilyForBoard>;
  });
  if (version === 13)
    vi.spyOn(detective, "DETECTIVE_FAMILIES", "get").mockReturnValue([detective.detectiveFamilyForBoard(ids[0]!)]);
  vi.spyOn(style, "buildBoardWizardIdentityStyle").mockImplementation(async () => {
    const examples = [],
      tiles = [];
    for (const [i, board] of originals.entries()) {
      const row = base.rows.find((r) => r.boardId === board.board)!;
      const src = row.contract.source,
        crop = row.contract.effective.crop;
      const bytes = await art.readPinnedLocalPatchArt(src.art, src.sha256);
      const native = await sharp(bytes!).extract(crop).png().toBuffer();
      const tile = await sharp(native).resize(320, 320, { fit: "contain", background: "#e4dfd5" }).png().toBuffer();
      examples.push({ boardId: board.board, boardSha256: src.sha256, crop, cropSha256: sha256Bytes(native) });
      tiles.push({ input: tile, left: 16 + (i % 3) * 336, top: 16 + Math.floor(i / 3) * 336 });
    }
    const png = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: "#e4dfd5" } })
      .composite(tiles)
      .png()
      .toBuffer();
    return { version: "board-matched-identity/v6", examples, catalogSha256: pin.sha256, atlasSha256: sha256Bytes(png), png };
  });
  return { pin, family, originals };
}

async function start(level: Level, run: Run) {
  const gameId = "time-" + level + "-" + run;
  const { family, pin, originals: boards } = installCatalog(gameId, level);
  const version = pin.sceneVersion;
  state.production = true;
  state.face = true;
  vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
  state.dailyLimit = 15000;
  state.playerArtView = "v3";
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
    await pinPaintWidth(tx, gameId);
    await tx.auditLog.create({
      data: {
        id: placements.sourcePlacementReleaseAuditId(gameId),
        action: "fixture:timeline",
        actorType: "SYSTEM",
        entityType: "Game",
        entityId: gameId,
        metaJson: JSON.stringify(pin),
      },
    });
    if (explorer) await pinExplorersOperationalPolicy(tx, gameId, EXPLORERS_OPERATIONAL_RELEASE, c.storage.id);
    else {
      const body = {
        version: DETECTIVES_OPERATIONAL_RELEASE,
        gameId,
        worldId: boardWizardWorldId(gameId),
        sourceFamilySha256: hash(pin),
        sourcePlacementManifestSha256: pin.sha256,
        sourceBodyManifestSha256: hash({ version: "time-test/no-body-overrides", manifest: pin.sha256 }),
        reviewMode: SINGLE_VISUAL_REVIEW_VERSION,
        model: "gpt-6.1-sol",
        effort: "low",
        initialTier: "flex",
        oneUsableAssessmentPerImage: true,
        normalImageAttemptLimit: 3,
        worldCapMicroUsd: 4000000,
        automaticBudgetExtension: false,
      };
      const proof = detectivesOperationalReceiptSchema.parse({ ...body, authorizationSha256: hash(body) });
      const id = detectivePolicy.detectivesOperationalId(gameId);
      await tx.auditLog.create({
        data: {
          id,
          entityId: gameId,
          entityType: "Game",
          actorType: "SYSTEM",
          action: detectivePolicy.DETECTIVES_OPERATIONAL_ACTION,
          metaJson: JSON.stringify(proof),
        },
      });
      vi.spyOn(detectivePolicy, "detectivesOperationalPolicyOf").mockImplementation(async (reader, g) => {
        if (g !== gameId) return null;
        const receipt = await reader.auditLog.findUnique({ where: { id } });
        if (receipt?.metaJson !== JSON.stringify(proof)) throw Error("Detective test policy mismatch");
        return proof;
      });
    }
    await pinWorldCostRule(tx, gameId, WORLD_COST_RULE);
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
  vi.spyOn(eligibility, "identity26Route").mockImplementation((s) => {
    if (
      s.worldId !== gameId ||
      String(s.world) !== family.world.slug ||
      s.level !== level ||
      s.version !== version ||
      !s.verified ||
      !s.permitted ||
      s.prior !== null ||
      s.identityModel !== IMAGE26 ||
      s.identityPin !== FACE_IDENTITY26.version ||
      !s.modelAvailable ||
      s.artworkPin !== IMAGE26 ||
      s.catalog !== pin.sha256 ||
      !s.face ||
      !s.atlas
    )
      throw Error("Wrong synthetic identity request");
    return "CREATE";
  });
  const check = { world: family.world.slug, level };
  vi.spyOn(enrollment, "image26Selection").mockImplementation((scenes, searchLevel) => {
    if (
      searchLevel !== level ||
      scenes.length !== 9 ||
      !boards.every((b) => scenes.some((s) => s.sceneSlug === b.board && s.sceneVersion === version))
    )
      throw Error("Wrong test selection");
    return check as ReturnType<typeof enrollment.image26Selection>;
  });
  const sealed = {
    ...check,
    gameId,
    trial: null,
    version,
    model: IMAGE26,
    contract: FACE_IDENTITY26.version,
    source: FACE_CROP,
    release: "generation:production-image26/v1",
    structuredReview: true,
    samePixelReview: "one-unreadable/v1",
    painter: LOCAL_PATCH_SUNBURST_PAINTER,
    kingdomRelease: null,
  };
  await db.auditLog.create({
    data: {
      id: "aud_image26_" + gameId,
      entityId: gameId,
      entityType: "Game",
      actorType: "SYSTEM",
      action: "fixture:registration",
      metaJson: JSON.stringify(sealed),
    },
  });
  vi.spyOn(enrollment, "image26EnrollmentOf").mockImplementation(async (reader, id) => {
    const receipt = await reader.auditLog.findUnique({ where: { id: "aud_image26_" + id } });
    const source = await readIdentitySourcePin(reader, id);
    if (!receipt || id !== gameId || !source?.face || !source.authority || receipt.metaJson !== JSON.stringify(sealed))
      throw Error("Test seal mismatch");
    return { ...sealed, authority: source.authority } as unknown as enrollment.Image26Enrollment;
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
  return { family, pin, gameId };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
for (const level of ["explorers", "detectives"] as const)
  for (const run of ["clean", "spares", "refused", ...outages] as const)
    it(
      "time worker " + level + " " + run,
      async () => {
        const { gameId, pin, family } = await start(level, run);
        const outage = outages.find(entry=>entry===run);
        const refused = family.boards.flatMap((b, i) =>
          run === "clean" || outage ? [] : run === "spares" ? [b.hides[i % 3]!.id] : b.hides.map((h) => h.id),
        );
        const wire = syntheticImage26Wire(pin.sceneVersion, [], 2, false, undefined, undefined, {
          imageLimit: run === "refused" ? 64 : run === "spares" ? 46 : 28,
          bodyRefusals: new Map(refused.map((id) => [id, run === "refused" ? 3 : 2])),
        });
        const incident = interruptedWire(wire,outage);
        vi.stubGlobal("fetch", incident.send);
        const forbidden = vi.fn(async () => {
          throw Error("Not in the production grant");
        });
        const mail = vi.fn(async (_message: unknown) => ({ id: "synthetic-mail-receipt" }));
        const newWorker = () => ({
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
        } as unknown as Container);
        let ctx=newWorker(), restarted=false;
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
            if (outage==="restart" && !restarted && wire.stats().reviews>0) {
              expect(wire.stats().reviews).toBeLessThan(27);
              await db.$disconnect();
              ctx=newWorker();
              restarted=true;
              vi.setSystemTime(Date.now()+360_000);
            }
          } else if (++idle > (outage==="server" ? 15 : 3)) {
            if (outage) {
              const held = await db.generationJob.findUnique({where:{id:"job_"+gameId}});
              if (held?.nextEligibleAt && held.nextEligibleAt.getTime()>Date.now() && idle<10) {
                vi.setSystemTime(held.nextEligibleAt.getTime()+1);
                continue;
              }
              console.log("Idle hold",held?.currentStep,held?.lastError,(await (await import("../structured-parked-wake")).structuredHoldKeys26(ctx,gameId))?.length,
                (await (await import("../local-patch-parked-wake")).nextParkedWake(ctx,Date.now(),gameId))?.attempt);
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
            ...stats, ...incident.stats(), restarted, pending:budget.pendingRequestKeys.length, unknown:budget.unknownRequestKeys.length,
          }),
        );
        expect(stats.errors).toEqual([]);
        expect(forbidden).not.toHaveBeenCalled();
        expect(stats.portraits).toBe(1);
        expect(stats.portraitChecks).toBe(1);
        expect(budget.pendingRequestKeys).toEqual([]);
        const replay = outage==="timeout" || outage==="server";
        const observed = incident.stats();
        if (outage) {
          expect(observed.duplicates).toBe(0);
          expect(observed.accepted).toBe(stats.reviews);
          expect(observed.posts).toBe(observed.accepted+(outage==="busy"?1:0));
          expect(outage==="restart"?Number(restarted):observed.injected).toBe(1);
          if(outage==="dropped")expect(observed.reads).toBeGreaterThanOrEqual(2);
          if(replay) {
            expect(budget.unknownRequestKeys).toHaveLength(1);
            expect(budget.reservedMicroUsd).toBeGreaterThan(0);
          }
        }
        if(!replay) expect(budget.unknownRequestKeys).toEqual([]);
        expect(budget.overCapMicroUsd).toBe(0);
        if (outage === "timeout") {
          expect(job?.status).toBe("FAILED");
          expect(job?.lastError).toBe("FAULT UNBOUND_REVIEW_LEDGER");
          const key = budget.unknownRequestKeys[0]!;
          const held = await boardWizardBudgetOf(ctx).readRequest(boardWizardWorldId(gameId), key);
          expect(held?.unknownReasons).toContain(key + ": the background create's answer was lost; the charge is unknown and kept in full");
          expect(observed.accepted).toBe(1);
          expect(game.configJson).toBeNull();
          expect(ready).toHaveLength(0);
          expect(rows.every(r=>r.attempts===1)).toBe(true);
          return;
        }
        expect(rows).toHaveLength(27);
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
        expect(selections.size).toBe(run === "clean" || outage ? 0 : 9);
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
        expect(tall).toBe(run === "clean" || outage ? 0 : level === "explorers" ? 5 : 1);
      },
      1800000,
    );

// Isolate the publication guard as well as checking it in ordinary deliveries.
// This double supplies an already verified claim. The six orders above exercise
// the real persisted claim and the independent review ledger.
for (const level of ["explorers", "detectives"] as const) {
  it("binds a time spare foreground to its claim and reviewed image / " + level, async () => {
    const gameId = "time-foreground-" + level;
    const { family, pin } = installCatalog(gameId, level);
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

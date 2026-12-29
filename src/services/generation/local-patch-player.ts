import { spentSpareAttempt } from "./owner-art-choice-record";
import { timeEntry } from "../../../content/time-travel/registry";
import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { singleLowContinuationPublishable } from "./detectives-completion-budget";
import { detectiveAutomaticRecoveryQualified } from "./detective-automatic-recovery";
import { detectiveFamilyForBoard } from "../../../content/detectives/families";
import { INTEGRATED_WIZARD_CATALOG } from "../../../content/adventures/wizard-integrated-release";
import { REFRESHED_WIZARD_CATALOG } from "../../../content/adventures/wizard-refresh-release";
import { isCollectionVersion, REFRESHED_COLLECTION_VERSION, INTEGRATED_COLLECTION_VERSION } from "../../domain/scene/local-patch-versions";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { GameConfigSchema, SpriteRefSchema, type GameConfig, type PlayWorld } from "../../domain/game/config";
import { composeGame, composeScene, composeWorld } from "../../domain/game/compose";
import { isLocalPatchAdvisoryVersion } from "../../domain/scene/local-patch-catalog";
import { effectiveReplacement, isKingdomAlternate, resolveLocalPatchBoardsForGame, selectedSpare, usesKingdomFallbackPrimary } from "./source-placement-release";
import { spareAdventure, spareSlot } from "../../domain/scene/spare-placement";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../domain/generation/single-visual-review";
import { env } from "../../lib/env";
import { newId } from "../../lib/ids";
import type { Container } from "../container";
import { signedAssetUrl } from "../asset.service";
import { sceneBySlug } from "../scene-catalog.service";
import { worldForBoard } from "../world-catalog.service";
import { boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { capacityContinuationPublishable } from "./lean-capacity-recovery-pin";
import { localPatchBudgetReadyForPublication } from "./local-patch-interruption-recovery";
import { LOCAL_PATCH_PROVIDER, LOCAL_PATCH_VARIANT } from "./local-patch-hide";
import { JUDGE_CHECKS, localPatchVerdictSchema } from "./local-patch-judge";
import { identityGateReceiptOf, identityReceiptReadyForPublication } from "./board-wizard-identity-gate";
import { ownerSavedAppearanceAuthorized } from "./one-hide-owner-record";
import { hasLocalPatchHumanApproval, localPatchGeometryDigest } from "./local-patch-human-approval";
import { hasLocalPatchPublicationPolicy, localPatchPublicationGeometryHash } from "./local-patch-publication-policy";
import { enqueueLocalPatchNotifications } from "../local-patch-notifications";
import { image26PublicationAllowed } from "./image26-publication";
import { readLocalPatchPartialRelease } from "./local-patch-partial-release";
import { qaSunburstTailCompletionActive } from "./qa-sunburst-tail-completion";
import { DbStorage } from "../../infra/storage/db";
import { identityRevisionPending, identityRevisionContinuationPublishable } from "./identity-source-revision-state";
import { subjectUpgradeOf } from "./subject-enrollment";
import { leanReviewRecoveryOf } from "./lean-review-recovery-pin";
import { getDict, tf } from "../../i18n";
import { WIZARD_ADVENTURE_CATALOG } from "../../../content/adventures/wizard-release";
import { attachAdventureBook } from "../../domain/adventure/compose";
import { kingdomFallbackAdventure } from '../../domain/scene/kingdom-fallback-placement';

const STYLE = "local-patch-world-v1";
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function demand(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(`LOCAL_PATCH_PLAYER: ${reason}`);
}

export class LocalPatchPublicationDeadline extends Error {
  constructor() {
    super("LOCAL_PATCH_PLAYER: not enough time remains to commit the verified world");
  }
}

/** Strict assembly: no avatar/body fallback and no unpainted B variant. */
export async function composeLocalPatchGame(c: Container, gameId: string): Promise<GameConfig> {
  return assembleLocalPatchGame(c, gameId);
}

export type OwnerSavedAppearance = { variantId: string; assetId: string; rectJson: string; hitRectJson: string; headAnchorJson: string };

type SunburstTailPublication = { capMicroUsd: number; authorizationSha256: string; deadlineAt?: number; renewLease?: () => Promise<void> };
type PublicationWindow = { deadlineAt: number; renewLease: () => Promise<void> };

async function assembleLocalPatchGame(c: Container, gameId: string, sunburstTail?: SunburstTailPublication,
  ownerSaved?: readonly OwnerSavedAppearance[], ordinary?: PublicationWindow): Promise<GameConfig> {
  const window = sunburstTail ?? ordinary;
  demand(!await identityRevisionPending(c.db, gameId), "reference revision must finish before assembly");
  const partialRelease = await readLocalPatchPartialRelease(c, gameId);
  const game = await c.db.game.findUniqueOrThrow({ where: { id: gameId },
    include: { childProfile: true, scenes: { orderBy: { orderIndex: "asc" }, include: { targets: { include: { variants: true } } } } } });
  const child = game.childProfile;
  demand(game.styleVersion === STYLE && !game.deletedAt && game.ownerId && child && !child.deletedAt && child.ownerId === game.ownerId,
    "a live owned local-patch game is required");
  demand(game.packageTier === "ONE_WORLD" && game.scenes.length === 9 && new Set(game.scenes.map(s => s.sceneSlug)).size === 9,
    "exactly nine distinct boards are required");
  demand(new Set(game.scenes.map(scene => scene.sceneVersion)).size === 1, "one pinned content version is required");
  const placements = await resolveLocalPatchBoardsForGame(c.db, gameId, game.scenes[0]!.sceneVersion);
  const avatar = child.avatarAssetId ? await c.db.asset.findUnique({ where: { id: child.avatarAssetId } }) : null;
  demand(avatar && avatar.type === "AVATAR" && avatar.visibility === "GAME" && avatar.ownerId === game.ownerId
    && avatar.status === "READY" && !avatar.deletedAt, "the approved illustrated avatar is missing");
  demand((await c.storage.get(avatar.storagePath)).length > 0, "the avatar bytes are missing");
  const who = { name: child.displayName, avatarUrl: signedAssetUrl(c, avatar.id) };
  const locale = game.locale === "he" ? "he" : "en";
  const layout = placements.release?.version === "time-travel-placement/v1" ? placements.release.layout : undefined;
  const scenes = [];
  const worlds = new Map<string, PlayWorld>();
  const assemblyStartedAt = performance.now();
  let humanIdentitySha256: Promise<string> | undefined;
  const readIdentityHash = async (identityAssetId: string) => {
    const identity = await c.db.asset.findUniqueOrThrow({ where: { id: identityAssetId } });
    demand(identity.ownerId === game.ownerId && identity.status === "READY" && !identity.deletedAt && identity.type === "IDENTITY_SHEET", "human approval identity is unavailable");
    return sha(await c.storage.get(identity.storagePath));
  };
  for (const scene of game.scenes) {
    if (window?.deadlineAt !== undefined && window.deadlineAt - Date.now() < 50_000) throw new LocalPatchPublicationDeadline();
    const board = placements.boards.find(board => board.board === scene.sceneSlug);
    const def = sceneBySlug(scene.sceneSlug, scene.sceneVersion, layout);
    demand(board && `public${def.art.base}` === board.art, `the ${scene.sceneSlug} board is not the authored artwork`);
    demand(scene.targets.length === board.hides.length, `${scene.sceneSlug} needs exactly ${board.hides.length} painted targets`);
    const includedHides = board.hides.filter(hide => !partialRelease?.omittedHideIds.includes(hide.id));
    const verifySprite = async (hide: (typeof includedHides)[number]) => {
      const target = scene.targets.find(t => t.targetId === hide.targetId);
      const existing = target?.variants.find(v => v.variant === LOCAL_PATCH_VARIANT);
      const approved = existing && ownerSaved?.find(appearance => appearance.variantId === existing.id);
      const row = existing && approved && existing.status === "FAILED"
        ? { ...existing, ...approved, status: "APPROVED" } : existing;
      demand(target && row && ["GENERATED", "APPROVED"].includes(row.status) && row.provider === LOCAL_PATCH_PROVIDER && row.assetId,
        `${hide.id} does not have an approved painted appearance`);
      const asset = await c.db.asset.findUnique({ where: { id: row.assetId } });
      demand(asset && asset.visibility === "GAME" && asset.type === "TARGET_SPRITE" && asset.status === "READY" && !asset.deletedAt
        && asset.ownerId === game.ownerId && asset.provider === LOCAL_PATCH_PROVIDER && asset.providerRequestId === gameId,
        `${hide.id} has an unavailable or unrelated asset`);
      const imageSha256 = sha(await c.storage.get(asset.storagePath));
      if (row.status === "APPROVED" || isLocalPatchAdvisoryVersion(scene.sceneVersion)) {
        demand(child.identityAssetId, "human approval requires its original identity");
        humanIdentitySha256 ??= readIdentityHash(child.identityAssetId);
        const binding = { gameId, hideId: hide.id, identityAssetId: child.identityAssetId,
          identitySha256: await humanIdentitySha256, assetId: asset.id, imageSha256, variantId: row.id, attempts: row.attempts,
          geometrySha256: localPatchGeometryDigest(row), judgeJson: row.judgeJson };
        if (isLocalPatchAdvisoryVersion(scene.sceneVersion)) {
          const humanSubset = partialRelease?.selected.some(item => item.hideId === hide.id && item.variantId === row.id
            && item.assetId === asset.id && item.imageSha256 === imageSha256 && item.attempts === row.attempts
            && item.geometrySha256 === localPatchPublicationGeometryHash(row));
          const geometrySha256 = localPatchPublicationGeometryHash(row);
          const spare = selectedSpare(placements,hide.id)?.choice;
          if (spare) {
            const evidence = JSON.parse(row.judgeJson ?? "null");
            demand(row.status === "GENERATED" && !humanSubset && row.id === spare.second.rowId
              && await spentSpareAttempt(c.db, { gameId, variantId: row.id, hideId: hide.id, sceneVersion: scene.sceneVersion, attempts: row.attempts })
              && evidence?.spareChoiceSha256 === spare.choiceSha256 && evidence.boardReview?.dual?.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,
              "Spare requires its own third image and verified MEDIUM decision");
          }
          const accepted = row.status === "APPROVED" ? scene.sceneVersion === 13 && await ownerSavedAppearanceAuthorized(c.db, { ...binding, geometrySha256 })
            : row.status === "GENERATED" && (humanSubset || await hasLocalPatchPublicationPolicy(c, { ...binding, sceneVersion: scene.sceneVersion, geometrySha256 }));
          demand(accepted,
          `${hide.id} has no publication policy for these pixels, identity and tap geometry`);
        } else demand(await hasLocalPatchHumanApproval(c, binding), `${hide.id} has no human approval for these pixels and tap geometry`);
      } else {
        const receipt = JSON.parse(row.judgeJson ?? "null");
        demand(receipt && receipt.hide === hide.id && receipt.pose === hide.pose && receipt.judgedSha256 === imageSha256,
          `${hide.id} is not the picture that was judged`);
        const verdict = receipt.verdict;
        demand(verdict && localPatchVerdictSchema.parse({
          ...Object.fromEntries(JUDGE_CHECKS.map(key => [key, verdict[key]])),
          verdict: verdict.verdict, reason: verdict.reason, faults: verdict.faults,
        }).verdict === "pass", `${hide.id} has no passing visual verdict`);
      }
      demand(row.rectJson && row.hitRectJson && row.headAnchorJson, `${hide.id} has no tap geometry`);
      const sprite = SpriteRefSchema.parse({ kind: "image", url: signedAssetUrl(c, asset.id), width: asset.width, height: asset.height,
        rect: JSON.parse(row.rectJson), hitRect: JSON.parse(row.hitRectJson), anchor: JSON.parse(row.headAnchorJson) });
      return { targetId: hide.targetId, sprite, spriteByVariant: { A: sprite, B: sprite } };
    };
    const sprites: Awaited<ReturnType<typeof verifySprite>>[] = [];
    if (sunburstTail || (ordinary && !partialRelease && !ownerSaved && includedHides.length === 3
      && (scene.sceneVersion === 12 || scene.sceneVersion === 13))) {
      // A complete Detectives board has three appearances. Read their proofs
      // together, keeping authored order and waiting for all reads on failure.
      demand(includedHides.length === 3, "Sunburst completion requires three appearances on every board");
      for (const result of await Promise.allSettled(includedHides.map(verifySprite))) {
        if (result.status === "rejected") throw result.reason;
        sprites.push(result.value);
      }
    } else {
      for (const hide of includedHides) sprites.push(await verifySprite(hide));
    }
    const world = worldForBoard(scene.sceneSlug);
    demand(world, `${scene.sceneSlug} has no world map`);
    worlds.set(world.slug, composeWorld(world, who, locale));
    const composed = composeScene(partialRelease ? { ...def, targets: def.targets.filter(target => includedHides.some(hide => hide.targetId === target.id)) } : def, who, sprites, locale);
    if (isLocalPatchAdvisoryVersion(scene.sceneVersion)) Object.assign(composed, {
      playMode: "find-any", appearancesPerBoard: includedHides.length, findsRequiredToAdvance: Math.min(3, includedHides.length),
    });
    if (partialRelease && includedHides.length !== board.hides.length) composed.celebration = { ...composed.celebration,
      completeText: tf(getDict(locale).game.scene.boardCompleted, { total: includedHides.length }) };
    if (partialRelease?.version === 2 && includedHides.length === 2) composed.retainedSubset = "qa-retained-subset/v1";
    // The patch includes the surroundings/occlusion already. Old foreground
    // overlays and sprite flips must not repaint or move the judged picture.
    composed.art = { ...composed.art, foreground: undefined };
    for (const target of composed.targets) {
      const alternate = includedHides.find(hide => hide.targetId === target.id &&
        (isKingdomAlternate(placements, hide.id) || effectiveReplacement(placements, hide.id)));
      const replacement = alternate && effectiveReplacement(placements, alternate.id);
      const authored = replacement && spareSlot(replacement.profile);
      for (const slot of target.slots) {
        slot.flip = false; slot.rotation = 0; slot.layer = "front";
        if (authored) Object.assign(slot, { x:authored.x, y:authored.y, scale:authored.scale, hintZone:authored.hintZone });
        if (alternate?.hint) slot.hintText = alternate.hint[locale];
      }
    }
    scenes.push({ ...composed, worldSlug: world.slug });
    await window?.renewLease?.();
    if (sunburstTail) {
      console.info("[local-patch] Sunburst publication", {
        stage: "verified-board", boards: scenes.length, elapsedMs: Math.round(performance.now() - assemblyStartedAt),
      });
    }
  }
  demand(worlds.size === 1, "the nine boards must belong to one world");
  const config = GameConfigSchema.parse(composeGame({ gameId, child: who, locale, packageTier: "ONE_WORLD", styleVersion: STYLE,
    scenes, worlds: [...worlds.values()], ...(game.giftJson ? { gift: JSON.parse(game.giftJson) } : {}) }));
  if (!game.scenes.every(scene => isCollectionVersion(scene.sceneVersion))) return config;
  const version = game.scenes[0]!.sceneVersion;
  const catalog = timeEntry(version, game.scenes[0]!.sceneSlug, layout)?.base.adventure ?? (version === 13 ? detectiveFamilyForBoard(game.scenes[0]!.sceneSlug).adventure
    : version === INTEGRATED_COLLECTION_VERSION ? INTEGRATED_WIZARD_CATALOG
      : version === REFRESHED_COLLECTION_VERSION ? REFRESHED_WIZARD_CATALOG : WIZARD_ADVENTURE_CATALOG);
  let base = placements.primaryPlacement ? spareAdventure(catalog, placements.primaryPlacement) : catalog;
  if (usesKingdomFallbackPrimary(placements)) base = kingdomFallbackAdventure(base);
  const adventure = (placements.spares ?? []).reduce((result, entry) =>
    entry.choice && !entry.restoredPrimary ? spareAdventure(result, entry.projected ?? entry.release) : result, base);
  return attachAdventureBook(config, adventure,
    scenes.map(scene => scene.slug), partialRelease?.version === 2 ? { verifiedSubset: Object.fromEntries(scenes.filter(scene => scene.targets.length === 2)
      .map(scene => [scene.slug, scene.targets.map(target => target.id)])) } : {});
}

/** Publish only an entirely verified world, atomically with the worker fence. */
export async function finishLocalPatchGame(c: Container, gameId: string, fence: (tx: Prisma.TransactionClient) => Promise<void>,
  options: { transactionTimeoutMs?: 30_000 | 120_000; sunburstTail?: SunburstTailPublication; ownerSaved?: readonly OwnerSavedAppearance[];
    ownerBudgetAuthorizationSha256?: string; ordinary?: PublicationWindow } = {}): Promise<void> {
  const config = await assembleLocalPatchGame(c, gameId, options.sunburstTail, options.ownerSaved, options.ordinary);
  const deadlineAt = options.sunburstTail?.deadlineAt ?? options.ordinary?.deadlineAt;
  if (deadlineAt !== undefined && deadlineAt - Date.now() < 25_000) throw new LocalPatchPublicationDeadline();
  if (options.ownerSaved) demand(config.scenes.length === 9 && config.scenes.every(scene => scene.targets.length === 3),
    "owner approval requires all 27 appearances");
  if (options.sunburstTail) {
    demand(config.scenes.length === 9 && config.scenes.every(scene => scene.targets.length === 3), "Sunburst completion requires all 27 appearances");
    console.info("[local-patch] Sunburst publication", { stage: "commit" });
  }
  const assetIds = [config.child.avatarUrl, ...config.scenes.flatMap(s => s.targets.map(t => t.sprite.kind === "image" ? t.sprite.url : ""))]
    .map(url => /\/api\/assets\/([^?]+)/.exec(url)?.[1]).filter((id): id is string => !!id);
  await withTransactionRetry(c.db, async tx => {
    await fence(tx);
    demand(!await identityRevisionPending(tx, gameId), "reference revision blocks publication");
    const game = await tx.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
    const count = await tx.asset.count({ where: { id: { in: assetIds }, ownerId: game.ownerId, status: "READY", deletedAt: null, visibility: "GAME" } });
    const expectedAssets = 1 + config.scenes.reduce((sum, scene) => sum + scene.targets.length, 0);
    demand(count === expectedAssets && new Set(assetIds).size === expectedAssets, "all appearances and the avatar must remain available at publication");
    const contentVersions = await tx.gameScene.findMany({ where: { gameId }, select: { sceneVersion: true } });
    const contentVersion = contentVersions[0]?.sceneVersion;
    demand(contentVersions.length === 9 && contentVersions.every(scene => scene.sceneVersion === contentVersion), "publication needs one pinned content version");
    if (options.sunburstTail) {
      const grant = await qaSunburstTailCompletionActive({ ...c, db: tx as Container["db"], storage: new DbStorage(tx) }, gameId);
      demand(contentVersion === 13 && grant?.authorizationSha256 === options.sunburstTail.authorizationSha256,
        "the original paid Sunburst world and its exact completion grant must still be active");
    }
    const budget = boardWizardBudgetOf({ ...c, db: tx as unknown as Container["db"] }, 1, {}, options.ownerBudgetAuthorizationSha256);
    const worldId = boardWizardWorldId(gameId);
    if (!options.ownerBudgetAuthorizationSha256) {
      const enrolled = !!await subjectUpgradeOf(tx, gameId);
      demand(await localPatchBudgetReadyForPublication(budget, worldId, contentVersion,
        { reviewRecoveryV2: enrolled, reviewRecoveryV3: enrolled && (contentVersion === 13 ? await detectiveAutomaticRecoveryQualified(tx, gameId) : !!await leanReviewRecoveryOf(tx, gameId)),
          capacityContinuation: approval => capacityContinuationPublishable(tx, gameId, approval),
          singleLowContinuation: async approval => {
            if (env().APP_ENV === "production" && !env().QA_IMAGE26_TRIAL &&
                await (await import("./structured-server-recovery")).structuredServerReservation26({ db: tx }, gameId, worldId, approval.requestKey)) return true;
            return singleLowContinuationPublishable(tx, gameId, approval);
          },
          sourceReferenceContinuation: approval => identityRevisionContinuationPublishable(tx, budget, gameId, approval),
          journeyProviderRetryContinuation: async approval => (await import("./journey-source-head-recovery")).journeyWallProviderRetryPublishable(tx, gameId, approval) }),
        "unresolved spending must be reconciled before publication");
    }
    const audit = await budget.audit(worldId);
    if (options.ownerBudgetAuthorizationSha256)
      demand(contentVersion === 13 && options.ownerSaved && !audit.held && !audit.pendingRequestKeys.length,
        "owner recovery requires the authorized ledger with no pending work");
    if (options.sunburstTail)
      demand(audit.capMicroUsd === options.sunburstTail.capMicroUsd && audit.committedMicroUsd <= audit.capMicroUsd,
        "the Sunburst completion must remain within its original cumulative cap");
    demand(await image26PublicationAllowed(c, tx, gameId, { kind: "publish", ownerId: game.ownerId }),
      "this trial no longer authorizes publication for the paid owner");
    // QA uses durable FileBlob storage. Honor the parent's original-photo
    // privacy choice in the same commit that first exposes a playable config.
    const child = game.childProfile;
    if (child?.originalPhotoAssetId && !child.retainOriginalPhoto) {
      demand(c.storage.id === "db", "publication requires durable database storage");
      const photo = await tx.asset.findUniqueOrThrow({ where: { id: child.originalPhotoAssetId } });
      demand(photo.ownerId === game.ownerId && photo.type === "ORIGINAL_PHOTO", "the original photograph is not owned by this game");
      await tx.fileBlob.deleteMany({ where: { key: photo.storagePath } });
      await tx.asset.update({ where: { id: photo.id }, data: { status: "DELETED", deletedAt: new Date() } });
      const identityReceipt = await identityGateReceiptOf(tx, child.identityAssetId!);
      demand(identityReceipt && identityReceiptReadyForPublication(identityReceipt, contentVersion) && identityReceipt?.provenance?.photoAssetId === photo.id && identityReceipt?.provenance?.ageYears === child.ageYears,
        "the privacy purge must belong to the approved identity");
      await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: "local-patch:photo-purged-after-approval", entityType: "Asset", entityId: child.identityAssetId!,
        metaJson: JSON.stringify({ photoAssetId: photo.id, ageYears: child.ageYears, approvalFingerprint: identityReceipt.fingerprint }) } });
      await tx.childProfile.update({ where: { id: child.id }, data: { originalPhotoAssetId: null } });
    }
    for (const scene of config.scenes) await tx.gameScene.update({ where: { gameId_sceneSlug: { gameId, sceneSlug: scene.slug } },
      data: { generationStatus: "GENERATED", configJson: JSON.stringify(scene) } });
    const now = new Date();
    await tx.game.update({ where: { id: gameId }, data: { configJson: JSON.stringify(config), status: "READY", readyAt: now, lastError: null } });
    await tx.generationJob.update({ where: { id: `job_${gameId}` }, data: { status: "DONE", currentStep: null, lastError: null } });
    await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: "local-patch:ready", entityType: "Game", entityId: gameId,
      metaJson: JSON.stringify({ boards: 9, targets: expectedAssets - 1, configSha256: sha(Buffer.from(JSON.stringify(config))), settledMicroUsd: audit.settledMicroUsd }) } });
    if (isLocalPatchAdvisoryVersion(contentVersion ?? 0)) await enqueueLocalPatchNotifications(c, tx, gameId, config);
  }, { ...(options.sunburstTail || options.ownerBudgetAuthorizationSha256 ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } : {}),
    maxWait: 10_000, timeout: Math.min(options.transactionTimeoutMs ?? 30_000,
    deadlineAt === undefined ? Infinity : Math.max(1, deadlineAt - Date.now() - 11_000)) });
}

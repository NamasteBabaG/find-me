import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { SPARE_FIRST, SPARE_CHOICE, SPARE_IDENTITY_CORRECTION } from "./spare-choice";
import { Prisma } from "@prisma/client";
import { deleteAdventureAlbum } from "../adventure-album.service";
import type { Container } from "../container";
import type { Actor } from "../audit.service";
import { newId } from "../../lib/ids";
import { bindListBatches } from "../../infra/db/bind-list-batches";
import { LOCAL_PATCH_STYLE, localPatchPrivateInventory } from "./local-patch-world";
import { LOCAL_PATCH_PROVIDER } from "./local-patch-hide";
import { localPatchNotificationPrefix } from "../local-patch-notifications";
import { avatarRepairLineageAssets } from "./avatar-repair-lineage";
import { purgeAdminAlertNotifications } from "../admin-alert-deletion";
import { SOURCE_FIGURE_ACTION } from '../../domain/generation/source-figure-return';
import { GIZA_FOOTWEAR_ACTION } from "./giza-footwear-record";
import { TOKYO_SPARE_WINDOW_ACTION } from "./tokyo-spare-window";
import { SOURCE_BODY_GAP_ACTION } from '../../domain/generation/source-body-gap';
import { PLAYER_SCALE_ACTION } from '../../domain/generation/source-body-seam';
import { BOARD_SPARE_RELEASE_ACTION } from "./board-spare-release";
import { BOARD_SPARE_CHOICE } from "./spare-choice";
import { PLAYER_ART_FIRST_SHOT, PLAYER_ART_PAIR_CHOICE } from "./player-art-pair";
import { FINAL_ART_CHOICE_ACTION, FINAL_ART_SHOT_ACTION, OWNER_ART_SHOT_ACTION } from "./player-art-final-receipt";
import { OWNER_ART_ACTION, OWNER_ART_DECIDED, OWNER_ART_REQUEST_ATTEMPT } from "./owner-art-choice-record";
import { OWNER_SHEET_ACTION, OWNER_SHEET_DECIDED } from "./owner-sheet-record";
import { TRIO_SELECTION,TRIO_SNAPSHOT } from '../../domain/generation/retained-trio';
import { SCALE_ACTION } from '../../domain/generation/play-scale-reading';
import { JOURNEY_SOURCE_HEAD_ACTION, JOURNEY_HEAD_FRAME_REPLAY_ACTION, JOURNEY_SUNBURST_HEAD_ACTION } from '../../domain/generation/journey-source-head';
import { JOURNEY_SUNBURST_TAIL_ACTION } from '../../domain/generation/journey-sunburst-tail';
import { JOURNEY_WALL_COAT_ACTION } from '../../domain/generation/journey-wall-coat';
import { JOURNEY_PARIS_CHAIR_ACTION } from '../../domain/generation/journey-paris-chair';
import { JOURNEY_WALL_PROVIDER_RETRY_ACTION, JOURNEY_WALL_REPLACEMENT_ACTION } from '../../domain/generation/journey-source-head';
import { QA_FIVE_COMPLETION_ACTION } from '../../domain/generation/qa-five-dollar-completion';
import { QA_SUNBURST_TAIL_COMPLETION_ACTION } from '../../domain/generation/qa-sunburst-tail-completion';
import { RETAINED_WINDOW_ACTION } from '../../domain/generation/retained-window';
import { KINGDOM_FALLBACK_RECOVERY_ACTION } from '../../../content/detectives/kingdom/fallback-placement-v1';
import { ONE_HIDE_ACTION, ONE_HIDE_REVIEW_ACTION, OWNER_HIDE_SET } from "./one-hide-owner-record";
import { readIdentitySourcePin } from "./identity-source-release";

function demand(value: unknown, message: string): asserts value {
  if (!value) throw new Error(`LOCAL_PATCH_DELETE: ${message}`);
}

/** image26-production/v1: the world's own records that carry a digest of the child's photo, sheet or paintings. */
const PRODUCTION_GAME_DIGESTS = ["generation:subject-upgrade", "generation:sol-background-review", "generation:single-medium-policy",
  "generation:source-crown-pixels/v1", "local-patch:published-by-policy"];
/** The same, for an identity sheet or avatar this deletion removes (never one another game still uses). */
const PRODUCTION_ASSET_DIGESTS = ["board-wizard:identity-style-reviewed", "board-wizard:identity-direct-likeness", "sheet:painted",
  "local-patch:photo-purged-after-approval"];

/** A production enrollment; an unreadable pin is read as one, so it can never keep a child's digests. */
async function productionWorld(tx: Prisma.TransactionClient, gameId: string): Promise<boolean> {
  try { return (await readIdentitySourcePin(tx, gameId))?.authority?.kind === "production"; }
  catch { return true; }
}

/** Preserve aliases and other games'/children's assets, even for one owner. */
async function sharedElsewhere(tx: Prisma.TransactionClient, asset: { id: string; storagePath: string }, gameId: string, childId: string | null) {
  const aliases = await tx.asset.findMany({ where: { storagePath: asset.storagePath }, select: { id: true } });
  const ids = aliases.map(a => a.id);
  return aliases.length !== 1
    || await tx.childProfile.count({ where: { ...(childId ? { NOT: { id: childId } } : {}), OR: [
      { originalPhotoAssetId: { in: ids } }, { identityAssetId: { in: ids } }, { avatarAssetId: { in: ids } },
    ] } }) > 0
    || await tx.targetInstance.count({ where: { gameScene: { gameId: { not: gameId } }, spriteAssetId: { in: ids } } }) > 0
    || await tx.targetVariantAsset.count({ where: { targetInstance: { gameScene: { gameId: { not: gameId } } }, assetId: { in: ids } } }) > 0;
}

/** One transaction stops the game, revokes its lease and links, and purges the
 * exact private graph, including retained replies and unlinked late-worker rows.
 * The separate metadata-only budget deliberately survives the deletion. */
export async function deleteLocalPatchGame(c: Container, gameId: string, actor: Actor, userId?: string): Promise<boolean> {
  const progress = { authorized: false, fenced: false };
  try { return await deleteLocalPatchGameOnce(c, gameId, actor, progress, userId); }
  catch (error) {
    // image26-production/v1 (enrollment step 9): an authorized deletion that failed after its fence (a corrupt or foreign
    // inventory) leaves a production world and its child's data in place: a named hold, told once. A refused caller or
    // a lost race is not one. Production enrollments only; the deletion's own error stands.
    if (progress.authorized && progress.fenced) {
      const code = /^([A-Z0-9_]{3,40}):/.exec(error instanceof Error ? error.message : "")?.[1] ?? "error";
      await (await import("./production-holds")).recordProductionHold(c, gameId, { reason: "deletion-failed", detail: code });
    }
    throw error;
  }
}

async function deleteLocalPatchGameOnce(c: Container, gameId: string, actor: Actor,
    progress: { authorized: boolean; fenced: boolean }, userId?: string): Promise<boolean> {
  demand(c.storage.id === "db", "DB-backed private storage required");
  return withTransactionRetry(c.db, async tx => {
    progress.authorized = progress.fenced = false; // each retried attempt proves its own
    const game = await tx.game.findUnique({ where: { id: gameId }, include: { childProfile: true } });
    if (!game || game.deletedAt || game.status === "DELETED" || userId && userId !== game.ownerId) return false;
    demand(game.styleVersion === LOCAL_PATCH_STYLE, "Wrong deletion engine");
    if (actor.type === "ADMIN") {
      const administrator = await tx.user.findUnique({ where: { id: actor.id }, select: { email: true } });
      demand(administrator && (c.adminEmails ?? []).some(email => email.trim().toLowerCase() === administrator.email.trim().toLowerCase()), "Administrator not authorized");
    } else demand(actor.type === "USER" && actor.id === game.ownerId && userId === game.ownerId, "Owner authorization required");
    progress.authorized = true;

    const now = new Date();
    const fenced = await tx.game.updateMany({ where: { id: gameId, updatedAt: game.updatedAt, deletedAt: null, styleVersion: LOCAL_PATCH_STYLE },
      data: { status: "DELETED", deletedAt: now, configJson: null, title: null, giftJson: null, lastError: null, draftToken: null } });
    demand(fenced.count === 1, "Deletion lost its game fence");
    progress.fenced = true;
    // Revoking the numeric claim also defeats a worker's delayed catch/release.
    await tx.generationJob.updateMany({ where: { gameId }, data: {
      status: "DONE", attempts: { increment: 1 }, currentStep: null, stepsJson: "{}", lastError: null,
    } });
    await purgeAdminAlertNotifications(tx, gameId);
    const inventory = await localPatchPrivateInventory({ db: tx }, gameId);
    const keys = new Set(inventory.retainedPurchaseKeys), ids = new Set<string>();
    // Immutable email bodies can contain the child's name and bearer play link.
    // They belong to this game's private graph, never to the accounting ledger.
    for (const blob of await tx.fileBlob.findMany({ where: { key: { startsWith: localPatchNotificationPrefix(gameId) } }, select: { key: true } })) keys.add(blob.key);
    await tx.auditLog.updateMany({ where: { entityType: "Game", entityId: gameId, action: "local-patch:notification-pending" },
      data: { action: "local-patch:notification-cancelled" } });
    // The bounded pilot duplicates prior child assessments for its review trail.
    // Keep the audit event, not that private text, after the game's deletion.
    // Accounting lives in the separate ledger and is deliberately untouched.
    await tx.auditLog.updateMany({ where: { entityType: "Game", entityId: gameId,
      action: { startsWith: "local-patch:quality-pilot" } }, data: { metaJson: null } });
    await tx.auditLog.updateMany({ where: { entityType: "Game", entityId: gameId,
      action: { in: ["local-patch:extra-attempt", "local-patch:partial-release", "local-patch:legacy-head-source-corrected",
        "local-patch:qa-guided-repair-context", "local-patch:visible-head-policy-corrected", "local-patch:retained-normal-head-restored",
        TRIO_SNAPSHOT, TRIO_SELECTION, PLAYER_ART_FIRST_SHOT, PLAYER_ART_PAIR_CHOICE, FINAL_ART_CHOICE_ACTION, FINAL_ART_SHOT_ACTION,
        OWNER_ART_SHOT_ACTION, OWNER_ART_ACTION, OWNER_ART_DECIDED, OWNER_ART_REQUEST_ATTEMPT, OWNER_SHEET_ACTION,
        BOARD_SPARE_RELEASE_ACTION, BOARD_SPARE_CHOICE, SCALE_ACTION, "generation:missing-first-identity/v1",
        "generation:image-capacity-wait/v1", "generation:qa-progress-wait/v1",
        "local-patch:head-pixel-correction", SOURCE_FIGURE_ACTION, GIZA_FOOTWEAR_ACTION, TOKYO_SPARE_WINDOW_ACTION, SOURCE_BODY_GAP_ACTION, PLAYER_SCALE_ACTION, JOURNEY_SOURCE_HEAD_ACTION, JOURNEY_SUNBURST_HEAD_ACTION, JOURNEY_SUNBURST_TAIL_ACTION, JOURNEY_HEAD_FRAME_REPLAY_ACTION,
        QA_FIVE_COMPLETION_ACTION, QA_SUNBURST_TAIL_COMPLETION_ACTION, JOURNEY_WALL_REPLACEMENT_ACTION, JOURNEY_WALL_PROVIDER_RETRY_ACTION, JOURNEY_WALL_COAT_ACTION, JOURNEY_PARIS_CHAIR_ACTION,
        RETAINED_WINDOW_ACTION, RETAINED_WINDOW_ACTION + ':once', RETAINED_WINDOW_ACTION + ':alternate-once',
        SPARE_FIRST, SPARE_CHOICE, SPARE_IDENTITY_CORRECTION, KINGDOM_FALLBACK_RECOVERY_ACTION, ONE_HIDE_ACTION, ONE_HIDE_REVIEW_ACTION, OWNER_HIDE_SET] } }, data: { metaJson: null } });
    let sharedAssetsRetained = 0;
    for (const batch of bindListBatches(inventory.assetIds)) {
      for (const asset of await tx.asset.findMany({ where: { id: { in: batch } } })) {
        demand(asset.ownerId === game.ownerId && asset.provider === LOCAL_PATCH_PROVIDER && asset.providerRequestId === gameId
          && ["TARGET_SPRITE", "REJECTED_PATCH"].includes(asset.type) && ["PRIVATE", "GAME"].includes(asset.visibility)
          && asset.storagePath === `${asset.visibility.toLowerCase()}/${asset.id}.png`, "Private image ownership or purpose changed");
        if (await sharedElsewhere(tx, asset, gameId, null)) { sharedAssetsRetained++; continue; }
        keys.add(asset.storagePath); ids.add(asset.id);
      }
    }

    const child = game.childProfile;
    const sharedChild = !!child && await tx.game.count({ where: { childProfileId: child.id, deletedAt: null, NOT: { id: gameId } } }) > 0;
    if (!sharedChild) {
      // An owner's answer about the base character stays readable while another game still publishes with it.
      const games = child ? await tx.game.findMany({ where: { childProfileId: child.id }, select: { id: true } }) : [{ id: gameId }];
      for (const batch of bindListBatches(games.map(row => row.id)))
        await tx.auditLog.updateMany({ where: { entityType: "Game", entityId: { in: batch }, action: OWNER_SHEET_DECIDED }, data: { metaJson: null } });
    }
    if (child && !sharedChild) {
      demand(child.ownerId === game.ownerId, "Child ownership changed");
      const childAssets: Array<readonly [string | null, string]> = [[child.identityAssetId, "IDENTITY_SHEET"], [child.avatarAssetId, "AVATAR"], [child.originalPhotoAssetId, "ORIGINAL_PHOTO"]];
      // A best-of-two comparison retains the unselected image too. It belongs
      // to this child's deletion graph even though the profile no longer points at it.
      const candidates = await tx.auditLog.findMany({ where: { action: "identity-best-of-two:candidate", entityType: "Game", entityId: gameId } });
      for (const row of candidates) {
        const record = JSON.parse(row.metaJson ?? "null");
        demand(record?.childId === child.id, "Candidate record belongs to another child");
        for (const candidate of [record.first, record.second]) {
          demand(typeof candidate?.identityAssetId === "string" && typeof candidate?.avatarAssetId === "string", "Invalid candidate inventory");
          childAssets.push([candidate.identityAssetId, "IDENTITY_SHEET"], [candidate.avatarAssetId, "AVATAR"]);
        }
      }
      // A recut can have committed while its old-avatar cleanup failed or
      // its COMMIT acknowledgement was lost. The same commit retained every
      // replaced address, including repairs initiated from a sibling game.
      for (const asset of await avatarRepairLineageAssets(tx, { childId: child.id, ownerId: game.ownerId })) {
        childAssets.push([asset.id, "AVATAR"]);
      }
      for (const [assetId, type] of childAssets) {
        if (!assetId) continue;
        const asset = await tx.asset.findUniqueOrThrow({ where: { id: assetId } });
        demand(asset.ownerId === game.ownerId && asset.type === type
          && (asset.visibility === "PRIVATE" || type === "AVATAR" && asset.visibility === "GAME"), "Child asset ownership or purpose changed");
        if (await sharedElsewhere(tx, asset, gameId, child.id)) { sharedAssetsRetained++; continue; }
        keys.add(asset.storagePath); ids.add(asset.id);
      }
      await tx.childProfile.update({ where: { id: child.id }, data: {
        identityAssetId: null, avatarAssetId: null, originalPhotoAssetId: null, photoCropJson: null, deletedAt: now,
      } });
    }
    let privateKeysPurged = 0;
    for (const batch of bindListBatches(keys)) {
      privateKeysPurged += (await tx.fileBlob.deleteMany({ where: { key: { in: batch } } })).count;
    }
    for (const batch of bindListBatches(ids)) {
      // The split review can be interrupted after its first private answer.
      // Scrub both copies for deleted sheets, never a shared candidate or the
      // independent cost ledger. Older, unrelated audit actions are untouched.
      const direct = await tx.auditLog.findMany({ where: { entityType: "Asset", entityId: { in: batch },
        action: "board-wizard:identity-direct-likeness" }, select: { entityId: true } });
      if (direct.length) await tx.auditLog.updateMany({ where: { entityType: "Asset",
        entityId: { in: direct.map(r => r.entityId) },
        action: { in: ["board-wizard:identity-direct-likeness", "board-wizard:identity-style-reviewed"] } },
        data: { metaJson: null } });
      await tx.asset.updateMany({ where: { id: { in: batch } }, data: { status: "DELETED", deletedAt: now } });
    }
    if (await productionWorld(tx, gameId)) {
      // image26-production/v1 (enrollment step 10): a production world was drawn from a real family photo, so the
      // records that name the photo, the sheet or a painted hide by its digest (and the child's age) keep their event
      // and lose that text, as the pilot's assessments do above. The seal and the pins hold no child data and stay.
      await tx.auditLog.updateMany({ where: { entityType: "Game", entityId: gameId, action: { in: PRODUCTION_GAME_DIGESTS } },
        data: { metaJson: null } });
      for (const batch of bindListBatches(ids)) await tx.auditLog.updateMany({ where: { entityType: "Asset", entityId: { in: batch },
        action: { in: PRODUCTION_ASSET_DIGESTS } }, data: { metaJson: null } });
    }
    await tx.targetVariantAsset.updateMany({ where: { targetInstance: { gameScene: { gameId } } }, data: {
      assetId: null, rejectedAssetIdsJson: null, judgeJson: null, usageJson: null, lastError: null,
    } });
    await tx.targetInstance.updateMany({ where: { gameScene: { gameId } }, data: { spriteAssetId: null } });
    await tx.gameScene.updateMany({ where: { gameId }, data: { configJson: null } });
    await deleteAdventureAlbum(tx, gameId, c.databaseUrl);
    await tx.shareLink.updateMany({ where: { gameId }, data: { active: false, revokedAt: now } });
    await tx.auditLog.create({ data: { id: newId("aud"), actorType: actor.type, actorId: "id" in actor ? actor.id : null,
      action: "local_patch.deleted", entityType: "Game", entityId: gameId,
      metaJson: JSON.stringify({ privateKeysPurged, assetsPurged: ids.size, sharedAssetsRetained, sharedChildPreserved: sharedChild, accountingRetained: true }) } });
    return true;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}

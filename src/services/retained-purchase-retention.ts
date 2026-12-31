import { bindListBatches } from "../infra/db/bind-list-batches";
import { withTransactionRetry } from "../infra/db/retry-write-conflict";
import { EXPIRED_PURCHASE_TYPE, RETAINED_PURCHASE_TYPES, expiredPurchaseBytes, retainedPurchaseKeysFor } from "../infra/db/prisma-retained-purchase-store";
import { newId } from "../lib/ids";
import { deleteAsset } from "./asset.service";
import type { Container } from "./container";
import { withinStep } from "./photo-safety.service";

/**
 * The provider's raw answers and the drawings no game shows, after a game is finished.
 *
 * While a game is made both are working material: recovery replays a paid answer instead of buying it again, and
 * publication checks the answer against its bill. Once the game is delivered (or refunded) nothing reads them:
 * play is served from the stored config, and a delivered local-patch game cannot be regenerated. They are still
 * pictures of a child, so they get the same clock as rejected renders.
 *
 * An answer is replaced by a short marker, never removed. The money rules rest on "nothing retained" meaning "never
 * bought"; the marker keeps that true (the store refuses to read it, which also stops a second purchase) and keeps
 * the purchase date the daily spend count needs. The bill itself lives in WorldBudgetLedger and is not touched.
 *
 * Kept: every drawing the game shows, the identity sheet, the avatar, orders, payments and the ledger.
 */
export const FINISHED_GAME_DAYS = 14;
export const FINISHED_GAME_ACTION = "retention:finished-game-purged";
/** The first run has a backlog; the rest waits for the next hour. */
const GAMES_PER_RUN = 5;

const ids = (json: string | null): string[] => {
  try {
    const value: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
};

/** Finished, past the clock and not handled yet, oldest first. */
export async function finishedGamesToPurge(c: Container, now = new Date(), days = FINISHED_GAME_DAYS): Promise<string[]> {
  const before = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const games = await c.db.game.findMany({
    where: { deletedAt: null, styleVersion: "local-patch-world-v1", OR: [
      { status: "DELIVERED", deliveredAt: { lt: before } },
      { status: "REFUNDED", orders: { some: { refundedAt: { lt: before } }, none: { refundedAt: { gte: before } } } },
    ] },
    select: { id: true }, orderBy: { createdAt: "asc" },
  });
  const done = new Set<string>();
  for (const batch of bindListBatches(games.map(g => g.id)))
    for (const row of await c.db.auditLog.findMany({ where: { action: FINISHED_GAME_ACTION, entityType: "Game", entityId: { in: batch } }, select: { entityId: true } }))
      done.add(row.entityId);
  return games.map(g => g.id).filter(id => !done.has(id)).slice(0, GAMES_PER_RUN);
}

/** One game, in one transaction. Safe to repeat. */
export async function purgeFinishedGame(c: Container, gameId: string, now = new Date(), days = FINISHED_GAME_DAYS): Promise<{ answers: number; drawings: number } | null> {
  const before = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return withTransactionRetry(c.db, async tx => {
    const game = await tx.game.findUnique({ where: { id: gameId }, include: { orders: true, scenes: { include: { targets: { include: { variants: true } } } } } });
    if (!game || game.deletedAt || game.styleVersion !== "local-patch-world-v1") return null;
    // The game as it is now, not as the list found it.
    const finished = game.status === "DELIVERED" ? game.deliveredAt
      : game.status === "REFUNDED" ? game.orders.reduce<Date | null>((last, o) => o.refundedAt && (!last || o.refundedAt > last) ? o.refundedAt : last, null) : null;
    if (!finished || finished >= before) return null;
    if ((await tx.game.updateMany({ where: { id: game.id, status: game.status, updatedAt: game.updatedAt, deletedAt: null }, data: { updatedAt: game.updatedAt } })).count !== 1) return null;

    let answers = 0, waiting = 0;
    const ledger = await tx.worldBudgetLedger.findUnique({ where: { worldId: `${gameId}:board-wizard` } });
    const requests = ledger ? (JSON.parse(ledger.snapshotJson) as { requests: { requestKey: string; state: string }[] }).requests : [];
    for (const { requestKey, state } of requests) {
      let keys: string[];
      // A key the store cannot address was never retained.
      try { keys = retainedPurchaseKeysFor(ledger!.worldId, [requestKey]); } catch { continue; }
      // A call nobody has accounted for yet still needs its answer.
      if (state === "pending") { waiting++; continue; }
      const data = new Uint8Array(expiredPurchaseBytes(now));
      answers += (await tx.fileBlob.updateMany({ where: { key: { in: keys }, contentType: { in: [...RETAINED_PURCHASE_TYPES] } },
        data: { contentType: EXPIRED_PURCHASE_TYPE, data } })).count;
    }

    // Drawings QA turned down: listed on their own spot, painted for this game, and shown by nothing.
    const variants = game.scenes.flatMap(s => s.targets.flatMap(t => t.variants));
    const listed = [...new Set(variants.flatMap(v => ids(v.rejectedAssetIdsJson)))];
    const used = new Set([...variants.map(v => v.assetId), ...game.scenes.flatMap(s => s.targets.map(t => t.spriteAssetId))]);
    const guests = await tx.guestShare.findMany({ where: { gameId }, select: { configJson: true } });
    const album = await tx.adventureAlbumProgress.findUnique({ where: { gameId }, select: { snapshotJson: true } });
    const shown = [game.configJson, album?.snapshotJson, ...game.scenes.map(s => s.configJson), ...guests.map(g => g.configJson)].join("\n");
    const gone = new Set<string>(), step = withinStep(c, tx);
    for (const batch of bindListBatches(listed))
      for (const asset of await tx.asset.findMany({ where: { id: { in: batch }, status: "READY", type: "TARGET_SPRITE", provider: "local-patch", providerRequestId: gameId }, select: { id: true, storagePath: true } })) {
        if (used.has(asset.id) || shown.includes(asset.id)) continue;
        // Another record can point at the same stored picture.
        if (await tx.asset.count({ where: { storagePath: asset.storagePath, status: { not: "DELETED" }, NOT: { id: asset.id } } })) continue;
        await deleteAsset(step, asset.id);
        gone.add(asset.id);
      }
    for (const row of variants) {
      const before = ids(row.rejectedAssetIdsJson), kept = before.filter(id => !gone.has(id));
      if (kept.length !== before.length) await tx.targetVariantAsset.update({ where: { id: row.id }, data: { rejectedAssetIdsJson: kept.length ? JSON.stringify(kept) : null } });
    }
    const report = { answers, drawings: gone.size };
    // Not finished while a call is unaccounted for: the next run looks again.
    if (!waiting) await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: FINISHED_GAME_ACTION, entityType: "Game", entityId: gameId,
      metaJson: JSON.stringify({ ...report, after: `${days}d`, finishedAs: game.status }) } });
    return report;
  }, { maxWait: 10_000, timeout: 30_000 });
}

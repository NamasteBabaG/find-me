import { afterplay, type Shelf } from "@/domain/game/afterplay";
import { gameWorlds, parseGameConfig } from "@/domain/game/config";
import { adoptFinds, emptyProgress } from "@/domain/game/progress";
import type { Container } from "./container";
import { albumSeed } from "./adventure-album.service";
import { signedAssetUrl } from "./asset.service";

const assetId = (src: string) => /^\/api\/assets\/([A-Za-z0-9_-]+)(?:\?[^#]*)?$/.exec(src)?.[1];
const publicArt = (src: string) => /^\/scenes\/[a-z0-9_/-]+\.(?:png|webp|jpg)$/i.test(src);

/** Only the server's owner session can ask for siblings. No customer or child ID is accepted from the client. */
export async function otherAfterplayWorlds(c: Container, ownerId: string, gameId: string): Promise<Shelf[] | null> {
  if (!ownerId || !gameId) return null;
  const paid = {
    ownerId,
    deletedAt: null,
    status: { in: ["READY", "DELIVERED"] },
    familyChild: { ownerId, deletedAt: null },
    orders: { some: { userId: ownerId, paymentStatus: "PAID", refundedAt: null } },
  };
  const origin = await c.db.game.findFirst({ where: { ...paid, id: gameId }, select: { familyChildId: true } });
  if (!origin?.familyChildId) return null;
  const rows = await c.db.game.findMany({
    where: { ...paid, familyChildId: origin.familyChildId },
    orderBy: { updatedAt: "desc" },
    select: { id: true, configJson: true, adventureAlbum: { select: { snapshotJson: true } } },
  });
  if (!rows.some((r) => r.id === gameId)) return null;
  const selected = new Map<string, Shelf>();
  for (const row of rows) {
    if (row.id === gameId || !row.configJson || !row.adventureAlbum?.snapshotJson) continue;
    let cfg;
    try {
      cfg = parseGameConfig(row.configJson);
    } catch {
      continue;
    }
    if (cfg.gameId !== row.id) continue;
    const saved = albumSeed(cfg, row.adventureAlbum.snapshotJson);
    if (!saved) continue;
    const progress = adoptFinds(emptyProgress(cfg.gameId), cfg, saved.finds).progress;
    for (const w of gameWorlds(cfg)) {
      if (selected.has(w.slug)) continue;
      const shelf = afterplay(cfg, w, progress)?.shelf;
      if (
        !shelf ||
        !shelf.boards.every((b) => publicArt(b.base) && publicArt(b.thumb) && (!b.front || publicArt(b.front)))
      )
        continue;
      const layers = shelf.boards.flatMap((b) => b.spots.map((s) => s.layer!));
      const ids = layers.map((l) => assetId(l.url)).filter((id): id is string => Boolean(id));
      if (ids.length !== layers.length || new Set(ids).size !== ids.length) continue;
      const n = await c.db.asset.count({
        where: {
          id: { in: ids },
          ownerId,
          providerRequestId: row.id,
          type: "TARGET_SPRITE",
          status: "READY",
          deletedAt: null,
          visibility: "GAME",
        },
      });
      if (n !== ids.length) continue;
      layers.forEach((layer, i) => {
        layer.url = signedAssetUrl(c, ids[i]!);
      });
      selected.set(w.slug, shelf);
    }
  }
  return Array.from(selected.values());
}

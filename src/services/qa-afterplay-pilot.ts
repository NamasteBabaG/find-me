import { z } from "zod";
import { findWorld } from "../../content/worlds";
import { hasOriginalHides, picture, type Shelf } from "@/domain/game/afterplay";
import { composeScene, composeWorld } from "@/domain/game/compose";
import { ArtRectSchema } from "@/domain/game/config";
import { emptyProgress } from "@/domain/game/progress";
import { DETECTIVES_SCENE_VERSION } from "@/domain/scene/local-patch-versions";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import type { Locale } from "@/i18n/config";
import { retryDatabaseWrite } from "@/infra/db/retry-write-conflict";
import { hashToken } from "@/lib/ids";
import type { Container } from "./container";
import { signedAssetUrl } from "./asset.service";
import { sceneBySlug } from "./scene-catalog.service";

const PROVIDER = "qa-afterplay-v1";
const WEEK = 7 * 24 * 60 * 60 * 1000;
const patches = z.array(z.object({
  board: z.string(), version: z.literal(DETECTIVES_SCENE_VERSION),
  target: z.string(), asset: z.string().regex(/^ast_[a-f0-9]{32}$/),
  rect: ArtRectSchema.strict(), hit: ArtRectSchema.strict(),
  review: z.enum(["acceptable", "unresolved"]),
}).strict()).length(27);

// Only the imported, expiring diagnostic copy is accessible. A review code
// neither identifies an account nor authorizes any family/game API.
export async function pilotShelf(c: Container, code: string, locale: Locale, now = Date.now()): Promise<Shelf | null> {
  const key = code.replace(/[ -]/g, "").toLowerCase();
  if (c.storage.id !== "db" || !/^[a-f0-9]{32}$/.test(key)) return null;
  const batch = hashToken(key);
  const prefix = PROVIDER + "/" + batch + "/";
  const manifest = await c.db.fileBlob.findUnique({ where: { key: prefix + "index.json" } });
  if (!manifest || manifest.contentType !== "application/json") return null;
  const remaining = Math.floor((manifest.createdAt.getTime() + WEEK - now) / 1000);
  if (remaining < 1 || remaining > WEEK / 1000) return null;
  const parsed = patches.safeParse(JSON.parse(Buffer.from(manifest.data).toString("utf8")));
  if (!parsed.success || new Set(parsed.data.map(p => p.asset)).size !== 27) return null;
  const assets = await c.db.asset.findMany({
    where: { provider: PROVIDER, providerRequestId: batch, type: "TARGET_SPRITE", status: "READY",
      visibility: "GAME", deletedAt: null, mimeType: "image/png" },
    select: { id: true, storagePath: true, width: true, height: true, ownerId: true },
  });
  if (assets.length !== 27 || !assets[0]?.ownerId || assets.some(a => a.ownerId !== assets[0]!.ownerId)) return null;
  const child = { name: afterCopy[locale].sample, avatarUrl: "" };
  const world = composeWorld(findWorld("journey")!, child, locale);
  const shelf: Shelf = { id: world.slug, title: world.name, boards: [] };
  for (const { boardSlug } of world.nodes) {
    const def = sceneBySlug(boardSlug, DETECTIVES_SCENE_VERSION);
    const sprites = [];
    for (const target of def.targets) {
      const patch = parsed.data.find(p => p.board === boardSlug && p.target === target.id);
      const asset = assets.find(a => a.id === patch?.asset);
      if (!patch || !asset?.width || !asset.height || asset.storagePath !== prefix + asset.id + ".png") return null;
      // Keep the operator notice accurate. This view is never a publication verdict.
      if ((patch.review === "unresolved") !== (boardSlug === "paris" && target.id === "hide-1")) return null;
      sprites.push({ targetId: target.id, sprite: {
        kind: "image" as const, url: signedAssetUrl(c, asset.id, Math.min(3600, remaining)),
        width: asset.width, height: asset.height, rect: patch.rect, hitRect: patch.hit,
      } });
    }
    const scene = composeScene(def, child, sprites, locale);
    // Same layer semantics as local-patch-player. Occlusion is baked into each patch.
    scene.art = { ...scene.art, foreground: undefined };
    for (const target of scene.targets) for (const slot of target.slots) slot.layer = "front";
    const board = picture(scene, emptyProgress("qa-pilot"));
    if (!board || !hasOriginalHides(board)) return null;
    shelf.boards.push(board);
  }
  return shelf.boards.length === 9 ? shelf : null;
}

// The import writes both tables atomically with a single creation timestamp.
export async function purgeOldPilotCopies(c: Container, now: Date) {
  const createdAt = { lte: new Date(now.getTime() - WEEK) };
  const storagePath = { startsWith: PROVIDER + "/" };
  await retryDatabaseWrite(() => c.db.$transaction([
    c.db.asset.deleteMany({ where: { provider: PROVIDER, type: "TARGET_SPRITE", storagePath, createdAt } }),
    c.db.fileBlob.deleteMany({ where: { key: storagePath, createdAt } }),
  ]));
}

import sharp, { type Metadata } from "sharp";
import { hmacSign, newId, safeEqual } from "@/lib/ids";
import { gameAssetId } from "@/domain/adventure/image-binding";
import { parseGameConfig, type GameConfig } from "@/domain/game/config";
import { StorageNotFoundError } from "@/infra/storage/types";
import type { Container } from "./container";

/** IDENTITY_SHEET is the child drawn in the worlds style: PRIVATE, a reference, never shipped to a player. */
/** REJECTED_PATCH is a render QA threw out, kept private so a failing spot can be looked at. */
export type AssetType = "ORIGINAL_PHOTO" | "AVATAR" | "IDENTITY_SHEET" | "TARGET_SPRITE" | "THUMBNAIL" | "REJECTED_PATCH" | "PATCH_EVIDENCE" | "BOARD_ART" | "FIXED_WORLD_EVIDENCE";
export type AssetVisibility = "PRIVATE" | "GAME";

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MIN_PHOTO_SIDE = 400;
/**
 * A decoded frame is held in memory before anything else looks at it, so the
 * gate is on pixels and not only on the file's size on disk: 12MB of PNG can
 * declare 30000 × 30000.
 */
const MAX_PHOTO_PIXELS = 50_000_000;
/** The only formats we accept — and the only ones the file itself may BE. */
const FORMAT_MIME: Readonly<Record<string, string>> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

export type PhotoCheck = { ok: true; width: number; height: number; mimeType: string } | { ok: false; reason: string; code: "TOO_LARGE" | "BAD_TYPE" | "TOO_SMALL" | "UNREADABLE" };

/**
 * Photo quality gate — the parent-facing reasons are mapped in the UI copy.
 *
 * The declared MIME type is never trusted: it is the client's word for what it
 * sent. The verdict comes from the format the decoder actually finds, so an
 * SVG (or a GIF, or anything else) posted as `image/png` is refused instead of
 * being stored and served as a PNG it is not. The uploader re-encodes in the
 * browser, but a direct multipart POST does not go through it.
 */
export async function checkPhoto(buffer: Buffer, declaredMime: string): Promise<PhotoCheck> {
  void declaredMime;
  if (buffer.byteLength > MAX_UPLOAD_BYTES) return { ok: false, code: "TOO_LARGE", reason: "התמונה גדולה מדי (עד 12MB)." };
  let meta: Metadata;
  try {
    meta = await sharp(buffer, { failOn: "none" }).metadata();
  } catch {
    return { ok: false, code: "UNREADABLE", reason: "לא הצלחנו לקרוא את הקובץ." };
  }
  const mime = meta.format ? FORMAT_MIME[meta.format] : undefined;
  if (!mime) return { ok: false, code: "BAD_TYPE", reason: "אפשר להעלות JPG, PNG או WebP." };
  // An animated WebP is a film, not a portrait: which frame would the sheet be
  // drawn from? And a file's size on disk is not its size in memory — flat
  // white at 9000x6000 is a megabyte and a half on the wire and 162MB decoded.
  // Both are covered by real fixtures in interrupted-writes.test.ts.
  if ((meta.pages ?? 1) > 1) return { ok: false, code: "BAD_TYPE", reason: "אפשר להעלות JPG, PNG או WebP." };
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width * height > MAX_PHOTO_PIXELS) return { ok: false, code: "TOO_LARGE", reason: "התמונה גדולה מדי (עד 12MB)." };
  if (Math.min(width, height) < MIN_PHOTO_SIDE) return { ok: false, code: "TOO_SMALL", reason: "התמונה קטנה מדי. כדאי צילום ברור מהכתפיים ומעלה." };
  return { ok: true, width, height, mimeType: mime };
}

function extFor(mime: string): string {
  return mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
}

const assetKey = (visibility: AssetVisibility, id: string, mimeType: string) => `${visibility.toLowerCase()}/${id}.${extFor(mimeType)}`;

/**
 * A child's photo on storage that cannot join a transaction (a developer's disk; production keeps photos in the
 * database, where the step that points at a photo also writes it). Keren, 15.12: a process that died between storing
 * the bytes and cleaning up left the photo behind, with nothing pointing at it and nothing to find it.
 * A note naming the asset and its key is written before anything is checked; the step settles it, then writes the
 * bytes. A note older than `pendingPhotoMs` belongs to an upload that died: the sweep, on every maintenance tick,
 * deletes its bytes (Codex, 15.12: hourly retention on a 30-minute note kept a photo up to 90 minutes).
 * The note holds the asset id and its storage key, nothing from the picture.
 */
const pendingAction = "photo_upload_pending";
export const pendingPhotoMs = 15 * 60_000;
const pendingId = (assetId: string) => `aud_photo_pending_${assetId}`;
export type PendingPhoto = { id: string; key: string };

export async function reservePendingPhoto(c: Container, visibility: AssetVisibility, mimeType: string): Promise<PendingPhoto> {
  const id = newId("ast"), key = assetKey(visibility, id, mimeType);
  await c.db.auditLog.create({ data: { id: pendingId(id), actorType: "SYSTEM", action: pendingAction, entityType: "Asset", entityId: id,
    metaJson: JSON.stringify({ key }) } });
  return { id, key };
}

/** Inside the step, before the bytes are written. False when the sweep already took the note: nothing may be written. */
export async function settlePendingPhoto(tx: Pick<Container["db"], "auditLog">, assetId: string): Promise<boolean> {
  return (await tx.auditLog.deleteMany({ where: { id: pendingId(assetId), action: pendingAction } })).count === 1;
}
const sweepingAction = "photo_upload_sweeping";

/** An upload that was not accepted: its bytes, if any were written, then its note. What fails is left to the sweep. */
export async function abandonPendingPhoto(c: Container, note: PendingPhoto): Promise<void> {
  try {
    await c.storage.delete(note.key);
    await c.db.auditLog.deleteMany({ where: { id: pendingId(note.id) } });
  } catch {
    console.error("[asset] pending photo left for the sweep");
  }
}

/**
 * The photos of uploads that died before their step. A note is claimed (marked) before its photo is deleted, so a
 * step still running is refused; a sweep that fails part-way keeps its marked note for the next run.
 */
export async function sweepPendingPhotos(c: Container, now: Date): Promise<number> {
  const stale = await c.db.auditLog.findMany({ where: { OR: [{ action: sweepingAction },
    { action: pendingAction, createdAt: { lt: new Date(+now - pendingPhotoMs) } }] } });
  let swept = 0;
  for (const note of stale) {
    if (note.action === pendingAction
      && (await c.db.auditLog.updateMany({ where: { id: note.id, action: pendingAction }, data: { action: sweepingAction } })).count !== 1) continue;
    const asset = await c.db.asset.findUnique({ where: { id: note.entityId } });
    if (asset) await deleteAsset(c, asset.id);
    else {
      // The bytes may have been written without their row.
      const key = (JSON.parse(note.metaJson ?? "{}") as { key?: unknown }).key;
      // A legacy sprite can have reached disk before the asset and its
      // variant committed. Never follow arbitrary GAME paths from metadata.
      const orphanSprite = note.entityType === "Asset" && note.actorType === "SYSTEM" &&
        /^ast_[a-z0-9]{20}$/i.test(note.entityId) && note.id === pendingId(note.entityId) &&
        key === assetKey("GAME", note.entityId, "image/webp");
      if (typeof key === "string" && (key.startsWith("private/") || orphanSprite)) await c.storage.delete(key);
    }
    await c.db.auditLog.deleteMany({ where: { id: note.id } });
    swept++;
  }
  return swept;
}

export async function storeAsset(
  c: Container,
  input: { id?: string; ownerId?: string | null; type: AssetType; visibility: AssetVisibility; buffer: Buffer; mimeType: string; width?: number; height?: number; provider?: string; providerRequestId?: string; costCents?: number },
) {
  const id = input.id ?? newId("ast");
  const key = assetKey(input.visibility, id, input.mimeType);
  await c.storage.put(key, input.buffer, input.mimeType);
  return c.db.asset.create({
    data: {
      id,
      ownerId: input.ownerId ?? null,
      type: input.type,
      visibility: input.visibility,
      storagePath: key,
      mimeType: input.mimeType,
      width: input.width ?? null,
      height: input.height ?? null,
      bytes: input.buffer.byteLength,
      provider: input.provider ?? "upload",
      providerRequestId: input.providerRequestId ?? null,
      // A whole-cent column; the exact figure of a hiding spot lives in its variant row's ledger.
      costCents: Math.round(input.costCents ?? 0),
    },
  });
}

/**
 * GAME-visibility assets (avatar sticker, sprites) are addressed by an
 * unguessable signed URL — safe to embed in the play config. PRIVATE assets
 * (the original photo) never get a signed URL; they need an owner/admin session.
 *
 * A signature expires, so a link that leaks out of a game stops working. The
 * config is re-signed every time it is served (see `withFreshAssetUrls`), so the
 * lifetime only has to outlast one sitting, not the game.
 */
export const ASSET_URL_TTL_SECONDS = 7 * 24 * 60 * 60;
const ASSET_URL_BUCKET_SECONDS = 10 * 60;

function assetSignature(secret: string, assetId: string, expires: number): string {
  return hmacSign(`asset:${assetId}:${expires}`, secret).slice(0, 32);
}

export function signedAssetUrl(c: Pick<Container, "secret">, assetId: string, ttlSeconds = ASSET_URL_TTL_SECONDS): string {
  const nowSeconds = Math.floor(Date.now() / 1000);
  // The default week's URL stays stable across status polls and config reads.
  // Round DOWN: validity is never extended beyond the requested lifetime.
  // Custom TTLs remain exact, especially those shorter than a bucket.
  const issuedAt = ttlSeconds === ASSET_URL_TTL_SECONDS
    ? Math.floor(nowSeconds / ASSET_URL_BUCKET_SECONDS) * ASSET_URL_BUCKET_SECONDS
    : nowSeconds;
  const expires = issuedAt + ttlSeconds;
  return `/api/assets/${assetId}?e=${expires}&s=${assetSignature(c.secret, assetId, expires)}`;
}

/** Only `secret` is read from the container, so this stays trivially unit-testable. */
export function verifyAssetSignature(c: Pick<Container, "secret">, assetId: string, sig: string | null, expires: string | null, now = Date.now()): boolean {
  if (!sig || !expires) return false;
  const exp = Number(expires);
  if (!Number.isFinite(exp) || exp * 1000 < now) return false;
  return safeEqual(assetSignature(c.secret, assetId, exp), sig);
}

/**
 * Re-sign every asset URL in a stored game config.
 *
 * The config is composed once and kept, but its signatures expire — so the
 * moment a config is handed to a player (or an admin), the URLs are refreshed.
 * Matching on the asset id rather than the whole URL means a config written by
 * an older version is upgraded on the way out.
 */
export function withFreshAssetUrls<T>(c: Pick<Container, "secret">, config: T, ttlSeconds = ASSET_URL_TTL_SECONDS): T {
  const json = JSON.stringify(config).replace(/\/api\/assets\/([A-Za-z0-9_-]+)(\?[^"\\]*)?/g, (_m, id: string) => signedAssetUrl(c, id, ttlSeconds));
  return JSON.parse(json) as T;
}

type DiagnosticViewer = { userId: string | null; isAdmin: boolean };
export type AssetViewer = { signature: string | null; expires: string | null }
  & (DiagnosticViewer | { diagnosticViewer: () => Promise<DiagnosticViewer> });

export function publishedSpriteIn(config: GameConfig, assetId: string): boolean {
  return config.scenes.some(scene => scene.targets.some(target =>
    [target.sprite, target.spriteByVariant?.A, target.spriteByVariant?.B].some(sprite =>
      sprite?.kind === "image" && gameAssetId(sprite.url) === assetId)));
}

type AssetDenial = { error: 404 | 403 };
type AssetGrant = "publication" | "diagnostic";
type AssetAccess = { storagePath: string; mimeType: string; grant: AssetGrant; priorImageSha256: string | null };

async function authorizeAsset(c: Container, assetId: string, viewer: AssetViewer, requiredGrant?: AssetGrant): Promise<AssetAccess | AssetDenial> {
  const asset = await c.db.asset.findUnique({ where: { id: assetId } });
  if (!asset || asset.status === "DELETED" || asset.deletedAt) return { error: 404 };
  const signed = requiredGrant !== "diagnostic" && asset.visibility === "GAME"
    && verifyAssetSignature(c, assetId, viewer.signature, viewer.expires);
  if (requiredGrant === "publication" && !signed) return { error: 404 };
  const canDiagnose = async () => {
    const session = "diagnosticViewer" in viewer ? await viewer.diagnosticViewer() : viewer;
    return session.isAdmin || (asset.ownerId !== null && asset.ownerId === session.userId);
  };
  const diagnostic = !signed && await canDiagnose();
  if (!signed && !diagnostic) return { error: 403 };
  const gameId = asset.providerRequestId;
  let grant: AssetGrant = signed ? "publication" : "diagnostic";
  let priorImageSha256: string | null = null;
  if (asset.provider === "local-patch" && gameId && (asset.type === "TARGET_SPRITE" || asset.type === "REJECTED_PATCH")) {
    const game = await c.db.game.findUnique({ where: { id: gameId },
      select: { ownerId: true, status: true, deletedAt: true, configJson: true } });
    if (!game || game.deletedAt || game.status === "DELETED" || game.ownerId !== asset.ownerId) return { error: 404 };
    let published = false;
    try {
      if (asset.type === "TARGET_SPRITE" && asset.visibility === "GAME" && asset.status === "READY" && game?.configJson
        && ["READY", "DELIVERED"].includes(game.status)) {
        const config = parseGameConfig(game.configJson);
        if (config.gameId === gameId) {
          published = publishedSpriteIn(config, asset.id);
          if (signed && !published && game.ownerId) {
            const { priorPublishedCrownImage } = await import("./generation/published-crown-repair");
            priorImageSha256 = await priorPublishedCrownImage(c.db, config, game.ownerId, asset.id);
          }
        }
      }
      if (!published && !priorImageSha256) {
        if (requiredGrant === "publication" || !(signed ? await canDiagnose() : diagnostic)) return { error: 404 };
        const { isOneHideOwnerCandidateAsset } = await import("./generation/one-hide-owner-recovery");
        if (await isOneHideOwnerCandidateAsset(c, gameId, asset.id)) return { error: 404 };
        grant = "diagnostic";
      }
    } catch { return { error: 404 }; }
  }
  return { storagePath: asset.storagePath, mimeType: asset.mimeType, grant, priorImageSha256 };
}

/** Only a GAME asset reached through a valid signature may be cached. */
export async function readAsset(c: Container, assetId: string, viewer: AssetViewer): Promise<{ buffer: Buffer; mimeType: string; cacheable: boolean } | AssetDenial> {
  const access = await authorizeAsset(c, assetId, viewer);
  if ("error" in access) return access;
  let buffer: Buffer;
  try { buffer = await c.storage.get(access.storagePath); }
  catch (error) {
    if (error instanceof StorageNotFoundError || c.storage.id === "local" && (error as NodeJS.ErrnoException).code === "ENOENT") return { error: 404 };
    throw error;
  }
  // The grant that authorized the fetch must still authorize these bytes.
  const current = await authorizeAsset(c, assetId, viewer, access.grant);
  if ("error" in current) return current;
  if (current.storagePath !== access.storagePath || current.mimeType !== access.mimeType) return { error: 404 };
  if (current.priorImageSha256) {
    const { sha256Bytes } = await import("./generation/fixed-sprite");
    if (sha256Bytes(buffer) !== current.priorImageSha256) return { error: 404 };
  }
  return { buffer, mimeType: current.mimeType, cacheable: current.grant === "publication" };
}

export async function readAssetBuffer(c: Container, assetId: string): Promise<Buffer> {
  const asset = await c.db.asset.findUniqueOrThrow({ where: { id: assetId } });
  if (asset.status === "DELETED") throw new Error(`Asset ${assetId} was deleted`);
  return c.storage.get(asset.storagePath);
}

export async function deleteAsset(c: Container, assetId: string | null | undefined): Promise<void> {
  if (!assetId) return;
  const asset = await c.db.asset.findUnique({ where: { id: assetId } });
  if (!asset || asset.status === "DELETED") return;
  await c.storage.delete(asset.storagePath);
  await c.db.asset.update({ where: { id: assetId }, data: { status: "DELETED", deletedAt: new Date() } });
}

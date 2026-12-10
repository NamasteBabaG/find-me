import { NextResponse } from "next/server";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { attachPhoto, draftBelongsTo } from "@/services/create-flow.service";
import { currentUser, draftTokenFromCookie } from "@/lib/server/session";
import { LIMITS, callerKey, rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { purchaseAllowedFor, purchasingClosed, purchasingEnabled } from "@/lib/purchasing";
import { isEditableDraft, isGameStatus } from "@/domain/order-state";

export const runtime = "nodejs";

/** Multipart upload of the child's photo for the current draft. */
/** Comfortably above what the client sends, comfortably below the host's own limit. */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

export async function POST(req: Request) {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  if (!purchasingEnabled()) return NextResponse.json(purchasingClosed(), { status: 503, headers: { "Cache-Control": "no-store" } });
  const user = await currentUser();
  if (!purchaseAllowedFor(user?.email)) return NextResponse.json(purchasingClosed(), { status: 503, headers: { "Cache-Control": "no-store" } });
  // Uploads cost storage and generation, so a stranger gets a handful per window.
  const limited = rateLimit(callerKey(req, "photo"), LIMITS.photoUpload.limit, LIMITS.photoUpload.windowMs);
  if (!limited.ok) return tooManyRequests(limited);
  const c = getContainer();
  const token = await draftTokenFromCookie();
  const query = new URL(req.url).searchParams;
  const purchaseId = query.get("game"), creationId = query.get("draft");
  if (purchaseId && creationId) return new Response("not found", { status: 404 });
  const gameId = purchaseId ?? creationId;
  if (!token && !gameId) return NextResponse.json({ ok: false, code: "DRAFT_NOT_FOUND", reason: "הטיוטה לא נמצאה. התחילו מחדש." }, { status: 400 });
  const game = await c.db.game.findUnique({ where: gameId ? { id: gameId } : { draftToken: token! } });
  if (!game || game.deletedAt || !draftBelongsTo(game, token, user?.id ?? null)
    || purchaseId && (!user || game.ownerId !== user.id || !await c.db.childWorldPurchase.findFirst({ where: { activeGameId: game.id, ownerId: user.id, familyChildId: game.familyChildId ?? "" } }))) return NextResponse.json({ ok: false, code: "DRAFT_NOT_FOUND", reason: "הטיוטה לא נמצאה." }, { status: 404 });

  // The browser downscales before sending, so anything this big is either a
  // client that could not re-encode or someone poking the endpoint. Either way
  // it must fail as a readable message and not as the host's opaque 413.
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ ok: false, code: "PHOTO_TOO_LARGE", reason: "הקובץ גדול מדי." }, { status: 413 });
  }

  const form = await req.formData();
  // Parental consent is a hard requirement: no photo of a child is stored without it.
  if (form.get("consent") !== "1") return NextResponse.json({ ok: false, code: "CONSENT_REQUIRED", reason: "צריך לאשר שאתם ההורה או האפוטרופוס." }, { status: 400 });
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ ok: false, code: "NO_FILE", reason: "לא התקבל קובץ." }, { status: 400 });
  let crop: { x: number; y: number; w: number; h: number } | null = null;
  const rawCrop = form.get("crop");
  if (typeof rawCrop === "string") {
    try {
      const parsed = JSON.parse(rawCrop) as { x: number; y: number; w: number; h: number };
      if ([parsed.x, parsed.y, parsed.w, parsed.h].every((n) => typeof n === "number" && Number.isFinite(n))) {
        crop = { x: clamp01(parsed.x), y: clamp01(parsed.y), w: clamp01(parsed.w), h: clamp01(parsed.h) };
      }
    } catch {
      crop = null;
    }
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.byteLength > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ ok: false, code: "PHOTO_TOO_LARGE", reason: "הקובץ גדול מדי." }, { status: 413 });
  }
  try {
    const result = await attachPhoto(c, game.id, { buffer, mimeType: file.type, crop });
    return NextResponse.json(result, { status: result.ok ? 200 : 422 });
  } catch (err) {
    // FM-PM-13 P6: the details stay in the server log. The parent gets the code, which the page words itself.
    console.error("[photo upload] failed", err);
    return NextResponse.json({ ok: false, code: "UPLOAD_FAILED" }, { status: 500 });
  }
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/** The draft owner's own photo (for the checkout summary). Never cached. */
export async function GET(req: Request) {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  const c = getContainer();
  const token = await draftTokenFromCookie();
  const query = new URL(req.url).searchParams;
  const purchaseId = query.get("game"), creationId = query.get("draft");
  if (purchaseId && creationId) return new Response("not found", { status: 404 });
  const gameId = purchaseId ?? creationId;
  if (!token && !gameId) return new Response("not found", { status: 404 });
  const game = await c.db.game.findUnique({ where: gameId ? { id: gameId } : { draftToken: token! }, include: { childProfile: true } });
  const user = gameId ? await currentUser() : null;
  if (purchaseId && (!user || game?.ownerId !== user.id || !await c.db.childWorldPurchase.findFirst({ where: { activeGameId: gameId, ownerId: user.id, familyChildId: game.familyChildId ?? "" } }))) return new Response("not found", { status: 404 });
  if (creationId && (!game || !draftBelongsTo(game, token, user?.id ?? null))) return new Response("not found", { status: 404 });
  // FM-PM-13 A1: the creation path opens the photo only while the game is still a draft. After payment no page asks
  // for it, and a draft token that outlived its draft must not keep a child's photo within reach.
  if (!purchaseId && game && !(isGameStatus(game.status) && isEditableDraft(game.status))) return new Response("not found", { status: 404 });
  const photoId = game?.childProfile?.originalPhotoAssetId;
  if (!game || game.deletedAt || game.childProfile?.deletedAt || !photoId) return new Response("not found", { status: 404 });
  const asset = await c.db.asset.findUnique({ where: { id: photoId } });
  if (!asset || asset.status !== "READY" || asset.deletedAt || asset.ownerId !== game.ownerId || asset.visibility !== "PRIVATE" || asset.type !== "ORIGINAL_PHOTO") return new Response("not found", { status: 404 });
  const buffer = await c.storage.get(asset.storagePath);
  return new Response(new Uint8Array(buffer), { headers: { "Content-Type": asset.mimeType, "Cache-Control": "private, no-store" } });
}

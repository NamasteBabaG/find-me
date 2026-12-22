import type { Prisma } from "@prisma/client";
import { QA_FLOWERS_SHA256, registeredPrimary } from "../../../content/detectives/spare-release";
import { interruptedLocalPatchImageRequest } from "../../domain/scene/local-patch-image-request";
import { resolveLocalPatchBoardForGame, usesKingdomFallbackPrimary } from "./source-placement-release";
import { KINGDOM_FALLBACK_PLACEMENT, KINGDOM_FALLBACK_PLACEMENT_SHA256 } from "../../../content/detectives/kingdom/fallback-placement-v1";

type Reader = Pick<Prisma.TransactionClient, "auditLog" | "game">;
const first = registeredPrimary(QA_FLOWERS_SHA256)!.profile;

/** Do not accept a standing request on a historic game or a crouching request
 * on a flowers game. A third-attempt spare has its own separate authority. */
export async function primaryImageDigest(db: Reader, gameId: string, hideId: string) {
  if (hideId === first.hideId) {
    const { context } = await resolveLocalPatchBoardForGame(db, gameId, first.boardId, 13);
    if (context.primaryPlacement?.profile.hideId === hideId) return QA_FLOWERS_SHA256;
  }
  if (hideId === KINGDOM_FALLBACK_PLACEMENT.hideId) {
    const { context } = await resolveLocalPatchBoardForGame(db, gameId, KINGDOM_FALLBACK_PLACEMENT.boardId, 13);
    if (usesKingdomFallbackPrimary(context)) return KINGDOM_FALLBACK_PLACEMENT_SHA256;
  }
  return undefined;
}

export async function pinnedImageRequest(db: Reader, gameId: string, key: string) {
  const digest = /:render:[12]$/.test(key) ? await primaryImageDigest(db, gameId, key.split(":")[0]!) : undefined;
  return interruptedLocalPatchImageRequest(key, digest);
}

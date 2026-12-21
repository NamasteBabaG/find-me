import type { Prisma } from "@prisma/client";
import { QA_FLOWERS_SHA256, registeredPrimary } from "../../../content/detectives/spare-release";
import { interruptedLocalPatchImageRequest } from "../../domain/scene/local-patch-image-request";
import { resolveLocalPatchBoardForGame } from "./source-placement-release";

type Reader = Pick<Prisma.TransactionClient, "auditLog" | "game">;
const first = registeredPrimary(QA_FLOWERS_SHA256)!.profile;

/** Do not accept a standing request on a historic game or a crouching request
 * on a flowers game. A third-attempt spare has its own separate authority. */
export async function primaryImageDigest(db: Reader, gameId: string, hideId: string) {
  if (hideId !== first.hideId) return undefined;
  const { context } = await resolveLocalPatchBoardForGame(db, gameId, first.boardId, 13);
  return context.primaryPlacement?.profile.hideId === hideId ? QA_FLOWERS_SHA256 : undefined;
}

export async function pinnedImageRequest(db: Reader, gameId: string, key: string) {
  const digest = key.startsWith(first.hideId + ":") && /:render:[12]$/.test(key)
    ? await primaryImageDigest(db, gameId, first.hideId) : undefined;
  return interruptedLocalPatchImageRequest(key, digest);
}

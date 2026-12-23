import type { Prisma } from "@prisma/client";
import { structuredRateLimit26 } from "./continuity-background";
import { observeAvatarCapacity, providerImageCapacitySince } from "./local-patch-image-capacity";

/** Use only persisted, current refusal evidence. An unreadable channel cannot
 * justify a send or prevent the other channel from reporting. */
export async function providerCapacitySince(db: Prisma.TransactionClient, gameId: string, avatar = false) {
  if (avatar) return (await observeAvatarCapacity(db, gameId, Date.now())).waiting?.since ?? null;
  const [images, reviews] = await Promise.allSettled([
    providerImageCapacitySince(db, gameId),
    structuredRateLimit26(db, gameId, true),
  ]);
  if (images.status === "rejected" || reviews.status === "rejected")
    console.warn("[provider-capacity-watch] wait evidence unavailable");
  const earliest = Math.min(images.status === "fulfilled" ? images.value ?? Infinity : Infinity,
    ...(reviews.status === "fulfilled" ? [...reviews.value.values()].map(wait => wait.since) : []));
  return Number.isFinite(earliest) ? earliest : null;
}

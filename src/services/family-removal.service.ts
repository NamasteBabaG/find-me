import { isEditableDraft } from "@/domain/order-state";
import type { Container } from "./container";
import { audit, type Actor } from "./audit.service";
import { deleteAsset } from "./asset.service";
import { statusOf, transitionGame } from "./game-status";
import { hasOutstandingCheckout } from "./draft-checkout-lock";

/**
 * A parent throws away an unfinished adventure from the family area. It is the same ending the retention job gives
 * an abandoned draft (CANCELLED, photo gone), only now and by the parent. A draft that was paid for, has a payment
 * attempt that may still complete, or holds a bought world is never discarded here: money stays traceable.
 */
export async function discardFamilyDraft(c: Container, ownerId: string, gameId: string): Promise<boolean> {
  if (!ownerId || !gameId) return false;
  const actor: Actor = { type: "USER", id: ownerId };
  const photos = await c.db.$transaction(async tx => {
    const game = await tx.game.findFirst({ where: { id: gameId, ownerId, deletedAt: null }, include: { childProfile: true } });
    if (!game || !isEditableDraft(statusOf(game)) || statusOf(game) === "CHECKOUT_PENDING") return null;
    // The write fence every draft edit takes: a concurrent edit or checkout makes this one give up.
    const fenced = await tx.game.updateMany({ where: { id: game.id, updatedAt: game.updatedAt, status: game.status, deletedAt: null },
      data: { updatedAt: new Date(Math.max(Date.now(), game.updatedAt.getTime() + 1)) } });
    if (fenced.count !== 1) return null;
    if (await tx.order.findFirst({ where: { gameId, paymentStatus: "PAID" }, select: { id: true } })) return null;
    if (await hasOutstandingCheckout(tx, gameId)) return null;
    if (await tx.childWorldPurchase.findUnique({ where: { activeGameId: gameId }, select: { id: true } })) return null;
    // A photo check that died part-way goes back to "uploaded" first, as the retention job does.
    if (statusOf(game) === "PHOTO_VALIDATING") await transitionGame(c, gameId, "PHOTO_UPLOADED", actor, { reason: "discarded by parent" }, tx);
    await transitionGame(c, gameId, "CANCELLED", actor, { reason: "discarded by parent" }, tx);
    await audit(c, actor, "family:draft-discarded", "Game", gameId, undefined, tx);
    const child = game.childProfile;
    if (!child) return [];
    await tx.childProfile.update({ where: { id: child.id }, data: { originalPhotoAssetId: null, avatarAssetId: null, identityAssetId: null, photoCropJson: null } });
    return [child.originalPhotoAssetId, child.avatarAssetId, child.identityAssetId];
  });
  if (photos === null) return false;
  for (const id of photos) await deleteAsset(c, id);
  return true;
}

/**
 * A child card left with nothing on it (every adventure deleted, or only cancelled drafts) can be removed. A child
 * with any live adventure stays: those are deleted adventure by adventure first. The name goes with the card; the row
 * stays, and so do its world purchases, for the audit and tax trail.
 */
export async function removeEmptyFamilyChild(c: Container, ownerId: string, childId: string): Promise<boolean> {
  if (!ownerId || !childId) return false;
  const actor: Actor = { type: "USER", id: ownerId };
  return c.db.$transaction(async tx => {
    const child = await tx.familyChild.findFirst({ where: { id: childId, ownerId, deletedAt: null }, select: { id: true } });
    if (!child) return false;
    const live = await tx.game.findFirst({ where: { familyChildId: childId, deletedAt: null, status: { notIn: ["CANCELLED", "REFUNDED", "DELETED"] } }, select: { id: true } });
    if (live) return false;
    const removed = await tx.familyChild.updateMany({ where: { id: childId, ownerId, deletedAt: null }, data: { deletedAt: new Date(), displayName: "" } });
    if (removed.count !== 1) return false;
    await tx.passportShare.updateMany({ where: { familyChildId: childId, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit(c, actor, "family:child-removed", "FamilyChild", childId, undefined, tx);
    return true;
  });
}

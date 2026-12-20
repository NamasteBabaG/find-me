import { Prisma, type PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { GAME_STATUSES, isEditableDraft, type GameStatus } from "@/domain/order-state";
import { newChildAgeAllowed } from "@/domain/child-appearance";
import { isSearchLevel, storedSearchLevel, type SearchLevel } from "@/domain/search-level";
import { normalizeChildName } from "@/lib/copy";
import { newDraftToken, newId } from "@/lib/ids";
import { flowError, type FlowResult } from "@/i18n/errors";
import { retryWriteConflict, withTransactionRetry } from "@/infra/db/retry-write-conflict";
import { assertNoOutstandingCheckout, DraftCheckoutInProgress } from "./draft-checkout-lock";
import { localPatchSourceSelectionAllowed } from "./generation/source-placement-release";

export async function listFamilyChildren(db: PrismaClient, ownerId: string) {
  if (!ownerId) return [];
  await reconcilePaidFamilyChildren(db, ownerId);
  return db.familyChild.findMany({
    where: { ownerId, deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, displayName: true },
  });
}

/**
 * FM-PM-13 A1: checkout moved a draft into the name of an email that nobody was signed in as. Whoever typed it still
 * holds the draft's token. The draft is paid for in that name, but that parent never sees it among their drafts and
 * can never resume it: otherwise they could add their own child's photo to a draft a stranger can open.
 */
export const UNVERIFIED_ADOPTION_ACTION = "checkout:unverified-adoption";

async function unverifiedAdoptions(db: PrismaClient, gameIds: string[]): Promise<Set<string>> {
  if (gameIds.length === 0) return new Set();
  const rows = await db.auditLog.findMany({ where: { action: UNVERIFIED_ADOPTION_ACTION, entityType: "Game", entityId: { in: gameIds } }, select: { entityId: true } });
  return new Set(rows.map(row => row.entityId));
}

const resumableDraft = (ownerId: string) => ({ ownerId, deletedAt: null, status: { in: GAME_STATUSES.filter(isEditableDraft) }, orders: { none: { paymentStatus: "PAID" } } });

/** Unpaid work remains resumable, without creating a phantom child/passport. */
export async function familyDrafts(db: PrismaClient, ownerId: string) {
  if (!ownerId) return [];
  const drafts = await db.game.findMany({ where: resumableDraft(ownerId), orderBy: { updatedAt: "desc" }, select: { id: true, title: true } });
  const adopted = await unverifiedAdoptions(db, drafts.map(draft => draft.id));
  return drafts.filter(draft => !adopted.has(draft.id));
}

/**
 * Resuming hands this browser a new draft token. Every other holder of the old one (another browser, or whoever
 * started the draft) loses the draft and its photo. The owner's other signed-in browsers keep it through the session.
 */
export async function rotateFamilyDraftToResume(db: PrismaClient, ownerId: string, gameId: string): Promise<{ draftToken: string } | null> {
  if (!ownerId || !gameId) return null;
  const draft = await db.game.findFirst({ where: { id: gameId, ...resumableDraft(ownerId) }, select: { id: true, status: true, draftToken: true } });
  if (!draft?.draftToken || (await unverifiedAdoptions(db, [draft.id])).size > 0) return null;
  const draftToken = newDraftToken();
  const rotated = await db.game.updateMany({ where: { id: draft.id, ownerId, status: draft.status, draftToken: draft.draftToken, deletedAt: null }, data: { draftToken } });
  return rotated.count === 1 ? { draftToken } : null;
}

/** Only this child's purchases, not the parent's pooled world entitlements. */
export async function familyOverview(db: PrismaClient, ownerId: string, childId?: string) {
  if (!ownerId) return [];
  await reconcilePaidFamilyChildren(db, ownerId);
  return db.familyChild.findMany({
    where: { ownerId, deletedAt: null, ...(childId ? { id: childId } : {}) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, displayName: true, games: {
      where: { ownerId, deletedAt: null, status: { notIn: ["CANCELLED", "DELETED", "REFUNDED"] }, orders: { some: { userId: ownerId, paymentStatus: "PAID" } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, title: true, status: true, styleVersion: true, updatedAt: true,
        scenes: { select: { sceneVersion: true } },
        jobs: { select: { status: true, currentStep: true, updatedAt: true, nextEligibleAt: true }, orderBy: { updatedAt: "desc" }, take: 1 },
        childProfile: { select: { avatarAssetId: true } } },
    } },
  });
}

class ChildSelectionConflict extends Error {}

/** A repeatable, owner-fenced repair for pre-passport purchases or an interrupted
 * post-payment binding. Never merge siblings using a name/photo. The SQL rollout
 * uses this same per-game identifier. MD5 here is an ID, not a secret or proof. */
export async function reconcilePaidFamilyChildren(db: PrismaClient, ownerId: string, gameId?: string) {
  if (!ownerId) return;
  const games = await db.game.findMany({ where: { ownerId, familyChildId: null, deletedAt: null,
    ...(gameId ? { id: gameId } : {}), status: { notIn: ["CANCELLED", "REFUNDED", "DELETED"] },
    orders: { some: { userId: ownerId, paymentStatus: "PAID" } } }, select: { id: true } });
  for (const game of games) {
    await withTransactionRetry(db, async tx => {
      const current = await tx.game.findFirst({ where: { id: game.id, ownerId, familyChildId: null, deletedAt: null,
        status: { notIn: ["CANCELLED", "REFUNDED", "DELETED"] }, orders: { some: { userId: ownerId, paymentStatus: "PAID" } } }, include: { childProfile: true } });
      if (!current?.childProfile || current.childProfile.ownerId !== ownerId || current.childProfile.deletedAt) return;
      const id = `fam_${createHash("md5").update(`passport-family:${game.id}`).digest("hex").slice(0, 20)}`;
      await tx.familyChild.upsert({ where: { id }, create: { id, ownerId, displayName: current.childProfile.displayName }, update: {} });
      const linked = await tx.game.updateMany({ where: { id: game.id, ownerId, familyChildId: null, deletedAt: null, updatedAt: current.updatedAt }, data: { familyChildId: id } });
      if (linked.count !== 1) throw new ChildSelectionConflict();
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }
}

/** Session identity, not the draft cookie, authorizes attaching a family child.
 * `searchLevel` is written only when the parent was asked for it; undefined
 * leaves the draft's level untouched. */
export async function chooseDraftChild(db: PrismaClient, input: {
  gameId: string; actorId: string | null; draftToken: string | null;
  familyChildId: string | null; name: string; ageYears: number; searchLevel?: SearchLevel;
}): Promise<FlowResult> {
  if (!newChildAgeAllowed(input.ageYears)) return flowError("INVALID_CHILD_AGE", "בחרו את גיל הדמות במשחק, בין 4 ל־10.");
  if (input.searchLevel !== undefined && !isSearchLevel(input.searchLevel)) return flowError("SEARCH_LEVEL_REQUIRED", "בחרו מגלים או בלשים.");
  // An unrelated serializable write can abort this transaction. A retry must
  // still claim the original empty draft, never overwrite a newer selection.
  let firstClaim: Prisma.GameWhereInput | undefined;
  try {
    const select = () => withTransactionRetry<FlowResult>(db, async tx => {
      const game = await tx.game.findUnique({ where: { id: input.gameId } });
      if (!game || game.deletedAt || !isEditableDraft(game.status as GameStatus)
        || !(input.draftToken && input.draftToken === game.draftToken || input.actorId && input.actorId === game.ownerId)) {
        return flowError("DRAFT_NOT_FOUND", "הטיוטה לא נמצאה.");
      }
      firstClaim ??= { id: game.id, status: game.status, ownerId: game.ownerId, draftToken: game.draftToken,
        childProfileId: game.childProfileId, familyChildId: game.familyChildId, updatedAt: game.updatedAt, deletedAt: null };
      const selected = input.familyChildId && input.actorId
        ? await tx.familyChild.findFirst({ where: { id: input.familyChildId, ownerId: input.actorId, deletedAt: null } }) : null;
      if (input.familyChildId && (!selected || game.ownerId !== input.actorId)) return flowError("DRAFT_NOT_FOUND", "הטיוטה לא נמצאה.");
      // A different child's photo may already be attached. The action must start
      // a fresh draft, never relabel that photo or an existing rendering input.
      if (game.childProfileId && game.familyChildId !== input.familyChildId) return flowError("DRAFT_LOCKED", "צריך להתחיל הרפתקה חדשה לילד אחר.");
      const name = selected?.displayName ?? normalizeChildName(input.name);
      if (name.length < 2) return flowError("NAME_TOO_SHORT", "כתבו שם של לפחות שתי אותיות.");
      const continuation = await tx.childWorldPurchase.findUnique({ where: { activeGameId: game.id } });
      // A level that differs from the stored one is a new choice. NULL plays Explorers, so choosing
      // Explorers for a draft from before the cards keeps its boards.
      const levelChanged = input.searchLevel !== undefined && storedSearchLevel(game.searchLevel) !== input.searchLevel;
      if (!await localPatchSourceSelectionAllowed(tx, game, input.searchLevel ?? storedSearchLevel(game.searchLevel))) {
        await assertNoOutstandingCheckout(tx, game.id);
        return flowError("SEARCH_LEVEL_UNAVAILABLE", "מסלול החיפוש אינו תואם לטיוטה הזאת.");
      }
      if (continuation) {
        const profile = game.childProfileId ? await tx.childProfile.findUnique({ where: { id: game.childProfileId } }) : null;
        if (continuation.familyChildId !== input.familyChildId || !profile || profile.deletedAt
          || profile.ownerId !== game.ownerId || profile.displayName !== name || profile.ageYears !== input.ageYears || levelChanged) {
          return flowError("DRAFT_LOCKED", "הפרטים נשמרו להרפתקה הזאת.");
        }
      }
      const childId = game.childProfileId ?? newId("chl");
      const changed = await tx.game.updateMany({
        where: firstClaim,
        data: { familyChildId: selected?.id ?? null, title: game.locale === "he" ? `איפה ${name}?` : `Where's ${name}?`,
          ...(input.searchLevel !== undefined && !continuation ? { searchLevel: input.searchLevel } : {}) },
      });
      if (changed.count !== 1) throw new ChildSelectionConflict();
      await assertNoOutstandingCheckout(tx, game.id);
      // Boards pinned for the other level must not survive the change: the worlds step picks them
      // again at this level. Payment cannot be open here (asserted just above).
      if (levelChanged) {
        await tx.gameScene.deleteMany({ where: { gameId: game.id } });
        await tx.game.update({ where: { id: game.id }, data: { sceneCount: 0 } });
      }
      if (game.childProfileId) {
        if (await tx.game.count({ where: { childProfileId: childId, NOT: { id: game.id } } }) !== 0) throw new ChildSelectionConflict();
        const updated = await tx.childProfile.updateMany({ where: { id: childId, ownerId: game.ownerId, deletedAt: null }, data: { displayName: name, ageYears: input.ageYears } });
        if (updated.count !== 1) throw new ChildSelectionConflict();
      } else {
        await tx.childProfile.create({ data: { id: childId, ownerId: game.ownerId, displayName: name, ageYears: input.ageYears } });
        await tx.game.update({ where: { id: game.id }, data: { childProfileId: childId } });
      }
      return { ok: true } as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return await retryWriteConflict(() => {
      if (firstClaim && (firstClaim.status !== "DRAFT" || firstClaim.childProfileId !== null || firstClaim.familyChildId !== null))
        throw new ChildSelectionConflict();
      // Only a new profile may be retried under the original draft fence.
      return select();
    }, 5);
  } catch (error) {
    if (error instanceof DraftCheckoutInProgress) return flowError("CHECKOUT_IN_PROGRESS", "התשלום כבר התחיל. חזרו למסך התשלום כדי להמשיך.");
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return flowError("DRAFT_SAVE_BUSY", "לא הצלחנו לשמור את השלב הזה. אפשר לנסות שוב.");
    }
    if (error instanceof ChildSelectionConflict) {
      return flowError("DRAFT_LOCKED", "הטיוטה השתנתה. נסו שוב.");
    }
    throw error;
  }
}

/** Called inside checkout's existing Game -> Child -> Asset transaction. */
export async function bindCheckoutFamilyChild(tx: Prisma.TransactionClient, input: {
  gameId: string; familyChildId: string | null; ownerId: string; displayName: string;
}) {
  if (input.familyChildId) {
    const child = await tx.familyChild.findFirst({ where: { id: input.familyChildId, ownerId: input.ownerId, deletedAt: null } });
    if (!child) return false;
    // Conditional write serializes deletion with checkout; no profile transfer.
    return (await tx.familyChild.updateMany({ where: { id: child.id, ownerId: input.ownerId, deletedAt: null }, data: { displayName: child.displayName } })).count === 1;
  }
  const child = await tx.familyChild.create({ data: { id: newId("fam"), ownerId: input.ownerId, displayName: input.displayName } });
  const assigned = await tx.game.updateMany({ where: { id: input.gameId, ownerId: input.ownerId, familyChildId: null, deletedAt: null }, data: { familyChildId: child.id } });
  if (assigned.count !== 1) throw new ChildSelectionConflict();
  return true;
}

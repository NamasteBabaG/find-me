import { pinTimelineOption } from "./generation/time-travel-scope";
import { pinBoardSpareRelease } from "./generation/board-spare-release";
import { pinPaintWidth } from "./generation/paint-width-release";
import { withTransactionRetry } from "../infra/db/retry-write-conflict";
import { pinDetectiveSourceScope } from "./generation/source-family-scope";
import { pinExplorersOperationalPolicy } from "./generation/explorers-operational-policy";
import { pinDetectivesOperationalPolicy } from "./generation/detectives-operational-policy";
import { pinWorldCostRule } from "./generation/world-cost-rule";
import { Prisma, type Order } from "@prisma/client";
import { pinVisualReviewRelease } from "./generation/visual-review-release";
import { pinNewQaWorldBudget } from "./generation/local-patch-qa-budget";
import { LOCAL_PATCH_SUNBURST_PAINTER, pinLocalPatchPainter } from "./generation/painter-release";
import { pinQualityChannel } from "./generation/quality-channel";
import { pinLeanRelease } from "./generation/lean-release";
import { pinIdentitySourceRelease } from "./generation/identity-source-release";
import { wizardDraftNeedsRestart } from "./generation/image26-enrollment";
import { localPatchSourceSelectionAllowed, pinLocalPatchSourceFamily } from "./generation/source-placement-release";
import { createHash } from "node:crypto";
import { validChildAge } from "@/domain/child-appearance";
import { checkoutCloseHref } from "@/domain/creation-draft";
import { boardSlugs } from "@/domain/world";
import { worldPurchaseState, worldPurchaseReturnHref } from "@/domain/world-purchase";
import { newDraftToken, newId } from "@/lib/ids";
import { flowError, type FlowError } from "@/i18n/errors";
import type { Locale } from "@/i18n/config";
import type { Container } from "./container";
import { newDraftStyleVersion, sceneVersionForLevel, searchLevelChoice, worldsForDraft } from "./create-flow.service";
import { isSearchLevel, storedSearchLevel, type SearchLevel } from "@/domain/search-level";
import { pinSearchLevelChoice } from "./search-level-policy";
import { sceneBySlug } from "./scene-catalog.service";
import { childHasPaidWorld } from "./child-pricing.service";
import { outstandingCheckout } from "./draft-checkout-lock";
import { purchasingClosed, purchasingEnabled } from "@/lib/purchasing";

const selection = { childProfile: true, orders: true, scenes: { orderBy: { orderIndex: "asc" as const } } };
function paidForOwner(orders: readonly { userId: string; paymentStatus: string; refundedAt: Date | null }[], ownerId: string) {
  return orders.some(o => o.userId === ownerId && o.paymentStatus === "PAID" && !o.refundedAt);
}
function unpaidWorldDraft(game: { paidAt: Date | null; orders: readonly Pick<Order, "paidAt" | "paymentStatus">[] }) {
  return !game.paidAt && game.orders.every(order => !order.paidAt && order.paymentStatus !== "PAID" && order.paymentStatus !== "REFUNDED");
}
function selectionMatches(scenes: readonly { sceneSlug: string }[], boards: readonly string[]) {
  return boards.every(slug => scenes.some(s => s.sceneSlug === slug));
}
function isSingleWorldDraft(game: { packageTier: string | null; scenes: readonly { sceneSlug: string }[] }, boards: readonly string[]) {
  return game.packageTier === "ONE_WORLD" && game.scenes.length === boards.length && selectionMatches(game.scenes, boards);
}
export type WorldPurchaseInput = { ownerId: string; familyChildId: string; worldSlug: string; returnGameId?: string | null };

/** Read-only parent context. Every URL is constructed after ownership validation. */
export async function worldPurchaseContext(c: Container, input: WorldPurchaseInput) {
  const child = await c.db.familyChild.findFirst({ where: { id: input.familyChildId, ownerId: input.ownerId, deletedAt: null } });
  if (!child) return null;
  const world = (await worldsForDraft(c)).find(w => w.slug === input.worldSlug);
  if (!world) return null;
  const games = await c.db.game.findMany({ where: { ownerId: input.ownerId, familyChildId: child.id, deletedAt: null }, include: selection, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  const returnGameId = input.returnGameId && games.some(g => g.id === input.returnGameId) ? input.returnGameId : null;
  const owned = games.find(g => selectionMatches(g.scenes, boardSlugs(world)) && paidForOwner(g.orders, input.ownerId) && !["REFUNDED", "CANCELLED", "DELETED"].includes(g.status));
  const intent = await c.db.childWorldPurchase.findUnique({ where: { familyChildId_worldSlug: { familyChildId: child.id, worldSlug: world.slug } }, include: { activeGame: { include: selection } } });
  const pending = intent?.ownerId === input.ownerId && intent.activeGame?.ownerId === input.ownerId && intent.activeGame.familyChildId === child.id
    && isSingleWorldDraft(intent.activeGame, boardSlugs(world)) ? intent.activeGame : null;
  const ordinaryDraft = games.find(g => isSingleWorldDraft(g, boardSlugs(world)) && ["photo", "checkout"].includes(worldPurchaseState({ ...g, hasPhoto: Boolean(g.childProfile?.originalPhotoAssetId), paid: paidForOwner(g.orders, input.ownerId) })));
  const active = owned ?? pending ?? ordinaryDraft;
  const state = active ? worldPurchaseState({ ...active, hasPhoto: Boolean(active.childProfile?.originalPhotoAssetId), paid: paidForOwner(active.orders, input.ownerId) }) : "new";
  const replaceOutdated = active && (state === "photo" || state === "checkout") && unpaidWorldDraft(active)
    && !active.orders.some(outstandingCheckout) && await wizardDraftNeedsRestart(c.db, active);
  const resume = state !== "closed" && !replaceOutdated;
  const ageYears = active?.childProfile?.ageYears ?? games.find(g => g.childProfile && validChildAge(g.childProfile.ageYears))?.childProfile?.ageYears ?? null;
  // Deleted/closed art does not prove its old hosted payment page is closed.
  // This financial-only lookup never reads the historical profile or assets.
  const financialGames = await c.db.game.findMany({ where: { ownerId: input.ownerId, familyChildId: child.id, ...(active ? { id: { not: active.id } } : {}) },
    select: { id: true, orders: { where: { userId: input.ownerId, paymentStatus: { in: ["PENDING", "FAILED", "CANCELLED"] } },
      select: { paymentStatus: true, checkoutUrl: true, checkoutClaimUntil: true, providerPaymentId: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const earlierPayment = financialGames.find(g => g.orders.some(outstandingCheckout));
  const levels = await searchLevelChoice(c, newDraftStyleVersion(), world.slug);
  return { child, world, active: resume ? active : null, state: resume ? state : "new" as const,
    ageYears, levels, activeLevel: active && state !== "closed" ? storedSearchLevel(active.searchLevel) : null,
    continuation: await childHasPaidWorld(c.db, { ownerId: input.ownerId, familyChildId: child.id }),
    returnGameId, returnHref: worldPurchaseReturnHref(child.id, returnGameId),
    earlierPaymentHref: earlierPayment ? checkoutCloseHref(earlierPayment.id) : null };
}

export type WorldPurchaseResult = { ok: true; gameId: string; href: string; draftToken: string | null; reused: boolean } | FlowError;

/** No provider or generation work: one parent confirmation creates one unpaid draft.
 * The search level is asked only while this world can be sold at both levels, and it
 * is fixed with the draft, like the age. A sent answer is never dropped: an unknown
 * value is refused, and Detectives that cannot be sold now is refused before a new
 * draft exists. An existing draft at the same level stays reachable, so an open
 * payment is never cut off from its own checkout. */
export async function beginWorldPurchase(c: Container, input: WorldPurchaseInput & { ageYears: number; locale: Locale; searchLevel?: string | null }): Promise<WorldPurchaseResult> {
  if (!purchasingEnabled()) return purchasingClosed();
  if (!validChildAge(input.ageYears)) return flowError("INVALID_CHILD_AGE", "בחרו גיל בין 2 ל־10.");
  const sent = typeof input.searchLevel === "string" && input.searchLevel !== "" ? input.searchLevel : null;
  if (sent !== null && !isSearchLevel(sent)) return flowError("SEARCH_LEVEL_REQUIRED", "בחרו מגלים או בלשים.");
  const requested: SearchLevel | null = sent;
  const styleVersion = newDraftStyleVersion();
  const choice = await searchLevelChoice(c, styleVersion, input.worldSlug);
  // The world as sold today. Its Detectives boards are checked where a new draft is made.
  const world = (await worldsForDraft(c, styleVersion, "explorers")).find(w => w.slug === input.worldSlug);
  if (!world) return flowError("SCENE_UNAVAILABLE", "העולם אינו זמין.");
  const boards = boardSlugs(world);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await withTransactionRetry(c.db, async tx => {
        const child = await tx.familyChild.findFirst({ where: { id: input.familyChildId, ownerId: input.ownerId, deletedAt: null } });
        if (!child) return flowError("DRAFT_NOT_FOUND", "הילד לא נמצא.");
        // Serialize all starts/checkouts for this child, including different tabs.
        const locked = await tx.familyChild.updateMany({ where: { id: child.id, ownerId: input.ownerId, deletedAt: null, displayName: child.displayName }, data: { displayName: child.displayName } });
        if (locked.count !== 1) return flowError("DRAFT_LOCKED", "הילד השתנה.");
        const games = await tx.game.findMany({ where: { ownerId: input.ownerId, familyChildId: child.id, deletedAt: null }, include: selection, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
        const owned = games.find(g => selectionMatches(g.scenes, boards) && paidForOwner(g.orders, input.ownerId) && !["REFUNDED", "CANCELLED", "DELETED"].includes(g.status));
        const existing = await tx.childWorldPurchase.findUnique({ where: { familyChildId_worldSlug: { familyChildId: child.id, worldSlug: world.slug } }, include: { activeGame: { include: selection } } });
        if (existing && existing.ownerId !== input.ownerId) return flowError("DRAFT_NOT_FOUND", "הטיוטה לא נמצאה.");
        const ordinaryDraft = games.find(g => isSingleWorldDraft(g, boards) && ["photo", "checkout"].includes(worldPurchaseState({ ...g, hasPhoto: Boolean(g.childProfile?.originalPhotoAssetId), paid: paidForOwner(g.orders, input.ownerId) })));
        const active = owned ?? (existing?.ownerId === input.ownerId && existing.activeGame && isSingleWorldDraft(existing.activeGame, boards) ? existing.activeGame : null) ?? ordinaryDraft;
        if (active && active.ownerId === input.ownerId && active.familyChildId === child.id && selectionMatches(active.scenes, boards)) {
          const state = worldPurchaseState({ ...active, hasPhoto: Boolean(active.childProfile?.originalPhotoAssetId), paid: paidForOwner(active.orders, input.ownerId) });
          const paymentOpen = active.orders.some(outstandingCheckout);
          // A closed game's outstanding PSP session may still accept money.
          // Never replace it with a second payable game while that is uncertain.
          if (state === "closed" && paymentOpen) return flowError("DRAFT_LOCKED", "יש תשלום קודם שעדיין לא נסגר.");
          const outdated = !owned && (state === "photo" || state === "checkout") && await wizardDraftNeedsRestart(tx, active);
          if (outdated && paymentOpen) {
            return { ok: true as const, gameId: active.id, draftToken: null, reused: true, href: checkoutCloseHref(active.id) };
          }
          if (outdated && !unpaidWorldDraft(active)) return flowError("DRAFT_LOCKED", "הטיוטה משויכת להזמנה שכבר שולמה.");
          if (state !== "closed" && !outdated) {
            // A resumable draft keeps the level it began with, and owning a world at either level reserves its slot.
            if (!owned && requested && storedSearchLevel(active.searchLevel) !== requested) {
              return flowError("DRAFT_LOCKED", "ההרפתקה בעולם הזה כבר נשמרה במסלול אחר.");
            }
            if (!owned && !await localPatchSourceSelectionAllowed(tx, active, storedSearchLevel(active.searchLevel), active.scenes))
              return flowError("DRAFT_LOCKED", "מסלול החיפוש אינו תואם לטיוטה הזאת.");
            if (!owned) await tx.childWorldPurchase.upsert({ where: { familyChildId_worldSlug: { familyChildId: child.id, worldSlug: world.slug } },
              create: { id: `wpr_${createHash("sha256").update(JSON.stringify([child.id, world.slug])).digest("hex").slice(0, 32)}`, ownerId: input.ownerId, familyChildId: child.id, worldSlug: world.slug, activeGameId: active.id,
                returnGameId: input.returnGameId && games.some(g => g.id === input.returnGameId) ? input.returnGameId : null }, update: { activeGameId: active.id } });
            return { ok: true as const, gameId: active.id, draftToken: state === "photo" || state === "checkout" ? active.draftToken : null, reused: true,
            href: state === "ready" ? `/family/${encodeURIComponent(child.id)}/play/${encodeURIComponent(active.id)}` : state === "photo" ? `/create/photo?game=${encodeURIComponent(active.id)}` : state === "checkout" ? `/checkout?game=${encodeURIComponent(active.id)}` : `/creating/${encodeURIComponent(active.id)}` };
          }
        }
        // A new draft: answered where the cards are asked, and sellable at that level now.
        if (!requested && choice.shown) return flowError("SEARCH_LEVEL_REQUIRED", "בחרו מגלים או בלשים.");
        if (requested === "detectives" && !choice.detectives) return flowError("SEARCH_LEVEL_UNAVAILABLE", "מסלול הבלשים עוד לא פתוח בעולם הזה.");
        const version = sceneVersionForLevel(styleVersion, requested ?? "explorers");
        if (version === null) return flowError("SEARCH_LEVEL_UNAVAILABLE", "מסלול הבלשים עוד לא פתוח בעולם הזה.");
        const returnGameId = input.returnGameId && games.some(g => g.id === input.returnGameId) ? input.returnGameId : null;
        const gameId = newId("game"), childId = newId("chl"), draftToken = newDraftToken();
        // Fresh rendering profile protects every historical game's frozen age/photo.
        await tx.childProfile.create({ data: { id: childId, ownerId: input.ownerId, displayName: child.displayName, ageYears: input.ageYears } });
        await tx.game.create({ data: { id: gameId, ownerId: input.ownerId, familyChildId: child.id, childProfileId: childId,
          draftToken, status: "DRAFT", locale: input.locale, ...(styleVersion ? { styleVersion } : {}), ...(requested ? { searchLevel: requested } : {}), packageTier: "ONE_WORLD", sceneCount: boards.length,
          title: input.locale === "he" ? `איפה ${child.displayName}?` : `Where's ${child.displayName}?` } });
        // A lean draft (local-patch-lean/v1) takes its own painter, judges and four-dollar ceiling instead.
        const lean = styleVersion === "local-patch-world-v1" ? c.leanRelease : undefined;
        if (styleVersion === "local-patch-world-v1" && c.pinDualVisualReview) {
          if (!c.visualReview) throw Error("Dual visual review credentials are not configured");
          await pinVisualReviewRelease(tx, gameId, c.dualVisualReviewRelease);
          if (!lean) await pinNewQaWorldBudget(tx, gameId, c.storage?.id ?? "", c.dualVisualReviewRelease);
        }
        if (styleVersion === "local-patch-world-v1") {
          await pinLocalPatchPainter(tx, gameId, lean ? undefined : c.localPatchPainter);
          await pinQualityChannel(tx, gameId, lean ? undefined : c.qualityChannel);
          await pinLeanRelease(tx, gameId, lean);
          await pinIdentitySourceRelease(tx, gameId);
          if(world.slug==="time-travel"){
            await pinBoardSpareRelease(tx,gameId,requested ?? "explorers");
            await pinPaintWidth(tx,gameId);
          }
          if (lean || requested === "detectives") {
            if (version === undefined) throw Error("A local-patch source family requires its exact scene version");
            const scoped = version === 13 && await pinDetectiveSourceScope(tx, gameId, c.detectivesOperationalRelease, c.storage.id);
            if (!scoped) await pinLocalPatchSourceFamily(tx, gameId, { sceneVersion: version, searchLevel: requested ?? "explorers" });
            if(version===13 && !scoped)await pinDetectivesOperationalPolicy(tx,gameId,c.detectivesOperationalRelease,c.storage.id);
            if(version===12)await pinExplorersOperationalPolicy(tx,gameId,c.explorersOperationalRelease,c.storage.id);
            // world-cost-rule/v1 beside the operational pin: alert above $5, stop and hold at $6. Kingdom's own pin wins at checkout.
            if(lean&&(version===12?c.explorersOperationalRelease:version===13?c.detectivesOperationalRelease:undefined))
              await pinWorldCostRule(tx,gameId,c.worldCostRule);
            if(world.slug==="time-travel")await pinTimelineOption(tx,gameId,version);
          }
          if (lean && c.localPatchPainter === LOCAL_PATCH_SUNBURST_PAINTER) await pinLocalPatchPainter(tx, gameId, c.localPatchPainter);
        }
        if (choice.shown) await pinSearchLevelChoice(tx, gameId);
        await tx.gameScene.createMany({ data: boards.map((slug, orderIndex) => ({ id: newId("gsc"), gameId, sceneSlug: slug, sceneVersion: sceneBySlug(slug, version).version, orderIndex })) });
        await tx.childWorldPurchase.upsert({ where: { familyChildId_worldSlug: { familyChildId: child.id, worldSlug: world.slug } },
          create: { id: `wpr_${createHash("sha256").update(JSON.stringify([child.id, world.slug])).digest("hex").slice(0, 32)}`, ownerId: input.ownerId, familyChildId: child.id, worldSlug: world.slug, activeGameId: gameId, returnGameId },
          update: { activeGameId: gameId, returnGameId } });
        return { ok: true as const, gameId, draftToken, reused: false, href: `/create/photo?game=${encodeURIComponent(gameId)}` };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034", "P1008"].includes(error.code)) {
        if (attempt < 2) continue;
        return flowError("DRAFT_LOCKED", "הטיוטה משתנה. נסו שוב.");
      }
      throw error;
    }
  }
  return flowError("DRAFT_LOCKED", "הטיוטה משתנה.");
}

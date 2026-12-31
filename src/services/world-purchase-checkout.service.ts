import { retryDatabaseWrite } from "../infra/db/retry-write-conflict";
import { Image26TrialFull, outdatedDraftError, retryImage26Checkout, sealImage26, wizardDraftNeedsRestart } from "./generation/image26-enrollment";
import { sealSelectedSource } from "./generation/time-travel-scope";

import { creationDraftHref } from "@/domain/creation-draft";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { worldsOwned } from "./world-catalog.service";
import { boardSlugs } from "@/domain/world";
import { worldPurchaseState } from "@/domain/world-purchase";
import { newId } from "@/lib/ids";
import { flowError, type FlowError } from "@/i18n/errors";
import { LEGAL_VERSION } from "@/domain/legal";
import { ACQUISITION_ACTION, type Acquisition } from "@/domain/acquisition";
import type { Container } from "./container";
import { transitionGame } from "./game-status";
import type { Currency, Locale } from "@/i18n/config";
import { boardsFor, isPackageTier, priceFor } from "@/domain/package";
import { currentPrices } from "@/lib/pricing";
import { childHasPaidWorld } from "./child-pricing.service";
import { outstandingCheckout, hasOutstandingCheckout, DraftCheckoutInProgress } from "./draft-checkout-lock";
import { checkoutCloseReceiptId, closeReceiptState } from "./checkout-close.service";
import { payPlusDashboardRefundHeld } from "./payment-charge-reconciliation.service";
import { storedSearchLevel } from "@/domain/search-level";
import { localPatchSourceSelectionAllowed } from "./generation/source-placement-release";

/** Shared by ordinary same-child checkout and the explicit world handoff. */
export async function claimChildWorldForCheckout(tx: Prisma.TransactionClient, input: {
  gameId: string; ownerId: string; familyChildId: string; scenes: readonly { sceneSlug: string }[];
}): Promise<boolean> {
  const worlds = worldsOwned(input.scenes.map(s => s.sceneSlug));
  const child = await tx.familyChild.findFirst({ where: { id: input.familyChildId, ownerId: input.ownerId, deletedAt: null } });
  if (!child || (await tx.familyChild.updateMany({ where: { id: child.id, ownerId: input.ownerId, deletedAt: null, displayName: child.displayName }, data: { displayName: child.displayName } })).count !== 1) return false;
  const other = await tx.game.findMany({ where: { familyChildId: child.id, ownerId: input.ownerId, id: { not: input.gameId } }, include: { scenes: true, orders: true } });
  // An earlier world may still accept money even when its local game closed.
  // The child row serializes this check with every new world payment claim.
  if (other.some(g => g.orders.some(outstandingCheckout))) throw new DraftCheckoutInProgress();
  // A package must contain only new worlds for this child. Historical paid
  // multi-world games still own each complete world and remain unchanged.
  if (other.some(g => !g.deletedAt && !["REFUNDED", "CANCELLED", "DELETED"].includes(g.status)
    && g.orders.some(o => o.userId === input.ownerId && o.paymentStatus === "PAID" && !o.refundedAt)
    && worlds.some(world => boardSlugs(world).every(slug => g.scenes.some(s => s.sceneSlug === slug))))) return false;
  // Every package shares the same child payment boundary. Only the exact
  // single-world product registers a continuation intent; old packages retain
  // their independent scene selection and pricing contracts.
  if (worlds.length !== 1 || input.scenes.length !== 9) return true;
  const world = worlds[0]!;
  const ownIntent = await tx.childWorldPurchase.findUnique({ where: { activeGameId: input.gameId } });
  if (ownIntent && (ownIntent.ownerId !== input.ownerId || ownIntent.familyChildId !== child.id || ownIntent.worldSlug !== world.slug)) return false;
  const previous = await tx.childWorldPurchase.findUnique({ where: { familyChildId_worldSlug: { familyChildId: child.id, worldSlug: world.slug } }, include: { activeGame: true } });
  if (previous && previous.ownerId !== input.ownerId) return false;
  if (previous?.activeGame && previous.activeGame.id !== input.gameId && worldPurchaseState({ ...previous.activeGame, hasPhoto: true, paid: false }) !== "closed") return false;
  await tx.childWorldPurchase.upsert({ where: { familyChildId_worldSlug: { familyChildId: child.id, worldSlug: world.slug } },
    create: { id: `wpr_${createHash("sha256").update(JSON.stringify([child.id, world.slug])).digest("hex").slice(0, 32)}`, ownerId: input.ownerId, familyChildId: child.id, worldSlug: world.slug, activeGameId: input.gameId },
    update: { activeGameId: input.gameId } });
  return true;
}

type CheckoutClaimInput = {
  gameId: string; userId: string; email: string; currency: Currency; amount: number; description: string; locale: Locale; legalVersion?: string;
  /** How the buyer reached the site; null or absent when it was not recorded. */
  acquisition?: Acquisition | null;
  /** Set only when the product can no longer be sold: this request may resume this exact
   * open order (or recover its uncertain dispatch under the same key), never create,
   * replace, reprice or adopt another. Checked under the claim transaction. */
  resumeOrderId?: string;
};
export type CheckoutClaimResult = { ok: true; checkoutUrl: string; userId: string; orderId: string } | FlowError;

const checkoutOpenFailed = () => flowError("CHECKOUT_OPEN_FAILED", "לא הצלחנו לפתוח את התשלום. אפשר לנסות שוב.");
export const checkoutStatusUnavailable = () => flowError("CHECKOUT_STATUS_UNAVAILABLE", "כרגע אי אפשר לבדוק את מצב ההזמנה. אם התשלום כבר בוצע, אין צורך לשלם שוב.");
const checkoutInProgress = () => flowError("CHECKOUT_IN_PROGRESS", "כבר יש תשלום פתוח להזמנה.");

export async function checkoutClaimConflict(c: Container, gameId: string): Promise<FlowError> {
  try {
    return await hasOutstandingCheckout(c.db, gameId) ? checkoutInProgress() : checkoutOpenFailed();
  } catch {
    return checkoutStatusUnavailable();
  }
}

/** The explicit world handoff also requires its server-owned continuation intent. */
export function startWorldPurchaseCheckout(c: Container, input: CheckoutClaimInput): Promise<CheckoutClaimResult> {
  return startClaimedCheckout(c, input, true);
}

/** First purchases use the same durable payment fence before any provider I/O. */
export function startOrdinaryCheckout(c: Container, input: CheckoutClaimInput): Promise<CheckoutClaimResult> {
  return startClaimedCheckout(c, input, false);
}

/** One immutable provider attempt, durable before dispatch and recoverable by key. */
async function startClaimedCheckout(c: Container, input: CheckoutClaimInput, requireWorldIntent: boolean): Promise<CheckoutClaimResult> {
  let revision: number | undefined;
  const key = `world-checkout:${input.gameId}`;
  let claimed;
  try {
    claimed = await retryImage26Checkout(() => c.db.$transaction(async tx => {
      // A rolled-back attempt cannot consume the next claim's dispatch lease.
      const now = new Date(), leaseUntil = new Date(now.getTime() + 120_000);
      const game = await tx.game.findUnique({ where: { id: input.gameId }, include: { childProfile: true, scenes: true } });
      const intent = await tx.childWorldPurchase.findUnique({ where: { activeGameId: input.gameId } });
      if (!game || requireWorldIntent && !intent || game.ownerId !== input.userId
        || intent && (intent.ownerId !== input.userId || game.familyChildId !== intent.familyChildId || game.packageTier !== "ONE_WORLD")
        || !game.packageTier || !isPackageTier(game.packageTier) || game.scenes.length !== boardsFor(game.packageTier)
        || game.deletedAt || !["PACKAGE_SELECTED", "CHECKOUT_PENDING", "PAYMENT_FAILED"].includes(game.status)
        || !game.childProfile?.originalPhotoAssetId || game.childProfile.ownerId !== input.userId) return { state: "locked" as const };
      if (await wizardDraftNeedsRestart(tx, game)) return { state: "outdated" as const };
      revision ??= game.updatedAt.getTime();
      if (game.updatedAt.getTime() !== revision) return { state: "busy" as const };
      if (!await localPatchSourceSelectionAllowed(tx, game, storedSearchLevel(game.searchLevel), game.scenes)) return { state: "locked" as const };
      // Match ordinary checkout's Game -> FamilyChild fence order, avoiding
      // deadlocks between a refresh and an in-flight child checkout claim.
      const fenced = await tx.game.updateMany({ where: { id: game.id, updatedAt: game.updatedAt, ownerId: input.userId, status: game.status, deletedAt: null }, data: { updatedAt: new Date(Math.max(Date.now(), game.updatedAt.getTime() + 1)) } });
      if (fenced.count !== 1) return { state: "busy" as const };
      // An existing order must already hold its immutable selected family.
      if (await tx.order.findFirst({where:{gameId:game.id}})) {
        await sealSelectedSource(tx, game.id, game.scenes);
        await sealImage26(tx, game.id, c.payment.id);
      }
      if (game.familyChildId && !await claimChildWorldForCheckout(tx, { gameId: game.id, ownerId: input.userId, familyChildId: game.familyChildId, scenes: game.scenes })) return { state: "locked" as const };
      // Re-read the child's paid history under its checkout fence. The page's
      // earlier quote cannot decide money after another world was paid.
      const amount = priceFor(game.packageTier, input.currency, await childHasPaidWorld(tx, { ownerId: input.userId, familyChildId: game.familyChildId, excludeGameId: game.id }), currentPrices().table);
      let order = await tx.order.findUnique({ where: { checkoutKey: key } });
      // A resume-only request holds no permission of its own: if its exact order closed,
      // changed or was replaced since the caller looked, nothing new is sold under it.
      if (input.resumeOrderId && (!order || order.id !== input.resumeOrderId || !outstandingCheckout(order))) return { state: "resume-lost" as const };
      if (order && (order.userId !== input.userId || order.provider !== c.payment.id || !["PENDING", "FAILED"].includes(order.paymentStatus))) return { state: "locked" as const };
      if (order && order.paymentStatus === "FAILED") {
        if (outstandingCheckout(order)) {
          // A decline may leave the same hosted session payable. Resume only
          // its exact saved quote; never dispatch, reprice or replace it here.
          // A quote that changed since (a launch price that ended) is honoured: the page holds it (Codex review,
          // 2026-12-02: otherwise the attempt is stranded, with no PayPlus close to release it).
          if (!order.checkoutUrl || order.currency !== input.currency
            || order.checkoutClaimUntil && order.checkoutClaimUntil > now) return { state: "busy" as const };
          const closing = await tx.auditLog.findUnique({ where: { id: checkoutCloseReceiptId(order.id) }, select: { metaJson: true } });
          if (closing) return { state: "busy" as const };
          return { state: "ready" as const, order };
        }
        await tx.order.update({ where: { id: order.id }, data: { checkoutKey: null, checkoutClaimUntil: null } });
        order = null;
      }
      if (order && (order.userId !== input.userId || order.provider !== c.payment.id || order.paymentStatus !== "PENDING")) return { state: "locked" as const };
      if (order && (order.amountAgorot !== amount || order.currency !== input.currency)) {
        if (outstandingCheckout(order)) {
          // A provider attempt keeps the quote it was made with (a launch price that ended meanwhile is honoured): a
          // saved page is returned as it is, and an attempt whose answer was lost is retried after its lease, at its
          // stored amount, under the provider's retry contract below (Codex re-review, 2026-12-02). Another currency waits.
          if (order.currency !== input.currency) return { state: "busy" as const };
        } else {
          // No provider attempt exists: update the same un-dispatched order.
          order = await tx.order.update({ where: { id: order.id }, data: { amountAgorot: amount, currency: input.currency } });
        }
      }
      if (order?.checkoutClaimUntil && order.checkoutClaimUntil > now) return { state: "busy" as const };
      const closing = order ? await tx.auditLog.findUnique({ where: { id: checkoutCloseReceiptId(order.id) }, select: { metaJson: true } }) : null;
      if (closing && closeReceiptState(closing.metaJson) !== "closed_unpaid") return { state: "busy" as const };
      if (order?.checkoutUrl) return { state: "ready" as const, order };
      // A real PSP must advertise an actual idempotency contract, not just accept a field, or the hosted-page
      // contract under which a retried create can only leave an unreachable, unpayable sale.
      if (!c.payment.supportsCheckoutIdempotency && !c.payment.checkoutRetryLeavesUnreachableSale) return { state: "unsupported" as const };
      if (!order) {
        const legacy = await tx.order.findFirst({ where: { gameId: input.gameId, paymentStatus: "PENDING" }, orderBy: { createdAt: "desc" } });
        const unsafePrevious = await tx.order.findMany({ where: { gameId: input.gameId, paymentStatus: { in: ["FAILED", "CANCELLED"] } } });
        if (unsafePrevious.some(outstandingCheckout)) return { state: "busy" as const };
        if (legacy) {
          if (legacy.userId !== input.userId || legacy.provider !== c.payment.id) return { state: "locked" as const };
          if (legacy.provider === "payplus" && await payPlusDashboardRefundHeld(tx, legacy.id)) return { state: "busy" as const };
          // A provider attempt keeps its stored quote, as above; only an order no provider has seen is repriced.
          const attempted = outstandingCheckout(legacy);
          if (attempted && legacy.currency !== input.currency) return { state: "busy" as const };
          if (!legacy.checkoutUrl && legacy.checkoutClaimUntil && legacy.checkoutClaimUntil > now) return { state: "busy" as const };
          order = await tx.order.update({ where: { id: legacy.id }, data: { checkoutKey: key, ...(attempted ? {} : { amountAgorot: amount, currency: input.currency }),
            ...(legacy.checkoutUrl ? {} : { checkoutClaimUntil: leaseUntil }) } });
          if (order.checkoutUrl) return { state: "ready" as const, order };
        } else {
          await sealSelectedSource(tx, game.id, game.scenes);
          await sealImage26(tx, game.id, c.payment.id);
          order = await tx.order.create({ data: { id: newId("ord"), gameId: input.gameId, userId: input.userId, amountAgorot: amount, currency: input.currency,
            packageTier: game.packageTier, provider: c.payment.id, checkoutKey: key, checkoutClaimUntil: leaseUntil } });
          if (input.acquisition) await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: ACQUISITION_ACTION,
            entityType: "Order", entityId: order.id, metaJson: JSON.stringify(input.acquisition) } });
        }
      } else {
        const leased = await tx.order.updateMany({ where: { id: order.id, checkoutKey: key, paymentStatus: "PENDING", checkoutUrl: null,
          OR: [{ checkoutClaimUntil: null }, { checkoutClaimUntil: { lte: now } }] }, data: { checkoutClaimUntil: leaseUntil } });
        if (leased.count !== 1) return { state: "busy" as const };
      }
      if (input.legalVersion === LEGAL_VERSION) await tx.auditLog.create({ data: { id: newId("aud"), actorType: "USER", actorId: input.userId,
        action: "checkout:terms-accepted", entityType: "Order", entityId: order.id,
        metaJson: JSON.stringify({ version: input.legalVersion, locale: input.locale, gameId: input.gameId, amountAgorot: order.amountAgorot, currency: order.currency }) } });
      await transitionGame(c, input.gameId, "CHECKOUT_PENDING", { type: "USER", id: input.userId }, { orderId: order.id }, tx);
      return { state: "claimed" as const, order, familyChildId: game.familyChildId, leaseUntil };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 }));
  } catch (error) {
    if (error instanceof Image26TrialFull) return flowError("SERVICE_UNAVAILABLE", "אין מקום נוסף בסבב הבדיקה.");
    if (error instanceof DraftCheckoutInProgress) return checkoutInProgress();
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034", "P1008"].includes(error.code)) return checkoutClaimConflict(c, input.gameId);
    throw error;
  }
  if (claimed.state === "ready") return { ok: true, checkoutUrl: claimed.order.checkoutUrl!, userId: input.userId, orderId: claimed.order.id };
  if (claimed.state === "outdated") return outdatedDraftError();
  if (claimed.state === "resume-lost") return flowError("SEARCH_LEVEL_UNAVAILABLE", "התשלום הקודם נסגר, ומסלול הבלשים כבר לא פתוח בעולם הזה.");
  if (claimed.state === "busy") return checkoutClaimConflict(c, input.gameId);
  if (claimed.state === "unsupported") return flowError("SERVICE_UNAVAILABLE", "ספק התשלום עדיין אינו תומך ברכישה בטוחה.");
  if (claimed.state !== "claimed") return flowError("DRAFT_LOCKED", "ההזמנה השתנתה. פתחו שוב את העולם.");
  const { leaseUntil } = claimed;
  const stillApplicable = await retryDatabaseWrite(() => c.db.order.findFirst({ where: { id: claimed.order.id, checkoutKey: key, paymentStatus: "PENDING", checkoutUrl: null, checkoutClaimUntil: leaseUntil,
    game: { ownerId: input.userId, deletedAt: null, status: "CHECKOUT_PENDING", familyChildId: claimed.familyChildId,
      ...(claimed.familyChildId ? { familyChild: { is: { ownerId: input.userId, deletedAt: null } } } : {}) } }, select: { id: true } })).catch(() => undefined);
  if (stillApplicable === undefined) return checkoutStatusUnavailable();
  if (!stillApplicable) return flowError("DRAFT_LOCKED", "ההזמנה השתנתה לפני פתיחת התשלום.");
  try {
    const session = await c.payment.createCheckout({ orderId: claimed.order.id, idempotencyKey: claimed.order.id,
      amountAgorot: claimed.order.amountAgorot, currency: claimed.order.currency, description: input.description, customerEmail: input.email, locale: input.locale,
      successUrl: `${c.appUrl}/creating/${input.gameId}`, cancelUrl: requireWorldIntent ? `${c.appUrl}/checkout?game=${encodeURIComponent(input.gameId)}&cancelled=1` : `${c.appUrl}${creationDraftHref("checkout", input.gameId)}&cancelled=1` });
    const saved = await retryDatabaseWrite(() => c.db.order.updateMany({ where: { id: claimed.order.id, checkoutKey: key, paymentStatus: "PENDING", checkoutUrl: null, checkoutClaimUntil: leaseUntil,
      game: { ownerId: input.userId, deletedAt: null, status: "CHECKOUT_PENDING" } }, data: { checkoutUrl: session.checkoutUrl, providerPaymentId: session.providerPaymentId ?? null, checkoutClaimUntil: null } })).catch(() => null);
    if (!saved) return checkoutStatusUnavailable();
    if (saved.count !== 1) return flowError("DRAFT_LOCKED", "ההזמנה השתנתה לפני פתיחת התשלום.");
    c.analytics.track("checkout_started", { gameId: input.gameId, packageTier: claimed.order.packageTier });
    return { ok: true, checkoutUrl: session.checkoutUrl, userId: input.userId, orderId: claimed.order.id };
  } catch {
    // Retain the same order/key after an unknown provider result; a supported
    // adapter retries it after the lease, never purchases a new session.
    return checkoutOpenFailed();
  }
}

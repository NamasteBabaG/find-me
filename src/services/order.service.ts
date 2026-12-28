import { createHash } from "node:crypto";
import { newId } from "@/lib/ids";
import { LEGAL_VERSION } from "@/domain/legal";
import { Prisma, type Order } from "@prisma/client";
import { boardsFor, PACKAGES, isPackageTier, isCurrency, priceFor } from "@/domain/package";
import { emailTypoSuggestion } from "@/domain/email-typo";
import { currentPrices } from "@/lib/pricing";
import { type Currency, pick, type Locale } from "@/i18n/config";
import { flowError, type FlowError } from "@/i18n/errors";
import type { Container } from "./container";
import { spendAllowedFor } from "@/domain/spend-policy";
import { spendGuard } from "@/lib/env";
import { purchaseAllowedFor, purchasingClosed, purchasingEnabled } from "@/lib/purchasing";
import type { CheckoutChargeEvidence, PaymentWebhookEvent } from "@/infra/payment/types";
import { canTransition, isAfterPayment, isEditableDraft, type GameStatus } from "@/domain/order-state";
import { ensureUser, isValidEmail, normalizeEmail } from "./auth.service";
import { detectiveSelectionEligible, draftBelongsTo, loadDraft, selectPackage, worldsForDraft, sceneVersionForLevel, searchLevelTerms } from "./create-flow.service";
import { storedSearchLevel } from "@/domain/search-level";
import { localPatchSourceSelectionAllowed } from "./generation/source-placement-release";
import { GameStatusConflict, statusOf, transitionGame } from "./game-status";
import { WEBHOOK, audit, type Actor } from "./audit.service";
import { recordConfirmedOrderRefund, runManualRefund } from "./payment-refund.service";
import { bindCheckoutFamilyChild, reconcilePaidFamilyChildren, UNVERIFIED_ADOPTION_ACTION } from "./family.service";
import { childHasPaidWorld } from "./child-pricing.service";
import { checkoutClaimConflict, checkoutStatusUnavailable, claimChildWorldForCheckout, startOrdinaryCheckout, startWorldPurchaseCheckout } from "./world-purchase-checkout.service";
import { DraftCheckoutInProgress, outstandingCheckoutOrder } from "./draft-checkout-lock";
import { retryWriteConflict } from "../infra/db/retry-write-conflict";
import { boardSlugs } from "@/domain/world";
import { checkoutCloseReceiptId, closeReceiptState } from "./checkout-close.service";
import { payPlusDashboardRefundHeld } from "./payment-charge-reconciliation.service";
import { outdatedDraftError, wizardDraftNeedsRestart } from "./generation/image26-enrollment";
import type { Acquisition } from "@/domain/acquisition";
import { queuePaymentReceipt } from "./payment-receipt.service";

/**
 * Checkout + payment webhook. The webhook is the single source of truth for
 * "paid"; the redirect back from the PSP only shows a waiting screen.
 */
export type CheckoutDraftAccess = { draftToken: string | null; userId: string | null };
class CheckoutDraftConflict extends Error {}
function requireCheckoutDraft(ok: unknown): asserts ok { if (!ok) throw new CheckoutDraftConflict("Checkout draft ownership or photo changed"); }

/** The parent said the refused address is right; it counts only for that exact address (trimmed, any case). */
function keptAsTyped(email: string, kept: string | undefined): boolean {
  const typed = email.trim().toLowerCase();
  return !!typed && kept?.trim().toLowerCase() === typed;
}

/** The submitted address is the signed-in user's own stored address (trimmed, any case). */
async function isAccountEmail(c: Container, userId: string | null | undefined, email: string): Promise<boolean> {
  const typed = email.trim().toLowerCase();
  if (!userId || !typed) return false;
  const account = await c.db.user.findUnique({ where: { id: userId }, select: { email: true } });
  return account?.email.trim().toLowerCase() === typed;
}

export async function startCheckout(c: Container, input: { gameId: string; email: string; currency: Currency; access: CheckoutDraftAccess; legalVersion?: string; keptEmail?: string; acquisition?: Acquisition | null }): Promise<{ ok: true; checkoutUrl: string; userId: string } | FlowError> {
  if (!purchasingEnabled()) return purchasingClosed();
  // Open to named buyers only: the email that pays and receives the game must be one of them, whoever is signed in.
  if (!purchaseAllowedFor(input.email)) return purchasingClosed();
  if (input.legalVersion !== undefined && input.legalVersion !== LEGAL_VERSION) return flowError("TERMS_REQUIRED", "יש לאשר את הנוסח העדכני לפני התשלום.");
  if (!isValidEmail(normalizeEmail(input.email))) return flowError("INVALID_EMAIL", "כתובת המייל לא נראית תקינה.");
  // A plainly mistyped provider ("gmail.comb") stops here, before any order: the game's mail could never arrive.
  // It is a guess, so it never has the last word: a real xmail.com address was taken for gmail.com and the parent
  // could not pay (R1 stopped, 2026-12-15; yahoo.co.jp on 2026-12-14). Once the parent confirms the exact refused
  // address, it goes through as typed. Any other address is checked as usual.
  // The guess is for an address being typed now, never for the signed-in parent's own account address: it exists,
  // it is theirs, and a world purchase shows it in a field that cannot be edited, so an offer there has no answer
  // (an account at xmail.com refused on every press, R2 stopped, 2026-12-15). The account is read here, not from the form.
  const suggestion = keptAsTyped(input.email, input.keptEmail) || await isAccountEmail(c, input.access?.userId, input.email) ? null : emailTypoSuggestion(input.email.trim());
  if (suggestion) return flowError("EMAIL_TYPO", "נראה שנפלה טעות בכתובת המייל.", { suggestion });
  // Server callers must resolve geography explicitly. Never infer money from
  // the child's game language, and fail before side effects on invalid input.
  if (!isCurrency(input.currency)) throw new Error("Checkout requires a server-resolved currency");
  // On a QA box with a real painter, the money starts here.
  if (!spendAllowedFor(spendGuard(), input.email)) return flowError("QA_TESTERS_ONLY", "זו סביבת בדיקה. רק בודקים רשומים יכולים ליצור כאן משחקים.");
  let game = await loadDraft(c, input.gameId);
  if (!game || !game.childProfile || game.deletedAt || !input.access || !draftBelongsTo(game, input.access.draftToken, input.access.userId)) return flowError("DRAFT_NOT_FOUND", "הטיוטה לא נמצאה.");
  if (isEditableDraft(statusOf(game)) && await wizardDraftNeedsRestart(c.db, game)) return outdatedDraftError();
  if (game.status === "PHOTO_APPROVED" && game.familyChildId && await c.db.childWorldPurchase.findUnique({ where: { activeGameId: game.id } })) {
    const selected = await selectPackage(c, game.id, "ONE_WORLD");
    if (!selected.ok) return selected.code === "CHECKOUT_IN_PROGRESS" || selected.code === "DRAFT_SAVE_BUSY" ? checkoutClaimConflict(c, game.id) : selected;
    game = await loadDraft(c, input.gameId);
    if (!game?.childProfile) return flowError("DRAFT_NOT_FOUND", "הטיוטה לא נמצאה.");
  } else if (game.status === "PHOTO_APPROVED" && game.packageTier && isPackageTier(game.packageTier) && game.scenes.length === boardsFor(game.packageTier)) {
    // A new photo after the world was chosen returns the draft to PHOTO_APPROVED and keeps the world. With one
    // world on sale the scenes step skips straight back here, so checkout settles the kept choice itself
    // (selectPackage re-checks it) instead of answering "finish the previous steps" in a loop
    // (two stuck Detectives drafts, a parent on a Galaxy S26, 2026-12-14).
    const selected = await selectPackage(c, game.id, game.packageTier);
    if (!selected.ok) return selected.code === "CHECKOUT_IN_PROGRESS" || selected.code === "DRAFT_SAVE_BUSY" ? checkoutClaimConflict(c, game.id) : selected;
    game = await loadDraft(c, input.gameId);
    if (!game?.childProfile) return flowError("DRAFT_NOT_FOUND", "הטיוטה לא נמצאה.");
  }
  const status = statusOf(game);
  if (status !== "PACKAGE_SELECTED" && status !== "CHECKOUT_PENDING" && status !== "PAYMENT_FAILED") return flowError("PREVIOUS_STEPS", "צריך לסיים את השלבים הקודמים.");
  if (!game.packageTier || !isPackageTier(game.packageTier)) return flowError("PICK_PACKAGE_FIRST", "קודם בוחרים חבילה.");
  if (game.scenes.length !== boardsFor(game.packageTier)) return flowError("SCENES_INCOMPLETE", "בחירת העולמות לא הושלמה.");
  const level = storedSearchLevel(game.searchLevel);
  if (!await localPatchSourceSelectionAllowed(c.db, game, level, game.scenes))
    return flowError("SEARCH_LEVEL_UNAVAILABLE", "מסלול החיפוש אינו תואם לטיוטה הזאת.");
  const terms = await searchLevelTerms(c, game);
  // Only a draft that was asked must have answered; a family world purchase answered when it began.
  if (terms.required && !game.searchLevel) return flowError("SEARCH_LEVEL_REQUIRED", "בחרו מגלים או בלשים.");
  // A Detectives checkout sells only whole worlds eligible now, with exactly their boards
  // at the release's version: never a withdrawn world, never other boards. Terms already
  // offered stand, but only as a resumption of that exact open order: the payment claim
  // re-checks it under its own transaction and refuses anything new if it has closed.
  let resumeOrderId: string | undefined;
  if (level === "detectives" && !await detectiveSelectionEligible(c, game)) {
    const open = await outstandingCheckoutOrder(c.db, game.id);
    if (!open) return flowError("SEARCH_LEVEL_UNAVAILABLE", "מסלול הבלשים עוד לא פתוח בעולם הזה.");
    resumeOrderId = open.id;
  }
  const honoured = resumeOrderId !== undefined;
  if (game.familyChildId) {
    const intent = await c.db.childWorldPurchase.findUnique({ where: { activeGameId: game.id } });
    if (intent) {
      const version = sceneVersionForLevel(game.styleVersion, level);
      const offered = honoured ? null : (await worldsForDraft(c, game.styleVersion, level, game.id)).find(w => w.slug === intent.worldSlug);
      if (game.packageTier !== "ONE_WORLD" || intent.ownerId !== game.ownerId || intent.familyChildId !== game.familyChildId
        || !honoured && (!offered || !boardSlugs(offered).every(slug => game!.scenes.some(s => s.sceneSlug === slug && (version === undefined || s.sceneVersion === version))))) {
        return flowError("SCENE_UNAVAILABLE", "העולם אינו זמין להזמנה הזאת.");
      }
    }
  }

  let user;
  try {
    user = await ensureUser(c, input.email);
  } catch {
    return checkoutStatusUnavailable();
  }

  // Adopt the exact uploaded photo together with its draft/child. An anonymous
  // upload starts with ownerId=null; changing only the parents of that asset
  // leaves later private reads and fenced deletion unable to prove ownership.
  // All three mutations share a transaction, and the draft proof is rechecked
  // under the Game -> Child -> Asset fence before any payment call.
  const locale: Locale = game.locale === "he" ? "he" : "en";
  let continuation: boolean;
  try {
    // Only this DB-only adoption can restart after a confirmed rollback.
    // The order claim and the payment provider remain outside the retry.
    continuation = await retryWriteConflict(() => c.db.$transaction(async tx => {
      const current = await tx.game.findUnique({ where: { id: game.id } });
      requireCheckoutDraft(current && !current.deletedAt && current.ownerId === game.ownerId && current.childProfileId === game.childProfile!.id
        && current.status === game.status && current.familyChildId === game.familyChildId && current.draftToken === game.draftToken && draftBelongsTo(current, input.access.draftToken, input.access.userId));
      // A saved family child belongs to this signed-in parent. The draft cookie
      // alone must not attach it to an email entered at checkout.
      if (current.familyChildId) requireCheckoutDraft(input.access.userId === user.id && current.ownerId === user.id);
      const locked = await tx.game.updateMany({ where: { id: game.id, ownerId: game.ownerId, childProfileId: game.childProfile!.id,
        draftToken: game.draftToken, status: game.status, deletedAt: null, updatedAt: game.updatedAt }, data: { ownerId: user.id } });
      requireCheckoutDraft(locked.count === 1);
      const child = await tx.childProfile.findUnique({ where: { id: game.childProfile!.id } });
      requireCheckoutDraft(child && !child.deletedAt && child.ownerId === game.ownerId && child.originalPhotoAssetId
        && child.originalPhotoAssetId === game.childProfile!.originalPhotoAssetId);
      // Never transfer another game's shared child or reviewed identity assets.
      if (game.ownerId !== user.id) requireCheckoutDraft(!child.avatarAssetId && !child.identityAssetId);
      requireCheckoutDraft(await tx.game.count({ where: { childProfileId: child.id, NOT: { id: game.id }, deletedAt: null } }) === 0);
      const photo = await tx.asset.findUnique({ where: { id: child.originalPhotoAssetId } });
      requireCheckoutDraft(photo && photo.ownerId === game.ownerId && photo.type === "ORIGINAL_PHOTO" && photo.visibility === "PRIVATE" && photo.status === "READY" && !photo.deletedAt);
      requireCheckoutDraft(await tx.asset.count({ where: { storagePath: photo.storagePath } }) === 1);
      requireCheckoutDraft(await tx.childProfile.count({ where: { NOT: { id: child.id }, OR: [
        { originalPhotoAssetId: photo.id }, { avatarAssetId: photo.id }, { identityAssetId: photo.id },
      ] } }) === 0);
      const childChanged = await tx.childProfile.updateMany({ where: { id: child.id, ownerId: game.ownerId, originalPhotoAssetId: photo.id,
        avatarAssetId: child.avatarAssetId, identityAssetId: child.identityAssetId, deletedAt: null }, data: { ownerId: user.id } });
      const photoChanged = await tx.asset.updateMany({ where: { id: photo.id, ownerId: game.ownerId, storagePath: photo.storagePath,
        type: "ORIGINAL_PHOTO", visibility: "PRIVATE", status: "READY", deletedAt: null }, data: { ownerId: user.id } });
      requireCheckoutDraft(childChanged.count === 1 && photoChanged.count === 1);
      // FM-PM-13 A1: nobody is signed in as this email. The draft is paid for in its name, but its parent never gets it
      // as a draft to resume (family.service). The trail holds no address.
      if (input.access.userId !== user.id && !await tx.auditLog.findFirst({ where: { action: UNVERIFIED_ADOPTION_ACTION, entityType: "Game", entityId: game.id }, select: { id: true } })) {
        await audit(c, input.access.userId ? { type: "USER", id: input.access.userId } : { type: "SYSTEM" }, UNVERIFIED_ADOPTION_ACTION, "Game", game.id, { signedIn: input.access.userId !== null }, tx);
      }
      if (current.familyChildId) requireCheckoutDraft(await bindCheckoutFamilyChild(tx, { gameId: game.id, familyChildId: current.familyChildId, ownerId: user.id, displayName: child.displayName }));
      if (current.familyChildId) requireCheckoutDraft(await claimChildWorldForCheckout(tx, { gameId: game.id, ownerId: user.id, familyChildId: current.familyChildId, scenes: game.scenes }));
      const hasWorld = await childHasPaidWorld(tx, { ownerId: user.id, familyChildId: current.familyChildId, excludeGameId: game.id });
      await tx.user.updateMany({ where: { id: user.id, locale: { not: locale } }, data: { locale } });
      return hasWorld;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 }), 5);
  } catch (error) {
    if (error instanceof DraftCheckoutInProgress) return flowError("CHECKOUT_IN_PROGRESS", "צריך לסיים את התשלום הקיים לפני פתיחת עולם נוסף.");
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2034", "P1008"].includes(error.code)) return checkoutClaimConflict(c, input.gameId);
    if (error instanceof CheckoutDraftConflict) return flowError("DRAFT_LOCKED", "הטיוטה או התמונה השתנו. פתחו שוב את הטיוטה לפני התשלום.");
    throw error;
  }

  const pkg = PACKAGES[game.packageTier];
  const currency = input.currency;
  const amount = priceFor(pkg.tier, currency, continuation, currentPrices().table); // server-verified child's price, at today's prices
  const product = c.payment.id !== "mock" ? pick({ en: "Find Me", he: "איפה אני?" }, locale)
    : pick({ en: `Where's ${game.childProfile.displayName}?`, he: `איפה ${game.childProfile.displayName}?` }, locale);
  const description = `${product} — ${pick(pkg.name, locale)}`;
  if (game.familyChildId && await c.db.childWorldPurchase.findUnique({ where: { activeGameId: game.id } })) {
    return startWorldPurchaseCheckout(c, { gameId: game.id, userId: user.id, email: user.email, currency, amount, locale,
      description,
      legalVersion: input.legalVersion, acquisition: input.acquisition, ...(resumeOrderId ? { resumeOrderId } : {}) });
  }
  return startOrdinaryCheckout(c, {
    gameId: game.id, userId: user.id, email: user.email, currency, amount, locale,
    description,
    legalVersion: input.legalVersion, acquisition: input.acquisition, ...(resumeOrderId ? { resumeOrderId } : {}),
  });
}

export type WebhookOutcome = { status: 200 | 400 | 404 | 503; body: string };
type CheckoutSessionProof = { storedSession: string; evidence: CheckoutChargeEvidence };

function checkoutSessionFingerprint(session: string | null | undefined): string | null {
  return session ? createHash("sha256").update(session).digest("hex").slice(0, 16) : null;
}

export async function handlePaymentWebhook(c: Container, rawBody: string, headers: Record<string, string | undefined>): Promise<WebhookOutcome> {
  const parsed = await c.payment.parseWebhook(rawBody, headers);
  if (!parsed.ok) {
    if (!parsed.acknowledge) return { status: 400, body: `rejected: ${parsed.reason}` };
    console.warn("[payment] verified callback that is not an order event", { reason: parsed.reason });
    return { status: 200, body: `ignored: ${parsed.reason}` };
  }
  const ev = parsed.event;

  const order = await c.db.order.findUnique({ where: { id: ev.orderId } });
  if (!order) return { status: 404, body: "unknown order" };
  if (order.provider !== c.payment.id) return { status: 400, body: "provider mismatch" };

  // A replay is answered before anything is touched.
  const seen = await c.db.paymentEvent.findUnique({ where: { provider_providerEventId: { provider: c.payment.id, providerEventId: ev.providerEventId } } });
  if (seen) return { status: 200, body: "duplicate event ignored" };

  // When a signed PayPlus callback does not match the stored checkout reference, corroborate its exact charge.
  // Query PayPlus outside the database transaction and tie the evidence to the checkout read before the lookup.
  let sessionProof: CheckoutSessionProof | null = null;
  if (ev.kind === "PAID" && order.provider === "payplus" && order.paymentStatus !== "PAID" && order.paymentStatus !== "REFUNDED"
    && ev.amountAgorot === order.amountAgorot && ev.currency === order.currency
    && order.providerPaymentId && ev.checkoutSessionId !== order.providerPaymentId && c.payment.confirmCallbackCharge) {
    const evidence = await c.payment.confirmCallbackCharge({ orderId: order.id, amountAgorot: order.amountAgorot, currency: order.currency,
      providerPaymentId: ev.providerPaymentId }).catch(() => "unavailable" as const);
    sessionProof = { storedSession: order.providerPaymentId, evidence };
  }

  // The order's money, the game's status and the event record commit together
  // or not at all.
  //
  // Before, each was its own write. An interruption between the order and the
  // game left the order PAID and the game still in CHECKOUT_PENDING, and the
  // provider's retry met `order.paymentStatus === "PAID"`, answered "already
  // paid" and recorded the event — so nothing ever finished the game, and no
  // later delivery could. A parent had paid for a game that would never be
  // queued (game status IS the queue; see below).
  //
  // Now: one transaction, and the PAID branch reconciles instead of returning
  // early, so a retry completes whatever the interrupted attempt left half
  // done. If anything inside fails, nothing is written and the provider's
  // next delivery starts again from the true state.
  let applied: Applied;
  try {
    // Only a confirmed DB rollback can re-enter this transaction. Signature
    // parsing and any provider confirmation above are performed once.
    applied = await retryWriteConflict(() => c.db.$transaction<Applied>(async (tx) => {
      // Checkout, cancellation and payment all acquire Game -> FamilyChild.
      // The row write serializes close receipts and the sibling's price quote
      // with this event. A serialization abort can re-read the rows locally.
      // Transport ambiguity still belongs to the payment provider's replay.
      const game = await tx.game.findUniqueOrThrow({ where: { id: order.gameId } });
      const fenced = await tx.game.updateMany({ where: { id: game.id, status: game.status, updatedAt: game.updatedAt },
        data: { updatedAt: new Date(Math.max(Date.now(), game.updatedAt.getTime() + 1)) } });
      if (fenced.count !== 1) throw new GameStatusConflict(game.id, statusOf(game), statusOf(game));
      if (game.familyChildId) {
        const child = await tx.familyChild.findUnique({ where: { id: game.familyChildId } });
        if (child) await tx.familyChild.updateMany({ where: { id: child.id }, data: { displayName: child.displayName } });
      }
      // Re-read after the write fence: another delivery or a confirmed close
      // may have committed while this request was waiting for its turn.
      const current = await tx.order.findUniqueOrThrow({ where: { id: order.id } });
      if (current.provider !== c.payment.id) return { body: "provider mismatch", track: [], rejectionStatus: 400 };
      // A refund smaller than the order, in its currency, is not the order's refund (a partial refund made in the
      // provider's own dashboard): it is recorded for a person and changes nothing, rather than closing a world that
      // was paid. Checked before the amount guard so the provider's delivery is acknowledged, not retried forever.
      if (ev.kind === "REFUNDED" && current.provider !== "mock" && ev.amountAgorot > 0 && ev.amountAgorot < current.amountAgorot
        && (ev.currency === undefined || ev.currency === current.currency)) {
        await audit(c, WEBHOOK, "payment:partial-refund", "Order", current.id,
          { expected: `${current.amountAgorot} ${current.currency}`, got: `${ev.amountAgorot} ${ev.currency ?? "?"}` }, tx);
        await tx.paymentEvent.create({ data: { id: newId("pev"), orderId: order.id, provider: c.payment.id, providerEventId: ev.providerEventId, kind: ev.kind, payloadJson: JSON.stringify(ev.raw) } });
        return { body: "partial refund recorded for a person", track: [], partial: true };
      }
      // Validate immutable money under the same fence as checkout repricing.
      if ((ev.kind === "PAID" || ev.kind === "REFUNDED" && current.provider !== "mock")
        && (ev.amountAgorot !== current.amountAgorot || (ev.currency !== undefined && ev.currency !== current.currency))) {
        await audit(c, WEBHOOK, "payment:amount-mismatch", "Order", current.id,
          { expected: `${current.amountAgorot} ${current.currency}`, got: `${ev.amountAgorot} ${ev.currency ?? "?"}` }, tx);
        return { body: "amount mismatch", track: [], rejectionStatus: 400 };
      }
      const result = await applyPaymentEvent(c, tx, current, ev, sessionProof);
      if (result.rejectionStatus) return result;
      await tx.paymentEvent.create({
        data: { id: newId("pev"), orderId: order.id, provider: c.payment.id, providerEventId: ev.providerEventId, kind: ev.kind, payloadJson: JSON.stringify(ev.raw) },
      });
      return result;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 }), 5);
  } catch (err) {
    // Only a unique-key collision is a duplicate — two deliveries racing, and
    // the loser's writes have just been rolled back with it. Any other error
    // is the database having a bad moment, and the provider must retry that,
    // not be told everything is fine.
    if (isUniqueViolation(err)) return { status: 200, body: "duplicate event ignored" };
    throw err;
  }
  // Outside the transaction: analytics is a side effect, and a rolled-back
  // payment must not be reported as a completed one.
  for (const event of applied.track) c.analytics.track(event.name, event.props);
  // Presentation identity must not roll back the provider's committed money.
  // A crash/failure here is repaired idempotently on the next family read.
  if (ev.kind === "PAID" && !applied.rejectionStatus) {
    try {
      const game = await c.db.game.findUnique({ where: { id: order.gameId }, select: { ownerId: true } });
      // The payment transaction and its retry queue have already finished.
      // With this exact game ID reconciliation has at most one DB transaction.
      const ownerId = game?.ownerId;
      if (ownerId) await retryWriteConflict(() => reconcilePaidFamilyChildren(c.db, ownerId, order.gameId), 5);
    } catch {
      console.warn("[passport] post-payment family reconciliation deferred", { gameId: order.gameId });
    }
  }
  // kingdom-ceiling-refund/v1 (QAV6-03): the provider's committed refund is positive proof that finishes an owed ceiling
  // refund (and sends its parent notice) without another refund. A no-op for every other game; the cron sweep is the backstop.
  if (ev.kind === "REFUNDED" && !applied.rejectionStatus && !applied.partial) await wakeCeilingRefund(c, order.gameId);
  // team-notices/v1: the team hears about every real order, a second payment for the same world, and a provider's refund.
  if (!applied.rejectionStatus) {
    const kind = ev.kind === "PAID" ? (applied.body === "ok" ? "order-paid" : applied.body === "duplicate payment recorded" ? "order-duplicate-paid" : null)
      : ev.kind === "REFUNDED" && applied.body === "ok" ? "order-refunded" : null;
    if (kind) await notifyTeam(c, order.gameId, kind);
  }
  // payment-stuck/v1 (Keren, 2026-12-08): a signed charge we refuse may be money the parent already paid. A refusal is
  // told at once; "verification pending" only once it repeats for this order, since PayPlus's next retry usually settles it.
  if (ev.kind === "PAID" && applied.rejectionStatus && order.provider !== "mock") {
    const repeated = applied.rejectionStatus === 400 || await c.db.auditLog.count({ where: { entityType: "Order", entityId: order.id,
      action: "payment:checkout-session-verification-pending" } }).then(n => n >= 2, () => true);
    if (repeated) await notifyTeam(c, order.gameId, "payment-callback-rejected",
      { orderId: order.id, problems: [`האתר ענה ${applied.rejectionStatus}: ${applied.body}`] });
  }
  return { status: applied.rejectionStatus ?? 200, body: applied.body };
}

/**
 * team-notices/v1: a durable notice to the alerts and finance inboxes (admin-alert.service). Real money only: a mock
 * checkout is a test, not an order. Bounded so the provider's webhook is answered quickly; an unsent notice stays
 * pending and the cron sends it. Never throws: the money already moved and is committed.
 */
async function notifyTeam(c: Container, gameId: string, kind: "order-paid" | "order-duplicate-paid" | "order-refunded" | "payment-callback-rejected",
  detail: { orderId?: string; problems?: string[] } = {}) {
  if (c.payment.id === "mock") return;
  try { await (await import("./admin-alert.service")).sendAdminAlert(c, { gameId, kind, ...detail }, { deadlineAt: Date.now() + 6_000 }); }
  catch { console.error("[team-notices] order notice deferred", { kind }); }
}

type Applied = { body: string; track: Array<{ name: "payment_completed"; props: Record<string, string> }>; rejectionStatus?: 400 | 503; partial?: boolean };
type OrderRow = Pick<Order, "id" | "gameId" | "userId" | "paymentStatus" | "packageTier" | "provider" | "providerPaymentId" | "paidAt">;

/**
 * Idempotent, monotonic and reconciling, inside the caller's transaction.
 *
 * Paid stays paid whatever arrives later: a decline delivered after the money
 * is in is stale news, not a reversal, and a refund of an order that was never
 * paid is nothing at all. A re-delivery of an event whose first attempt was
 * interrupted finishes the part that never happened.
 */
async function applyPaymentEvent(c: Container, tx: Prisma.TransactionClient, order: OrderRow, ev: PaymentWebhookEvent,
  sessionProof: CheckoutSessionProof | null): Promise<Applied> {
  const gameStatus = async () => statusOf(await tx.game.findUniqueOrThrow({ where: { id: order.gameId }, select: { status: true } }));
  /**
   * Move the game if it is not there already and the lifecycle allows it.
   *
   * A game the parent cancelled or deleted while the money was in flight
   * cannot be moved at all. The order keeps the truth about the payment and a
   * person has to settle it; throwing here would only make the provider
   * redeliver the same event for ever.
   */
  const moveGame = async (to: GameStatus, done: (from: GameStatus) => boolean) => {
    const from = await gameStatus();
    if (done(from)) return;
    // A decline need not close the provider's hosted session. A later actual
    // payment for that same order is reconciled through existing transitions,
    // without opening another payment or waiting for a redirect to recover it.
    if (to === "PAID" && from === "PAYMENT_FAILED") {
      await transitionGame(c, order.gameId, "CHECKOUT_PENDING", WEBHOOK, { orderId: order.id, source: "late-paid-reconciliation" }, tx);
      await transitionGame(c, order.gameId, "PAID", WEBHOOK, { orderId: order.id, source: "late-paid-reconciliation" }, tx);
      return;
    }
    if (!canTransition(from, to)) {
      await audit(c, WEBHOOK, "payment:game-unreachable", "Game", order.gameId, { from, to, orderId: order.id, event: ev.kind }, tx);
      return;
    }
    await transitionGame(c, order.gameId, to, WEBHOOK, { orderId: order.id }, tx);
  };

  if (ev.kind === "PAID") {
    // The mock is the provider here: a durable terminal-close receipt is proof
    // that this session cannot charge. Real PSP money is never discarded based
    // merely on local CANCELLED/FAILED state or an expired checkout lease.
    if (c.payment.id === "mock") {
      const id = checkoutCloseReceiptId(order.id);
      const close = await tx.auditLog.findUnique({ where: { id } });
      if (close?.action === "checkout:close" && close.entityType === "Order" && close.entityId === order.id && closeReceiptState(close.metaJson) === "closed_unpaid") {
        return { body: "rejected: closed mock checkout", track: [], rejectionStatus: 400 };
      }
    }
    if (order.paymentStatus === "REFUNDED") return { body: "ignored: order already refunded", track: [] };
    if (order.provider === "payplus" && order.paymentStatus !== "PAID") {
      if (!ev.checkoutSessionId || ev.checkoutSessionId !== order.providerPaymentId) {
        // The page-request UID can form a hosted payment URL. Audit only its fingerprint.
        const providerEvidence = sessionProof && sessionProof.storedSession === order.providerPaymentId ? sessionProof.evidence : null;
        const evidence = { providerEventId: ev.providerEventId, callbackSessionFingerprint: checkoutSessionFingerprint(ev.checkoutSessionId),
          storedSessionFingerprint: checkoutSessionFingerprint(order.providerPaymentId), providerEvidence,
          transactionKeys: (ev.raw as { transactionKeys?: unknown } | null)?.transactionKeys ?? null };
        if (providerEvidence === "unavailable" || providerEvidence === "unconfirmed") {
          await audit(c, WEBHOOK, "payment:checkout-session-verification-pending", "Order", order.id, evidence, tx);
          return { body: "checkout charge verification pending", track: [], rejectionStatus: 503 };
        }
        if (providerEvidence !== "matching-charge") {
          await audit(c, WEBHOOK, "payment:checkout-session-mismatch", "Order", order.id, { ...evidence, confirmedByProvider: false }, tx);
          return { body: "checkout session mismatch", track: [], rejectionStatus: 400 };
        }
        await audit(c, WEBHOOK, "payment:checkout-session-confirmed-by-provider", "Order", order.id, evidence, tx);
      }
      if (await payPlusDashboardRefundHeld(tx, order.id)) {
        await audit(c, WEBHOOK, "payment:charge-held-for-refund", "Order", order.id, { providerEventId: ev.providerEventId }, tx);
        return { body: "payment held for dashboard refund", track: [] };
      }
    }
    if (order.provider !== "mock" && order.paymentStatus === "PAID" && order.providerPaymentId !== ev.providerPaymentId) {
      await audit(c, WEBHOOK, "payment:other-sale-paid", "Order", order.id, { providerEventId: ev.providerEventId }, tx);
      return { body: "payment recorded for another sale", track: [] };
    }
    const first = order.paymentStatus !== "PAID";
    const previousPaid = await tx.order.findFirst({ where: { gameId: order.gameId, NOT: { id: order.id },
      OR: [{ paymentStatus: { in: ["PAID", "REFUNDED"] } }, { paidAt: { not: null } }] }, select: { id: true } });
      if (first) {
        await tx.order.update({ where: { id: order.id }, data: { paymentStatus: "PAID", paidAt: new Date(), providerPaymentId: ev.providerPaymentId } });
        await queuePaymentReceipt(c, tx, order, ev.providerPaymentId);
      }
    if (previousPaid) {
      if (first) await audit(c, WEBHOOK, "payment:duplicate-order-paid", "Game", order.gameId,
        { orderId: order.id, previousOrderId: previousPaid.id, provider: c.payment.id, providerEventId: ev.providerEventId }, tx);
      // Preserve both actual payments for settlement, but never enqueue or
      // count this second purchase as another successfully sold game.
      return { body: first ? "duplicate payment recorded" : "already paid", track: [] };
    }
    // `isAfterPayment`, not `=== "PAID"`: a game already being drawn has moved
    // on, and must never be dragged back to the start of the queue.
    await moveGame("PAID", isAfterPayment);
    // Deliberately no enqueue here. `c.jobs` runs the handler in the calling
    // request, so this line used to hold the PSP's webhook open for the whole
    // pipeline — dozens of renders, judgements and retries, none of which are
    // work an HTTP request should be doing. The parent was charged and then
    // waited on a socket that could only time out.
    //
    // Marking the game PAID *is* the enqueue: `nextPendingGame` selects on
    // game status, so the row this transaction just wrote is the durable
    // queue entry. The cron at /api/jobs/tick picks it up within five
    // minutes, and the /creating page the parent lands on ticks it
    // immediately, in slices, with a deadline and a lease.
    return {
      body: first ? "ok" : "already paid",
      track: first ? [{ name: "payment_completed", props: { gameId: order.gameId, packageTier: order.packageTier } }] : [],
    };
  }
  if (ev.kind === "FAILED") {
    if (order.paymentStatus !== "PENDING" && order.paymentStatus !== "FAILED") return { body: `ignored: late FAILED after ${order.paymentStatus}`, track: [] };
    if (order.paymentStatus === "PENDING") await tx.order.update({ where: { id: order.id }, data: { paymentStatus: "FAILED" } });
    await moveGame("PAYMENT_FAILED", (from) => from === "PAYMENT_FAILED");
    return { body: "ok", track: [] };
  }
  // REFUNDED
  if (order.provider !== "mock" && order.providerPaymentId !== ev.providerPaymentId) {
    await audit(c, WEBHOOK, "payment:other-sale-refund", "Order", order.id, { providerEventId: ev.providerEventId }, tx);
    return { body: "refund recorded for another sale", track: [] };
  }
  if (order.provider === "mock" && order.paymentStatus !== "PAID" && order.paymentStatus !== "REFUNDED")
    return { body: `ignored: refund of an order that is ${order.paymentStatus}`, track: [] };
  await recordConfirmedOrderRefund(c, tx, order, WEBHOOK);
  return { body: "ok", track: [] };
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002";
}

export async function refundOrder(c: Container, orderId: string, actor: Actor): Promise<{ ok: boolean; reason?: string }> {
  const result = await runManualRefund(c, orderId, actor);
  if (!result.ok) return result;
  // A manual refund of a world closed at its ceiling finishes its owed-refund record and parent notice (QAV6-03).
  await wakeCeilingRefund(c, result.gameId);
  await notifyTeam(c, result.gameId, "order-refunded");
  return { ok: true };
}

/** Never throws: money already moved and committed; the record catches up now or on the next sweep. */
async function wakeCeilingRefund(c: Container, gameId: string) {
  try { await (await import("./generation/kingdom-ceiling-refund")).advanceCeilingRefund(c, gameId); }
  catch { console.error("[ceiling-refund] wake after refund deferred", { gameId }); }
}

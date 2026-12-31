import { notFound, redirect } from "next/navigation";
import { currentUser, isAdminEmail } from "@/lib/server/session";
import { requireQaAccess } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { getI18n } from "@/i18n/server";
import { worldPurchaseSignInHref } from "@/domain/world-purchase";
import { outstandingCheckout } from "@/services/draft-checkout-lock";
import { SiteHeader, SiteFooter } from "@/ui/Shell";
import { LinkButton } from "@/ui/Button";
import { ClosePaymentForm } from "./ClosePaymentForm";
import { purchaseAllowedFor, purchasingEnabled } from "@/lib/purchasing";
import { payPlusDashboardRefundHeld } from "@/services/payment-charge-reconciliation.service";
import { wizardDraftNeedsRestart } from "@/services/generation/image26-enrollment";
import { payPlusCheckoutHref } from "@/lib/payplus-frame";

export const metadata = { robots: { index: false, follow: false } };

/** Financial-only recovery also works after game art and draft access were deleted. */
export default async function ClosePaymentPage({ searchParams }: { searchParams: Promise<{ game?: string }> }) {
  await requireQaAccess();
  const [query, user, { t }] = await Promise.all([searchParams, currentUser(), getI18n()]);
  const gameId = typeof query.game === "string" ? query.game : "";
  if (!user) redirect(worldPurchaseSignInHref(`/checkout/close?${new URLSearchParams({ game: gameId })}`));
  const c = getContainer();
  const game = await c.db.game.findFirst({ where: { id: gameId, ownerId: user.id }, select: {
    id: true, status: true, styleVersion: true, familyChild: { select: { id: true, ownerId: true, deletedAt: true } },
    orders: { where: { userId: user.id, paymentStatus: { in: ["PENDING", "FAILED", "CANCELLED", "PAID"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, provider: true, paymentStatus: true, refundedAt: true, checkoutUrl: true, checkoutClaimUntil: true, providerPaymentId: true } },
  } });
  if (!game) notFound();
  const order = game.orders.find(outstandingCheckout);
  const paid = game.orders.some(row => row.paymentStatus === "PAID" && !row.refundedAt);
  // Completing a hosted payment for this obsolete draft would leave a paid game the worker cannot admit.
  const outdated = !!order && await wizardDraftNeedsRestart(c.db, game);
  const needsSupport = outdated && (order?.provider !== c.payment.id || !c.payment.closeCheckout);
  let returnPaymentHref: string | null = null;
  // Returning to a saved payment page is a purchase: someone who may not buy now (closed, or not a named buyer of a
  // testers run) can still cancel and reach support here, but is not sent back to pay (Codex review, 2026-12-02).
  if (order?.checkoutUrl && !outdated && purchasingEnabled() && purchaseAllowedFor(user.email)
    && (order.provider !== "payplus" || !await payPlusDashboardRefundHeld(c.db, order.id))) {
    try {
      const target = new URL(order.checkoutUrl, c.appUrl);
      if (["http:", "https:"].includes(target.protocol) && !target.username && !target.password) {
        const payable = ["PENDING", "FAILED"].includes(order.paymentStatus) && ["CHECKOUT_PENDING", "PAYMENT_FAILED"].includes(game.status);
        returnPaymentHref = order.provider === "payplus" && payable
          ? payPlusCheckoutHref(order.id, target.toString())
          : target.toString();
      }
    } catch { /* A malformed stored URL cannot become a navigation target. */ }
  }
  const back = game.familyChild && game.familyChild.ownerId === user.id && !game.familyChild.deletedAt ? `/family/${encodeURIComponent(game.familyChild.id)}` : "/family";
  return <><SiteHeader user={user} isAdmin={isAdminEmail(user.email)} flow /><main className="fm-container fm-container--narrow fm-section fm-stack fm-stack--3">
    <h1>{outdated ? t.worldPurchase.managePayment : t.worldPurchase.closePayment}</h1>
    {outdated ? <p>{t.worldPurchase.outdatedPayment}</p> : null}
    {returnPaymentHref ? <a className="fm-btn" href={returnPaymentHref}>{t.worldPurchase.returnPayment}</a> : null}
    {needsSupport ? <div className="fm-stack fm-stack--2">
      <p>{t.worldPurchase.outdatedPaymentSupport}</p>
      <LinkButton href="/support">{t.create.assurance.helpLink}</LinkButton>
    </div> : order ? <ClosePaymentForm gameId={game.id} orderId={order.id} recovery /> : <p>{paid ? t.worldPurchase.paymentAlreadyPaid : t.worldPurchase.paymentClosed}</p>}
    <LinkButton href={back} variant="ghost">{t.worldPurchase.back}</LinkButton>
  </main><SiteFooter compact /></>;
}

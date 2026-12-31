import { notFound, redirect } from "next/navigation";
import { checkoutCloseHref } from "@/domain/creation-draft";
import { draftBelongsTo } from "@/domain/game/access";
import { formatMoney, tf } from "@/i18n";
import { getI18n } from "@/i18n/server";
import { isPayPlusHostedUrl, payPlusFrameEnabled } from "@/lib/payplus-frame";
import { purchaseAllowedFor } from "@/lib/purchasing";
import { requireQaAccess } from "@/lib/server/qa-access";
import { currentUser, draftTokenFromCookie, isAdminEmail } from "@/lib/server/session";
import { getContainer } from "@/services/container";
import { wizardDraftNeedsRestart } from "@/services/generation/image26-enrollment";
import { payPlusDashboardRefundHeld } from "@/services/payment-charge-reconciliation.service";
import { SiteHeader } from "@/ui/Shell";
import { PayPlusFrame } from "./PayPlusFrame";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

/** Present the link already issued for this order. A page read never requests a checkout from PayPlus. */
export default async function PayPlusCheckoutPage({ searchParams }: { searchParams: Promise<{ order?: string }> }) {
  if (!payPlusFrameEnabled()) notFound();
  await requireQaAccess();
  const { order: orderId } = await searchParams;
  if (typeof orderId !== "string" || !/^[\w-]{1,160}$/.test(orderId)) notFound();
  const c = getContainer();
  if (c.payment.id !== "payplus") notFound();
  const [order, user, draftToken, { t, locale }] = await Promise.all([
    c.db.order.findUnique({ where: { id: orderId }, select: {
      id: true, userId: true, provider: true, paymentStatus: true, checkoutUrl: true, amountAgorot: true, currency: true,
      game: { select: { id: true, ownerId: true, draftToken: true, deletedAt: true, status: true, styleVersion: true,
        childProfile: { select: { displayName: true } } } },
    } }),
    currentUser(),
    draftTokenFromCookie(),
    getI18n(),
  ]);
  if (!order || order.provider !== "payplus" || order.game.deletedAt || order.game.ownerId !== order.userId
    || !draftBelongsTo(order.game, draftToken, user?.id ?? null)) notFound();
  if (order.paymentStatus === "PAID") redirect(`/creating/${encodeURIComponent(order.game.id)}`);
  if (!purchaseAllowedFor(user?.email) || !isPayPlusHostedUrl(order.checkoutUrl)
    || !["PENDING", "FAILED"].includes(order.paymentStatus)
    || !["CHECKOUT_PENDING", "PAYMENT_FAILED"].includes(order.game.status)) notFound();
  if (await wizardDraftNeedsRestart(c.db, order.game) || await payPlusDashboardRefundHeld(c.db, order.id)) {
    redirect(checkoutCloseHref(order.game.id));
  }

  const checkout = t.create.checkout;
  const childName = order.game.childProfile?.displayName;
  const item = childName ? tf(checkout.gameTitle, { name: childName }) : t.common.brand;
  const amount = formatMoney(order.amountAgorot, order.currency === "USD" ? "USD" : "ILS", locale);
  return <>
    <SiteHeader user={user} isAdmin={isAdminEmail(user?.email)} flow />
    <main className="fm-container fm-container--text fm-section payplus-checkout">
      <section className="fm-card payplus-checkout__summary">
        <h1>{checkout.hostedTitle}</h1>
        <dl>
          <div><dt>{item}</dt><dd><span>{checkout.total}</span> <strong dir="ltr">{amount}</strong></dd></div>
        </dl>
      </section>
      <PayPlusFrame checkoutUrl={order.checkoutUrl} gameId={order.game.id} orderId={order.id} title={checkout.hostedFrameTitle} />
      <a className="payplus-checkout__fallback" href={order.checkoutUrl} target="_top" rel="noreferrer">
        {checkout.hostedFullPage}
      </a>
    </main>
  </>;
}

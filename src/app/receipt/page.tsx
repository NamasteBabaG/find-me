import { getI18n } from "@/i18n/server";
import { receiptOrderId, receiptPath } from "@/lib/receipt-url";
import { requireQaAccess } from "@/lib/server/qa-access";
import { currentUser, isAdminEmail } from "@/lib/server/session";
import { getContainer } from "@/services/container";
import { receiptOrderStatusForOwner } from "@/services/payment-receipt-order";
import { SiteFooter, SiteHeader } from "@/ui/Shell";

export const metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" as const };

export default async function ReceiptNoticePage({ searchParams }: {
  searchParams: Promise<{ state?: string | string[]; order?: string | string[] }>;
}) {
  await requireQaAccess();
  const [{ t }, user, query] = await Promise.all([getI18n(), currentUser(), searchParams]);
  const order = typeof query.order === "string" && receiptOrderId(query.order) ? query.order : null;
  let state: "open" | "not-ready" | "unavailable" | "not-found" | "refunded" = "not-found";
  if (user && order && (query.state === "open" || query.state === "not-ready" || query.state === "unavailable")) {
    try {
      const receipt = await receiptOrderStatusForOwner(getContainer(), order, user.id);
      if (receipt === "refunded") state = "refunded";
      if (receipt === "paid") state = query.state;
    } catch { state = "unavailable"; }
  }
  const retry = order && (state === "open" || state === "not-ready" || state === "unavailable") ? receiptPath(order) : null;
  const copy = t.receiptStatus;
  return <>
    <SiteHeader user={user} isAdmin={isAdminEmail(user?.email)} />
    <main className="fm-container fm-container--narrow fm-section">
      <section className="fm-card fm-stack fm-stack--3" aria-labelledby="receipt-status-title">
        <h1 id="receipt-status-title">{copy[state].title}</h1>
        <p className="fm-lead">{copy[state].body}</p>
        <div className="fm-row">
          {retry && <a className="fm-btn" href={retry} referrerPolicy="no-referrer">{state === "open" ? copy.openButton : copy.retry}</a>}
          {state !== "open" && state !== "not-ready" && <a className={retry ? "fm-btn fm-btn--secondary" : "fm-btn"} href="/support">{copy.support}</a>}
        </div>
      </section>
    </main>
    <SiteFooter />
  </>;
}

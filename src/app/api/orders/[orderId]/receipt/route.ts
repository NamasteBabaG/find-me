import { NextResponse } from "next/server";
import { receiptNoticePath, receiptOrderId, type ReceiptNoticeState } from "@/lib/receipt-url";
import { familySignInHref } from "@/lib/safe-redirect";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { currentUser } from "@/lib/server/session";
import { getContainer } from "@/services/container";
import { findSettledReceiptOrder, lookupSettledReceipt, paymentReceiptsEnabled, receiptOrderStatusForOwner } from "@/services/payment-receipt-order";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", Vary: "Accept, Sec-Fetch-Dest" };
const outcomes = {
  "not-found": { error: "not found", status: 404 },
  "not-ready": { error: "receipt-not-ready", status: 409 },
  unavailable: { error: "receipt-lookup-failed", status: 503 },
} satisfies Record<ReceiptNoticeState, { error: string; status: number }>;

export async function GET(request: Request, context: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await context.params;
  const accept = request.headers.get("accept") ?? "";
  const browser = request.headers.get("sec-fetch-dest") === "document" || /(?:text\/html|application\/xhtml\+xml)/i.test(accept);
  const notice = (state: ReceiptNoticeState) => {
    if (browser) return new NextResponse(null, { status: 303, headers: { ...headers, Location: receiptNoticePath(state, orderId) } });
    const { error, status } = outcomes[state];
    return NextResponse.json({ error }, { status, headers: state === "not-found" ? headers : { ...headers, "Retry-After": "60" } });
  };
  if (!receiptOrderId(orderId) || !paymentReceiptsEnabled()) return notice("not-found");
  const denied = await qaAccessDenied(request);
  if (denied) return denied;
  try {
    const c = getContainer();
    const user = await currentUser(c);
    if (!user) return new NextResponse(null, { status: 303, headers: { ...headers, Location: familySignInHref(receiptNoticePath("open", orderId)) } });
    const unavailableOrNotFound = async () => notice(browser &&
      await receiptOrderStatusForOwner(c, orderId, user.id) === "refunded" ? "unavailable" : "not-found");
    const order = await findSettledReceiptOrder(c, orderId, user.id);
    if (!order) return await unavailableOrNotFound();
    const result = await lookupSettledReceipt(c, order);
    if (result.state === "failed") return notice("unavailable");
    if (result.state === "pending") return notice("not-ready");
    // Fetching the link can take time. Recheck both the session and payment before handing it to the browser.
    const renewedSession = await currentUser(c);
    if (renewedSession?.id !== user.id) return notice("not-found");
    if ((await findSettledReceiptOrder(c, orderId, user.id))?.chargeSha256 !== order.chargeSha256) return await unavailableOrNotFound();
    return NextResponse.redirect(result.url, { status: 303, headers });
  } catch { return notice("unavailable"); }
}

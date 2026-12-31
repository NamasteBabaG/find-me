import { paymentReturnDestination } from "@/lib/payment-return-url";
import { isPayPlusFramedReturn, isPayPlusFrameOutcome, PAYPLUS_FRAME_RETURN_SCRIPT, PAYPLUS_FRAME_RETURN_TARGET, payPlusFrameReturnHref } from "@/lib/payplus-frame";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const privateReturnHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow, noarchive" };

/**
 * payment-return-url/v1: the browser's way back from the payment page.
 *
 * PayPlus attaches the buyer's details to this request, in the query or the body (`src/lib/payment-return-url.ts`).
 * The route reads neither and logs nothing. A top-level return uses 303. For an iframe, a minimal same-origin
 * document replaces its history entry before the outer page navigates. Neither path confirms payment.
 */
async function back(req: Request, ctx: { params: Promise<{ target: string }> }): Promise<Response> {
  const { target } = await ctx.params;
  const framed = isPayPlusFramedReturn(req.headers);
  if (target === PAYPLUS_FRAME_RETURN_TARGET) {
    const read = req.method === "GET" || req.method === "HEAD";
    const valid = framed && read && isPayPlusFrameOutcome(new URL(req.url).searchParams.get("outcome"));
    return new Response(null, { status: valid ? 200 : 404, headers: { ...privateReturnHeaders, "Content-Type": "text/html; charset=utf-8" } });
  }
  const destination = paymentReturnDestination(target);
  const bridge = framed ? payPlusFrameReturnHref(destination) : null;
  if (bridge) {
    // Chrome can block a 303 after a form submit inside the frame. The fixed script scrubs the nested URL first.
    const html = `<!doctype html><meta charset="utf-8"><script data-return="${bridge}">${PAYPLUS_FRAME_RETURN_SCRIPT}</script>`;
    return new Response(html, { headers: { ...privateReturnHeaders, "Content-Type": "text/html; charset=utf-8" } });
  }
  return new Response(null, { status: 303, headers: { ...privateReturnHeaders, Location: destination } });
}

export const GET = back;
export const HEAD = back;
export const POST = back;

import { paymentReturnDestination } from "@/lib/payment-return-url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * payment-return-url/v1: the browser's way back from the payment page.
 *
 * PayPlus attaches the buyer's details to this request, in the query or the body (`src/lib/payment-return-url.ts`).
 * The route reads neither and logs nothing. It answers 303 with a relative Location, so the browser asks for the clean
 * page with GET and the details never reach its address bar. The page's own status check settles nothing by itself.
 */
async function back(_req: Request, ctx: { params: Promise<{ target: string }> }): Promise<Response> {
  const { target } = await ctx.params;
  return new Response(null, { status: 303, headers: { Location: paymentReturnDestination(target),
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow, noarchive" } });
}

export const GET = back;
export const HEAD = back;
export const POST = back;

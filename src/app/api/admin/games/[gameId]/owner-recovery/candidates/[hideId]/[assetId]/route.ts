import { qaAccessDenied } from "@/lib/server/qa-access";
import { currentAdmin } from "@/lib/server/session";
import { getContainer } from "@/services/container";
import { readOneHideOwnerCandidate } from "@/services/generation/one-hide-owner-recovery";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const notFound = () => new Response(null, { status: 404, headers });

export async function GET(req: Request, ctx: { params: Promise<{ gameId: string; hideId: string; assetId: string }> }) {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  const operator = await currentAdmin();
  if (!operator) return notFound();
  try {
    const image = await readOneHideOwnerCandidate(getContainer(), { ...await ctx.params, operatorId: operator.id });
    return image ? new Response(new Uint8Array(image.bytes), { headers: { ...headers, "Content-Type": image.mimeType } }) : notFound();
  } catch { return notFound(); }
}

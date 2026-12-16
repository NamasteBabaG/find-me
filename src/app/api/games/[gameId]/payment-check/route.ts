import { canManageGameCreation } from "@/domain/game/access";
import { after, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { observeReturnedPayment } from "@/services/payment-return-check.service";
import { currentUser, draftTokenFromCookie, isAdminEmail } from "@/lib/server/session";

export const runtime = "nodejs";

/** FM-17a: collect a diagnostic after responding. The creation page gets its state from /status. */
export async function POST(req: Request, ctx: { params: Promise<{ gameId: string }> }) {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  const empty = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  if (env().PAYMENT_RETURN_CONFIRM !== "observe") return empty();
  const { gameId } = await ctx.params;
  const c = getContainer();
  const [game, user, draftToken] = await Promise.all([c.db.game.findUnique({ where: { id: gameId }, select: { ownerId: true, draftToken: true } }), currentUser(), draftTokenFromCookie()]);
  if (!game) return NextResponse.json({ ok: false, code: "NOT_FOUND" }, { status: 404 });
  const allowed = canManageGameCreation(game, draftToken, user?.id ?? null, isAdminEmail(user?.email));
  if (!allowed) return NextResponse.json({ ok: false, code: "FORBIDDEN" }, { status: 403 });
  after(async () => {
    try { await observeReturnedPayment(c, gameId); } catch { /* Diagnostics cannot affect checkout or expose errors. */ }
  });
  return empty();
}

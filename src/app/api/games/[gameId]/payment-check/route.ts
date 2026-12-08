import { canManageGameCreation } from "@/domain/game/access";
import { NextResponse } from "next/server";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { checkReturnedPayment } from "@/services/payment-return-check.service";
import { currentUser, draftTokenFromCookie, isAdminEmail } from "@/lib/server/session";

export const runtime = "nodejs";

/**
 * payment-return/v1: the /creating page asks this while a parent back from the payment page waits. Same visibility rule
 * as the status route. It answers only "paid" / "pending" / "not-pending" / "unavailable"; the status route stays the
 * page's source of truth, and the provider reads behind it are bounded per order.
 */
export async function POST(req: Request, ctx: { params: Promise<{ gameId: string }> }) {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  const { gameId } = await ctx.params;
  const c = getContainer();
  const [game, user, draftToken] = await Promise.all([c.db.game.findUnique({ where: { id: gameId }, select: { ownerId: true, draftToken: true } }), currentUser(), draftTokenFromCookie()]);
  if (!game) return NextResponse.json({ ok: false, code: "NOT_FOUND" }, { status: 404 });
  const allowed = canManageGameCreation(game, draftToken, user?.id ?? null, isAdminEmail(user?.email));
  if (!allowed) return NextResponse.json({ ok: false, code: "FORBIDDEN" }, { status: 403 });
  const result = await checkReturnedPayment(c, gameId).catch(() => "unavailable" as const);
  return NextResponse.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
}

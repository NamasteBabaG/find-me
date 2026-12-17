import { NextResponse } from "next/server";
import { currentUser } from "@/lib/server/session";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { callerKey, rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { getContainer } from "@/services/container";
import { otherAfterplayWorlds } from "@/services/afterplay.service";

export const runtime = "nodejs";
const headers = { "cache-control": "private, no-store" };
export async function GET(request: Request) {
  const denied = await qaAccessDenied(request);
  if (denied) return denied;
  const limit = rateLimit(callerKey(request, "family-afterplay"), 45, 60_000);
  if (!limit.ok) return tooManyRequests(limit);
  const user = await currentUser();
  if (!user) return NextResponse.json({ ok: false }, { status: 401, headers });
  const id = new URL(request.url).searchParams.get("gameId");
  if (!id || !/^[A-Za-z0-9_-]{1,160}$/.test(id)) return NextResponse.json({ ok: false }, { status: 400, headers });
  const shelves = await otherAfterplayWorlds(getContainer(), user.id, id);
  if (!shelves) return NextResponse.json({ ok: false }, { status: 404, headers });
  return NextResponse.json({ shelves }, { headers });
}

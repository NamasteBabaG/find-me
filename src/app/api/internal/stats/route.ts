import { NextResponse } from "next/server";
import { NO_STORE, statsAccessDenied } from "@/lib/server/stats-access";
import { getContainer } from "@/services/container";
import { internalStats } from "@/services/internal-stats.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The owner's business numbers for his private Guy Systems dashboard, server to server.
 *
 * Aggregate counts and sums only (src/services/internal-stats.service.ts), never a name, email, photo, birthday,
 * id or URL. Behind the token gate of src/lib/server/stats-access.ts, and never cached.
 */
export async function GET(req: Request) {
  const denied = await statsAccessDenied(req);
  if (denied) return denied;
  return NextResponse.json(await internalStats(getContainer()), { headers: NO_STORE });
}

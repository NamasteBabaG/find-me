import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { internalStats } from "@/services/internal-stats.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A shorter token is treated as no token: the endpoint stays off rather than guessable. */
const MIN_TOKEN_LENGTH = 32;
const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * The owner's business numbers for his private Guy Systems dashboard, server to server.
 *
 * Aggregate counts and sums only (src/services/internal-stats.service.ts), never a name, email, photo, birthday,
 * id or URL. Off (404) unless GUY_SYSTEMS_STATS_TOKEN holds at least 32 characters; then it needs exactly
 * `Authorization: Bearer <token>`, compared in constant time, and a wrong or missing one is a bare 401 that reads
 * nothing from the database. Never cached.
 */
export async function GET(req: Request) {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  const token = env().GUY_SYSTEMS_STATS_TOKEN ?? "";
  if (token.length < MIN_TOKEN_LENGTH) return new NextResponse(null, { status: 404, headers: NO_STORE });
  if (!sameSecret(`Bearer ${token}`, req.headers.get("authorization") ?? "")) {
    return new NextResponse(null, { status: 401, headers: NO_STORE });
  }
  return NextResponse.json(await internalStats(getContainer()), { headers: NO_STORE });
}

/** Constant time over fixed-length digests, so neither the bytes nor the length of the token leak through timing. */
function sameSecret(expected: string, given: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(expected), digest(given));
}

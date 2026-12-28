import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { qaAccessDenied } from "@/lib/server/qa-access";

/** A shorter token is treated as no token: the endpoints stay off rather than guessable. */
const MIN_TOKEN_LENGTH = 32;
export const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * The gate of every /api/internal/stats endpoint. Off (404) unless GUY_SYSTEMS_STATS_TOKEN holds at least 32
 * characters; then it needs exactly `Authorization: Bearer <token>`, compared in constant time, and a wrong or missing
 * one is a bare 401. Returns null when the caller may read, and must be asked before any database read.
 */
export async function statsAccessDenied(req: Request): Promise<Response | null> {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  const token = env().GUY_SYSTEMS_STATS_TOKEN ?? "";
  if (token.length < MIN_TOKEN_LENGTH) return new NextResponse(null, { status: 404, headers: NO_STORE });
  if (!sameSecret(`Bearer ${token}`, req.headers.get("authorization") ?? "")) {
    return new NextResponse(null, { status: 401, headers: NO_STORE });
  }
  return null;
}

/** Constant time over fixed-length digests, so neither the bytes nor the length of the token leak through timing. */
function sameSecret(expected: string, given: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(expected), digest(given));
}

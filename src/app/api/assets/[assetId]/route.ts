import type { Prisma } from "@prisma/client";
import { getContainer, type Container } from "@/services/container";
import { isAssetReadUnavailable, withAssetDatabaseRead } from "@/infra/db/asset-read-lane";
import { DbStorage } from "@/infra/storage/db";
import { env } from "@/lib/env";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { readAsset } from "@/services/asset.service";
import { currentUser, isAdminEmail } from "@/lib/server/session";
import { cookies } from "next/headers";
import { guestCookieName, guestMedia } from "@/services/guest-sharing.service";

export const runtime = "nodejs";

const noStore = "private, no-store";

function unavailable(headers?: HeadersInit) {
  const response = new Headers(headers);
  response.set("Cache-Control", noStore);
  response.set("Retry-After", "1");
  return new Response(null, { status: 503, headers: response });
}

function readDatabaseAsset<T>(c: Container, request: AbortSignal, guest: boolean, read: (c: Container) => Promise<T>) {
  if (!/^postgres(?:ql)?:/.test(c.databaseUrl ?? "")) return read(c);
  // Active budget: 1s to acquire a transaction, then 3s for its work. Prisma's
  // transaction timeout alone does not interrupt a SQL statement in flight.
  return withAssetDatabaseRead(signal => c.db.$transaction(async tx => {
    signal.throwIfAborted();
    await tx.$executeRaw`SET LOCAL statement_timeout = '2000ms'`;
    signal.throwIfAborted();
    const result = await read({ ...c, db: tx as Container["db"], storage: c.storage.id === "db" ? new DbStorage(tx) : c.storage });
    signal.throwIfAborted();
    return result;
  }, {
    maxWait: 1_000, timeout: 3_000,
    // Guest authorization must be checked again against current state after reading the bytes.
    isolationLevel: (guest ? "ReadCommitted" : "RepeatableRead") as Prisma.TransactionIsolationLevel,
  }), request);
}

/**
 * Serves stored assets with access control:
 *  • GAME assets  — signed URL (?s=…) → cacheable, embedded in play configs
 *  • PRIVATE      — owner or admin session only, never cached
 */
export async function GET(req: Request, ctx: { params: Promise<{ assetId: string }> }) {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  const { assetId } = await ctx.params;
  const url = new URL(req.url);
  // A friends URL has a separate capability and must never fall through to a
  // session or ordinary GAME signature, even if extra s/e params are supplied.
  if (["guestShare", "guestParticipant", "guestProof"].some(key => url.searchParams.has(key))) {
    const headers = { "Cache-Control": noStore, "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
    try {
      const shareId = url.searchParams.get("guestShare") ?? "", participantId = url.searchParams.get("guestParticipant") ?? "", proof = url.searchParams.get("guestProof") ?? "";
      if (!/^gsr_[a-f0-9]{20}$/.test(shareId) || !/^gpt_[a-f0-9]{20}$/.test(participantId) || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return new Response(null, { status: 404, headers });
      const participantToken = (await cookies()).get(guestCookieName(shareId))?.value ?? null;
      const result = await readDatabaseAsset(getContainer(), req.signal, true, c =>
        guestMedia(c, { shareId, participantId, participantToken, assetId, proof }));
      return new Response(new Uint8Array(result.bytes), { headers: { ...headers, "Content-Type": result.mimeType } });
    } catch (error) {
      return isAssetReadUnavailable(error) ? unavailable(headers) : new Response(null, { status: 404, headers });
    }
  }
  const c = getContainer();
  const expires = url.searchParams.get("e");
  try {
    const result = await readDatabaseAsset(c, req.signal, false, scoped => readAsset(scoped, assetId, {
      signature: url.searchParams.get("s"), expires,
      diagnosticViewer: async () => {
        const user = await currentUser(scoped === c ? undefined : scoped);
        return { userId: user?.id ?? null, isAdmin: isAdminEmail(user?.email) };
      },
    }));
    if ("error" in result) return new Response(result.error === 404 ? "not found" : "forbidden", { status: result.error, headers: { "Cache-Control": noStore } });
    // A cache hit in QA must still pass the gate. Only verified published GAME
    // bytes in the ordinary route can be cached by the production browser.
    const maxAge = result.cacheable && env().APP_ENV !== "qa" ? Math.min(86_400, Math.floor(Number(expires) - Date.now() / 1000)) : 0;
    return new Response(new Uint8Array(result.buffer), {
      headers: {
        "Content-Type": result.mimeType,
        "Cache-Control": maxAge > 0 ? `private, max-age=${maxAge}, immutable` : noStore,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (isAssetReadUnavailable(error)) return unavailable();
    throw error;
  }
}

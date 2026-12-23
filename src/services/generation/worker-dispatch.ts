import { env } from "@/lib/env";
import { safeEqual } from "@/lib/ids";
import type { Container } from "../container";

export function jobCronAuthorized(request: Request): boolean {
  const secret = env().CRON_SECRET;
  const authorization = request.headers.get("authorization");
  return Boolean(secret && authorization && authorization.length <= 512 && safeEqual(`Bearer ${secret}`, authorization));
}

/** Wait only for the independent function to accept its own turn. A missing
 * acknowledgement leaves the paid job eligible for a later schedule. */
export async function dispatchGenerationWorkers(c: Container, request: Request, gameIds: readonly string[], recovery = false) {
  if (gameIds.length === 0) return { eligible: 0, accepted: 0, failed: 0 };
  const worker = new URL("/api/jobs/worker", c.appUrl);
  const localDevelopment = process.env.NODE_ENV !== "production" && worker.protocol === "http:"
    && ["localhost", "127.0.0.1", "[::1]"].includes(worker.hostname);
  if (worker.username || worker.password || worker.protocol !== "https:" && !localDevelopment)
    throw new Error("Generation worker requires a configured HTTPS origin");
  const headers = new Headers({ authorization: `Bearer ${env().CRON_SECRET}`, "content-type": "application/json" });
  // On a protected Vercel deployment the same environment must be allowed as
  // a Trusted Source. The platform token goes only to our configured origin.
  const oidc = process.env.VERCEL === "1" && worker.protocol === "https:" ? request.headers.get("x-vercel-oidc-token") : null;
  if (oidc) headers.set("x-vercel-trusted-oidc-idp-token", oidc);
  const responses = await Promise.allSettled(gameIds.map(async gameId => {
    const response = await fetch(worker, {
      method: "POST", headers, redirect: "error", cache: "no-store",
      body: JSON.stringify(recovery ? { gameId, recovery: true } : { gameId }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 202) {
      await response.body?.cancel();
      return "failed";
    }
    const acknowledgement = await response.json().catch(() => null);
    // The old worker also replied with accepted:true on capacity; an explicit
    // queue status wins while both artifacts may be deployed during cutover.
    if (acknowledgement?.queued === true) return "waiting";
    if (acknowledgement?.accepted === false && acknowledgement.skipped === "not-runnable") return "skipped";
    return acknowledgement?.accepted === true ? "accepted" : "failed";
  }));
  const count = (result: "accepted" | "waiting" | "skipped") => responses.filter(r => r.status === "fulfilled" && r.value === result).length;
  const accepted = count("accepted"), waiting = count("waiting"), skipped = count("skipped");
  const counts = { eligible: gameIds.length, accepted, failed: gameIds.length - accepted - waiting - skipped,
    ...(waiting ? { waiting } : {}), ...(skipped ? { skipped } : {}) };
  if (waiting) console.info("[generation/dispatch] turns waiting for capacity", { waiting, recovery });
  if (counts.failed) console.warn("[generation/dispatch] worker acknowledgement failed", { ...counts, recovery });
  return counts;
}

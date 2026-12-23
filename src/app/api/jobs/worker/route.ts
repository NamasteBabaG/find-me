import { after, NextResponse } from "next/server";
import { env } from "@/lib/env";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { canOfferProductionWorkerTurn, runScheduledGeneration } from "@/services/generation/queue";
import { generationAdmissionTimeout } from "@/infra/db/generation-admission";
import { jobCronAuthorized } from "@/services/generation/worker-dispatch";
import { claimProductionWorkerTurn, releaseProductionWorkerTurn } from "@/services/generation/worker-turn-limit";

export const runtime = "nodejs";
export const maxDuration = 300;

const SLICE_MS = 30_000;
const WORK_DEADLINE_MS = 270_000;
const noStore = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const denied = await qaAccessDenied(request, true);
  if (denied) return denied;
  if (!jobCronAuthorized(request)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  if (new URL(request.url).search) return NextResponse.json({ error: "unexpected-query" }, { status: 400, headers: noStore });
  const body = await request.json().catch(() => null);
  if (!body || typeof body.gameId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(body.gameId)
    || body.recovery !== undefined && body.recovery !== true)
    return NextResponse.json({ error: "invalid-worker-input" }, { status: 400, headers: noStore });
  // A stale web dispatcher must not receive a 202 acknowledgement or start
  // an unscoped generation/recovery turn while the trial worker owns the queue.
  const settings = env();
  if (settings.APP_ENV === "qa" && settings.QA_IMAGE26_TRIAL)
    return NextResponse.json({ accepted: false, skipped: "independent-qa-worker" }, { headers: noStore });
  const production = settings.APP_ENV === "production" && process.env.VERCEL === "1";
  const c = getContainer(production ? "production-worker" : undefined);
  const gameId = body.gameId as string;
  const recovery = body.recovery === true;
  const deadline = Date.now() + WORK_DEADLINE_MS;
  let token: string | null | undefined;
  if (production) {
    try {
      if (!await canOfferProductionWorkerTurn(c, gameId, recovery))
        return NextResponse.json({ accepted: false, skipped: "not-runnable" }, { status: 202, headers: noStore });
      token = await claimProductionWorkerTurn(c.db, gameId, deadline + 30_000);
    } catch (error) {
      if (!generationAdmissionTimeout(error)) throw error;
      token = null;
    }
  }
  if (token === null) return NextResponse.json({ accepted: false, queued: true }, { status: 202,
    headers: { ...noStore, "Retry-After": "30" } });
  // Next.js registers this with the function lifetime, so 202 does not tear
  // down the worker. A killed invocation is recovered by the existing lease.
  after(async () => {
    const remaining = Math.max(0, deadline - Date.now());
    try {
      if (remaining >= SLICE_MS) await runScheduledGeneration(c, gameId, SLICE_MS, remaining, recovery);
    } catch {
      console.error("[generation/worker] turn failed", { recovery });
    } finally {
      if (token) await releaseProductionWorkerTurn(c.db, token).catch(() => {
        console.warn("[generation/worker] turn lease will expire");
      });
    }
  });
  return NextResponse.json({ accepted: true }, { status: 202, headers: noStore });
}

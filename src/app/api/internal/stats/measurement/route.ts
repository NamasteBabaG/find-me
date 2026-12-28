import { NextResponse } from "next/server";
import { adminEmails, spendGuard } from "@/lib/env";
import { purchaseTesters } from "@/lib/purchasing";
import { NO_STORE, statsAccessDenied } from "@/lib/server/stats-access";
import { getContainer } from "@/services/container";
import { measurementReport } from "@/services/measurement.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** It reads the cost ledger of every game paid for in 90 days. */
export const maxDuration = 60;

/**
 * The owner's measurement report: funnel, cost per game, time to delivery and hands-off share, for 7, 30 and 90 days.
 * Aggregates only, behind the same token as /api/internal/stats and apart from it because it reads far more. The
 * owner's, the testers' and the QA addresses are left out of every number and never appear in the answer.
 */
export async function GET(req: Request) {
  const denied = await statsAccessDenied(req);
  if (denied) return denied;
  const internalEmails = [...adminEmails(), ...purchaseTesters(), ...spendGuard().testers];
  return NextResponse.json(await measurementReport(getContainer(), { internalEmails }), { headers: NO_STORE });
}

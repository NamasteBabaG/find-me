import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { purchaseTesters } from "@/lib/purchasing";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { retryFailedAdminAlerts } from "@/services/admin-alert.service";
import { getContainer } from "@/services/container";
import { feedbackActivation, parentMailActivation, sweepFirstPlayFeedback } from "@/services/first-play-feedback.service";
import { sweepExtraGamesMail } from "@/services/extra-games-mail.service";
import { alertStalledGeneration } from "@/services/generation-health.service";
import { alertGenerationCapacity } from "@/services/generation/capacity-alert";
import { watchQaTrial } from "@/services/generation/qa-generation-watch";
import { qaWorkerDeployment } from "@/services/generation/qa-worker-gate";
import { settleQaWithoutWorker } from "@/services/generation/qa-worker-settlement";
import { resumeKingdomCeilingRefunds } from "@/services/generation/kingdom-ceiling-refund";
import { sweepQualityBatches } from "@/services/generation/quality-batch";
import { scheduledRecoveryGames } from "@/services/generation/queue";
import { dispatchGenerationWorkers, jobCronAuthorized } from "@/services/generation/worker-dispatch";
import { deliverLocalPatchNotifications } from "@/services/local-patch-notifications";
import { collectProductionHeldReviews, watchProductionHolds } from "@/services/generation/production-holds";
import { alertStuckPayPlusCharges } from "@/services/payment-stuck-charge.service";
import { runRetentionIfDue } from "@/services/retention.service";
import { deliverOwnerArtChoices } from "@/services/generation/owner-art-notices";
import { sweepPaymentReceipts } from "@/services/payment-receipt.service";

export const runtime = "nodejs";
export const maxDuration = 300;
const noStore = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const denied = await qaAccessDenied(request, true);
  if (denied) return denied;
  if (!jobCronAuthorized(request)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  if (new URL(request.url).search) return NextResponse.json({ error: "unexpected-query" }, { status: 400, headers: noStore });
  const settings = env();
  // This clock survives worker loss. It can settle already submitted work
  // for the exact trial while it owns an otherwise idle scheduler lease.
  if (settings.APP_ENV === "qa" && settings.QA_IMAGE26_TRIAL) {
    let failed = 1;
    try {
      const scope = qaWorkerDeployment("authorized-qa", true);
      if (scope) {
        const c = getContainer();
        failed = 0;
        try { await settleQaWithoutWorker(c, scope, Date.now() + 100_000); }
        catch { failed++; }
        try { failed += (await watchQaTrial(c, { deadlineAt: Date.now() + 45_000 })).failed; }
        catch { failed++; }
        try { await deliverOwnerArtChoices(c, { deadlineAt: Date.now() + 15_000 }); }
        catch { failed++; }
      }
    } catch { /* Do not return or log identifiers or provider errors. */ }
    if (failed) console.warn("[jobs/maintenance] task failed", { task: "qa-trial-watch" });
    return NextResponse.json({ ok: !failed, failed, skipped: "independent-qa-worker" },
      { status: failed ? 503 : 200, headers: noStore });
  }
  const c = getContainer();
  const hardDeadline = Date.now() + 270_000;
  const failures: string[] = [];
  async function maintain(name: string, windowMs: number, task: (options: { deadlineAt: number }) => Promise<unknown>) {
    const deadlineAt = Math.min(hardDeadline, Date.now() + windowMs);
    if (Date.now() >= deadlineAt) return;
    try {
      await task({ deadlineAt });
    } catch {
      failures.push(name);
      console.warn("[jobs/maintenance] task failed", { task: name });
    }
  }
  const recovery = maintain("recovery-dispatch", 25_000, async () => {
    const candidates = await scheduledRecoveryGames(c);
    const dispatch = await dispatchGenerationWorkers(c, request, candidates.games, true);
    if (candidates.discoveryFailed || dispatch.failed) throw new Error("Incomplete recovery dispatch");
  });
  const reviewCollection = maintain("production-review-collection", 55_000, async options => {
    if (await collectProductionHeldReviews(c, options)) throw new Error("Incomplete production review collection");
  });
  await maintain("notification-retry", 20_000, options => retryFailedAdminAlerts(c, options));
  await maintain("ready-mail", 20_000, options => deliverLocalPatchNotifications(c, undefined, options));
  await maintain("owner-art-choices", 20_000, options => deliverOwnerArtChoices(c, options));
  await maintain("ceiling-refund-sweep", 20_000, options => resumeKingdomCeilingRefunds(c, options));
  await maintain("first-play-feedback", 20_000, async options => {
    const earliestPlay = feedbackActivation(env(), c.email?.id);
    if (!earliestPlay) return;
    await sweepFirstPlayFeedback(c, {
      ...options,
      earliestPlay,
      excludedEmails: [...purchaseTesters(), ...(c.adminEmails ?? [])],
    });
  });
  await maintain("extra-games-mail", 20_000, async options => {
    const deliveredFrom = parentMailActivation(settings.EXTRA_GAMES_EMAIL_FROM, settings, c.email?.id);
    if (!deliveredFrom) return;
    await sweepExtraGamesMail(c, { ...options, deliveredFrom, excludedEmails: [...purchaseTesters(), ...(c.adminEmails ?? [])] });
  });
  await maintain("generation-health", 15_000, options => alertStalledGeneration(c, options));
  await maintain("generation-capacity", 15_000, options => alertGenerationCapacity(c, options));
  await maintain("production-holds", 20_000, async options => {
    if ((await watchProductionHolds(c, options)).failed) throw new Error("Incomplete production hold watch");
  });
  await maintain("payment-stuck-scan", 25_000, options => alertStuckPayPlusCharges(c, options));
  if (settings.PAYMENT_RECEIPT_EMAIL === "on") await maintain("payment-receipts", 20_000, options => sweepPaymentReceipts(c, options));
  await maintain("quality-batch-sweep", 90_000, options => sweepQualityBatches(c, options));
  if (hardDeadline - Date.now() >= 30_000) await maintain("retention", 30_000, () => runRetentionIfDue(c));
  await recovery;
  await reviewCollection;
  return NextResponse.json({ ok: failures.length === 0, failed: failures.length }, { status: failures.length ? 503 : 200, headers: noStore });
}

/** Vercel Cron sends GET. Operators can invoke the same restricted route. */
export async function GET(request: Request) {
  return POST(request);
}

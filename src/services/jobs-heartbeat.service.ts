import type { Prisma } from "@prisma/client";
import { env } from "@/lib/env";

/**
 * Is the scheduled tick actually running? (Pilot QA, 2026-11-23.)
 *
 * The preparation screen told a parent they could close the window, but where the scheduled tick is off (QA today)
 * only an open page advances a world. Rather than a setting that can drift from the deployment, the scheduled tick
 * writes down when it ran, and a screen makes the promise only while that is recent.
 */
export const CRON_HEARTBEAT_ID = "aud_jobs_cron_heartbeat";
const HEARTBEAT_VERSION = "jobs-cron-heartbeat/v1";
/** The cron runs every minute; three minutes allows a slow or skipped run without promising a stopped one. */
export const CRON_HEARTBEAT_FRESH_MS = 3 * 60_000;
type Db = Pick<Prisma.TransactionClient, "auditLog">;

/** Called only by the scheduled tick (no game id, the cron's own credential). One row, rewritten each run. Never throws. */
export async function recordCronHeartbeat(db: Db | undefined, now = Date.now(), qa?: {
  commit: string | undefined; simulation: boolean; eligible: number; accepted: number; failed: number;
}): Promise<void> {
  // Private QA diagnostics. Persist only the release, mode and counts, never request data.
  const metaJson = JSON.stringify({ version: HEARTBEAT_VERSION, at: now, ...(qa ? {
    commit: qa.commit && /^[a-f0-9]{40}$/.test(qa.commit) ? qa.commit : null, simulation: qa.simulation,
    eligible: qa.eligible, accepted: qa.accepted, failed: qa.failed,
  } : {}) });
  try {
    await db!.auditLog.upsert({ where: { id: CRON_HEARTBEAT_ID }, update: { metaJson },
      create: { id: CRON_HEARTBEAT_ID, actorType: "SYSTEM", action: "jobs:cron-heartbeat", entityType: "System", entityId: "jobs-cron", metaJson } });
  } catch {
    // A missing heartbeat only means "keep the page open"; it never stops the tick that writes it.
    console.error("[jobs/heartbeat] unavailable");
  }
}

/** The heartbeat is written by the real scheduled tick only. The QA worker
 * owns an entirely separate lease. */
export async function backgroundWorkRunning(db: Db | undefined, now = Date.now(),
    qa?: { commit?: string; simulation: boolean }): Promise<boolean> {
  try {
    const row = await db!.auditLog.findUnique({ where: { id: CRON_HEARTBEAT_ID } });
    const meta = JSON.parse(row?.metaJson ?? "null");
    if (row?.actorType !== "SYSTEM" || meta?.version !== HEARTBEAT_VERSION || typeof meta.at !== "number") return false;
    if (qa && (!qa.commit || !/^[a-f0-9]{40}$/.test(qa.commit) || meta.commit !== qa.commit ||
        meta.simulation !== qa.simulation || meta.failed !== 0 || !Number.isSafeInteger(meta.eligible) ||
        meta.eligible < 0 || meta.accepted !== meta.eligible)) return false;
    const age = now - meta.at;
    return age >= 0 && age < CRON_HEARTBEAT_FRESH_MS;
  } catch {
    return false;
  }
}

/** Resolve all pending cards together. Outside QA retain the original single
 * heartbeat read. No game or deployment evidence is sent to the browser. */
export async function backgroundWorkForGames(db: Pick<Prisma.TransactionClient, "auditLog" | "game" | "asset">,
    ids: readonly string[], now = Date.now()): Promise<ReadonlySet<string>> {
  const none = new Set<string>();
  if (!ids.length) return none;
  try {
    const settings = env();
    if (settings.APP_ENV !== "qa") return await backgroundWorkRunning(db, now) ? new Set(ids) : none;
    if (settings.GENERATION_ENABLED !== "on") return none;
    const simulation = settings.QA_WIZARD_MOCK === "on";
    // A recent global heartbeat may predate trial activation on the same build.
    if (!settings.QA_IMAGE26_TRIAL && await backgroundWorkRunning(db, now, { commit: settings.APP_COMMIT, simulation }))
      return new Set(ids);
    const { qaWorkerCoveredGames } = await import("./generation/qa-worker-lease");
    return await qaWorkerCoveredGames(db, ids, now);
  } catch { return none; }
}

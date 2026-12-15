import { createHash } from "node:crypto";
import { isEditableDraft } from "@/domain/order-state";
import { alertRecipients } from "@/domain/team-notices";
import type { Container } from "./container";
import { retentionFailedEmail } from "./email/templates";
import { deleteAsset, sweepPendingPhotos } from "./asset.service";
import { statusOf, transitionGame } from "./game-status";
import { SYSTEM, audit } from "./audit.service";
import { removeRenderEvidence } from "./generation/render-evidence";
import { purgeSupportContent } from "./support.service";
import { cleanupGuestSharing } from "./guest-sharing.service";
import { purgePhotoTrail } from "./photo-safety.service";

/**
 * How long each kind of thing lives, and what happens when it has lived too long.
 *
 * The original photograph is deleted after QA approves the game (unless the
 * parent asked to keep it) and when the game is deleted. That left three ways
 * for a child's photo to stay: a draft nobody came back to, a game QA sent
 * back for a new photo that never came, and the renders QA rejected, kept so
 * a failing spot can be looked at. Each now has a clock. The identity sheet
 * lives as long as its game, because a regeneration is drawn from it; it goes
 * with the game.
 *
 * Days, in one place, so the policy can be read and the test can shorten it.
 */
export const RETENTION_DAYS = {
  /** A draft with a photo and no payment: the parent never came back. */
  abandonedDraft: 7,
  /** QA asked for a different photo and none came: the one on file was not usable anyway. */
  unansweredNewPhoto: 30,
  /** A render QA threw out. Kept to diagnose a failing spot, then gone. */
  rejectedRender: 14,
  /** A generation the cron kept failing to resume: a person looks. */
  stuckFailure: 7,
} as const;

export interface RetentionReport {
  draftsPurged: number;
  newPhotoPurged: number;
  rejectedPurged: number;
  stuckToReview: number;
  /** FM-PM-13 P1: items that threw. Each is skipped, the rest of the run goes on, and the team is told. */
  failures: number;
}

/** One item the run could not handle: which step, which row, and the error's kind (never its message, which may quote data). */
export interface RetentionFailure { step: string; id: string; error: string }

const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

/** The trail and the notice name at most this many failed items; the count is always whole. */
const FAILURES_NAMED = 20;
export const RETENTION_ALERT_ACTION = "retention:alert-sent";
/** A stuck item fails every hour; the team hears about it once a day. */
const ALERT_EVERY_MS = 24 * 60 * 60 * 1000;

const errorKind = (error: unknown) => {
  const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : null;
  return (code ?? (error instanceof Error ? error.name : "Error")).slice(0, 60);
};

/** Runs the whole policy once. Every step is idempotent; nothing here touches a paid, healthy game. */
export type RetentionDays = { [K in keyof typeof RETENTION_DAYS]: number };

export async function runRetention(c: Container, now = new Date(), days: RetentionDays = RETENTION_DAYS): Promise<RetentionReport> {
  const report: RetentionReport = { draftsPurged: 0, newPhotoPurged: 0, rejectedPurged: 0, stuckToReview: 0, failures: 0 };
  // FM-PM-13 P1: one item that throws used to end the run before its record, so the cron retried the same failure
  // every five minutes and nothing after it (other drafts, renders, support content, guest sharing) was ever purged.
  const failed: RetentionFailure[] = [];
  const attempt = async (step: string, id: string, work: () => Promise<unknown>): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch (error) {
      failed.push({ step, id, error: errorKind(error) });
      console.error("[retention] item failed", { step, id, error });
      return false;
    }
  };

  // 1. Abandoned drafts: editable, untouched, never paid. The photo goes and the draft closes.
  const drafts = await c.db.game.findMany({
    where: { deletedAt: null, updatedAt: { lt: daysAgo(now, days.abandonedDraft) }, orders: { none: { paymentStatus: "PAID" } } },
    include: { childProfile: true },
  });
  for (const game of drafts) {
    let purged = false;
    await attempt("abandoned-draft", game.id, async () => {
      const status = statusOf(game);
      if (!isEditableDraft(status)) return;
      // First: an upload under way can no longer write, and what the screening read from the photo goes.
      await purgePhotoTrail(c, game.id);
      if (game.childProfile) {
        await deleteAsset(c, game.childProfile.originalPhotoAssetId);
        await deleteAsset(c, game.childProfile.avatarAssetId);
        await deleteAsset(c, game.childProfile.identityAssetId);
        await c.db.childProfile.update({ where: { id: game.childProfile.id }, data: { originalPhotoAssetId: null, avatarAssetId: null, identityAssetId: null, photoCropJson: null } });
      }
      // A photo check that died part-way cannot be cancelled directly; it goes back to "uploaded" first, as a retry would.
      if (status === "PHOTO_VALIDATING") await transitionGame(c, game.id, "PHOTO_UPLOADED", SYSTEM, { reason: "abandoned during photo check" });
      await transitionGame(c, game.id, "CANCELLED", SYSTEM, { reason: "abandoned draft", after: `${days.abandonedDraft}d` });
      await audit(c, SYSTEM, "retention:draft-purged", "Game", game.id);
      purged = true;
    });
    if (purged) report.draftsPurged++;
  }

  // 2. A new photo was asked for and never came. The one on file was not usable; it goes. The game stays where a person can see it.
  const waiting = await c.db.game.findMany({
    where: { status: "NEEDS_NEW_PHOTO", deletedAt: null, updatedAt: { lt: daysAgo(now, days.unansweredNewPhoto) } },
    include: { childProfile: true },
  });
  for (const game of waiting) {
    const profile = game.childProfile;
    if (!profile?.originalPhotoAssetId) continue;
    const done = await attempt("unanswered-new-photo", game.id, async () => {
      // First, while the photo pointer still marks this game for the next run: a purge that fails is tried again.
      await purgePhotoTrail(c, game.id);
      await deleteAsset(c, profile.originalPhotoAssetId);
      await c.db.childProfile.update({ where: { id: profile.id }, data: { originalPhotoAssetId: null, photoCropJson: null } });
      await audit(c, SYSTEM, "retention:photo-purged", "Game", game.id, { reason: "no new photo came", after: `${days.unansweredNewPhoto}d` });
    });
    if (done) report.newPhotoPurged++;
  }

  // 2b. A child's photo stored by an upload that died before the step that points at it: nothing else would find it.
  await attempt("pending-photo", "sweep", () => sweepPendingPhotos(c, now));

  // 3. Rejected renders past their diagnostic life, and the ids that pointed at them. A render that could not be
  // deleted keeps its pointers, so the next run finds it again.
  const rejected = await c.db.asset.findMany({ where: { type: { in: ["REJECTED_PATCH", "PATCH_EVIDENCE"] }, status: "READY", createdAt: { lt: daysAgo(now, days.rejectedRender) } }, select: { id: true } });
  if (rejected.length > 0) {
    const gone = new Set<string>();
    for (const { id } of rejected) if (await attempt("rejected-render", id, () => deleteAsset(c, id))) gone.add(id);
    const rows = await c.db.targetVariantAsset.findMany({ where: { rejectedAssetIdsJson: { not: null } }, select: { id: true, rejectedAssetIdsJson: true } });
    for (const row of rows) {
      let ids: string[] = [];
      try {
        ids = JSON.parse(row.rejectedAssetIdsJson ?? "[]") as string[];
      } catch {
        ids = [];
      }
      const kept = ids.filter((id) => !gone.has(id));
      if (kept.length !== ids.length) await attempt("rejected-render-pointers", row.id, async () => {
        await c.db.targetVariantAsset.update({ where: { id: row.id }, data: { rejectedAssetIdsJson: kept.length > 0 ? JSON.stringify(kept) : null } });
      });
    }
    report.rejectedPurged = gone.size;
    const evidenceRows = await c.db.targetVariantAsset.findMany({ where: { usageJson: { not: null } }, select: { id: true, usageJson: true } });
    for (const row of evidenceRows) {
      await attempt("render-evidence-pointers", row.id, async () => {
        const usageJson = removeRenderEvidence(row.usageJson, gone);
        if (usageJson !== row.usageJson) await c.db.targetVariantAsset.update({ where: { id: row.id }, data: { usageJson } });
      });
    }
  }

  // 4. A failure the cron has been retrying for a week is not going to fix itself.
  const stuck = await c.db.game.findMany({ where: { status: "GENERATION_FAILED", deletedAt: null, updatedAt: { lt: daysAgo(now, days.stuckFailure) } }, select: { id: true } });
  for (const game of stuck) {
    if (await attempt("stuck-failure", game.id, () => transitionGame(c, game.id, "MANUAL_REVIEW", SYSTEM, { reason: "generation kept failing", after: `${days.stuckFailure}d` }))) report.stuckToReview++;
  }

  await attempt("support-content", "support", () => purgeSupportContent(c.db, now));
  await attempt("guest-sharing", "guest-sharing", () => cleanupGuestSharing(c.db, now));
  report.failures = failed.length;
  // Recorded even when items failed: the next run is an hour away, not five minutes.
  await audit(c, SYSTEM, "retention:run", "System", "retention", { ...report, ...(failed.length > 0 ? { failed: failed.slice(0, FAILURES_NAMED) } : {}) });
  if (failed.length > 0) await alertRetentionFailures(c, now, failed).catch(error => console.error("[retention] alert failed", { error: errorKind(error) }));
  return report;
}

/**
 * Tells the alerts inbox (ALERT_EMAILS, otherwise the admins) that items were skipped: a skipped draft can be a child's
 * photo kept past what the privacy page promises. At most once a day; the claim is written first, so a mail that
 * fails is not retried every hour (the run's own record and the server log still have it).
 */
async function alertRetentionFailures(c: Container, now: Date, failed: RetentionFailure[]): Promise<void> {
  const recent = await c.db.auditLog.findFirst({ where: { action: RETENTION_ALERT_ACTION, createdAt: { gt: new Date(now.getTime() - ALERT_EVERY_MS) } }, select: { id: true } });
  if (recent) return;
  const to = alertRecipients(c);
  if (to.length === 0) return;
  await audit(c, SYSTEM, RETENTION_ALERT_ACTION, "System", "retention", { failures: failed.length, recipients: to.length });
  const message = retentionFailedEmail({ failures: failed.length, items: failed.slice(0, FAILURES_NAMED), adminUrl: `${c.appUrl}/admin/orders` });
  const hour = now.toISOString().slice(0, 13);
  for (const address of to) {
    const key = createHash("sha256").update(address).digest("hex").slice(0, 16);
    await c.email.send({ ...message, to: address, idempotencyKey: `retention-failed:${hour}:${key}` })
      .catch(error => console.error("[retention] alert not sent", { error: errorKind(error) }));
  }
}

/** The cron ticks every five minutes; the policy needs to run about once an hour. */
export async function runRetentionIfDue(c: Container, now = new Date()): Promise<RetentionReport | null> {
  const recent = await c.db.auditLog.findFirst({ where: { action: "retention:run", createdAt: { gt: new Date(now.getTime() - 60 * 60 * 1000) } }, select: { id: true } });
  if (recent) return null;
  return runRetention(c, now);
}

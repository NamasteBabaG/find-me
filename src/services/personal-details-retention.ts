import { withTransactionRetry } from "../infra/db/retry-write-conflict";
import type { Container } from "./container";
import { deleteAsset } from "./asset.service";
import { SYSTEM, audit } from "./audit.service";
import { moveEpochAndClear, underPhotoGuard, withinStep } from "./photo-safety.service";

/**
 * Retention rules that also reach data stored before they existed. They stay off until RETENTION_POLICY=v2 is set,
 * so shipping this code deletes nothing by itself; the privacy page's text describes them and goes live with them.
 */
export const RETENTION_POLICY_SETTING = "RETENTION_POLICY";
export const retentionPolicyV2 = (settings: Record<string, string | undefined> = process.env) => settings[RETENTION_POLICY_SETTING]?.trim() === "v2";

export const PERSONAL_DETAILS_DAYS = {
  /** After a full refund the photo has no use left; the wait leaves room for a dispute. */
  refundedPhoto: 14,
  /** A login link or a session that can no longer open anything. */
  expiredLogin: 30,
} as const;

export interface PersonalDetailsReport { refundedPhotosPurged: number; childDetailsCleared: number; loginRowsPurged: number }
type Attempt = (step: string, id: string, work: () => Promise<unknown>) => Promise<boolean>;

const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
const ENDED = ["REFUNDED", "CANCELLED", "DELETED"];

/** Each item runs through the caller's `attempt`, so one that throws is skipped, counted and reported like any other. */
export async function purgePersonalDetails(c: Container, now: Date, attempt: Attempt): Promise<PersonalDetailsReport> {
  const report: PersonalDetailsReport = { refundedPhotosPurged: 0, childDetailsCleared: 0, loginRowsPurged: 0 };

  // 1. The original photo of a refunded game. A photo another live game still uses, or one the parent asked to keep, stays.
  const refundCutoff = daysAgo(now, PERSONAL_DETAILS_DAYS.refundedPhoto);
  const refunded = {
    status: "REFUNDED", deletedAt: null,
    AND: [
      { orders: { some: { paymentStatus: "REFUNDED", refundedAt: { lt: refundCutoff } } } },
      { orders: { none: { OR: [{ paymentStatus: "PAID" }, { refundedAt: { gte: refundCutoff } }] } } },
    ],
    childProfile: { originalPhotoAssetId: { not: null }, retainOriginalPhoto: false, games: { every: { status: { in: ENDED } } } },
  };
  for (const listed of await c.db.game.findMany({ where: refunded, select: { id: true } })) {
    let purged = false;
    const done = await attempt("refunded-photo", listed.id, () => underPhotoGuard(c, listed.id, async (tx, guard) => {
      const game = await tx.game.findFirst({ where: { id: listed.id, ...refunded }, include: { childProfile: true } });
      const profile = game?.childProfile, photo = profile?.originalPhotoAssetId;
      if (!game || !profile || !photo) return;
      await moveEpochAndClear(tx, game.id, guard);
      if ((await tx.childProfile.updateMany({ where: { id: profile.id, originalPhotoAssetId: photo }, data: { originalPhotoAssetId: null, photoCropJson: null } })).count !== 1) return;
      await deleteAsset(withinStep(c, tx), photo);
      await audit(c, SYSTEM, "retention:photo-purged", "Game", game.id, { reason: "refunded", after: `${PERSONAL_DETAILS_DAYS.refundedPhoto}d` }, tx);
      purged = true;
    }));
    if (done && purged) report.refundedPhotosPurged++;
  }

  // 2. The child's name and age, and the gift's words, once every game made from them is a closed draft or deleted.
  // A cancelled draft that ever opened an order is left alone: a late payment would need a person to know whose it is.
  const closed = {
    OR: [{ displayName: { not: "" } }, { ageYears: { not: null } }],
    games: { some: {}, every: { OR: [{ status: "DELETED" }, { status: "CANCELLED", orders: { none: {} } }] } },
  };
  for (const { id } of await c.db.childProfile.findMany({ where: closed, select: { id: true } })) {
    let cleared = false;
    const done = await attempt("child-details", id, () => withTransactionRetry(c.db, async tx => {
      cleared = false; // a retried step proves its own
      if ((await tx.childProfile.updateMany({ where: { id, ...closed }, data: { displayName: "", ageYears: null } })).count !== 1) return;
      await tx.game.updateMany({ where: { childProfileId: id }, data: { title: null, giftJson: null } });
      cleared = true;
    }));
    if (done && cleared) report.childDetailsCleared++;
  }

  // 3. Login links and sessions long past their expiry.
  await attempt("expired-login", "login", async () => {
    const expiresAt = { lt: daysAgo(now, PERSONAL_DETAILS_DAYS.expiredLogin) };
    const links = await c.db.magicLinkToken.deleteMany({ where: { expiresAt } });
    const sessions = await c.db.session.deleteMany({ where: { expiresAt } });
    report.loginRowsPurged = links.count + sessions.count;
  });
  return report;
}

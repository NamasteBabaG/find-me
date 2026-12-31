import type { Prisma } from "@prisma/client";
import { firstPlayFeedbackWindow } from "@/domain/feedback";
import { afterplay } from "@/domain/game/afterplay";
import { gameWorlds, parseGameConfig } from "@/domain/game/config";
import { adoptFinds, emptyProgress } from "@/domain/game/progress";
import { BOARDS_PER_WORLD, MISSIONS_PER_BOARD } from "@/domain/package";
import { isLocale } from "@/i18n/config";
import { albumSeed } from "./adventure-album.service";
import type { Container } from "./container";
import { deliverDurableNotice, noticeDigest } from "./email/durable-notice";
import { extraGamesEmail } from "./email/extra-games";
import { optOutLink } from "./first-play-feedback.service";

const hour = 60 * 60_000;
/** A day after the last play: a child still at it has already met the games on the map. */
export const EXTRA_GAMES_QUIET_MS = 24 * hour;
/** The feedback mail and this one never land on the same day. */
const AFTER_FEEDBACK_MS = 48 * hour;
const PAGE = 20;
const actions = { pending: "extra-games:mail-pending/v1", sent: "extra-games:mail-sent/v1", reconcile: "extra-games:mail-reconcile/v1" };
/** One per family, ever: the second finished world brings no news. */
const noticeId = (ownerId: string) => "aud_extra_games_" + noticeDigest(ownerId);

function eligible(from: Date, now: number, excludedEmails: string[]): Prisma.GameWhereInput {
  return {
    status: { in: ["READY", "DELIVERED"] }, deletedAt: null, deliveredAt: { gte: from }, familyChildId: { not: null },
    owner: { is: { feedbackOptOutAt: null, email: { notIn: excludedEmails } } },
    childProfile: { is: { deletedAt: null } },
    orders: { some: { provider: "payplus", paymentStatus: "PAID", paidAt: { not: null }, refundedAt: null } },
    // Every find is one revision, so an album below this cannot hold a finished world and its content is never read.
    adventureAlbum: { is: { revision: { gte: BOARDS_PER_WORLD * MISSIONS_PER_BOARD } } },
    playSessions: { none: { events: { some: { createdAt: { gt: new Date(now - EXTRA_GAMES_QUIET_MS) } } } } },
    OR: [{ feedback: { is: null } }, { feedback: { is: { claimedAt: { lte: new Date(now - AFTER_FEEDBACK_MS) } } } }],
  };
}

/** The world whose games are open, by the same rule the family area uses to show its shortcut. */
function openWorld(gameId: string, configJson: string | null, snapshotJson: string | undefined): string | null {
  try {
    const config = parseGameConfig(configJson ?? "");
    const saved = config.gameId === gameId ? albumSeed(config, snapshotJson) : undefined;
    if (!saved) return null;
    const progress = adoptFinds(emptyProgress(gameId), config, saved.finds).progress;
    return gameWorlds(config).find(world => afterplay(config, world, progress)?.shelf)?.slug ?? null;
  } catch { return null; }
}

/** Runs from the minute cron, and looks only in the first ten minutes of a daytime hour: nothing here is urgent. */
export async function sweepExtraGamesMail(c: Container, options: {
  deliveredFrom: Date; deadlineAt: number; excludedEmails: string[];
}): Promise<void> {
  const now = Date.now(), due = () => firstPlayFeedbackWindow(new Date());
  if (!due() || new Date(now).getUTCMinutes() >= 10) return;
  const where = () => eligible(options.deliveredFrom, Date.now(), options.excludedEmails);
  const done = new Set<string>();
  let after: string | undefined;
  while (options.deadlineAt - Date.now() >= 7_000) {
    const games = await c.db.game.findMany({ where: { ...where(), ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: "asc" }, take: PAGE, select: { id: true, ownerId: true } });
    const settled = await c.db.auditLog.findMany({ where: { id: { in: games.map(game => noticeId(game.ownerId ?? "")) },
      action: { not: actions.pending } }, select: { id: true } });
    for (const row of settled) done.add(row.id);
    for (const { id, ownerId } of games) {
      if (options.deadlineAt - Date.now() < 7_000) return;
      if (!ownerId || done.has(noticeId(ownerId))) continue;
      const game = await c.db.game.findUnique({ where: { id }, select: { configJson: true, locale: true, familyChildId: true, deliveredAt: true,
        owner: { select: { email: true } }, childProfile: { select: { displayName: true } }, adventureAlbum: { select: { snapshotJson: true } } } });
      if (!game?.owner || !game.childProfile || !game.familyChildId || !game.deliveredAt) continue;
      const world = openWorld(id, game.configJson, game.adventureAlbum?.snapshotJson);
      if (!world) continue;
      done.add(noticeId(ownerId));
      const link = new URL(`/family/${game.familyChildId}/play/${id}`, c.appUrl);
      link.searchParams.set("world", world);
      link.searchParams.set("games", "1");
      const notice = await c.db.auditLog.findUnique({ where: { id: noticeId(ownerId) }, select: { createdAt: true } });
      // A retry must carry the same body, so the opt-out link counts its life from the first attempt's day.
      const day = 24 * hour, issued = Math.floor(+(notice?.createdAt ?? now) / day) * day;
      const message = extraGamesEmail({ to: game.owner.email, locale: isLocale(game.locale) ? game.locale : "en",
        childName: game.childProfile.displayName, gamesLink: link.href, unsubscribe: optOutLink(c, ownerId, issued) });
      await deliverDurableNotice(c, { id: noticeId(ownerId), entityType: "Game", entityId: id }, actions, message, options.deadlineAt,
        async () => due() && await c.db.game.count({ where: { ...where(), id, ownerId } }) === 1);
    }
    if (games.length < PAGE) return;
    after = games.at(-1)!.id;
  }
}

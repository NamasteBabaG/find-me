import { ADMIN_FILTER_STATUSES } from "@/domain/admin-filters";
import { israelDayStart, type BusinessStats, type CurrencyTotals } from "@/domain/business-stats";
import { isCurrency, type Currency } from "@/domain/package";
import type { GameStatus } from "@/domain/order-state";
import type { Container } from "./container";

const HOUR_MS = 3_600_000;

/** A paid game that is no longer the customer's: refunded, cancelled or on its way out. */
const NOT_CREATED: GameStatus[] = ["REFUNDED", "CANCELLED", "DELETED"];

/**
 * The owner's business numbers for the Guy Systems dashboard (GET /api/internal/stats).
 *
 * Counts and sums only: every query is a count or an aggregate, never a row list, so no customer's data is read
 * into memory, let alone returned. "Today" starts at local midnight in Israel; "last 7 days" and "last 24h" are
 * rolling windows back from `now`. Orders are counted whatever later happened to their game (revenue was taken);
 * games, jobs and play sessions of deleted games are not counted.
 */
export async function internalStats(c: Container, now: Date = new Date()): Promise<BusinessStats> {
  const dayStart = israelDayStart(now);
  const weekAgo = new Date(now.getTime() - 7 * 24 * HOUR_MS);
  const dayAgo = new Date(now.getTime() - 24 * HOUR_MS);
  const gamesIn = (statuses: GameStatus[] | null) =>
    c.db.game.count({ where: { deletedAt: null, ...(statuses ? { status: { in: statuses } } : {}) } });
  const liveGame = { game: { deletedAt: null } };

  const [money, paidTotal, paidToday, paidLast7Days, pendingPayment, refunded,
    created, ready, generatingNow, inQa, needsPhoto, failed,
    queued, running, failedLast24h, sessionsLast7Days, sessionsToday] = await Promise.all([
    c.db.order.groupBy({ by: ["currency", "paymentStatus"], where: { paymentStatus: { in: ["PAID", "REFUNDED"] } },
      _count: { _all: true }, _sum: { amountAgorot: true } }),
    c.db.order.count({ where: { paymentStatus: "PAID" } }),
    c.db.order.count({ where: { paymentStatus: "PAID", paidAt: { gte: dayStart } } }),
    c.db.order.count({ where: { paymentStatus: "PAID", paidAt: { gte: weekAgo } } }),
    c.db.order.count({ where: { paymentStatus: "PENDING" } }),
    c.db.order.count({ where: { paymentStatus: "REFUNDED" } }),
    c.db.game.count({ where: { deletedAt: null, paidAt: { not: null }, status: { notIn: NOT_CREATED } } }),
    gamesIn(ADMIN_FILTER_STATUSES.ready),
    gamesIn(ADMIN_FILTER_STATUSES.generating),
    gamesIn(ADMIN_FILTER_STATUSES.qa),
    gamesIn(ADMIN_FILTER_STATUSES.needs_photo),
    gamesIn(ADMIN_FILTER_STATUSES.failed),
    c.db.generationJob.count({ where: { status: "QUEUED", ...liveGame } }),
    c.db.generationJob.count({ where: { status: "RUNNING", ...liveGame } }),
    c.db.generationJob.count({ where: { status: "FAILED", updatedAt: { gte: dayAgo }, ...liveGame } }),
    c.db.playSession.count({ where: { startedAt: { gte: weekAgo }, ...liveGame } }),
    c.db.playSession.count({ where: { startedAt: { gte: dayStart }, ...liveGame } }),
  ]);

  const currencyTotals: Record<Currency, CurrencyTotals> = {
    ILS: { paidOrders: 0, revenueAgorot: 0, refundedAgorot: 0 },
    USD: { paidOrders: 0, revenueAgorot: 0, refundedAgorot: 0 },
  };
  for (const row of money) {
    if (!isCurrency(row.currency)) continue;
    const total = currencyTotals[row.currency];
    const amount = row._sum.amountAgorot ?? 0;
    if (row.paymentStatus === "PAID") {
      total.paidOrders += row._count._all;
      total.revenueAgorot += amount;
    } else if (row.paymentStatus === "REFUNDED") {
      total.refundedAgorot += amount;
    }
  }

  return {
    generatedAt: now.toISOString(),
    dayStartedAt: dayStart.toISOString(),
    currencyTotals,
    orders: { paidTotal, paidToday, paidLast7Days, pendingPayment, refunded },
    games: { created, ready, generatingNow, inQa, needsPhoto, failed },
    jobs: { queued, running, failedLast24h },
    plays: { sessionsLast7Days, sessionsToday },
  };
}

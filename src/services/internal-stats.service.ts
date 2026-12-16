import { ADMIN_FILTER_STATUSES } from "@/domain/admin-filters";
import {
  moneyByCurrency, paidOrderSeries, statsWindows, type BusinessStats, type CurrencyTotals, type Money, type PeriodStats,
} from "@/domain/business-stats";
import { isCurrency, type Currency } from "@/domain/package";
import type { GameStatus } from "@/domain/order-state";
import type { Container } from "./container";

const HOUR_MS = 3_600_000;

type RefundSum = { currency: string; _sum: { amountAgorot: number | null } };

/** A paid game that is no longer the customer's: refunded, cancelled or on its way out. */
const NOT_CREATED: GameStatus[] = ["REFUNDED", "CANCELLED", "DELETED"];

/**
 * The owner's business numbers for the Guy Systems dashboard (GET /api/internal/stats).
 *
 * Counts and sums only, with one exception: the daily series reads the payment time, amount and currency of the
 * paid orders it covers (no id, no customer field), so no customer's data is read into memory, let alone returned.
 * "Today" starts at local midnight in Israel; "last 7/30 days" and "last 24h" are rolling windows back from `now`.
 * Orders are counted whatever later happened to their game (revenue was taken); games, jobs and play sessions of
 * deleted games are not counted. The window arithmetic and bucketing live in src/domain/business-stats.ts.
 */
export async function internalStats(c: Container, now: Date = new Date()): Promise<BusinessStats> {
  const windows = statsWindows(now);
  const { dayStart, starts } = windows;
  const weekAgo = starts.last7Days;
  const dayAgo = new Date(now.getTime() - 24 * HOUR_MS);
  const gamesIn = (statuses: GameStatus[] | null) =>
    c.db.game.count({ where: { deletedAt: null, ...(statuses ? { status: { in: statuses } } : {}) } });
  const liveGame = { game: { deletedAt: null } };
  const createdGame = { deletedAt: null, paidAt: { not: null }, status: { notIn: NOT_CREATED } };
  // A refund counts when it happened; an order refunded before refundedAt was recorded falls back to its payment time.
  const refundedIn = (start: Date) => c.db.order.groupBy({ by: ["currency"], _sum: { amountAgorot: true },
    where: { paymentStatus: "REFUNDED", OR: [{ refundedAt: { gte: start } }, { refundedAt: null, paidAt: { gte: start } }] } });
  const createdIn = (start: Date) => c.db.game.count({ where: { ...createdGame, createdAt: { gte: start } } });

  const [money, paidTotal, paidToday, paidLast7Days, pendingPayment, refunded,
    created, ready, generatingNow, inQa, needsPhoto, failed,
    queued, running, failedLast24h, sessionsLast7Days, sessionsToday, sessionsLast30Days,
    paidPoints, refundedToday, refundedLast7Days, refundedLast30Days,
    createdToday, createdLast7Days, createdLast30Days] = await Promise.all([
    c.db.order.groupBy({ by: ["currency", "paymentStatus"], where: { paymentStatus: { in: ["PAID", "REFUNDED"] } },
      _count: { _all: true }, _sum: { amountAgorot: true } }),
    c.db.order.count({ where: { paymentStatus: "PAID" } }),
    c.db.order.count({ where: { paymentStatus: "PAID", paidAt: { gte: dayStart } } }),
    c.db.order.count({ where: { paymentStatus: "PAID", paidAt: { gte: weekAgo } } }),
    c.db.order.count({ where: { paymentStatus: "PENDING" } }),
    c.db.order.count({ where: { paymentStatus: "REFUNDED" } }),
    c.db.game.count({ where: createdGame }),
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
    c.db.playSession.count({ where: { startedAt: { gte: starts.last30Days }, ...liveGame } }),
    // The one row read: payment time, amount and currency of each paid order in the series, nothing that names anyone.
    c.db.order.findMany({ where: { paymentStatus: "PAID", paidAt: { gte: windows.since } },
      select: { paidAt: true, amountAgorot: true, currency: true } }),
    refundedIn(starts.today),
    refundedIn(starts.last7Days),
    refundedIn(starts.last30Days),
    createdIn(starts.today),
    createdIn(starts.last7Days),
    createdIn(starts.last30Days),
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

  const series = paidOrderSeries(paidPoints, windows);
  const period = (paid: { paidOrders: number; revenue: Money }, refundedRows: RefundSum[],
    gamesCreated: number, playSessions: number): PeriodStats => ({
    paidOrders: paid.paidOrders,
    revenue: paid.revenue,
    refunded: moneyByCurrency(refundedRows.map(row => ({ currency: row.currency, amount: row._sum.amountAgorot }))),
    gamesCreated,
    playSessions,
  });

  return {
    generatedAt: now.toISOString(),
    dayStartedAt: dayStart.toISOString(),
    currencyTotals,
    orders: { paidTotal, paidToday, paidLast7Days, pendingPayment, refunded },
    games: { created, ready, generatingNow, inQa, needsPhoto, failed },
    jobs: { queued, running, failedLast24h },
    plays: { sessionsLast7Days, sessionsToday },
    periods: {
      today: period(series.periods.today, refundedToday, createdToday, sessionsToday),
      last7Days: period(series.periods.last7Days, refundedLast7Days, createdLast7Days, sessionsLast7Days),
      last30Days: period(series.periods.last30Days, refundedLast30Days, createdLast30Days, sessionsLast30Days),
    },
    daily: series.daily,
  };
}

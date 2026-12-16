import type { Currency } from "./package";

/**
 * The owner's business numbers, as the private Guy Systems dashboard reads them from GET /api/internal/stats.
 *
 * Aggregates only. Nothing here may name, picture, date or link a customer, a child, an order or a game: no names,
 * emails, photos, birthdays, ids or URLs. A test holds the response to exactly these keys.
 */
export interface BusinessStats {
  generatedAt: string;
  /** Local midnight in Asia/Jerusalem, the start of every "today" below. */
  dayStartedAt: string;
  /** PAID orders and their amounts per currency, in minor units (agorot or cents). Refunds are not revenue. */
  currencyTotals: Record<Currency, CurrencyTotals>;
  orders: { paidTotal: number; paidToday: number; paidLast7Days: number; pendingPayment: number; refunded: number };
  /** Games not deleted. `created` is every paid game that was not refunded or cancelled. */
  games: { created: number; ready: number; generatingNow: number; inQa: number; needsPhoto: number; failed: number };
  jobs: { queued: number; running: number; failedLast24h: number };
  plays: { sessionsLast7Days: number; sessionsToday: number };
}

export interface CurrencyTotals {
  paidOrders: number;
  revenueAgorot: number;
  refundedAgorot: number;
}

export const STATS_TIME_ZONE = "Asia/Jerusalem";

const wallClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: STATS_TIME_ZONE, hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

/** What a clock in Jerusalem shows at `at`, read as if it were UTC. */
function jerusalemWallClockAsUtc(at: number): number {
  const part = Object.fromEntries(wallClock.formatToParts(new Date(at)).map(p => [p.type, p.value]));
  return Date.UTC(Number(part.year), Number(part.month) - 1, Number(part.day), Number(part.hour), Number(part.minute), Number(part.second));
}

/**
 * The instant the current day began in Israel (00:00 Asia/Jerusalem), winter (UTC+2) or summer (UTC+3).
 * Israel changes its clocks at 02:00, so midnight always exists exactly once.
 */
export function israelDayStart(now: Date): Date {
  // The wall clock has whole seconds; read it at a whole second so the offset comes out exact.
  const t = Math.floor(now.getTime() / 1000) * 1000;
  const wall = jerusalemWallClockAsUtc(t);
  const midnightWall = wall - (wall % 86_400_000);
  // The offset in force at midnight, found from a first guess (the offset now) and corrected once.
  const guess = midnightWall - (wall - t);
  const offset = jerusalemWallClockAsUtc(guess) - guess;
  return new Date(midnightWall - offset);
}

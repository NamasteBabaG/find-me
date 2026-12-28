import { isCurrency, type Currency } from "./package";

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
  /** The same numbers per window: today from Israel midnight, the others rolling back from `generatedAt`. */
  periods: Record<StatsPeriod, PeriodStats>;
  /** The last DAILY_DAYS Israel calendar days, oldest first and today last, days without sales included as zeros. */
  daily: DailyStats[];
}

export interface CurrencyTotals {
  paidOrders: number;
  revenueAgorot: number;
  refundedAgorot: number;
}

/** An amount per currency, in minor units (agorot or cents). */
export type Money = Record<Currency, number>;

export const STATS_PERIODS = ["today", "last7Days", "last30Days"] as const;
export type StatsPeriod = (typeof STATS_PERIODS)[number];

export interface PeriodStats {
  /** PAID orders whose payment time falls in the window (as `orders.paidToday`). */
  paidOrders: number;
  /** Those orders' amounts (as `currencyTotals.*.revenueAgorot`). */
  revenue: Money;
  /** REFUNDED orders' amounts, by refund time; an order with no recorded refund time falls back to its payment time. */
  refunded: Money;
  /** Games as `games.created`, by creation time. */
  gamesCreated: number;
  /** Play sessions as `plays.*`, by start time. */
  playSessions: number;
}

export interface DailyStats {
  /** An Israel calendar date, YYYY-MM-DD. */
  date: string;
  paidOrders: number;
  revenue: Money;
}

export const DAILY_DAYS = 30;

/** A paid order as the daily series reads it: when it was paid and how much, nothing else. */
export interface PaidOrderPoint {
  paidAt: Date | null;
  amountAgorot: number;
  currency: string;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export const noMoney = (): Money => ({ ILS: 0, USD: 0 });

/** Sums amounts per currency, dropping any currency the shop does not sell in. */
export function moneyByCurrency(rows: Array<{ currency: string; amount: number | null }>): Money {
  const money = noMoney();
  for (const row of rows) if (isCurrency(row.currency)) money[row.currency] += row.amount ?? 0;
  return money;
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

/** The Israel calendar date (YYYY-MM-DD) at `at`, summer or winter. */
export function israelDate(at: Date): string {
  return new Date(jerusalemWallClockAsUtc(at.getTime())).toISOString().slice(0, 10);
}

/** A YYYY-MM-DD date moved by whole calendar days (no clock involved, so no daylight saving). */
function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + days)).toISOString().slice(0, 10);
}

/** Israel midnight `days` calendar days before today's: found from the target day's noon, so a clock change in between cannot move it. */
export function israelDayStartDaysAgo(now: Date, days: number): Date {
  return israelDayStart(new Date(israelDayStart(now).getTime() - days * DAY_MS + 12 * HOUR_MS));
}

export interface StatsWindows {
  /** Israel midnight today, as `dayStartedAt`. */
  dayStart: Date;
  /** Where each period begins: today at Israel midnight, the others 7 and 30 days of 24 hours before `now`. */
  starts: Record<StatsPeriod, Date>;
  /** The Israel dates of the daily series, oldest first, today last. */
  days: string[];
  /** The earliest instant any period or day reaches back to: the paid orders the series has to read. */
  since: Date;
}

export function statsWindows(now: Date): StatsWindows {
  const dayStart = israelDayStart(now);
  const today = israelDate(now);
  const days = Array.from({ length: DAILY_DAYS }, (_, i) => shiftDate(today, i - (DAILY_DAYS - 1)));
  const oldestDayStart = israelDayStartDaysAgo(now, DAILY_DAYS - 1);
  const starts: Record<StatsPeriod, Date> = {
    today: dayStart,
    last7Days: new Date(now.getTime() - 7 * DAY_MS),
    last30Days: new Date(now.getTime() - 30 * DAY_MS),
  };
  const since = new Date(Math.min(oldestDayStart.getTime(), starts.last30Days.getTime()));
  return { dayStart, starts, days, since };
}

/**
 * Paid orders per period and per Israel day, from the payment time and amount of each PAID order since
 * `windows.since`. An order without a payment time is left out; one in a currency the shop does not sell in is
 * counted but adds no revenue (as `orders.paidToday` and `currencyTotals`).
 */
export function paidOrderSeries(points: PaidOrderPoint[], windows: StatsWindows): {
  periods: Record<StatsPeriod, { paidOrders: number; revenue: Money }>;
  daily: DailyStats[];
} {
  const periods = Object.fromEntries(STATS_PERIODS.map(period => [period, { paidOrders: 0, revenue: noMoney() }])) as
    Record<StatsPeriod, { paidOrders: number; revenue: Money }>;
  const daily = windows.days.map(date => ({ date, paidOrders: 0, revenue: noMoney() }));
  const dayIndex = new Map(windows.days.map((date, i) => [date, i]));
  for (const point of points) {
    if (!point.paidAt) continue;
    const currency = isCurrency(point.currency) ? point.currency : null;
    const tally = (into: { paidOrders: number; revenue: Money }) => {
      into.paidOrders += 1;
      if (currency) into.revenue[currency] += point.amountAgorot;
    };
    for (const period of STATS_PERIODS) if (point.paidAt.getTime() >= windows.starts[period].getTime()) tally(periods[period]);
    const day = dayIndex.get(israelDate(point.paidAt));
    if (day !== undefined) tally(daily[day]!);
  }
  return { periods, daily };
}

import { describe, expect, it } from "vitest";
import {
  DAILY_DAYS, israelDate, israelDayStart, moneyByCurrency, paidOrderSeries, statsWindows, type PaidOrderPoint,
} from "../business-stats";

describe("israelDayStart", () => {
  it.each([
    // winter, UTC+2
    ["2026-12-16T21:30:00.000Z", "2026-12-15T22:00:00.000Z"], // 23:30 on the 16th in Israel
    ["2026-12-16T22:00:00.000Z", "2026-12-16T22:00:00.000Z"], // exactly midnight
    ["2026-12-16T22:30:00.000Z", "2026-12-16T22:00:00.000Z"], // 00:30 on the 17th, still the 16th in UTC
    ["2026-12-16T21:59:59.999Z", "2026-12-15T22:00:00.000Z"], // the last moment of the 16th
    // summer, UTC+3
    ["2026-07-01T21:30:00.000Z", "2026-07-01T21:00:00.000Z"], // 00:30 on 2 July
    ["2026-07-01T20:30:00.000Z", "2026-06-30T21:00:00.000Z"], // 23:30 on 1 July
    // the days the clocks change (02:00 local): midnight keeps the offset it had
    ["2026-03-27T10:00:00.000Z", "2026-03-26T22:00:00.000Z"], // spring forward on Friday 27 March
    ["2026-10-25T10:00:00.000Z", "2026-10-24T21:00:00.000Z"], // fall back on Sunday 25 October
    // 2027: spring forward on Friday 26 March (a 23-hour day), fall back on Sunday 31 October (a 25-hour day)
    ["2027-03-26T10:00:00.000Z", "2027-03-25T22:00:00.000Z"],
    ["2027-03-26T20:59:59.000Z", "2027-03-25T22:00:00.000Z"], // 23:59:59 summer time, the day's last second
    ["2027-03-26T21:00:00.000Z", "2027-03-26T21:00:00.000Z"], // the 27th's midnight, now UTC+3
    ["2027-10-31T10:00:00.000Z", "2027-10-30T21:00:00.000Z"],
    ["2027-10-31T21:59:59.000Z", "2027-10-30T21:00:00.000Z"], // 23:59:59 winter time, 25 hours after its midnight
    ["2027-10-31T22:00:00.000Z", "2027-10-31T22:00:00.000Z"], // 1 November's midnight, now UTC+2
  ])("%s began its Israeli day at %s", (now, start) => {
    expect(israelDayStart(new Date(now)).toISOString()).toBe(start);
  });
});

describe("israelDate", () => {
  it.each([
    ["2026-12-15T23:30:00.000Z", "2026-12-16"], // 23:30 UTC is 01:30 the next day in Israel
    ["2026-12-15T21:59:59.999Z", "2026-12-15"],
    ["2027-07-01T20:59:59.000Z", "2027-07-01"], // summer: midnight is 21:00 UTC
    ["2027-07-01T21:00:00.000Z", "2027-07-02"],
    // spring forward 2027
    ["2027-03-25T21:59:59.000Z", "2027-03-25"],
    ["2027-03-25T22:00:00.000Z", "2027-03-26"],
    ["2027-03-26T00:30:00.000Z", "2027-03-26"], // 03:30, just after the clocks jumped from 02:00
    ["2027-03-26T20:59:59.000Z", "2027-03-26"],
    ["2027-03-26T21:00:00.000Z", "2027-03-27"],
    // fall back 2027
    ["2027-10-30T20:59:59.000Z", "2027-10-30"],
    ["2027-10-30T21:00:00.000Z", "2027-10-31"],
    ["2027-10-30T23:30:00.000Z", "2027-10-31"], // 01:30 the second time round
    ["2027-10-31T21:59:59.000Z", "2027-10-31"],
    ["2027-10-31T22:00:00.000Z", "2027-11-01"],
  ])("%s is %s in Israel", (at, date) => {
    expect(israelDate(new Date(at))).toBe(date);
  });
});

describe("statsWindows", () => {
  const thirtyOneDays = 31 * 24 * 3_600_000;

  it.each([
    // spring forward 2027: today began in winter time, the rolling windows count 24-hour days back from now
    ["2027-03-26T10:00:00.000Z", "2027-03-25T22:00:00.000Z", "2027-03-19T10:00:00.000Z", "2027-02-24T10:00:00.000Z", "2027-02-25", "2027-03-26"],
    // fall back 2027: today began in summer time
    ["2027-10-31T10:00:00.000Z", "2027-10-30T21:00:00.000Z", "2027-10-24T10:00:00.000Z", "2027-10-01T10:00:00.000Z", "2027-10-02", "2027-10-31"],
  ])("at %s: today from %s, 7 days from %s, 30 days from %s, days %s to %s", (now, today, week, month, first, last) => {
    const windows = statsWindows(new Date(now));
    expect(windows.dayStart.toISOString()).toBe(today);
    expect(windows.starts.today.toISOString()).toBe(today);
    expect(windows.starts.last7Days.toISOString()).toBe(week);
    expect(windows.starts.last30Days.toISOString()).toBe(month);
    expect(windows.days).toHaveLength(DAILY_DAYS);
    expect(windows.days[0]).toBe(first);
    expect(windows.days.at(-1)).toBe(last);
    expect(windows.since.toISOString()).toBe(month);
  });

  it("lists 30 consecutive dates across a clock change, without a gap or a repeat", () => {
    const { days } = statsWindows(new Date("2027-11-10T12:00:00.000Z"));
    expect(new Set(days).size).toBe(DAILY_DAYS);
    expect(days).toContain("2027-10-31");
    for (let i = 1; i < days.length; i++) {
      expect(Date.parse(`${days[i]}T00:00:00Z`) - Date.parse(`${days[i - 1]}T00:00:00Z`)).toBe(24 * 3_600_000);
    }
  });

  it("reaches back to the oldest day's midnight when that comes before the 30-day window, within 31 days", () => {
    // 23:30 on 15 November (winter); the oldest day, 17 October, began at 21:00 UTC in summer time
    const now = new Date("2027-11-15T21:30:00.000Z");
    const windows = statsWindows(now);
    expect(windows.days[0]).toBe("2027-10-17");
    expect(windows.starts.last30Days.toISOString()).toBe("2027-10-16T21:30:00.000Z");
    expect(windows.since.toISOString()).toBe("2027-10-16T21:00:00.000Z");
    expect(now.getTime() - windows.since.getTime()).toBeLessThanOrEqual(thirtyOneDays);
  });
});

describe("paidOrderSeries", () => {
  const point = (paidAt: string, amountAgorot: number, currency = "ILS"): PaidOrderPoint =>
    ({ paidAt: new Date(paidAt), amountAgorot, currency });

  it("buckets by Israel date, fills empty days with zeros and lists them oldest first", () => {
    const windows = statsWindows(new Date("2026-12-16T21:30:00.000Z")); // 23:30 on 16 December in Israel
    const { daily, periods } = paidOrderSeries([
      point("2026-12-15T23:30:00.000Z", 14_900),        // 01:30 on the 16th in Israel
      point("2026-12-15T21:30:00.000Z", 9_900),         // 23:30 on the 15th
      point("2026-12-16T10:00:00.000Z", 2_900, "USD"),
      point("2026-11-17T09:00:00.000Z", 3_900, "USD"),  // the oldest day in the series
      point("2026-11-16T09:00:00.000Z", 5_000),         // before the series and the 30-day window
    ], windows);
    expect(daily).toHaveLength(30);
    expect(daily[0]).toEqual({ date: "2026-11-17", paidOrders: 1, revenue: { ILS: 0, USD: 3_900 } });
    expect(daily.at(-1)).toEqual({ date: "2026-12-16", paidOrders: 2, revenue: { ILS: 14_900, USD: 2_900 } });
    expect(daily.at(-2)).toEqual({ date: "2026-12-15", paidOrders: 1, revenue: { ILS: 9_900, USD: 0 } });
    expect(daily.slice(1, -2).every(day => day.paidOrders === 0 && day.revenue.ILS === 0 && day.revenue.USD === 0)).toBe(true);
    expect(periods.today).toEqual({ paidOrders: 2, revenue: { ILS: 14_900, USD: 2_900 } });
    expect(periods.last7Days).toEqual({ paidOrders: 3, revenue: { ILS: 24_800, USD: 2_900 } });
    expect(periods.last30Days).toEqual({ paidOrders: 4, revenue: { ILS: 24_800, USD: 6_800 } });
  });

  it("puts the 25 hours of the fall-back day on one date", () => {
    const windows = statsWindows(new Date("2027-11-01T10:00:00.000Z"));
    const { daily } = paidOrderSeries([
      point("2027-10-30T20:30:00.000Z", 100), // 23:30 on the 30th, summer time
      point("2027-10-30T21:30:00.000Z", 200), // 00:30 on the 31st, summer time
      point("2027-10-30T23:30:00.000Z", 300), // 01:30 on the 31st, the second time round
      point("2027-10-31T21:30:00.000Z", 400), // 23:30 on the 31st, winter time
    ], windows);
    const day = (date: string) => daily.find(entry => entry.date === date);
    expect(day("2027-10-30")).toEqual({ date: "2027-10-30", paidOrders: 1, revenue: { ILS: 100, USD: 0 } });
    expect(day("2027-10-31")).toEqual({ date: "2027-10-31", paidOrders: 3, revenue: { ILS: 900, USD: 0 } });
  });

  it("puts the 23 hours of the spring-forward day on one date", () => {
    const windows = statsWindows(new Date("2027-03-28T10:00:00.000Z"));
    const { daily } = paidOrderSeries([
      point("2027-03-25T21:30:00.000Z", 100), // 23:30 on the 25th, winter time
      point("2027-03-25T22:30:00.000Z", 200), // 00:30 on the 26th, winter time
      point("2027-03-26T20:30:00.000Z", 300), // 23:30 on the 26th, summer time
      point("2027-03-26T21:30:00.000Z", 400), // 00:30 on the 27th
    ], windows);
    const day = (date: string) => daily.find(entry => entry.date === date);
    expect(day("2027-03-25")?.revenue.ILS).toBe(100);
    expect(day("2027-03-26")).toEqual({ date: "2027-03-26", paidOrders: 2, revenue: { ILS: 500, USD: 0 } });
    expect(day("2027-03-27")?.revenue.ILS).toBe(400);
  });

  it("returns 30 days of zeros with no orders", () => {
    const { daily, periods } = paidOrderSeries([], statsWindows(new Date("2027-03-26T10:00:00.000Z")));
    expect(daily).toHaveLength(30);
    expect(daily.every(day => day.paidOrders === 0 && day.revenue.ILS === 0 && day.revenue.USD === 0)).toBe(true);
    expect(periods.last30Days).toEqual({ paidOrders: 0, revenue: { ILS: 0, USD: 0 } });
  });
});

describe("moneyByCurrency", () => {
  it("sums per currency, treats a missing sum as zero and drops unknown currencies", () => {
    expect(moneyByCurrency([
      { currency: "ILS", amount: 100 }, { currency: "ILS", amount: 50 }, { currency: "USD", amount: null }, { currency: "EUR", amount: 7 },
    ])).toEqual({ ILS: 150, USD: 0 });
  });
});

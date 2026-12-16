import { describe, expect, it } from "vitest";
import { israelDayStart } from "../business-stats";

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
  ])("%s began its Israeli day at %s", (now, start) => {
    expect(israelDayStart(new Date(now)).toISOString()).toBe(start);
  });
});

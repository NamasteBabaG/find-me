import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import type { Container } from "../container";
import { internalStats } from "../internal-stats.service";

/**
 * The owner's aggregate numbers against a scratch SQLite database of synthetic rows.
 *
 * NOW is 23:30 on 16 December in Israel (21:30 UTC, winter, UTC+2), so Israel's day began at 22:00 UTC on the 15th:
 * an order paid at 23:30 UTC on the 15th is today, although it is still the 15th in UTC. The rolling windows begin
 * at 21:30 UTC on 9 December (7 days) and 16 November (30 days); the daily series runs from 17 November to 16 December.
 */
const NOW = new Date("2026-12-16T21:30:00.000Z");
const at = (iso: string) => new Date(iso);
const hoursBefore = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

let scratch: string, db: PrismaClient, c: Container, sequence = 0;
const ownerId = "synthetic-stats-owner";

/** A game is created when it is paid unless the fixture says otherwise; unpaid ones earlier on NOW's day. */
async function game(status: string, extra: { paidAt?: Date; deletedAt?: Date; createdAt?: Date } = {}) {
  const id = `synthetic_stats_game_${++sequence}`;
  const createdAt = extra.createdAt ?? extra.paidAt ?? at("2026-12-16T12:00:00Z");
  await db.game.create({ data: { id, ownerId, status, styleVersion: "legacy-test-v1", ...extra, createdAt } });
  return id;
}
async function order(gameId: string, paymentStatus: string, amountAgorot: number, currency: "ILS" | "USD", paidAt?: Date, refundedAt?: Date) {
  await db.order.create({ data: { id: `synthetic_stats_order_${++sequence}`, userId: ownerId, gameId, amountAgorot, currency,
    packageTier: "ONE_WORLD", paymentStatus, provider: "mock", ...(paidAt ? { paidAt } : {}), ...(refundedAt ? { refundedAt } : {}) } });
}
async function job(gameId: string, status: string, updatedAt: Date) {
  await db.generationJob.create({ data: { id: `synthetic_stats_job_${++sequence}`, gameId, status, createdAt: updatedAt, updatedAt } });
}
async function play(gameId: string, startedAt: Date) {
  await db.playSession.create({ data: { id: `synthetic_stats_play_${++sequence}`, gameId, anonymousSessionId: `synthetic-anon-${sequence}`, startedAt } });
}

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-internal-stats-")));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.sqlite").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  c = { db } as unknown as Container;
  await db.user.create({ data: { id: ownerId, email: "synthetic-owner@example.invalid" } });

  const delivered = await game("DELIVERED", { paidAt: at("2026-12-15T23:30:00Z") });
  await order(delivered, "PAID", 14_900, "ILS", at("2026-12-15T23:30:00Z"));    // 01:30 today in Israel, the 15th in UTC
  const ready = await game("READY", { paidAt: at("2026-12-15T21:59:00Z") });
  await order(ready, "PAID", 9_900, "ILS", at("2026-12-15T21:59:00Z"));         // 23:59 yesterday in Israel
  const generating = await game("TARGETS_GENERATING", { paidAt: hoursBefore(2) });
  await order(generating, "PAID", 2_900, "USD", hoursBefore(2));                 // today
  const qa = await game("QA_PENDING", { paidAt: at("2026-12-06T10:00:00Z") });
  await order(qa, "PAID", 3_900, "USD", at("2026-12-06T10:00:00Z"));             // ten days ago: 30 days only
  const needsPhoto = await game("NEEDS_NEW_PHOTO", { paidAt: hoursBefore(30) });
  await order(needsPhoto, "PAID", 9_900, "ILS", hoursBefore(30));
  const failed = await game("GENERATION_FAILED", { paidAt: hoursBefore(40), createdAt: at("2026-11-01T10:00:00Z") }); // created long ago
  await order(failed, "PAID", 9_900, "ILS", hoursBefore(40));
  const refunded = await game("REFUNDED", { paidAt: hoursBefore(5) });
  await order(refunded, "REFUNDED", 19_900, "ILS", hoursBefore(5));              // refunded: never revenue; no refund time, so today by payment
  const refundedToday = await game("REFUNDED", { paidAt: at("2026-12-01T10:00:00Z") });
  await order(refundedToday, "REFUNDED", 4_900, "USD", at("2026-12-01T10:00:00Z"), at("2026-12-16T10:00:00Z")); // paid 15 days ago, refunded today
  const refundedThisWeek = await game("REFUNDED", { paidAt: at("2026-11-20T10:00:00Z") });
  await order(refundedThisWeek, "REFUNDED", 5_900, "ILS", at("2026-11-20T10:00:00Z"), at("2026-12-12T10:00:00Z"));
  const refundedLongAgo = await game("CANCELLED", { paidAt: at("2026-11-01T10:00:00Z") });
  await order(refundedLongAgo, "REFUNDED", 7_900, "ILS", at("2026-11-01T10:00:00Z"), at("2026-11-10T10:00:00Z")); // outside every window
  const checkout = await game("CHECKOUT_PENDING");
  await order(checkout, "PENDING", 9_900, "ILS");
  await order(checkout, "FAILED", 9_900, "ILS");
  await game("DRAFT");                                                           // never paid: not created
  const deleted = await game("DELIVERED", { paidAt: hoursBefore(3), deletedAt: hoursBefore(1) });
  await order(deleted, "PAID", 14_900, "ILS", hoursBefore(3));                   // revenue stays; the game does not count

  await job(generating, "RUNNING", hoursBefore(0.1));
  await job(generating, "QUEUED", hoursBefore(0.2));
  await job(failed, "FAILED", hoursBefore(23));
  await job(failed, "FAILED", hoursBefore(25));                                  // older than 24h
  await job(deleted, "QUEUED", hoursBefore(1));                                  // deleted game: not counted
  await job(delivered, "DONE", hoursBefore(1));

  await play(delivered, at("2026-12-15T22:30:00Z"));                             // 00:30 today in Israel
  await play(delivered, at("2026-12-15T21:30:00Z"));                             // 23:30 yesterday in Israel
  await play(ready, at("2026-12-12T09:00:00Z"));                                 // within 7 days
  await play(ready, at("2026-12-01T09:00:00Z"));                                 // older: 30 days only
  await play(ready, at("2026-11-10T09:00:00Z"));                                 // older than 30 days
  await play(deleted, hoursBefore(2));                                           // deleted game: not counted
});

afterAll(async () => {
  await db?.$disconnect();
  if (scratch && path.dirname(scratch) === realpathSync(tmpdir()) && path.basename(scratch).startsWith("findme-internal-stats-")) rmSync(scratch, { recursive: true, force: true });
});

describe("internalStats", () => {
  it("counts today from midnight in Israel and keeps refunds out of revenue", async () => {
    const stats = await internalStats(c, NOW);
    expect(stats.generatedAt).toBe("2026-12-16T21:30:00.000Z");
    expect(stats.dayStartedAt).toBe("2026-12-15T22:00:00.000Z");
    expect(stats.currencyTotals).toEqual({
      ILS: { paidOrders: 5, revenueAgorot: 14_900 + 9_900 + 9_900 + 9_900 + 14_900, refundedAgorot: 19_900 + 5_900 + 7_900 },
      USD: { paidOrders: 2, revenueAgorot: 2_900 + 3_900, refundedAgorot: 4_900 },
    });
    expect(stats.orders).toEqual({ paidTotal: 7, paidToday: 3, paidLast7Days: 6, pendingPayment: 1, refunded: 4 });
  });

  it("counts live games by the admin list's status groups, without deleted, unpaid or refunded games", async () => {
    const stats = await internalStats(c, NOW);
    expect(stats.games).toEqual({ created: 6, ready: 2, generatingNow: 1, inQa: 1, needsPhoto: 1, failed: 1 });
  });

  it("counts jobs and play sessions of live games only, in their windows", async () => {
    const stats = await internalStats(c, NOW);
    expect(stats.jobs).toEqual({ queued: 1, running: 1, failedLast24h: 1 });
    expect(stats.plays).toEqual({ sessionsLast7Days: 3, sessionsToday: 1 });
  });

  it("gives each period its paid orders, revenue, refunds by refund time, created games and play sessions", async () => {
    const stats = await internalStats(c, NOW);
    expect(stats.periods).toEqual({
      // the deleted game's order is still money taken; the refund without a refund time counts by its payment time
      today: { paidOrders: 3, revenue: { ILS: 14_900 + 14_900, USD: 2_900 }, refunded: { ILS: 19_900, USD: 4_900 }, gamesCreated: 2, playSessions: 1 },
      last7Days: { paidOrders: 6, revenue: { ILS: 14_900 + 14_900 + 9_900 * 3, USD: 2_900 }, refunded: { ILS: 19_900 + 5_900, USD: 4_900 }, gamesCreated: 4, playSessions: 3 },
      last30Days: { paidOrders: 7, revenue: { ILS: 14_900 + 14_900 + 9_900 * 3, USD: 2_900 + 3_900 }, refunded: { ILS: 19_900 + 5_900, USD: 4_900 }, gamesCreated: 5, playSessions: 4 },
    });
    expect(stats.periods.today.paidOrders).toBe(stats.orders.paidToday);
    expect(stats.periods.last7Days.paidOrders).toBe(stats.orders.paidLast7Days);
  });

  it("lists the last 30 Israel days oldest first, zeros included, with refunds kept out", async () => {
    const { daily } = await internalStats(c, NOW);
    expect(daily).toHaveLength(30);
    expect(daily[0]!.date).toBe("2026-11-17");
    expect(daily.at(-1)!.date).toBe("2026-12-16");
    const busy = daily.filter(day => day.paidOrders > 0);
    expect(busy).toEqual([
      { date: "2026-12-06", paidOrders: 1, revenue: { ILS: 0, USD: 3_900 } },
      { date: "2026-12-15", paidOrders: 3, revenue: { ILS: 9_900 * 3, USD: 0 } },
      // includes the order paid at 23:30 UTC on the 15th
      { date: "2026-12-16", paidOrders: 3, revenue: { ILS: 14_900 + 14_900, USD: 2_900 } },
    ]);
    for (const day of daily.filter(entry => entry.paidOrders === 0)) expect(day.revenue).toEqual({ ILS: 0, USD: 0 });
    const sum = daily.reduce((total, day) => total + day.revenue.ILS + day.revenue.USD, 0);
    // only the paid orders: the refunded ones paid on 20 November and 1 December add nothing to any day
    expect(sum).toBe(14_900 + 14_900 + 9_900 * 3 + 2_900 + 3_900);
  });
});

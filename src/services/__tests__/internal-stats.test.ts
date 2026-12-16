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
 * an order paid at 23:00 UTC on the 15th is today, although it is still the 15th in UTC.
 */
const NOW = new Date("2026-12-16T21:30:00.000Z");
const at = (iso: string) => new Date(iso);
const hoursBefore = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

let scratch: string, db: PrismaClient, c: Container, sequence = 0;
const ownerId = "synthetic-stats-owner";

async function game(status: string, extra: { paidAt?: Date; deletedAt?: Date } = {}) {
  const id = `synthetic_stats_game_${++sequence}`;
  await db.game.create({ data: { id, ownerId, status, styleVersion: "legacy-test-v1", ...extra } });
  return id;
}
async function order(gameId: string, paymentStatus: string, amountAgorot: number, currency: "ILS" | "USD", paidAt?: Date) {
  await db.order.create({ data: { id: `synthetic_stats_order_${++sequence}`, userId: ownerId, gameId, amountAgorot, currency,
    packageTier: "ONE_WORLD", paymentStatus, provider: "mock", ...(paidAt ? { paidAt } : {}) } });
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

  const delivered = await game("DELIVERED", { paidAt: at("2026-12-15T23:00:00Z") });
  await order(delivered, "PAID", 14_900, "ILS", at("2026-12-15T23:00:00Z"));    // today in Israel, the 15th in UTC
  const ready = await game("READY", { paidAt: at("2026-12-15T21:59:00Z") });
  await order(ready, "PAID", 9_900, "ILS", at("2026-12-15T21:59:00Z"));         // 23:59 yesterday in Israel
  const generating = await game("TARGETS_GENERATING", { paidAt: hoursBefore(2) });
  await order(generating, "PAID", 2_900, "USD", hoursBefore(2));                 // today
  const qa = await game("QA_PENDING", { paidAt: at("2026-12-06T10:00:00Z") });
  await order(qa, "PAID", 3_900, "USD", at("2026-12-06T10:00:00Z"));             // ten days ago: total only
  const needsPhoto = await game("NEEDS_NEW_PHOTO", { paidAt: hoursBefore(30) });
  await order(needsPhoto, "PAID", 9_900, "ILS", hoursBefore(30));
  const failed = await game("GENERATION_FAILED", { paidAt: hoursBefore(40) });
  await order(failed, "PAID", 9_900, "ILS", hoursBefore(40));
  const refunded = await game("REFUNDED", { paidAt: hoursBefore(5) });
  await order(refunded, "REFUNDED", 19_900, "ILS", hoursBefore(5));              // refunded: never revenue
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
  await play(ready, at("2026-12-01T09:00:00Z"));                                 // older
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
      ILS: { paidOrders: 5, revenueAgorot: 14_900 + 9_900 + 9_900 + 9_900 + 14_900, refundedAgorot: 19_900 },
      USD: { paidOrders: 2, revenueAgorot: 2_900 + 3_900, refundedAgorot: 0 },
    });
    expect(stats.orders).toEqual({ paidTotal: 7, paidToday: 3, paidLast7Days: 6, pendingPayment: 1, refunded: 1 });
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
});

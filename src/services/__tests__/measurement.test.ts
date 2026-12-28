import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorldChargeEvidence } from "@/domain/generation/world-budget";
import { applyTestSchema } from "../../lib/test-schema";
import { recordManualRescue } from "../manual-rescue.service";
import { measurementReport, type MeasurementReport } from "../measurement.service";

/** The measurement report against a scratch SQLite database of synthetic rows, all inside the last week of NOW. */
const NOW = new Date("2026-12-20T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
const BUYER = "synthetic-buyer", INTERNAL = "synthetic-internal", ADMIN = "synthetic-admin";

let scratch: string, db: PrismaClient, sequence = 0, report: MeasurementReport;

interface Fixture { paid?: number; delivered?: number; provider?: string; buyer?: string; owner?: string | null; deleted?: boolean; status?: string;
  created?: number; child?: string; pageOpened?: boolean; searchLevel?: string }
async function game(name: string, f: Fixture = {}) {
  const id = `synthetic_${name}`, created = ago(f.created ?? (f.paid ?? 60) + 1);
  await db.game.create({ data: { id, ownerId: f.owner === undefined ? BUYER : f.owner, status: f.status ?? "DRAFT", styleVersion: "local-patch-world-v1", createdAt: created,
    locale: "he", searchLevel: f.searchLevel ?? null, familyChildId: f.child ?? null, deletedAt: f.deleted ? ago(1) : null,
    ...(f.paid ? { paidAt: ago(f.paid) } : {}),
    ...(f.delivered ? { readyAt: ago(f.delivered), deliveredAt: ago(f.delivered) } : {}) } });
  if (f.paid || f.pageOpened !== undefined || f.provider) await order(id, f);
  if (f.delivered) await log(id, "local-patch:ready", f.delivered);
  return id;
}
async function order(gameId: string, f: Fixture) {
  await db.order.create({ data: { id: `synthetic_order_${++sequence}`, userId: f.buyer ?? BUYER, gameId, amountAgorot: 14_900, currency: "ILS", packageTier: "ONE_WORLD",
    provider: f.provider ?? "payplus", paymentStatus: f.paid ? "PAID" : "PENDING", paidAt: f.paid ? ago(f.paid) : null,
    providerPaymentId: f.paid || f.pageOpened ? `synthetic_page_${sequence}` : null, checkoutUrl: null, createdAt: ago(f.created ?? (f.paid ?? 60) + 1) } });
}
async function log(entityId: string, action: string, hours: number, extra: { actorType?: string; entityType?: string; meta?: unknown } = {}) {
  await db.auditLog.create({ data: { id: `synthetic_audit_${++sequence}`, actorType: extra.actorType ?? "SYSTEM", action, entityType: extra.entityType ?? "Game", entityId,
    metaJson: extra.meta === undefined ? null : JSON.stringify(extra.meta), createdAt: ago(hours) } });
}
const charge = (key: string, amountMicroUsd: number): WorldChargeEvidence => ({ providerNamespace: "synthetic", providerRequestId: `req_${key}`, usageId: `usage_${key}`,
  rawUsage: { tokens: 1 }, model: "synthetic", amountMicroUsd, costBasis: "conservative-upper-estimate" });
const request = (key: string, extra: Record<string, unknown>) => ({ requestKey: key, operationFingerprint: `fp_${key}`, scope: "image", reserveMicroUsd: 2_000_000,
  origin: "reserved", unknownReasons: [], conflicts: [], ...extra });
async function ledger(gameId: string, requests: unknown[] | string) {
  const worldId = `${gameId}:board-wizard`;
  await db.worldBudgetLedger.create({ data: { worldId, snapshotJson: typeof requests === "string" ? requests : JSON.stringify({ worldId, requests }) } });
}

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-measurement-")));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.sqlite").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  await db.user.createMany({ data: [{ id: BUYER, email: "synthetic-buyer@example.invalid" }, { id: INTERNAL, email: "synthetic-tester@example.invalid" },
    { id: ADMIN, email: "synthetic-admin@example.invalid" }] });
  await db.familyChild.create({ data: { id: "synthetic_child", ownerId: BUYER, displayName: "Synthetic Child" } });

  const linked = await game("linked", { paid: 80, delivered: 78, child: "synthetic_child", searchLevel: "detectives" });
  const one = charge("a", 1_500_000);
  await ledger(linked, [request("a", { state: "settled", evidence: one }), request("b", { state: "linked", evidence: one, canonicalRequestKey: "a" }),
    request("c", { state: "unknown", unknownReasons: ["lost response"], reserveMicroUsd: 700_000 })]);
  await db.playSession.create({ data: { id: "synthetic_play", gameId: linked, anonymousSessionId: "synthetic-anon" } });
  await db.progressEvent.create({ data: { id: "synthetic_event", sessionId: "synthetic_play", eventType: "scene_started" } });

  await game("again", { paid: 30, delivered: 28, child: "synthetic_child", searchLevel: "not-a-level" }); // no ledger row: unknown cost
  await ledger(await game("corrupt", { paid: 79, delivered: 77, deleted: true }), "{not json");
  const rescued = await game("rescued", { paid: 76, delivered: 70 });
  const choice = await game("choice", { paid: 75, delivered: 70 });
  await log(choice, "local-patch:owner-art-choice-decided/v1", 72);
  await game("stuck", { paid: 74, status: "TARGETS_GENERATING" });

  await game("mock", { paid: 73, delivered: 71, provider: "mock" });
  await game("internalOwner", { paid: 73, delivered: 71, owner: INTERNAL });
  await game("internalBuyer", { paid: 73, delivered: 71, owner: null, buyer: INTERNAL });

  const twoOrders = await game("twoOrders", { pageOpened: true });
  await order(twoOrders, { pageOpened: false });
  const expired = await game("expired", { created: 24 * 20, status: "CANCELLED" });
  await log(expired, "status:PHOTO_UPLOADED->PHOTO_APPROVED", 24 * 20 - 1);

  const rescue = { kind: "code-release", reason: "stuck", commit: "abcdef1" } as const;
  await recordManualRescue({ db }, { gameId: rescued, adminId: ADMIN, rescue }, ago(10));
  await recordManualRescue({ db }, { gameId: rescued, adminId: ADMIN, rescue }, ago(10));
  report = await measurementReport({ db }, { internalEmails: [" Synthetic-Tester@example.invalid "], now: NOW });
});
afterAll(async () => { await db.$disconnect(); rmSync(scratch, { recursive: true, force: true }); });

describe("measurementReport", () => {
  it("leaves out internal owners and buyers and mock sales", () => {
    expect(report.internalGamesExcluded).toBe(2);
    expect(report.periods.last7Days.handsOff.paid).toBe(6);
    expect(report.periods.last7Days.cost.revenue).toEqual({ ILS: 6 * 14_900, USD: 0 });
  });

  it("counts the funnel once per game, by the draft's Israel day", () => {
    expect(report.periods.last7Days.funnel.stages).toEqual({ draftCreated: 7, photoSent: 7, photoApproved: 7, worldChosen: 7, checkoutSent: 7,
      paymentPageOpened: 7, paid: 6, ready: 5, delivered: 5, played: 1 });
    expect(report.periods.last30Days.funnel.stages).toMatchObject({ draftCreated: 8, photoApproved: 8, worldChosen: 7 });
  });

  it("does not count a linked charge twice, and reports unresolved and unreadable ledgers", () => {
    expect(report.periods.last7Days.cost).toMatchObject({ settledMicroUsd: 1_500_000, unresolvedMicroUsd: 700_000, unresolvedGames: 1, unknownGames: 5, estimatedGames: 1 });
  });

  it("keeps the deleted game in delivery and tells rescued, chosen and stuck games apart", () => {
    const { delivery, handsOff } = report.periods.last7Days;
    expect(delivery).toMatchObject({ delivered: 5, deliveredAndPlayed: 1, waiting: 1, waitingMinutes: { max: 74 * 60 } });
    expect(handsOff).toMatchObject({ handsOff: 3, helpedByPerson: 2, notDelivered: 1, mature: 5, matureHandsOff: 2, share: null, shareIsUpperBound: true });
    expect(report.rescuesRecordedSince).toBe(ago(10).toISOString());
  });

  it("splits returning purchases and levels, and survives a corrupt level", () => {
    const { purchase, level } = report.periods.last7Days.segments;
    expect(purchase!.returning!.handsOff.paid).toBe(1);
    expect(purchase!.first!.handsOff.paid).toBe(5);
    expect(Object.keys(level!)).toEqual(["detectives", "explorers", "unknown"]);
  });

  it("returns no id, address or name", () => {
    expect(JSON.stringify(report)).not.toMatch(/synthetic|@|https?:/i);
  });
});

describe("recordManualRescue", () => {
  it("files one row for a repeated click, with codes only", async () => {
    const rows = await db.auditLog.findMany({ where: { action: "ops:manual-rescue" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "ADMIN", actorId: ADMIN, entityId: "synthetic_rescued" });
    expect(JSON.parse(rows[0]!.metaJson!)).toEqual({ version: "manual-rescue/v1", kind: "code-release", reason: "stuck", commit: "abcdef1" });
  });
  it("refuses an unpaid game", async () => {
    expect(await recordManualRescue({ db }, { gameId: "synthetic_twoOrders", adminId: ADMIN, rescue: { kind: "script", reason: "stuck", commit: null } })).toBe(false);
  });
});

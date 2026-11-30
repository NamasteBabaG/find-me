import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "@/lib/test-schema";
import { MockPaymentProvider } from "@/infra/payment/mock";
import type { PaymentEventKind, PaymentWebhookEvent } from "@/infra/payment/types";
import { checkoutCloseReceiptId } from "../checkout-close.service";
import { handlePaymentWebhook, refundOrder } from "../order.service";
import type { Container } from "../container";

let db: PrismaClient, scratch: string, sequence = 0;
const hostedProviderId = "synthetic-hosted";
beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-payment-close-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
});
afterAll(async () => {
  await db?.$disconnect();
  const absolute = path.resolve(scratch);
  if (path.dirname(absolute) === realpathSync(tmpdir()) && path.basename(absolute).startsWith("findme-payment-close-")) rmSync(absolute, { recursive: true, force: true });
});

async function fixture(provider = "mock", state = "CHECKOUT_PENDING", orderState = "PENDING") {
  const id = `payment-close-${++sequence}`, userId = `${id}-owner`, gameId = `${id}-game`, orderId = `${id}-order`;
  await db.user.create({ data: { id: userId, email: `${id}@example.invalid` } });
  const child = await db.familyChild.create({ data: { id: `${id}-child`, ownerId: userId, displayName: "Synthetic" } });
  await db.game.create({ data: { id: gameId, ownerId: userId, familyChildId: child.id, status: state } });
  await db.order.create({ data: { id: orderId, gameId, userId, provider, packageTier: "ONE_WORLD", amountAgorot: 3900,
    currency: "ILS", paymentStatus: orderState, checkoutKey: `world-checkout:${gameId}`, checkoutUrl: "https://payment.invalid/synthetic",
    providerPaymentId: `${provider}-${orderId}` } });
  const payment = new MockPaymentProvider("https://example.invalid", "synthetic-payment-secret");
  const c = { db, payment, analytics: { track: vi.fn() } } as unknown as Container;
  const deliver = async (kind: PaymentEventKind, eventId: string, targetOrder = orderId, amountAgorot = 3900) => {
    const raw = JSON.stringify({ eventId, orderId: targetOrder, kind, amountAgorot, currency: "ILS" });
    return handlePaymentWebhook(c, raw, { "x-mock-signature": payment.sign(raw) });
  };
  return { c, payment, deliver, gameId, orderId, userId, childId: child.id };
}
async function closedReceipt(orderId: string, metaJson = JSON.stringify({ version: "checkout-close/v1", state: "closed_unpaid" })) {
  await db.auditLog.create({ data: { id: checkoutCloseReceiptId(orderId), action: "checkout:close", actorType: "USER",
    entityType: "Order", entityId: orderId, metaJson } });
}

function verifiedHostedEvent(event: PaymentWebhookEvent): Container["payment"] {
  return {
    id: hostedProviderId,
    createCheckout: vi.fn(async () => { throw new Error("Unexpected checkout in money reconciliation"); }),
    refund: vi.fn(async () => { throw new Error("Unexpected refund in money reconciliation"); }),
    parseWebhook: async () => ({ ok: true, event }),
  };
}

describe("payment reconciliation uses provider truth and the checkout write fence", () => {
  it("refuses a later mock payment after a durable confirmed close, without recording payment or generating", async () => {
    const f = await fixture("mock", "PACKAGE_SELECTED", "CANCELLED");
    await closedReceipt(f.orderId);
    await db.order.update({ where: { id: f.orderId }, data: { checkoutKey: null, checkoutUrl: null, checkoutClaimUntil: null } });
    expect(await f.deliver("PAID", "late-after-closed")).toEqual({ status: 400, body: "rejected: closed mock checkout" });
    expect((await db.order.findUniqueOrThrow({ where: { id: f.orderId } })).paymentStatus).toBe("CANCELLED");
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).status).toBe("PACKAGE_SELECTED");
    expect(await db.paymentEvent.count({ where: { orderId: f.orderId } })).toBe(0);
    expect(f.c.analytics.track).not.toHaveBeenCalled();
  });

  it.each(["unknown", "closing", "not-json"])("never interprets %s close state as nonpayment", async state => {
    const f = await fixture();
    await closedReceipt(f.orderId, state === "not-json" ? state : JSON.stringify({ state }));
    expect(await f.deliver("PAID", `paid-${state}`)).toEqual({ status: 200, body: "ok" });
    expect((await db.order.findUniqueOrThrow({ where: { id: f.orderId } })).paymentStatus).toBe("PAID");
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).status).toBe("PAID");
  });

  it("keeps actual real-provider money on a locally cancelled game even if a close receipt contradicts it", async () => {
    const f = await fixture(hostedProviderId, "CANCELLED", "CANCELLED");
    await closedReceipt(f.orderId);
    f.c.payment = verifiedHostedEvent({ orderId: f.orderId, kind: "PAID", providerEventId: "real-late-paid",
      amountAgorot: 3900, currency: "ILS", providerPaymentId: "synthetic-real-payment", raw: {} });
    expect(await handlePaymentWebhook(f.c, "", {})).toEqual({ status: 200, body: "ok" });
    expect((await db.order.findUniqueOrThrow({ where: { id: f.orderId } })).paymentStatus).toBe("PAID");
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).status).toBe("CANCELLED");
    expect(await db.auditLog.count({ where: { action: "payment:game-unreachable", entityId: f.gameId } })).toBe(1);
  });

  it("reconciles a later PAID after FAILED on the original session, exactly once", async () => {
    const f = await fixture();
    expect(await f.deliver("FAILED", "declined-original")).toEqual({ status: 200, body: "ok" });
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).status).toBe("PAYMENT_FAILED");
    expect(await f.deliver("PAID", "paid-original")).toEqual({ status: 200, body: "ok" });
    expect(await f.deliver("PAID", "paid-redelivery")).toEqual({ status: 200, body: "already paid" });
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).status).toBe("PAID");
    expect(await db.order.count({ where: { gameId: f.gameId } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "status:CHECKOUT_PENDING->PAID", entityId: f.gameId } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "payment:game-unreachable", entityId: f.gameId } })).toBe(0);
    expect(f.c.analytics.track).toHaveBeenCalledTimes(1);
  });

  it("records both distinct paid orders as money, audits the second once, and never restarts generation", async () => {
    const f = await fixture(), otherId = `${f.orderId}-second`;
    await db.order.create({ data: { id: otherId, gameId: f.gameId, userId: f.userId, provider: "mock", packageTier: "ONE_WORLD",
      amountAgorot: 3900, currency: "ILS", paymentStatus: "PENDING" } });
    expect((await f.deliver("PAID", "first-money")).status).toBe(200);
    await db.game.update({ where: { id: f.gameId }, data: { status: "TARGETS_GENERATING" } });
    expect(await f.deliver("PAID", "second-money", otherId)).toEqual({ status: 200, body: "duplicate payment recorded" });
    expect(await f.deliver("PAID", "second-money-retry", otherId)).toEqual({ status: 200, body: "already paid" });
    expect(await db.order.count({ where: { gameId: f.gameId, paymentStatus: "PAID" } })).toBe(2);
    expect((await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).status).toBe("TARGETS_GENERATING");
    expect(await db.auditLog.count({ where: { action: "payment:duplicate-order-paid", entityId: f.gameId } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "status:CHECKOUT_PENDING->PAID", entityId: f.gameId } })).toBe(1);
    expect(f.c.analytics.track).toHaveBeenCalledTimes(1);
  });

  it("serializes distinct event IDs for one session and emits analytics only once", async () => {
    const f = await fixture();
    const results = await Promise.all([f.deliver("PAID", "concurrent-a"), f.deliver("PAID", "concurrent-b")]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(await db.paymentEvent.count({ where: { orderId: f.orderId } })).toBe(2);
    expect(f.c.analytics.track).toHaveBeenCalledTimes(1);
    expect(await db.auditLog.count({ where: { action: "status:CHECKOUT_PENDING->PAID", entityId: f.gameId } })).toBe(1);
  });

  it("preserves the game when a duplicate charge is refunded and closes it on refund of the last payment", async () => {
    const f = await fixture();
    const second = f.orderId + "-duplicate";
    expect((await f.deliver("PAID", "paid-before-refund")).status).toBe(200);
    await db.game.update({ where: { id: f.gameId }, data: { status: "TARGETS_GENERATING" } });
    await db.order.create({ data: { id: second, gameId: f.gameId, userId: f.userId, provider: "mock", packageTier: "ONE_WORLD",
      amountAgorot: 3900, currency: "ILS", paymentStatus: "PAID", paidAt: new Date() } });
    expect((await f.deliver("REFUNDED", "duplicate-refunded", second)).status).toBe(200);
    expect(await db.order.findUnique({ where: { id: second } })).toMatchObject({ paymentStatus: "REFUNDED" });
    expect(await db.game.findUnique({ where: { id: f.gameId } })).toMatchObject({ status: "TARGETS_GENERATING" });
    expect((await f.deliver("REFUNDED", "last-payment-refunded")).status).toBe(200);
    expect(await db.game.findUnique({ where: { id: f.gameId } })).toMatchObject({ status: "REFUNDED" });
  });

  it("keeps a verified refund received before completion from queuing a game", async () => {
    const f = await fixture(hostedProviderId);
    const event = { orderId: f.orderId, providerPaymentId: `${hostedProviderId}-${f.orderId}`,
      amountAgorot: 3900, currency: "ILS", raw: {} };
    f.c.payment = verifiedHostedEvent({ ...event, kind: "REFUNDED", providerEventId: "hosted-refund" });
    expect(await handlePaymentWebhook(f.c, "", {})).toEqual({ status: 200, body: "ok" });
    f.c.payment = verifiedHostedEvent({ ...event, kind: "PAID", providerEventId: "hosted-late-paid" });
    expect(await handlePaymentWebhook(f.c, "", {})).toEqual({ status: 200, body: "ignored: order already refunded" });
    expect(await db.order.findUnique({ where: { id: f.orderId } })).toMatchObject({ paymentStatus: "REFUNDED" });
    expect(await db.game.findUnique({ where: { id: f.gameId } })).toMatchObject({ status: "REFUNDED" });
    expect(await db.generationJob.count({ where: { gameId: f.gameId } })).toBe(0);
    expect(f.c.analytics.track).not.toHaveBeenCalled();
  });

  it("holds the manual refund before dispatch and reconciles a lost reply without paying twice", async () => {
    const f = await fixture();
    await f.deliver("PAID", "paid-before-manual-refund");
    const money = vi.spyOn(f.payment, "refund").mockRejectedValue(new Error("synthetic transport failure"));
    const status = vi.fn().mockResolvedValueOnce("unknown").mockResolvedValueOnce("refunded");
    Object.assign(f.payment, { refundStatus: status });
    const actor = { type: "ADMIN" as const, id: f.userId };
    expect(await refundOrder(f.c, f.orderId, actor)).toMatchObject({ ok: false });
    expect(await refundOrder(f.c, f.orderId, actor)).toMatchObject({ ok: false });
    expect(await db.order.findUnique({ where: { id: f.orderId } })).toMatchObject({ paymentStatus: "PAID" });
    expect(await refundOrder(f.c, f.orderId, actor)).toEqual({ ok: true });
    expect(money).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledTimes(2);
    expect(await db.order.findUnique({ where: { id: f.orderId } })).toMatchObject({ paymentStatus: "REFUNDED" });
  });

  it("admits only one refund while the first admin is waiting for the provider", async () => {
    const f = await fixture();
    await f.deliver("PAID", "paid-before-parallel-refunds");
    let admitted!: () => void;
    let finish!: (answer: { ok: boolean }) => void;
    const onSend = new Promise<void>(resolve => { admitted = resolve; });
    const provider = new Promise<{ ok: boolean }>(resolve => { finish = resolve; });
    const money = vi.spyOn(f.payment, "refund").mockImplementation(async () => { admitted(); return provider; });
    const actor = { type: "ADMIN" as const, id: f.userId };
    const first = refundOrder(f.c, f.orderId, actor);
    await onSend;
    try {
      expect(await refundOrder(f.c, f.orderId, actor)).toMatchObject({ ok: false });
      expect(money).toHaveBeenCalledTimes(1);
    } finally { finish({ ok: true }); }
    expect(await first).toEqual({ ok: true });
  });

  it("validates current money after the transaction fence, not a pre-transaction quote", async () => {
    const f = await fixture(), original = db.$transaction;
    db.$transaction = (async (callback: Parameters<typeof original>[0], options: Parameters<typeof original>[1]) => {
      await db.order.update({ where: { id: f.orderId }, data: { amountAgorot: 3000 } });
      return original.call(db, callback as never, options);
    }) as typeof db.$transaction;
    try { expect(await f.deliver("PAID", "old-quote")).toEqual({ status: 400, body: "amount mismatch" }); }
    finally { db.$transaction = original; }
    expect((await db.order.findUniqueOrThrow({ where: { id: f.orderId } })).paymentStatus).toBe("PENDING");
    expect(await db.paymentEvent.count({ where: { orderId: f.orderId } })).toBe(0);
    expect(f.c.analytics.track).not.toHaveBeenCalled();
  });

  it("rejects an event parsed by a different provider before changing the order", async () => {
    const f = await fixture(hostedProviderId);
    expect(await f.deliver("PAID", "wrong-provider")).toEqual({ status: 400, body: "provider mismatch" });
    expect((await db.order.findUniqueOrThrow({ where: { id: f.orderId } })).paymentStatus).toBe("PENDING");
  });

  it("acknowledges a provider's verified non-order delivery without touching anything (PayPlus, 2026-11-30)", async () => {
    const f = await fixture(hostedProviderId);
    f.c.payment = { ...verifiedHostedEvent({} as PaymentWebhookEvent), parseWebhook: async () => ({ ok: false, reason: "transaction 003 is not approved", acknowledge: true }) };
    expect(await handlePaymentWebhook(f.c, "", {})).toEqual({ status: 200, body: "ignored: transaction 003 is not approved" });
    f.c.payment = { ...verifiedHostedEvent({} as PaymentWebhookEvent), parseWebhook: async () => ({ ok: false, reason: "bad signature" }) };
    expect(await handlePaymentWebhook(f.c, "", {})).toEqual({ status: 400, body: "rejected: bad signature" });
    expect(await db.order.findUniqueOrThrow({ where: { id: f.orderId } })).toMatchObject({ paymentStatus: "PENDING" });
    expect(await db.paymentEvent.count({ where: { orderId: f.orderId } })).toBe(0);
  });

  it("records a partial refund for a person and keeps the paid world (PayPlus, 2026-11-30)", async () => {
    const f = await fixture(hostedProviderId, "TARGETS_GENERATING", "PAID");
    f.c.payment = verifiedHostedEvent({ orderId: f.orderId, kind: "REFUNDED", providerEventId: "hosted-partial-refund",
      providerPaymentId: `${hostedProviderId}-${f.orderId}`, amountAgorot: 1000, currency: "ILS", raw: {} });
    expect(await handlePaymentWebhook(f.c, "", {})).toEqual({ status: 200, body: "partial refund recorded for a person" });
    expect(await handlePaymentWebhook(f.c, "", {})).toEqual({ status: 200, body: "duplicate event ignored" });
    expect(await db.order.findUniqueOrThrow({ where: { id: f.orderId } })).toMatchObject({ paymentStatus: "PAID", refundedAt: null });
    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).toMatchObject({ status: "TARGETS_GENERATING" });
    expect(await db.auditLog.count({ where: { action: "payment:partial-refund", entityId: f.orderId } })).toBe(1);
  });

  it("does not close a paid world from a refund callback that names the refund's own transaction (PayPlus, 2026-11-30)", async () => {
    const f = await fixture(hostedProviderId, "TARGETS_GENERATING", "PAID");
    f.c.payment = verifiedHostedEvent({ orderId: f.orderId, kind: "REFUNDED", providerEventId: "hosted-own-refund-transaction",
      providerPaymentId: "refund-transaction-uid", amountAgorot: 3900, currency: "ILS", raw: {} });
    expect(await handlePaymentWebhook(f.c, "", {})).toEqual({ status: 200, body: "refund recorded for another sale" });
    expect(await db.order.findUniqueOrThrow({ where: { id: f.orderId } })).toMatchObject({ paymentStatus: "PAID" });
    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).toMatchObject({ status: "TARGETS_GENERATING" });
    expect(await db.auditLog.count({ where: { action: "payment:other-sale-refund", entityId: f.orderId } })).toBe(1);
  });
});

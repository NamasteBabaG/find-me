import { describe, expect, it } from "vitest";
import { paidRetryOrder, productionPaidOrder, verifiedRetryOrder } from "../spend-policy";

type Event = { kind: string; provider: string; providerEventId: string };
const ev = (kind: string, providerEventId: string, provider = "payplus"): Event => ({ kind, provider, providerEventId });
const paid = Object.freeze({ userId: "owner", provider: "payplus", providerPaymentId: "pp-sale-2", paymentStatus: "PAID",
  paidAt: new Date("2026-12-22T10:00:00Z"), refundedAt: null, events: [ev("PAID", "evt-paid")] });
const declined = Object.freeze({ userId: "owner", provider: "payplus", providerPaymentId: "pp-page-1", paymentStatus: "FAILED",
  paidAt: null, refundedAt: null, events: [ev("FAILED", "evt-declined")] });
const cancelled = Object.freeze({ ...declined, providerPaymentId: null, paymentStatus: "CANCELLED", events: [] as Event[] });

describe("productionPaidOrder", () => {
  it("accepts one verified PayPlus sale on its own", () => {
    expect(productionPaidOrder([paid], "owner")).toBe(true);
  });

  it("accepts a declined card followed by a paid order (the order checkout creates after a decline)", () => {
    expect(productionPaidOrder([declined, paid], "owner")).toBe(true);
    expect(productionPaidOrder([paid, declined, cancelled], "owner")).toBe(true);
    // The QA rule still refuses the same history: it is unchanged.
    expect(verifiedRetryOrder([declined, paid], "owner", "payplus")).toBe(false);
  });

  it("refuses a refund anywhere", () => {
    expect(productionPaidOrder([{ ...paid, refundedAt: new Date() }], "owner")).toBe(false);
    expect(productionPaidOrder([{ ...paid, paymentStatus: "REFUNDED" }], "owner")).toBe(false);
    expect(productionPaidOrder([{ ...paid, events: [...paid.events, ev("REFUNDED", "evt-refund")] }], "owner")).toBe(false);
    expect(productionPaidOrder([{ ...declined, refundedAt: new Date() }, paid], "owner")).toBe(false);
    expect(productionPaidOrder([{ ...declined, paymentStatus: "REFUNDED" }, paid], "owner")).toBe(false);
  });

  it("refuses two PAID events on the sale", () => {
    expect(productionPaidOrder([{ ...paid, events: [ev("PAID", "evt-paid"), ev("PAID", "evt-paid-2")] }], "owner")).toBe(false);
    expect(productionPaidOrder([{ ...paid, events: [ev("PAID", "evt-paid"), ev("PAID", "evt-paid")] }], "owner")).toBe(false);
  });

  it("refuses two PAID orders", () => {
    const second = { ...paid, providerPaymentId: "pp-sale-3", events: [ev("PAID", "evt-paid-3")] };
    expect(productionPaidOrder([paid, second], "owner")).toBe(false);
  });

  it("refuses an order that was ever paid and then cancelled or failed", () => {
    for (const ghost of [
      { ...cancelled, paidAt: new Date("2026-12-21T10:00:00Z") },
      { ...cancelled, events: [ev("PAID", "evt-old-paid")] },
      { ...declined, events: [ev("FAILED", "evt-declined"), ev("PAID", "evt-old-paid")] },
      { ...declined, paidAt: new Date("2026-12-21T10:00:00Z") },
    ]) expect(productionPaidOrder([ghost, paid], "owner")).toBe(false);
  });

  it("refuses a pending or otherwise open second order", () => {
    expect(productionPaidOrder([{ ...declined, paymentStatus: "PENDING", events: [] }, paid], "owner")).toBe(false);
  });

  it("refuses the sale without its own verified facts", () => {
    for (const bad of [{ ...paid, userId: "someone-else" }, { ...paid, provider: "mock", events: [ev("PAID", "e", "mock")] },
      { ...paid, providerPaymentId: null }, { ...paid, paidAt: null }, { ...paid, paymentStatus: "PENDING" },
      { ...paid, events: [] }, { ...paid, events: [ev("PAID", "evt-paid", "mock")] }, { ...paid, events: [ev("PAID", " ")] },
      { ...paid, events: [ev("PAID", "evt-paid"), ev("PENDING", "evt-x")] }])
      expect(productionPaidOrder([bad], "owner")).toBe(false);
    expect(productionPaidOrder([paid], null)).toBe(false);
    expect(productionPaidOrder([], "owner")).toBe(false);
  });

  it("refuses a declined order from another owner, another provider or with a reused event id", () => {
    expect(productionPaidOrder([{ ...declined, userId: "other" }, paid], "owner")).toBe(false);
    expect(productionPaidOrder([{ ...declined, provider: "mock", events: [ev("FAILED", "x", "mock")] }, paid], "owner")).toBe(false);
    expect(productionPaidOrder([{ ...declined, events: [ev("FAILED", "evt-paid")] }, paid], "owner")).toBe(false);
    expect(productionPaidOrder([{ ...declined, events: [ev("FAILED", "")] }, paid], "owner")).toBe(false);
  });
});

describe("paidRetryOrder (the paid-order rule by the deployment's retry provider)", () => {
  const mockSale = { ...paid, provider: "mock", providerPaymentId: null, events: [ev("PAID", "evt-mock", "mock")] };
  it("is exactly verifiedRetryOrder for every provider but PayPlus", () => {
    const histories = [[mockSale], [{ ...declined, provider: "mock", events: [ev("FAILED", "m1", "mock")] }, mockSale],
      [{ ...mockSale, refundedAt: new Date() }], [], [paid], [declined, paid]];
    for (const provider of ["mock", "stripe", null] as const) for (const orders of histories) for (const owner of ["owner", null])
      expect(paidRetryOrder(orders, owner, provider)).toBe(verifiedRetryOrder(orders, owner, provider));
  });

  it("is productionPaidOrder for PayPlus, so a declined card then a paid order holds", () => {
    expect(paidRetryOrder([declined, paid], "owner", "payplus")).toBe(true);
    expect(paidRetryOrder([paid], "owner", "payplus")).toBe(true);
    expect(paidRetryOrder([{ ...paid, refundedAt: new Date() }], "owner", "payplus")).toBe(false);
    expect(paidRetryOrder([mockSale], "owner", "payplus")).toBe(false);
    expect(paidRetryOrder([paid], null, "payplus")).toBe(false);
  });
});

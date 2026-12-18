import { describe, expect, it } from "vitest";
import { paidOrderPermitsSpend, spendAllowedFor, underDailyCeiling, verifiedRetryOrder, type SpendOrder } from "../spend-policy";

describe("a verified sale survives a declined attempt or stale FAILED webhook", () => {
  const paid = { providerEventId: "test-sale", provider: "synthetic", kind: "PAID" };
  const failed = { ...paid, kind: "FAILED", providerEventId: "test-declined" };
  const order = { userId: "owner", provider: "synthetic", providerPaymentId: "synthetic-sale",
    paymentStatus: "PAID", paidAt: new Date(), refundedAt: null };
  const eligible = (events: typeof paid[], extra: Partial<SpendOrder> = {}) =>
    verifiedRetryOrder([{ ...order, ...extra, events }], "owner", "synthetic");
  it("requires one verified sale, with only distinct FAILED events on the same provider", () => {
    for (const events of [[paid], [paid, failed], [failed, paid]]) expect(eligible(events)).toBe(true);
    for (const events of [[], [failed], [paid, { ...paid, providerEventId: "other" }], [paid, failed, failed],
      [paid, { ...failed, kind: "REFUNDED" }], [paid, { ...failed, kind: "PENDING" }],
      [paid, { ...failed, provider: "other" }], [paid, { ...failed, providerEventId: "" }]]) expect(eligible(events)).toBe(false);
    for (const extra of [{ refundedAt: new Date() }, { paymentStatus: "PENDING" }, { providerPaymentId: null }, { userId: "other" }])
      expect(eligible([failed, paid], extra)).toBe(false);
  });
});

/**
 * A QA box with a real painter is reachable by anyone with the URL. These pin
 * that only the listed testers can make it spend, and only up to a ceiling.
 */
const qa = { appEnv: "qa" as const, realGeneration: true, testers: ["guy@example.com"] };

describe("who may spend", () => {
  it("lets a listed tester through, whatever the case of the address", () => {
    expect(spendAllowedFor(qa, "Guy@Example.com ")).toBe(true);
  });

  it("stops a stranger, and an order with no address at all", () => {
    expect(spendAllowedFor(qa, "someone@else.com")).toBe(false);
    expect(spendAllowedFor(qa, null)).toBe(false);
  });

  it("does not gate a mock painter, development, or the real shop", () => {
    expect(spendAllowedFor({ ...qa, realGeneration: false }, "anyone@x.com")).toBe(true);
    expect(spendAllowedFor({ ...qa, appEnv: "development" }, "anyone@x.com")).toBe(true);
    expect(spendAllowedFor({ ...qa, appEnv: "production" }, "anyone@x.com")).toBe(true);
  });
});

describe("the launched shop's spend rule (engine-launch/v1)", () => {
  const paid: SpendOrder = { userId: "owner", provider: "synthetic-hosted", providerPaymentId: "sale_synthetic", paymentStatus: "PAID", paidAt: new Date("2026-11-26T10:00:00Z"), refundedAt: null };

  it("lets the owner's confirmed, unrefunded payment for the world spend", () => {
    expect(paidOrderPermitsSpend("owner", [paid])).toBe(true);
  });

  it("refuses without an owner, an order, a confirmed payment, or with someone else's", () => {
    expect(paidOrderPermitsSpend(null, [paid])).toBe(false);
    expect(paidOrderPermitsSpend("owner", [])).toBe(false);
    expect(paidOrderPermitsSpend("owner", [{ ...paid, paymentStatus: "PENDING" }])).toBe(false);
    expect(paidOrderPermitsSpend("owner", [{ ...paid, paidAt: null }])).toBe(false);
    expect(paidOrderPermitsSpend("owner", [{ ...paid, provider: "mock" }])).toBe(false);
    expect(paidOrderPermitsSpend("owner", [{ ...paid, providerPaymentId: null }])).toBe(false);
    expect(paidOrderPermitsSpend("owner", [{ ...paid, userId: "someone-else" }])).toBe(false);
  });

  it("ends with any refund on the world, even beside another paid order", () => {
    expect(paidOrderPermitsSpend("owner", [{ ...paid, refundedAt: new Date() }])).toBe(false);
    expect(paidOrderPermitsSpend("owner", [paid, { ...paid, paymentStatus: "REFUNDED" }])).toBe(false);
  });
});

describe("the daily ceiling", () => {
  it("is off when unset, and stops at the line", () => {
    expect(underDailyCeiling(99_999, 0)).toBe(true);
    expect(underDailyCeiling(99_999, undefined)).toBe(true);
    expect(underDailyCeiling(1999, 2000)).toBe(true);
    expect(underDailyCeiling(2000, 2000)).toBe(false);
  });
});

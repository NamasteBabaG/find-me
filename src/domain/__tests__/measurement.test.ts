import { describe, expect, it } from "vitest";
import {
  costReport, deliveryReport, firstDeliveredAt, funnelReport, furthestStage, FUNNEL_STAGES, handsOffReport, measurementPeriod, spread,
  type AuditFact, type CostFact, type GameFacts, type OrderFact,
} from "../measurement";

/** The report's counting rules on synthetic games. Every time is so many hours before NOW. */
const NOW = new Date("2026-12-20T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
const audit = (action: string, hours: number, admin = false): AuditFact => ({ action, admin, at: ago(hours) });
const order = (extra: Partial<OrderFact> = {}): OrderFact =>
  ({ paidAt: null, refunded: false, pageOpened: false, amountMinor: 14_900, currency: "ILS", ...extra });
const cost = (settled: number, reserved = 0): CostFact => ({ settledMicroUsd: settled, reservedMicroUsd: reserved,
  settledByScope: { identity: 0, sheet: 0, image: settled, judge: 0, repair: 0 }, estimated: true });
const game = (extra: Partial<GameFacts> = {}): GameFacts => ({
  createdAt: ago(300), segments: { purchase: "first", world: "magic", level: "explorers", locale: "he", currency: "ILS" },
  orders: [], audits: [], readyMails: [], readyAt: null, deliveredAt: null, deleted: false, waitingForPhoto: false, played: false, cost: null, ...extra,
});
/** Paid `paid` hours ago, ready and delivered two hours later unless told otherwise. */
const sold = (paid: number, extra: Partial<GameFacts> = {}) => game({ createdAt: ago(paid + 1), orders: [order({ paidAt: ago(paid), pageOpened: true })],
  audits: [audit("local-patch:ready", paid - 2)], readyAt: ago(paid - 2), deliveredAt: ago(paid - 2), cost: cost(3_000_000), ...extra });
const undelivered = { audits: [], readyAt: null, deliveredAt: null };
const stage = (g: GameFacts) => FUNNEL_STAGES[furthestStage(g)];

describe("funnel", () => {
  it("keeps an expired draft at the furthest stage it reached, not at its CANCELLED status", () => {
    const expired = game({ audits: [audit("status:DRAFT->PHOTO_UPLOADED", 290), audit("status:PHOTO_UPLOADED->PHOTO_APPROVED", 289),
      audit("status:PHOTO_APPROVED->CANCELLED", 100)] });
    expect(stage(expired)).toBe("photoApproved");
    const { stages } = funnelReport([expired, game()], NOW);
    expect(stages).toMatchObject({ draftCreated: 2, photoSent: 1, photoApproved: 1, worldChosen: 0 });
  });

  it("counts a game with two orders once at every stage", () => {
    const twice = sold(50, { orders: [order({ pageOpened: true }), order({ paidAt: ago(50), pageOpened: true })] });
    expect(funnelReport([twice], NOW).stages).toMatchObject({ checkoutSent: 1, paymentPageOpened: 1, paid: 1, delivered: 1, played: 0 });
  });

  it("counts a payment page that was opened and later closed", () => {
    expect(stage(game({ orders: [order({ pageOpened: true })] }))).toBe("paymentPageOpened");
    expect(stage(game({ orders: [order()] }))).toBe("checkoutSent");
  });

  it("reads a live-engine game, which has no READY status row, as ready", () => {
    expect(stage(sold(50, { deliveredAt: null, readyAt: null }))).toBe("ready");
  });

  it("counts young unpaid drafts as open, and games whose photo or card was refused", () => {
    const report = funnelReport([game({ createdAt: ago(10) }), game({ createdAt: ago(10), deleted: true }), sold(50),
      game({ audits: [audit("status:PHOTO_UPLOADED->PHOTO_REJECTED", 290), audit("status:PHOTO_UPLOADED->PHOTO_REJECTED", 289),
        audit("status:CHECKOUT_PENDING->PAYMENT_FAILED", 280), audit("photo_paid", 291), audit("photo_paid", 290)] })], NOW);
    expect(report).toMatchObject({ stillOpen: 1, photoRejected: 1, paymentDeclined: 1, photoChecks: 2 });
  });

  it("gives shares only from twenty games", () => {
    const approved = (n: number) => Array.from({ length: n }, (_, i) => i % 2 ? sold(50) : game({ audits: [audit("status:PHOTO_UPLOADED->PHOTO_APPROVED", 200)] }));
    expect(funnelReport(approved(19), NOW).shares.photoApprovedToPaid).toBeNull();
    expect(funnelReport(approved(20), NOW).shares).toEqual({ draftToPhotoApproved: 1, photoApprovedToPaid: 0.5, pageOpenedToPaid: null });
  });
});

describe("cost", () => {
  it("shows unresolved charges apart and an unreadable ledger as unknown, never as zero", () => {
    const report = costReport([sold(50, { cost: cost(4_200_000) }), sold(60, { cost: cost(2_000_000, 1_000_000) }), sold(70, { cost: null })]);
    expect(report).toMatchObject({ settledMicroUsd: 6_200_000, unresolvedMicroUsd: 1_000_000, unresolvedGames: 1, unknownGames: 1,
      aboveTarget: 1, aboveAlert: 0, atCeiling: 0 });
    expect(report.perGameMicroUsd).toEqual({ count: 2, median: 3_100_000, p90: null, max: 4_200_000 });
    expect(costReport([sold(70, { cost: null })]).perDeliveredMicroUsd).toBeNull();
  });

  it("puts failed, refunded and deleted games into the cost of a delivered one, and keeps their money", () => {
    const failed = sold(60, { ...undelivered, cost: cost(5_500_000), orders: [order({ paidAt: ago(60), refunded: true })] });
    const report = costReport([sold(50, { deleted: true }), failed]);
    expect(report.perDeliveredMicroUsd).toBe(8_500_000);
    expect(report.revenue).toEqual({ ILS: 29_800, USD: 0 });
    expect(report.refunded).toEqual({ ILS: 14_900, USD: 0 });
  });

  it("counts a game at the ceiling by its committed money or by the refund made there", () => {
    expect(costReport([sold(50, { cost: cost(5_000_000, 1_000_000) }),
      sold(50, { audits: [audit("local-patch:ceiling-refund", 40)] }), sold(50)]).atCeiling).toBe(2);
  });
});

describe("delivery time", () => {
  it("keeps a deleted game, and shows a waiting one apart with its age", () => {
    const report = deliveryReport([sold(50, { deleted: true, played: true }), sold(30, undelivered),
      sold(40, { ...undelivered, orders: [order({ paidAt: ago(40), refunded: true })] })], NOW);
    expect(report.paidToDeliveredMinutes).toEqual({ count: 1, median: 120, p90: null, max: 120 });
    expect(report).toMatchObject({ waiting: 1, waitingMinutes: { median: 30 * 60 }, delivered: 1, deliveredAndPlayed: 1 });
  });

  it("takes the parent's photo wait out of our own time only", () => {
    const g = sold(50, { deliveredAt: ago(20), audits: [audit("status:AVATAR_GENERATING->NEEDS_NEW_PHOTO", 45),
      audit("status:NEEDS_NEW_PHOTO->PAID", 25), audit("local-patch:ready", 21)] });
    const report = deliveryReport([g], NOW);
    expect(report.paidToDeliveredMinutes.median).toBe(30 * 60);
    expect(report.withoutPhotoWaitMinutes.median).toBe(10 * 60);
    expect(report.paidToReadyMinutes.median).toBe(29 * 60);
    expect(report.readyToDeliveredMinutes.median).toBe(60);
  });

  it("dates a game published again by its first mail, not by the later one", () => {
    const again = sold(50, { audits: [audit("local-patch:ready", 48), audit("local-patch:ready", 10)], readyAt: ago(10), deliveredAt: ago(10),
      readyMails: [ago(48), ago(10)] });
    expect(firstDeliveredAt(again)).toEqual(ago(48));
    expect(deliveryReport([again], NOW).paidToReadyMinutes.median).toBe(120);
  });

  it("does not take a mail that never went out for the first delivery", () => {
    const late = sold(50, { audits: [audit("local-patch:ready", 48)], readyMails: [ago(48)], deliveredAt: ago(30) });
    expect(firstDeliveredAt(late)).toEqual(ago(30));
  });
});

describe("hands-off", () => {
  const classify = (g: GameFacts) => {
    const r = handsOffReport([g], NOW, ago(1000));
    return (["handsOff", "heldThenRecovered", "helpedByPerson", "notDelivered"] as const).filter(k => r[k]);
  };
  const withAudit = (...extra: AuditFact[]) => sold(50, { audits: [audit("local-patch:ready", 48), ...extra] });

  it("puts every game in exactly one class", () => {
    expect(classify(sold(50))).toEqual(["handsOff"]);
    expect(classify(withAudit(audit("production-hold:cleared", 49)))).toEqual(["heldThenRecovered"]);
    expect(classify(withAudit(audit("production-hold:cleared", 49), audit("retry", 49, true)))).toEqual(["helpedByPerson"]);
    expect(classify(sold(50, undelivered))).toEqual(["notDelivered"]);
  });

  it("counts the owner's choice of a drawing as help, although SYSTEM writes it", () => {
    expect(classify(withAudit(audit("local-patch:owner-art-choice-decided/v1", 49)))).toEqual(["helpedByPerson"]);
  });

  it("counts a manual rescue filed after delivery, but no other work done then, before payment, or on links and money", () => {
    expect(classify(withAudit(audit("ops:manual-rescue", 5, true)))).toEqual(["helpedByPerson"]);
    expect(classify(withAudit(audit("target:adjusted", 5, true), audit("retry", 60, true), audit("share-link:rotated", 49, true),
      audit("payment:checked", 49, true)))).toEqual(["handsOff"]);
  });

  it("keeps an undelivered game in the denominator, and leaves the last 48 hours out of it", () => {
    const report = handsOffReport([...Array.from({ length: 19 }, () => sold(50)), sold(72, undelivered), sold(10)], NOW, ago(1000));
    expect(report).toMatchObject({ paid: 21, handsOff: 20, mature: 20, matureHandsOff: 19, share: 0.95, shareIsUpperBound: false });
    expect(report.notDeliveredBy.inProgress).toBe(1);
  });

  it("says why a game was not delivered", () => {
    const report = handsOffReport([sold(50, { ...undelivered, audits: [audit("production-hold:open", 49)] }), sold(50, { ...undelivered, waitingForPhoto: true }),
      sold(50, { ...undelivered, deleted: true }), sold(50, { ...undelivered, orders: [order({ paidAt: ago(50), refunded: true })] })], NOW, null);
    expect(report.notDeliveredBy).toEqual({ held: 1, waitingForPhoto: 1, deleted: 1, refunded: 1, inProgress: 0 });
  });

  it("calls the share an upper bound while a game was paid for before rescues were recorded", () => {
    expect(handsOffReport([sold(50)], NOW, null).shareIsUpperBound).toBe(true);
    expect(handsOffReport([sold(50)], NOW, ago(49)).shareIsUpperBound).toBe(true);
    expect(handsOffReport([sold(50)], NOW, ago(51)).shareIsUpperBound).toBe(false);
  });
});

describe("a period", () => {
  it("counts the funnel by the draft's day and sales by the payment's day, and leaves out games made without a sale", () => {
    const old = sold(20, { createdAt: ago(400) });
    const trial = game({ createdAt: ago(20), readyAt: ago(19), deliveredAt: ago(19) });
    const period = measurementPeriod({ games: [old, trial, game({ createdAt: ago(20), segments: { ...old.segments, world: "none" } })], since: ago(168), now: NOW, rescuesRecordedSince: null });
    expect(period.funnel.stages.draftCreated).toBe(1);
    expect(period.handsOff.paid).toBe(1);
    expect(period.segments.world!.none!.funnel.stages.draftCreated).toBe(1);
    expect(period.segments.world!.magic!.handsOff.paid).toBe(1);
  });

  it("gives a P90 only from twenty values", () => {
    expect(spread([3, 1, 2]).median).toBe(2);
    expect(spread(Array.from({ length: 19 }, (_, i) => i + 1)).p90).toBeNull();
    expect(spread(Array.from({ length: 20 }, (_, i) => i + 1))).toEqual({ count: 20, median: 11, p90: 18, max: 20 });
    expect(spread([])).toEqual({ count: 0, median: null, p90: null, max: null });
  });
});

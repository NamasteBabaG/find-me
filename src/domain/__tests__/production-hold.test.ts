import { describe, expect, it } from "vitest";
import { PRODUCTION_PARK_GRACE_MS, PRODUCTION_PUBLICATION_GRACE_MS, PROVIDER_CAPACITY_NOTICE_MS, READY_MAIL_ALERT_AFTER, productionHolds,
  type ProductionWorldObservation } from "../generation/production-hold";
import { QA_PLANNER_FAULT, QA_PLANNER_NO_PATH } from "../generation/qa-generation-watch";

const now = Date.UTC(2026, 11, 22, 12);
const base: ProductionWorldObservation = { now, authorityLive: true, status: "TARGETS_GENERATING", lastError: null,
  paid: true, refunded: false, deleted: false,
  job: { status: "RUNNING", currentStep: "local-patch", updatedAt: now }, paintedAt: null, publicationRefusal: null,
  ledger: { pending: 0, unknown: 0, conflicts: 0, judgeOpen: 0 }, readyMail: null };
const holds = (over: Partial<ProductionWorldObservation>) => productionHolds({ ...base, ...over });

describe("production holds (image26-production/v1, enrollment step 9)", () => {
  it("names no hold for a world that is working, unpaid, refunded, deleted or delivered", () => {
    expect(holds({})).toEqual([]);
    for (const over of [{ paid: false }, { refunded: true }, { deleted: true }, { status: "DELIVERED" }, { status: "REFUNDED" }])
      expect(holds({ ...over, authorityLive: false })).toEqual([]);
  });

  it("reports a prolonged provider wait even while the production job stays queued", () => {
    const queued = { status: "QUEUED", currentStep: "local-patch", updatedAt: now };
    const since = now - PROVIDER_CAPACITY_NOTICE_MS;
    expect(holds({ job: queued, providerWaitSince: since + 1 })).toEqual([]);
    expect(holds({ job: queued, providerWaitSince: since, ledger: { pending: 1, unknown: 0, conflicts: 0, judgeOpen: 1 } }))
      .toEqual([{ reason: "provider-capacity-wait", detail: "still-queued" }]);
    expect(holds({ status: "AVATAR_GENERATING", job: queued, providerWaitSince: since }))
      .toEqual([{ reason: "provider-capacity-wait", detail: "still-queued" }]);
    expect(holds({ status: "DELIVERED", providerWaitSince: since })).toEqual([]);
  });

  it("holds a world whose enrolled authority does not hold, at any stage before delivery", () => {
    for (const status of ["PAID", "AVATAR_GENERATING", "TARGETS_GENERATING", "READY"])
      expect(holds({ status, authorityLive: false })).toEqual([{ reason: "production-authority-not-live", detail: "authority" }]);
  });

  it("holds a planner stop as NO_PATH or FAULT, without waiting", () => {
    expect(holds({ job: { status: "FAILED", currentStep: QA_PLANNER_NO_PATH, updatedAt: now } }))
      .toEqual([{ reason: "planner-stop", detail: "NO_PATH" }]);
    expect(holds({ job: { status: "FAILED", currentStep: QA_PLANNER_FAULT, updatedAt: now } }))
      .toEqual([{ reason: "planner-stop", detail: "FAULT" }]);
  });

  it("names the identity hold by its code only, and any other stop by the world's status", () => {
    expect(holds({ status: "MANUAL_REVIEW", lastError: "board-wizard: identity-new-photo-needed; retained evidence requires reconciliation" }))
      .toEqual([{ reason: "identity-held", detail: "identity-new-photo-needed" }]);
    expect(holds({ status: "MANUAL_REVIEW", lastError: "board-wizard: identity-attempt-limit; retained" }))
      .toEqual([{ reason: "identity-held", detail: "identity-attempt-limit" }]);
    // Free text of an engine error never becomes the detail.
    expect(holds({ status: "MANUAL_REVIEW", lastError: "local-patch: 3 appearances require review; a name" }))
      .toEqual([{ reason: "world-stopped", detail: "MANUAL_REVIEW" }]);
    expect(holds({ status: "GENERATION_FAILED" })).toEqual([{ reason: "world-stopped", detail: "GENERATION_FAILED" }]);
  });

  it("holds a parked job that no production lane served for the grace period, by its step", () => {
    const parked = (age: number) => holds({ job: { status: "FAILED", currentStep: "local-patch:needs-release", updatedAt: now - age } });
    expect(parked(PRODUCTION_PARK_GRACE_MS - 1)).toEqual([]);
    expect(parked(PRODUCTION_PARK_GRACE_MS)).toEqual([{ reason: "recovery-lane-unavailable", detail: "local-patch:needs-release" }]);
  });

  it("holds a painted world whose publication is refused, after the grace period, naming the refusal", () => {
    const painted = (refusal: string, age = PRODUCTION_PUBLICATION_GRACE_MS) => holds({ paintedAt: now - age, publicationRefusal: refusal,
      ledger: { pending: 1, unknown: 2, conflicts: 0, judgeOpen: 0 } });
    expect(painted("photo", PRODUCTION_PUBLICATION_GRACE_MS - 1)).toEqual([]);
    expect(painted("photo")).toEqual([{ reason: "publication-refused", detail: "photo" }]);
    expect(painted("ledger-unresolved")).toEqual([{ reason: "ledger-unresolved", detail: "pending=1 unknown=2 conflicts=0" }]);
    // The authority has its own hold; a refusal for it is not named twice.
    expect(holds({ authorityLive: false, paintedAt: now - PRODUCTION_PUBLICATION_GRACE_MS, publicationRefusal: "authority" }))
      .toEqual([{ reason: "production-authority-not-live", detail: "authority" }]);
  });

  it("holds a published world whose ready mail is refused or retried, after the count", () => {
    const ready = (attempts: number, refusals: number) => holds({ status: "READY", readyMail: { attempts, refusals } });
    expect(ready(1, READY_MAIL_ALERT_AFTER - 1)).toEqual([]);
    expect(ready(0, READY_MAIL_ALERT_AFTER)).toEqual([{ reason: "ready-mail-retrying", detail: "attempts=0 refusals=3" }]);
    expect(ready(2, 0)).toEqual([{ reason: "ready-mail-retrying", detail: "attempts=2 refusals=0" }]);
  });

  it("adds the submitted reviews of a held world, and only of a held one", () => {
    const ledger = { pending: 2, unknown: 0, conflicts: 0, judgeOpen: 2 };
    expect(holds({ ledger })).toEqual([]);
    expect(holds({ ledger, authorityLive: false })).toEqual([{ reason: "production-authority-not-live", detail: "authority" },
      { reason: "reviews-in-held-world", detail: "judge=2" }]);
  });
});

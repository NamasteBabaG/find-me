import { QA_PLANNER_FAULT, QA_PLANNER_NO_PATH } from "./qa-generation-watch";

/**
 * image26-production/v1 (enrollment step 9): why a paid production world of the new engine is not moving on its own.
 * A production world must never stall silently: each reason here is recorded as a hold and told to the alerts inbox,
 * once per hold episode. Pure: the watch reads the world, this names its holds. A detail is a code, a step name or a
 * count, never an engine's free text, a name or an address.
 */
export const PRODUCTION_HOLD_VERSION = "production-hold/v1" as const;

export const PRODUCTION_HOLD_REASONS = [
  /** The enrolled authority does not hold here (grant withdrawn, not PayPlus, not durable storage, generation off). */
  "production-authority-not-live",
  /** The planner parked the world: local-patch:planner-no-path or local-patch:planner-fault. */
  "planner-stop",
  /** The identity stage parked the world in MANUAL_REVIEW (the soft review's four sheets, a new photo needed, ...). */
  "identity-held",
  /** Any other MANUAL_REVIEW or GENERATION_FAILED. */
  "world-stopped",
  /** A parked job no production lane served: its recovery lane is QA-only, or there is none. */
  "recovery-lane-unavailable",
  /** An operator-only alert for a long, active provider capacity wait. */
  "provider-capacity-wait",
  /** All 27 appearances are reviewed, and publication is refused (photo, order, selection, ...). */
  "publication-refused",
  /** All 27 appearances are reviewed, and the ledger still has an unresolved request. No isolated-failure allowance. */
  "ledger-unresolved",
  /** The world is published, and its ready mail keeps being refused or retried. */
  "ready-mail-retrying",
  /** The parent's deletion of the world failed. Recorded where it happens; the watch never clears it. */
  "deletion-failed",
  /** Submitted reviews are waiting in a world held for any reason above. */
  "reviews-in-held-world",
] as const;
export type ProductionHoldReason = typeof PRODUCTION_HOLD_REASONS[number];
export type ProductionHold = Readonly<{ reason: ProductionHoldReason; detail: string }>;

/** Holds recorded at the place they happen, not observed by the watch. */
export const EVENT_HOLD_REASONS: ReadonlySet<ProductionHoldReason> = new Set<ProductionHoldReason>(["deletion-failed"]);

/** A parked job is a hold only when no lane touched it for this long (a production lane wakes within minutes). */
export const PRODUCTION_PARK_GRACE_MS = 30 * 60_000;
export const PROVIDER_CAPACITY_NOTICE_MS = 20 * 60_000;
/** A painted world normally publishes on its next turn; a refusal is a hold only after this long. */
export const PRODUCTION_PUBLICATION_GRACE_MS = 15 * 60_000;
/** The ready mail is a hold after this many refusals at its boundary (each one releases and retries silently). */
export const READY_MAIL_ALERT_AFTER = 3;
/** ... or once it was attempted this many times (a transport failure and its retry). */
export const READY_MAIL_RETRY_ATTEMPTS = 2;

const IDENTITY_HOLDS = ["unresolved-identity", "identity-enrollment-failed", "identity-style-review-required",
  "identity-attempt-limit", "identity-new-photo-needed"] as const;
const FINISHED = ["DELIVERED", "DELETED", "REFUNDED", "CANCELLED"];
/** The holds under which nothing collects a submitted review. */
const STALLING: ReadonlySet<ProductionHoldReason> = new Set<ProductionHoldReason>(["production-authority-not-live", "planner-stop",
  "identity-held", "world-stopped", "recovery-lane-unavailable", "publication-refused", "ledger-unresolved"]);

/** The parent is told once that a paid world is late, whatever the reason. Well above the time a smooth world takes. */
export const PARENT_DELAY_OVERDUE_MS = 90 * 60_000;
/** Paid and still being made. A finished world waits for its ready mail; a new-photo request has its own message. */
export const PARENT_WAITING_STATUSES = ["PAID", "AVATAR_GENERATING", "TARGETS_GENERATING", "SCENES_COMPOSING", "QA_PENDING",
  "NEEDS_REGENERATION", "MANUAL_REVIEW", "GENERATION_FAILED"];
export const parentDelayOverdue = (game: Readonly<{ status: string; lastError: string | null }>, paidAt: number, now: number) =>
  PARENT_WAITING_STATUSES.includes(game.status) && !game.lastError?.includes("identity-new-photo-needed") &&
  now - paidAt >= PARENT_DELAY_OVERDUE_MS;

export type ProductionWorldObservation = Readonly<{
  now: number;
  /** When the payment was confirmed; only the parent's delay mail reads it. */
  paidAt?: number | null;
  /** The enrolled authority holds on this runtime, with no QA trial here. */
  authorityLive: boolean;
  status: string;
  /** The game's own lastError: read only for an identity hold code, never copied. */
  lastError: string | null;
  paid: boolean;
  refunded: boolean;
  deleted: boolean;
  job: Readonly<{ status: string; currentStep: string | null; updatedAt: number }> | null;
  /** When the last of the 27 appearances became reviewed and acceptable; null while any is not. */
  paintedAt: number | null;
  providerWaitSince?: number | null;
  providerWaitDetail?: string;
  /** The production publication refusal code for a painted world; null when it would publish. */
  publicationRefusal: string | null;
  ledger: Readonly<{ pending: number; unknown: number; conflicts: number; judgeOpen: number }> | null;
  /** A published world's ready notice: attempts made, refusals at its boundary. */
  readyMail: Readonly<{ attempts: number; refusals: number }> | null;
}>;

/** The holds a production world is under now. Empty for a world that moves, or that is unpaid or finished. */
export function productionHolds(o: ProductionWorldObservation): ProductionHold[] {
  if (!o.paid || o.refunded || o.deleted || FINISHED.includes(o.status)) return [];
  const holds: ProductionHold[] = [];
  const add = (reason: ProductionHoldReason, detail: string) => holds.push({ reason, detail });
  if (!o.authorityLive) add("production-authority-not-live", "authority");
  const job = o.job, failed = job?.status === "FAILED";
  const planner = failed && (job.currentStep === QA_PLANNER_NO_PATH || job.currentStep === QA_PLANNER_FAULT);
  if (planner) add("planner-stop", job!.currentStep === QA_PLANNER_NO_PATH ? "NO_PATH" : "FAULT");
  if (o.status === "MANUAL_REVIEW") {
    const identity = IDENTITY_HOLDS.find(code => o.lastError === `board-wizard: ${code}` || o.lastError?.startsWith(`board-wizard: ${code};`));
    if (identity) add("identity-held", identity);
    else add("world-stopped", "MANUAL_REVIEW");
  } else if (o.status === "GENERATION_FAILED") add("world-stopped", "GENERATION_FAILED");
  if (failed && !planner && o.status === "TARGETS_GENERATING" && o.now - job.updatedAt >= PRODUCTION_PARK_GRACE_MS)
    add("recovery-lane-unavailable", job.currentStep ?? "none");
  if ((o.status === "AVATAR_GENERATING" || o.status === "TARGETS_GENERATING") &&
      o.providerWaitSince != null && o.now - o.providerWaitSince >= PROVIDER_CAPACITY_NOTICE_MS)
    add("provider-capacity-wait", o.providerWaitDetail ?? "still-queued");
  if (o.status === "TARGETS_GENERATING" && o.paintedAt !== null && o.now - o.paintedAt >= PRODUCTION_PUBLICATION_GRACE_MS &&
      o.publicationRefusal && o.publicationRefusal !== "authority") {
    if (o.publicationRefusal === "ledger-unresolved")
      add("ledger-unresolved", `pending=${o.ledger?.pending ?? 0} unknown=${o.ledger?.unknown ?? 0} conflicts=${o.ledger?.conflicts ?? 0}`);
    else add("publication-refused", o.publicationRefusal);
  }
  if (o.status === "READY" && o.readyMail &&
      (o.readyMail.refusals >= READY_MAIL_ALERT_AFTER || o.readyMail.attempts >= READY_MAIL_RETRY_ATTEMPTS))
    add("ready-mail-retrying", `attempts=${o.readyMail.attempts} refusals=${o.readyMail.refusals}`);
  if ((o.ledger?.judgeOpen ?? 0) > 0 && holds.some(hold => STALLING.has(hold.reason)))
    add("reviews-in-held-world", `judge=${o.ledger!.judgeOpen}`);
  return holds;
}

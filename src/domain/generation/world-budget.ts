import { OVERLOAD_CONTINUATION, OVERLOAD_WORLD_BOUND, DEFAULT_OVERLOAD, DEFAULT_OVERLOAD_AFTER_FLEX, isDefaultOverload, failedFlexOverload } from "./review-overload";

/**
 * Request-level world budget. No HTTP, database adapter, retries or cancellation.
 * All amounts are integer micro-USD: 1 USD = 1,000,000 micro-USD.
 *
 * This is NOT a production atomicity claim. An adapter must implement the
 * serializable/durable transaction contract below before callers may rely on it.
 */
import { registeredInterruptionKey } from "../scene/local-patch-image-request";
import { interruptedLocalPatchReviewRequest } from "../scene/local-patch-review-request";
import { DUAL_REVIEW_RESERVES_MICRO_USD } from "./dual-review-reserve";
import { laterPaintingKey, OWNER_IMAGE_INTERRUPTION_LIMIT, OWNER_IMAGE_INTERRUPTION_POLICY } from "./owner-image-interruption";
import { KINGDOM_IMAGE_INTERRUPTION_LIMIT, KINGDOM_IMAGE_INTERRUPTION_MAX_ATTEMPT, KINGDOM_IMAGE_INTERRUPTION_POLICY } from "./kingdom-image-interruption";
export const WORLD_BUDGET_CAP_MICRO_USD = 5_000_000;
/** Six dollars requires a trusted per-world QA authorization resolver; default remains five. */
/** 12_000_000: the named QA pilot completion ceiling (qa-world-budget-policy.ts), one world only. */
export type WorldBudgetCapMicroUsd = typeof WORLD_BUDGET_CAP_MICRO_USD | 6_000_000 | 7_000_000 | 8_000_000 | 10_000_000 | 12_000_000;
export const WORLD_BUDGET_SCOPES = ["identity", "sheet", "image", "judge", "repair"] as const;
export type WorldBudgetScope = typeof WORLD_BUDGET_SCOPES[number];
export type BudgetJson = null | boolean | number | string | readonly BudgetJson[] | { readonly [key: string]: BudgetJson };

export interface WorldChargeEvidence {
  /** Provider AND billing account/project namespace; never a credential. */
  providerNamespace: string;
  providerRequestId: string;
  /** Stable receipt/usage hash, not a new random ID on each reconciliation. */
  usageId: string;
  rawUsage: BudgetJson;
  model: string;
  amountMicroUsd: number;
  /** An upper estimate is retained as an estimate, not presented as an invoice. */
  costBasis: "provider-billed" | "conservative-upper-estimate";
}

export interface WorldReservationInput {
  /** One key per HTTP attempt, reused after a crash; never one key per atlas cell. */
  requestKey: string;
  scope: WorldBudgetScope;
  /** Pins the actual operation: model/settings, prompt and input identities. */
  operationFingerprint: string;
  reserveMicroUsd: number;
}

/** A second key for a charge already settled under `canonicalRequestKey`. */
export interface WorldLinkInput extends WorldReservationInput {
  canonicalRequestKey: string;
}

interface RequestBase extends WorldReservationInput {
  origin: "reserved" | "imported";
  unknownReasons: readonly string[];
  /** Conflicting external evidence is retained and holds the world for reconciliation. */
  conflicts: readonly { reason: string; evidence: WorldChargeEvidence }[];
}

export type WorldBudgetRequest = RequestBase & (
  | { state: "pending" | "unknown" }
  | { state: "settled"; evidence: WorldChargeEvidence }
  | { state: "linked"; evidence: WorldChargeEvidence; canonicalRequestKey: string }
);

/** An operator's explicit permission to continue while retaining one unknown
 * reservation in full. This is NOT provider usage, settlement or retry proof. */
export interface WorldUnknownContinuationApproval extends WorldReservationInput {
  version: "world-unknown-continuation/v1";
  worldId: string;
  approvalId: string;
  unknownReasons: readonly string[];
  operatorId: string;
  authorizationSha256: string;
  authorizedAt: string;
}
export type WorldUnknownContinuationInput = Omit<WorldUnknownContinuationApproval, "version" | "worldId">;
/** Software policy, not an operator approval or a provider receipt. The unknown
 * reservation remains counted in full; only a different request may proceed. */
export interface WorldAutomaticImageRecovery extends WorldReservationInput {
  version: "world-automatic-image-recovery/v1";
  worldId: string; approvalId: string; unknownReasons: readonly string[];
  /** kingdom-image-interruption/v1 is the kingdom-generation/v6 policy: no hide count, attempts 1-2, the ceiling binds. */
  policyId: "local-patch-image-interruption/v1" | typeof KINGDOM_IMAGE_INTERRUPTION_POLICY | typeof OWNER_IMAGE_INTERRUPTION_POLICY;
  authorizationSha256: string; authorizedAt: string;
}
export interface WorldAutomaticReviewRecovery extends WorldReservationInput {
  version: "world-automatic-review-recovery/v1";
  worldId: string; approvalId: string; unknownReasons: readonly string[];
  policyId: "local-patch-review-interruption/v1";
  authorizationSha256: string; authorizedAt: string;
}
/**
 * The same software policy as v1, for a world explicitly enrolled in it
 * (`local-patch-subject-upgrade/v1`): v1 records keep their exact two-per-world
 * bound and are never rewritten. A v2 record may continue a further interrupted
 * review with its whole reservation still counted, at most
 * `WORLD_AUTOMATIC_REVIEW_RECOVERY_V2_LIMIT` per world, never for a key a v1 record
 * already continued. The enrollment check is the trusted resolver's; this ledger
 * enforces the bound, the binding and the cap.
 */
export interface WorldAutomaticReviewRecoveryV2 extends WorldReservationInput {
  version: "world-automatic-review-recovery/v2";
  worldId: string; approvalId: string; unknownReasons: readonly string[];
  policyId: "local-patch-review-interruption/v2";
  authorizationSha256: string; authorizedAt: string;
}
export const WORLD_AUTOMATIC_REVIEW_RECOVERY_V2_LIMIT = 4;
/** Distinct interrupted reviews the v1 policy continues per world. */
export const WORLD_AUTOMATIC_REVIEW_RECOVERY_V1_LIMIT = 2;
/**
 * local-patch-review-interruption/v3 (20 October 2026), only for a world pinned to local-patch-lean-review-recovery/v1,
 * once its v1 and v2 records are spent: a further interrupted review may be continued, with its whole reservation still
 * counted, never for a key an earlier record continued. Its bound is not this count alone: the trusted resolver admits
 * only a failure whose recorded kind may be asked again (lean-review-recovery.ts), within a per-image bound, and every
 * new question still reserves under the world's ceiling with each unknown counted in full. This ledger enforces the
 * count, the binding and the cap; v1 and v2 records keep their own bounds and are never rewritten.
 */
export interface WorldAutomaticReviewRecoveryV3 extends WorldReservationInput {
  version: "world-automatic-review-recovery/v3";
  worldId: string; approvalId: string; unknownReasons: readonly string[];
  policyId: "local-patch-review-interruption/v3";
  authorizationSha256: string; authorizedAt: string;
}
export const WORLD_AUTOMATIC_REVIEW_RECOVERY_V3_LIMIT = 12;
/** Separately authorized capacity recovery; all earlier bounds and records remain exact. */
export interface WorldAutomaticReviewRecoveryV4 extends WorldReservationInput {
  version: "world-automatic-review-recovery/v4";
  worldId: string; approvalId: string; unknownReasons: readonly string[];
  policyId: "local-patch-review-interruption/v4";
  grantSha256: string; authorizationSha256: string; authorizedAt: string;
}
export const WORLD_AUTOMATIC_REVIEW_RECOVERY_V4_LIMIT = 32;
/** LOW keeps one retry. MEDIUM can also continue a proven first Default interruption after Flex. */
export interface WorldAutomaticReviewRecoveryV5 extends WorldReservationInput {
  version: "world-automatic-review-recovery/v5";
  worldId: string; approvalId: string; unknownReasons: readonly string[];
  policyId: "single-sol-low-transport-recovery/v1" | "single-sol-medium-transport-recovery/v1" | typeof OVERLOAD_CONTINUATION
    | typeof DEFAULT_OVERLOAD | typeof DEFAULT_OVERLOAD_AFTER_FLEX;
  grantSha256: string; variantId: string; imageSha256: string; authorizationSha256: string; authorizedAt: string;
  completionGrantSha256?: string;
  /** A known, settled first Flex failure has no unknown-charge approval. */
  settledFlexRequestKey?: string;
}
export const WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT = 5;
export type WorldAutomaticReviewRecoveryV5Input = Omit<WorldAutomaticReviewRecoveryV5, "version" | "worldId">;
export type WorldContinuationRecord = WorldUnknownContinuationApproval | WorldAutomaticImageRecovery | WorldAutomaticReviewRecovery
  | WorldAutomaticReviewRecoveryV2 | WorldAutomaticReviewRecoveryV3 | WorldAutomaticReviewRecoveryV4 | WorldAutomaticReviewRecoveryV5;
export type WorldAutomaticImageRecoveryInput = Omit<WorldAutomaticImageRecovery, "version" | "worldId">;
export type WorldAutomaticReviewRecoveryInput = Omit<WorldAutomaticReviewRecovery, "version" | "worldId">;
export type WorldAutomaticReviewRecoveryV2Input = Omit<WorldAutomaticReviewRecoveryV2, "version" | "worldId">;
export type WorldAutomaticReviewRecoveryV3Input = Omit<WorldAutomaticReviewRecoveryV3, "version" | "worldId">;
export type WorldAutomaticReviewRecoveryV4Input = Omit<WorldAutomaticReviewRecoveryV4, "version" | "worldId">;
export interface WorldBudgetOptions {
  /** Trusted composition root resolves immutable world authority inside each transaction.
   * Snapshot/caller JSON cannot raise the cap; absence preserves historical five dollars. */
  resolveCapMicroUsd?: (worldId: string) => Promise<WorldBudgetCapMicroUsd>;
  /** A trusted, request-specific resolver may admit new capacity against exact
   * historical unknown charges in the transaction snapshot. Existing keys
   * always follow their original idempotent path. */
  resolveReservationPolicy?: (snapshot: WorldBudgetSnapshot, request: Readonly<WorldReservationInput>) => Promise<{
    capMicroUsd: WorldBudgetCapMicroUsd;
    reservationCapMicroUsd: number;
    countedUnknownRequestKeys: ReadonlySet<string>;
  }>;
  /** Trusted operator entrypoint supplies this verifier after authenticating the
   * actor/grant. A JSON caller's self-asserted role is not authorization. */
  authorizeUnknownContinuation?: (approval: Readonly<WorldUnknownContinuationApproval>) => Promise<boolean>;
  authorizeAutomaticImageRecovery?: (recovery: Readonly<WorldAutomaticImageRecovery>) => Promise<boolean>;
  authorizeAutomaticReviewRecovery?: (recovery: Readonly<WorldAutomaticReviewRecovery>) => Promise<boolean>;
  /** Supplied only by the enrolled world's recovery; absence refuses every v2 record. */
  authorizeAutomaticReviewRecoveryV2?: (recovery: Readonly<WorldAutomaticReviewRecoveryV2>) => Promise<boolean>;
  /** Supplied only by a lean world's recovery; absence refuses every v3 record. */
  authorizeAutomaticReviewRecoveryV3?: (recovery: Readonly<WorldAutomaticReviewRecoveryV3>) => Promise<boolean>;
  /** Only the exact explicitly granted capacity policy may supply this verifier. */
  authorizeAutomaticReviewRecoveryV4?: (recovery: Readonly<WorldAutomaticReviewRecoveryV4>) => Promise<boolean>;
  authorizeAutomaticReviewRecoveryV5?: (recovery: Readonly<WorldAutomaticReviewRecoveryV5>) => Promise<boolean>;
}

export interface WorldBudgetSnapshot {
  worldId: string;
  requests: readonly WorldBudgetRequest[];
  unknownContinuationApprovals?: readonly WorldContinuationRecord[];
}

export interface WorldBudgetTransaction {
  /** Complete, isolated snapshot for this world at transaction start. */
  readonly snapshot: WorldBudgetSnapshot;
  createRequest(request: WorldBudgetRequest): Promise<void>;
  updateRequest(requestKey: string, request: WorldBudgetRequest): Promise<void>;
  /** Optional for historical/read-only adapters; missing support fails closed. */
  appendUnknownContinuationApproval?(approval: WorldContinuationRecord): Promise<void>;
}

export interface WorldBudgetRepository {
  /**
   * MUST serialize all transactions for one world, across processes/workers,
   * including phantom inserts, imports and settlements; commit every write
   * durably before resolving, and roll back all writes when the callback throws.
   * An empty world has an empty snapshot, created inside this same transaction.
   * Enforce unique (worldId, requestKey) and one canonical settled charge per
   * (worldId, providerNamespace, providerRequestId). "linked" rows are aliases.
   *
   * Callback replay after serialization failure is allowed: it performs no HTTP.
   * Process-local mutexes or read/write JSON files are NOT sufficient adapters.
   */
  transactWorld<T>(worldId: string, work: (tx: WorldBudgetTransaction) => Promise<T>): Promise<T>;
}

export type WorldBudgetErrorCode = "invalid_input" | "invalid_snapshot" | "arithmetic_overflow" | "key_conflict" | "request_missing" | "world_held" | "cap_exceeded" | "evidence_conflict";
export class WorldBudgetError extends Error {
  constructor(readonly code: WorldBudgetErrorCode, message: string,
    readonly refusedReservation?: WorldReservationInput & { worldId: string }) { super(message); this.name = "WorldBudgetError"; }
}

export interface WorldBudgetAudit {
  worldId: string;
  capMicroUsd: number;
  settledMicroUsd: number;
  /** Includes every pending AND unknown reservation, without expiration. */
  reservedMicroUsd: number;
  committedMicroUsd: number;
  remainingMicroUsd: number;
  overCapMicroUsd: number;
  held: boolean;
  canReserve: boolean;
  state: "open" | "held" | "exhausted";
  pendingRequestKeys: string[];
  unknownRequestKeys: string[];
  overrunRequestKeys: string[];
  conflictRequestKeys: string[];
  linkedRequestKeys: string[];
  byScope: Record<WorldBudgetScope, { settledMicroUsd: number; reservedMicroUsd: number }>;
}

const IMPORT_PREFIX = "@import/";
const fail = (code: WorldBudgetErrorCode, message: string): never => { throw new WorldBudgetError(code, message); };
function nonempty(value: string, label: string) {
  if (typeof value !== "string" || !value.trim()) fail("invalid_input", `${label} must be a nonempty string`);
}
function money(value: number, label: string, allowZero = true) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) fail("invalid_input", `${label} must be a ${allowZero ? "nonnegative" : "positive"} safe integer in micro-USD`);
}
function add(a: number, b: number) {
  const value = a + b;
  if (!Number.isSafeInteger(value)) fail("arithmetic_overflow", "Budget arithmetic exceeds safe integer precision; reconcile persisted request evidence before continuing");
  return value;
}
function scope(value: WorldBudgetScope) {
  if (!(WORLD_BUDGET_SCOPES as readonly string[]).includes(value)) fail("invalid_input", "Unknown budget scope");
}
/** Canonical JSON also rejects NaN, undefined, cyclic or non-JSON usage evidence. */
function json(value: BudgetJson, seen = new Set<object>()): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== "object" || value === null || seen.has(value)) return fail("invalid_input", "Usage evidence must be finite, acyclic JSON");
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return fail("invalid_input", "Usage evidence must be plain JSON");
  // An own `__proto__` key survives JSON.parse and then does NOT survive being
  // rebuilt by anything that assigns keys - a schema parser, an object spread -
  // so the same receipt canonicalises differently on either side of a write.
  // It is also a prototype-pollution shape no provider returns. Refused, rather
  // than quietly settling a bill that is not the one that arrived.
  if (!Array.isArray(value) && ["__proto__", "constructor", "prototype"].some(key => Object.hasOwn(value, key))) {
    return fail("invalid_input", "Usage evidence must not carry prototype keys; it would not survive being stored and read back");
  }
  seen.add(value);
  const result = Array.isArray(value)
    ? `[${value.map(item => json(item, seen)).join(",")}]`
    : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${json((value as { [key: string]: BudgetJson })[key]!, seen)}`).join(",")}}`;
  seen.delete(value);
  return result;
}
function evidence(value: WorldChargeEvidence) {
  nonempty(value.providerNamespace, "providerNamespace"); nonempty(value.providerRequestId, "providerRequestId");
  nonempty(value.usageId, "usageId"); nonempty(value.model, "model"); money(value.amountMicroUsd, "amountMicroUsd");
  if (value.costBasis !== "provider-billed" && value.costBasis !== "conservative-upper-estimate") fail("invalid_input", "An explicit cost basis is required");
  if (value.rawUsage === null || typeof value.rawUsage !== "object" || Array.isArray(value.rawUsage) || Object.keys(value.rawUsage).length === 0) fail("invalid_input", "Nonempty raw usage evidence is required to settle; otherwise mark unknown");
  json(value.rawUsage);
}
/**
 * The ledger's own rule for "could this bill ever be recorded", exported for the
 * same reason `sameChargeEvidence` is: a second, looser copy elsewhere is the
 * same bug twice.
 *
 * Anywhere that KEEPS a bill to settle later has to refuse now what settlement
 * would refuse then - otherwise the refusal arrives after the money has moved,
 * which is exactly what a missing cost basis did to every judgement on the
 * local-patch route.
 */
export function validateChargeEvidence(value: WorldChargeEvidence): void { evidence(value); }

/**
 * The receipt as this ledger will hold it: exactly the declared fields, with
 * usage put through the canonical form both sides read it back through.
 *
 * A receipt is whatever an adapter hands over, and that has twice been a wider
 * object than the contract - an extra `quality`, a usage map with keys that do
 * not survive serialisation. The ledger ignored the extras and the durable
 * store refused them, so one paid answer was lost and another settled a bill
 * that was not the one that arrived. Canonicalising ONCE, before anything is
 * retained or settled, is what makes those two sides agree by construction.
 *
 * Nothing is invented and nothing outside the contract is kept: an adapter that
 * wants to record its own settings records them in its own diagnostics, not in
 * the bill.
 */
export function canonicalChargeEvidence(value: WorldChargeEvidence): WorldChargeEvidence {
  evidence(value);
  return {
    providerNamespace: value.providerNamespace,
    providerRequestId: value.providerRequestId,
    usageId: value.usageId,
    rawUsage: JSON.parse(json(value.rawUsage)) as BudgetJson,
    model: value.model,
    amountMicroUsd: value.amountMicroUsd,
    costBasis: value.costBasis,
  };
}
function chargeIdentity(value: WorldChargeEvidence) { return JSON.stringify([value.providerNamespace, value.providerRequestId]); }
/**
 * The ONE rule for "is this the same charge": every field, compared canonically
 * so key order cannot change the answer.
 *
 * Exported because a second, looser definition elsewhere is the same bug twice.
 * A replay that compared only the receipt ids would accept a retained bill
 * carrying a different amount and a different model - a conflict this ledger
 * already refuses at `settle`.
 */
export function sameChargeEvidence(a: WorldChargeEvidence, b: WorldChargeEvidence) { return json(a as unknown as BudgetJson) === json(b as unknown as BudgetJson); }
const sameEvidence = sameChargeEvidence;
function snapshotWith(snapshot: WorldBudgetSnapshot, request: WorldBudgetRequest): WorldBudgetSnapshot {
  return { ...snapshot, requests: [...snapshot.requests.filter(item => item.requestKey !== request.requestKey), request] };
}

export function validateUnknownContinuationApproval(value: WorldContinuationRecord): void {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) fail("invalid_input", "A plain continuation approval is required");
  const automatic = value.version === "world-automatic-image-recovery/v1" || value.version === "world-automatic-review-recovery/v1"
    || value.version === "world-automatic-review-recovery/v2" || value.version === "world-automatic-review-recovery/v3"
    || value.version === "world-automatic-review-recovery/v4" || value.version === "world-automatic-review-recovery/v5";
  const expected = ["version", "worldId", "approvalId", "requestKey", "scope", "operationFingerprint", "reserveMicroUsd", "unknownReasons", automatic ? "policyId" : "operatorId", "authorizationSha256", "authorizedAt",
    ...(value.version === "world-automatic-review-recovery/v4" ? ["grantSha256"] : value.version === "world-automatic-review-recovery/v5" ? ["grantSha256", "variantId", "imageSha256",
      ...(value.completionGrantSha256===undefined ? [] : ["completionGrantSha256"])] : [])].sort();
  if (JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(expected) || Object.values(Object.getOwnPropertyDescriptors(value)).some(p => !Object.hasOwn(p, "value"))) fail("invalid_input", "Continuation approval has unexpected fields");
  if (!automatic && value.version !== "world-unknown-continuation/v1") fail("invalid_input", "Unknown continuation approval version");
  if (value.version === "world-automatic-image-recovery/v1" && (value.policyId !== "local-patch-image-interruption/v1" && value.policyId !== KINGDOM_IMAGE_INTERRUPTION_POLICY && value.policyId !== OWNER_IMAGE_INTERRUPTION_POLICY
    || value.scope !== "image" || value.reserveMicroUsd < 120_000 || value.reserveMicroUsd > 150_000
    || !(value.policyId === OWNER_IMAGE_INTERRUPTION_POLICY ? laterPaintingKey(value.requestKey) : registeredInterruptionKey(value.requestKey))
    || value.policyId === KINGDOM_IMAGE_INTERRUPTION_POLICY && registeredInterruptionKey(value.requestKey)!.attempt > KINGDOM_IMAGE_INTERRUPTION_MAX_ATTEMPT))
    fail("invalid_input", "Automatic recovery is limited to a bounded collection image interruption");
  if (value.version === "world-automatic-review-recovery/v1" && (value.policyId !== "local-patch-review-interruption/v1"
    || value.scope !== "judge" || !DUAL_REVIEW_RESERVES_MICRO_USD.includes(value.reserveMicroUsd)
    || !interruptedLocalPatchReviewRequest(value.requestKey, value.operationFingerprint)))
    fail("invalid_input", "Automatic recovery is limited to an independent collection review interruption");
  if (value.version === "world-automatic-review-recovery/v2" && (value.policyId !== "local-patch-review-interruption/v2"
    || value.scope !== "judge" || !DUAL_REVIEW_RESERVES_MICRO_USD.includes(value.reserveMicroUsd)
    || !interruptedLocalPatchReviewRequest(value.requestKey, value.operationFingerprint)))
    fail("invalid_input", "Enrolled automatic recovery is limited to an independent collection review interruption");
  if (value.version === "world-automatic-review-recovery/v3" && (value.policyId !== "local-patch-review-interruption/v3"
    || value.scope !== "judge" || !DUAL_REVIEW_RESERVES_MICRO_USD.includes(value.reserveMicroUsd)
    || !interruptedLocalPatchReviewRequest(value.requestKey, value.operationFingerprint)))
    fail("invalid_input", "Lean automatic recovery is limited to an independent collection review interruption");
  if (value.version === "world-automatic-review-recovery/v4" && (value.policyId !== "local-patch-review-interruption/v4"
    || value.scope !== "judge" || !DUAL_REVIEW_RESERVES_MICRO_USD.includes(value.reserveMicroUsd)
    || !interruptedLocalPatchReviewRequest(value.requestKey, value.operationFingerprint)
    || typeof value.grantSha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.grantSha256)))
    fail("invalid_input", "Capacity recovery requires a bounded exact grant and independent review interruption");
  if (value.version === "world-automatic-review-recovery/v5" && (!["single-sol-low-transport-recovery/v1", "single-sol-medium-transport-recovery/v1", OVERLOAD_CONTINUATION, DEFAULT_OVERLOAD, DEFAULT_OVERLOAD_AFTER_FLEX].includes(value.policyId)
    || (value.policyId === OVERLOAD_CONTINUATION || isDefaultOverload(value.policyId)) && (!Array.isArray(value.unknownReasons) || !failedFlexOverload(value.unknownReasons))
    || value.settledFlexRequestKey !== undefined && (value.policyId !== DEFAULT_OVERLOAD_AFTER_FLEX
      || typeof value.settledFlexRequestKey !== "string" || value.settledFlexRequestKey === value.requestKey)
    || value.scope !== "judge" || !Number.isSafeInteger(value.reserveMicroUsd) || value.reserveMicroUsd < 1 || value.reserveMicroUsd > 250_000
    || (!interruptedLocalPatchReviewRequest(value.requestKey, value.operationFingerprint)
      && !interruptedLocalPatchReviewRequest(value.requestKey, value.operationFingerprint, 13))
    || !/^[a-f0-9]{64}$/.test(value.grantSha256) || !/^[a-f0-9]{64}$/.test(value.imageSha256)
    || !/^[A-Za-z0-9_:-]{1,240}$/.test(value.variantId)
    || value.completionGrantSha256!==undefined && (value.policyId!=="single-sol-medium-transport-recovery/v1"
      || !/^[a-f0-9]{64}$/.test(value.completionGrantSha256))))
    fail("invalid_input", "Single LOW recovery requires its exact bounded reservation, image and grant");
  if (!automatic && (typeof value.operatorId !== "string" || !/^[A-Za-z0-9_:.@/-]{1,500}$/.test(value.operatorId) || value.operatorId.includes("://") || /^sk-/i.test(value.operatorId)))
    fail("invalid_input", "Continuation approval requires a bounded operator identifier");
  for (const key of ["worldId", "approvalId", "requestKey", "operationFingerprint"] as const) {
    const text = value[key];
    if (typeof text !== "string" || !/^[A-Za-z0-9_:.@/-]{1,500}$/.test(text) || text.includes("://") || /^sk-/i.test(text)) fail("invalid_input", "Continuation approval requires bounded nonsecret identifiers");
  }
  scope(value.scope); money(value.reserveMicroUsd, "reserveMicroUsd", false);
  if (!Array.isArray(value.unknownReasons) || !value.unknownReasons.length || value.unknownReasons.length > 32
    || new Set(value.unknownReasons).size !== value.unknownReasons.length
    || value.unknownReasons.some(reason => typeof reason !== "string" || !reason.trim() || reason.length > 500)) fail("invalid_input", "Exact bounded unknown-reason history is required");
  if (typeof value.authorizationSha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.authorizationSha256)) fail("invalid_input", "Explicit operator authorization evidence hash is required");
  if (typeof value.authorizedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.authorizedAt)
    || !Number.isFinite(Date.parse(value.authorizedAt)) || new Date(value.authorizedAt).toISOString() !== value.authorizedAt) fail("invalid_input", "Canonical approval timestamp required");
  json(value as unknown as BudgetJson);
}
/** Validate append-only historical approvals even after their request settles. */
export function validateWorldUnknownContinuationApprovals(snapshot: WorldBudgetSnapshot): void {
  if (snapshot.unknownContinuationApprovals === undefined) return;
  if (!Array.isArray(snapshot.unknownContinuationApprovals) || snapshot.unknownContinuationApprovals.length > 128) fail("invalid_snapshot", "Invalid continuation approval history");
  const ids = new Set<string>();
  const automaticHides = new Set<string>();
  const kingdomImages = new Set<string>();
  const laterImages = new Set<string>();
  const automaticReviews = new Set<string>();
  const enrolledReviews = new Set<string>();
  const leanReviews = new Set<string>();
  const capacityReviews = new Set<string>();
  const singleImages = new Map<string, WorldAutomaticReviewRecoveryV5>();
  let singleApprovals = 0;
  let additionalSingleReview = false;
  for (const approval of snapshot.unknownContinuationApprovals) {
    if (approval.version === "world-automatic-review-recovery/v2") {
      if (enrolledReviews.has(approval.requestKey) || enrolledReviews.size >= WORLD_AUTOMATIC_REVIEW_RECOVERY_V2_LIMIT)
        fail("invalid_snapshot", `At most ${WORLD_AUTOMATIC_REVIEW_RECOVERY_V2_LIMIT} further interrupted reviews may recover in an enrolled world`);
      enrolledReviews.add(approval.requestKey);
    }
    if (approval.version === "world-automatic-review-recovery/v3") {
      if (leanReviews.has(approval.requestKey) || leanReviews.size >= WORLD_AUTOMATIC_REVIEW_RECOVERY_V3_LIMIT)
        fail("invalid_snapshot", `At most ${WORLD_AUTOMATIC_REVIEW_RECOVERY_V3_LIMIT} further interrupted reviews may recover in a lean world`);
      leanReviews.add(approval.requestKey);
    }
    if (approval.version === "world-automatic-review-recovery/v4") {
      if (capacityReviews.has(approval.requestKey) || capacityReviews.size >= WORLD_AUTOMATIC_REVIEW_RECOVERY_V4_LIMIT)
        fail("invalid_snapshot", "At most 32 capacity review continuations may recover in an explicitly granted world");
      capacityReviews.add(approval.requestKey);
    }
    if (approval.version === "world-automatic-review-recovery/v5") {
      const image = approval.variantId + ":" + approval.imageSha256;
      const additional = approval.completionGrantSha256 !== undefined;
      const overload = approval.policyId === OVERLOAD_CONTINUATION || approval.policyId === DEFAULT_OVERLOAD;
      const prior = singleImages.get(image);
      const second = approval.policyId === DEFAULT_OVERLOAD_AFTER_FLEX;
      const priorFlex = prior && (prior.policyId === OVERLOAD_CONTINUATION || prior.policyId === "single-sol-medium-transport-recovery/v1")
        && prior.grantSha256 === approval.grantSha256 && prior.requestKey !== approval.requestKey
        && prior.operationFingerprint !== approval.operationFingerprint && failedFlexOverload(prior.unknownReasons);
      const settled = approval.settledFlexRequestKey !== undefined && !prior && snapshot.requests.some(request =>
        request.requestKey === approval.settledFlexRequestKey && request.scope === "judge" && request.state === "settled"
        && !request.conflicts.length && request.operationFingerprint !== approval.operationFingerprint);
      const verifiedFirst = approval.settledFlexRequestKey !== undefined ? settled : priorFlex;
      const ordinaryLimit = WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT;
      const withinFirstGrant = overload ? singleApprovals >= ordinaryLimit
        : additional ? singleApprovals === ordinaryLimit : singleApprovals < ordinaryLimit;
      if (additionalSingleReview || singleApprovals >= OVERLOAD_WORLD_BOUND || (second ? !verifiedFirst : !!prior || !withinFirstGrant))
        fail("invalid_snapshot", "Single-review continuation exceeds its image or authorized world limit");
      singleImages.set(image, approval);
      singleApprovals++;
      additionalSingleReview = additional;
    }
    validateUnknownContinuationApproval(approval);
    if (approval.version === "world-automatic-image-recovery/v1" && approval.policyId === KINGDOM_IMAGE_INTERRUPTION_POLICY) {
      // kingdom-image-interruption/v1: each interrupted request at most once; the ceiling, not a hide count, binds.
      if (kingdomImages.has(approval.requestKey) || kingdomImages.size >= KINGDOM_IMAGE_INTERRUPTION_LIMIT)
        fail("invalid_snapshot", "An interrupted Kingdom image recovers at most once, within the structural world bound");
      kingdomImages.add(approval.requestKey);
    } else if (approval.version === "world-automatic-image-recovery/v1" && approval.policyId === OWNER_IMAGE_INTERRUPTION_POLICY) {
      if (laterImages.has(approval.requestKey) || laterImages.size >= OWNER_IMAGE_INTERRUPTION_LIMIT)
        fail("invalid_snapshot", "A lost later painting is closed at most once, within the structural world bound");
      laterImages.add(approval.requestKey);
    } else if (approval.version === "world-automatic-image-recovery/v1") {
      const hide = approval.requestKey.split(":")[0]!;
      if (automaticHides.has(hide) || automaticHides.size >= 2) fail("invalid_snapshot", "At most two distinct interrupted hides may recover automatically per world");
      automaticHides.add(hide);
    }
    if (approval.version === "world-automatic-review-recovery/v1") {
      if (automaticReviews.has(approval.requestKey) || automaticReviews.size >= WORLD_AUTOMATIC_REVIEW_RECOVERY_V1_LIMIT)
        fail("invalid_snapshot", "At most two interrupted reviews may recover automatically per world");
      automaticReviews.add(approval.requestKey);
    }
    const request = snapshot.requests.find(r => r.requestKey === approval.requestKey);
    if (ids.has(approval.approvalId) || approval.worldId !== snapshot.worldId || !request || request.origin !== "reserved"
      || request.scope !== approval.scope || request.operationFingerprint !== approval.operationFingerprint || request.reserveMicroUsd !== approval.reserveMicroUsd
      || !Array.isArray(request.unknownReasons) || approval.unknownReasons.some((reason: string) => !request.unknownReasons.includes(reason))) fail("invalid_snapshot", "Continuation approval no longer binds its original world/request/history");
    ids.add(approval.approvalId);
  }
  // One continuation per interrupted review, whichever version made it.
  for (const key of enrolledReviews) if (automaticReviews.has(key)) fail("invalid_snapshot", "An interrupted review cannot be continued twice");
  for (const key of leanReviews) if (automaticReviews.has(key) || enrolledReviews.has(key)) fail("invalid_snapshot", "An interrupted review cannot be continued twice");
  for (const key of capacityReviews) if (automaticReviews.has(key) || enrolledReviews.has(key) || leanReviews.has(key)) fail("invalid_snapshot", "An interrupted review cannot be continued twice");
}
/** Pure exact matching; never converts the request into a known charge. */
export function getMatchingUnknownContinuationApproval(snapshot: WorldBudgetSnapshot, requestKey: string): WorldContinuationRecord | null {
  validateWorldUnknownContinuationApprovals(snapshot);
  const request = snapshot.requests.find(r => r.requestKey === requestKey);
  if (!request || request.state !== "unknown" || request.conflicts.length) return null;
  const approval = snapshot.unknownContinuationApprovals?.find(a => a.requestKey === requestKey && json(a.unknownReasons) === json(request.unknownReasons));
  return approval ? structuredClone(approval) : null;
}

/** Pure audit; corrupt/duplicate canonical rows fail closed instead of undercounting. */
export function auditWorldBudget(snapshot: WorldBudgetSnapshot, capMicroUsd: WorldBudgetCapMicroUsd = WORLD_BUDGET_CAP_MICRO_USD,
  countedUnknownRequestKeys?: ReadonlySet<string>): WorldBudgetAudit {
  if (capMicroUsd !== WORLD_BUDGET_CAP_MICRO_USD && capMicroUsd !== 6_000_000 && capMicroUsd !== 7_000_000 && capMicroUsd !== 8_000_000 && capMicroUsd !== 10_000_000 && capMicroUsd !== 12_000_000) fail("invalid_input", "Unsupported verified world budget ceiling");
  nonempty(snapshot.worldId, "worldId");
  validateWorldUnknownContinuationApprovals(snapshot);
  const byScope = Object.fromEntries(WORLD_BUDGET_SCOPES.map(item => [item, { settledMicroUsd: 0, reservedMicroUsd: 0 }])) as WorldBudgetAudit["byScope"];
  const pendingRequestKeys: string[] = [], unknownRequestKeys: string[] = [], overrunRequestKeys: string[] = [], conflictRequestKeys: string[] = [], linkedRequestKeys: string[] = [];
  let settledMicroUsd = 0, reservedMicroUsd = 0;
  const keys = new Set<string>(), charges = new Set<string>();
  for (const request of snapshot.requests) {
    nonempty(request.requestKey, "requestKey"); nonempty(request.operationFingerprint, "operationFingerprint"); scope(request.scope);
    if (keys.has(request.requestKey)) fail("invalid_snapshot", "Duplicate request key in world snapshot");
    keys.add(request.requestKey);
    if (request.origin !== "reserved" && request.origin !== "imported") fail("invalid_snapshot", "Invalid request origin");
    money(request.reserveMicroUsd, "reserveMicroUsd", request.origin === "imported");
    if (request.origin === "imported" && (request.reserveMicroUsd !== 0 || request.state !== "settled")) fail("invalid_snapshot", "Imported requests must be settled with no fabricated reservation");
    if (!Array.isArray(request.unknownReasons) || !Array.isArray(request.conflicts)) fail("invalid_snapshot", "Missing audit history");
    request.unknownReasons.forEach(reason => nonempty(reason, "unknown reason"));
    for (const conflict of request.conflicts) { nonempty(conflict.reason, "conflict reason"); evidence(conflict.evidence); }
    if (request.conflicts.length) conflictRequestKeys.push(request.requestKey);
    if (request.state === "pending" || request.state === "unknown") {
      (request.state === "pending" ? pendingRequestKeys : unknownRequestKeys).push(request.requestKey);
      if (request.state === "unknown" && !request.unknownReasons.length) fail("invalid_snapshot", "Unknown request requires a reason");
      reservedMicroUsd = add(reservedMicroUsd, request.reserveMicroUsd);
      byScope[request.scope].reservedMicroUsd = add(byScope[request.scope].reservedMicroUsd, request.reserveMicroUsd);
    } else if (request.state === "settled" || request.state === "linked") {
      evidence(request.evidence);
      if (request.origin === "reserved" && request.evidence.amountMicroUsd > request.reserveMicroUsd) overrunRequestKeys.push(request.requestKey);
      if (request.state === "linked") {
        const canonical = snapshot.requests.find(item => item.requestKey === request.canonicalRequestKey);
        if (!canonical || canonical.state !== "settled" || !sameEvidence(canonical.evidence, request.evidence)) fail("invalid_snapshot", "Linked request lacks an identical canonical settled charge");
        linkedRequestKeys.push(request.requestKey);
      } else {
        const id = chargeIdentity(request.evidence);
        if (charges.has(id)) fail("invalid_snapshot", "Duplicate canonical provider request charge");
        charges.add(id);
        settledMicroUsd = add(settledMicroUsd, request.evidence.amountMicroUsd);
        byScope[request.scope].settledMicroUsd = add(byScope[request.scope].settledMicroUsd, request.evidence.amountMicroUsd);
      }
    } else fail("invalid_snapshot", "Invalid request state");
  }
  const committedMicroUsd = add(settledMicroUsd, reservedMicroUsd);
  const overCapMicroUsd = Math.max(0, committedMicroUsd - capMicroUsd);
  const remainingMicroUsd = Math.max(0, capMicroUsd - committedMicroUsd);
  const held = Boolean(unknownRequestKeys.some(key => !countedUnknownRequestKeys?.has(key) && !getMatchingUnknownContinuationApproval(snapshot, key))
    || overrunRequestKeys.length || conflictRequestKeys.length || overCapMicroUsd);
  return { worldId: snapshot.worldId, capMicroUsd, settledMicroUsd, reservedMicroUsd, committedMicroUsd, remainingMicroUsd, overCapMicroUsd, held, canReserve: !held && remainingMicroUsd > 0, state: held ? "held" : remainingMicroUsd === 0 ? "exhausted" : "open", pendingRequestKeys, unknownRequestKeys, overrunRequestKeys, conflictRequestKeys, linkedRequestKeys, byScope };
}

export interface WorldBudgetResult { request: WorldBudgetRequest; audit: WorldBudgetAudit }
export interface WorldReserveResult extends WorldBudgetResult {
  /** ONLY true grants permission for one HTTP attempt. False never grants retry permission. */
  acquired: boolean;
}

export class WorldBudget {
  constructor(private readonly repository: WorldBudgetRepository, private readonly options: WorldBudgetOptions = {}) {}

  private transact<T>(worldId: string, work: (tx: WorldBudgetTransaction, capMicroUsd: WorldBudgetCapMicroUsd) => Promise<T>) {
    nonempty(worldId, "worldId");
    return this.repository.transactWorld(worldId, async tx => {
      if (tx.snapshot.worldId !== worldId) fail("invalid_snapshot", "Repository returned the wrong world");
      const capMicroUsd = await this.options.resolveCapMicroUsd?.(worldId) ?? WORLD_BUDGET_CAP_MICRO_USD;
      auditWorldBudget(tx.snapshot, capMicroUsd);
      return work(tx, capMicroUsd);
    });
  }

  async audit(worldId: string): Promise<WorldBudgetAudit> { return this.transact(worldId, async (tx, capMicroUsd) => auditWorldBudget(tx.snapshot, capMicroUsd)); }

  /** Read-only binding check for durable generation checkpoints; never renews a reservation. */
  async readRequest(worldId: string, requestKey: string): Promise<WorldBudgetRequest | null> {
    nonempty(requestKey, "requestKey");
    return this.transact(worldId, async tx => structuredClone(tx.snapshot.requests.find(request => request.requestKey === requestKey) ?? null));
  }

  async readContinuationApproval(worldId: string, requestKey: string): Promise<WorldContinuationRecord | null> {
    nonempty(requestKey, "requestKey");
    return this.transact(worldId, async tx => getMatchingUnknownContinuationApproval(tx.snapshot, requestKey));
  }

  /** How many approvals of each version this world holds, settled requests included: what the per-world limits count. */
  async countContinuationApprovals(worldId: string): Promise<Readonly<Record<string, number>>> {
    return this.transact(worldId, async tx => (tx.snapshot.unknownContinuationApprovals ?? [])
      .reduce<Record<string, number>>((counts, approval) => ({ ...counts, [approval.version]: (counts[approval.version] ?? 0) + 1 }), {}));
  }

  async authorizeAutomaticImageRecovery(worldId: string, input: WorldAutomaticImageRecoveryInput) {
    const captured: WorldAutomaticImageRecovery = structuredClone({ ...input, version: "world-automatic-image-recovery/v1", worldId });
    validateUnknownContinuationApproval(captured);
    if (!this.options.authorizeAutomaticImageRecovery || await this.options.authorizeAutomaticImageRecovery(structuredClone(captured)) !== true)
      fail("invalid_input", "Verified engine recovery policy is required");
    return this.authorizeAutomaticRecovery(worldId, captured);
  }

  async authorizeAutomaticReviewRecovery(worldId: string, input: WorldAutomaticReviewRecoveryInput) {
    const captured: WorldAutomaticReviewRecovery = structuredClone({ ...input, version: "world-automatic-review-recovery/v1", worldId });
    validateUnknownContinuationApproval(captured);
    if (!this.options.authorizeAutomaticReviewRecovery || await this.options.authorizeAutomaticReviewRecovery(structuredClone(captured)) !== true)
      fail("invalid_input", "Verified engine review recovery policy is required");
    return this.authorizeAutomaticRecovery(worldId, captured);
  }

  async authorizeAutomaticReviewRecoveryV2(worldId: string, input: WorldAutomaticReviewRecoveryV2Input) {
    const captured: WorldAutomaticReviewRecoveryV2 = structuredClone({ ...input, version: "world-automatic-review-recovery/v2", worldId });
    validateUnknownContinuationApproval(captured);
    if (!this.options.authorizeAutomaticReviewRecoveryV2 || await this.options.authorizeAutomaticReviewRecoveryV2(structuredClone(captured)) !== true)
      fail("invalid_input", "Verified enrolled review recovery policy is required");
    return this.authorizeAutomaticRecovery(worldId, captured);
  }

  async authorizeAutomaticReviewRecoveryV3(worldId: string, input: WorldAutomaticReviewRecoveryV3Input) {
    const captured: WorldAutomaticReviewRecoveryV3 = structuredClone({ ...input, version: "world-automatic-review-recovery/v3", worldId });
    validateUnknownContinuationApproval(captured);
    if (!this.options.authorizeAutomaticReviewRecoveryV3 || await this.options.authorizeAutomaticReviewRecoveryV3(structuredClone(captured)) !== true)
      fail("invalid_input", "Verified lean review recovery policy is required");
    return this.authorizeAutomaticRecovery(worldId, captured);
  }

  async authorizeAutomaticReviewRecoveryV4(worldId: string, input: WorldAutomaticReviewRecoveryV4Input) {
    const captured: WorldAutomaticReviewRecoveryV4 = structuredClone({ ...input, version: "world-automatic-review-recovery/v4", worldId });
    validateUnknownContinuationApproval(captured);
    if (!this.options.authorizeAutomaticReviewRecoveryV4 || await this.options.authorizeAutomaticReviewRecoveryV4(structuredClone(captured)) !== true)
      fail("invalid_input", "Verified explicit capacity recovery policy is required");
    return this.authorizeAutomaticRecovery(worldId, captured);
  }

  private async authorizeAutomaticRecovery(worldId: string, captured: WorldAutomaticImageRecovery | WorldAutomaticReviewRecovery
    | WorldAutomaticReviewRecoveryV2 | WorldAutomaticReviewRecoveryV3 | WorldAutomaticReviewRecoveryV4 | WorldAutomaticReviewRecoveryV5) {
    return this.transact(worldId, async (tx, capMicroUsd) => {
      const prior = tx.snapshot.unknownContinuationApprovals?.find(a => a.approvalId === captured.approvalId);
      if (prior) {
        if (json(prior as unknown as BudgetJson) !== json(captured as unknown as BudgetJson)) fail("key_conflict", "Automatic recovery evidence changed");
        return { acquired: false, audit: auditWorldBudget(tx.snapshot, capMicroUsd) };
      }
      const request = tx.snapshot.requests.find(r => r.requestKey === captured.requestKey);
      if (!request || request.state !== "unknown" || request.origin !== "reserved" || request.conflicts.length
        || request.scope !== captured.scope || request.operationFingerprint !== captured.operationFingerprint || request.reserveMicroUsd !== captured.reserveMicroUsd
        || json(request.unknownReasons) !== json(captured.unknownReasons)) fail("key_conflict", "Recovery must bind the exact interrupted reservation");
      const before = auditWorldBudget(tx.snapshot, capMicroUsd);
      if (before.overCapMicroUsd || before.overrunRequestKeys.length || before.conflictRequestKeys.length) fail("world_held", "A billing conflict cannot be recovered automatically");
      if (!tx.appendUnknownContinuationApproval) fail("invalid_input", "Durable continuation storage is required");
      const next = { ...tx.snapshot, unknownContinuationApprovals: [...(tx.snapshot.unknownContinuationApprovals ?? []), captured] };
      const audit = auditWorldBudget(next, capMicroUsd);
      await tx.appendUnknownContinuationApproval!(structuredClone(captured));
      return { acquired: true, audit };
    });
  }

  async authorizeAutomaticReviewRecoveryV5(worldId: string, input: WorldAutomaticReviewRecoveryV5Input) {
    const captured: WorldAutomaticReviewRecoveryV5 = structuredClone({ ...input, version: "world-automatic-review-recovery/v5", worldId });
    validateUnknownContinuationApproval(captured);
    if (!this.options.authorizeAutomaticReviewRecoveryV5 || await this.options.authorizeAutomaticReviewRecoveryV5(structuredClone(captured)) !== true)
      fail("invalid_input", "Verified explicit capacity recovery policy is required");
    return this.authorizeAutomaticRecovery(worldId, captured);
  }


  async authorizeUnknownContinuation(worldId: string, input: WorldUnknownContinuationInput): Promise<{ acquired: boolean; approval: WorldUnknownContinuationApproval; audit: WorldBudgetAudit }> {
    const approval: WorldUnknownContinuationApproval = { ...input, version: "world-unknown-continuation/v1", worldId };
    validateUnknownContinuationApproval(approval);
    const captured = structuredClone(approval);
    if (!this.options.authorizeUnknownContinuation || await this.options.authorizeUnknownContinuation(structuredClone(captured)) !== true) fail("invalid_input", "Explicit authenticated operator continuation authority is required");
    return this.transact(worldId, async (tx, capMicroUsd) => {
      const previous = tx.snapshot.unknownContinuationApprovals?.find(a => a.approvalId === captured.approvalId);
      if (previous) {
        if (previous.version !== "world-unknown-continuation/v1") return fail("key_conflict", "Continuation authority type changed");
        if (json(previous as unknown as BudgetJson) !== json(captured as unknown as BudgetJson)) fail("key_conflict", "Immutable continuation approval ID already pins different evidence");
        return { acquired: false, approval: structuredClone(previous), audit: auditWorldBudget(tx.snapshot, capMicroUsd) };
      }
      const request = tx.snapshot.requests.find(r => r.requestKey === captured.requestKey);
      if (!request || request.state !== "unknown" || request.origin !== "reserved" || request.conflicts.length
        || request.scope !== captured.scope || request.operationFingerprint !== captured.operationFingerprint || request.reserveMicroUsd !== captured.reserveMicroUsd
        || json(request.unknownReasons) !== json(captured.unknownReasons)) fail("key_conflict", "Approval must bind the exact currently unknown request and reason history");
      if (!tx.appendUnknownContinuationApproval) fail("invalid_input", "Repository cannot durably retain a continuation approval");
      const next: WorldBudgetSnapshot = { ...tx.snapshot, unknownContinuationApprovals: [...(tx.snapshot.unknownContinuationApprovals ?? []), captured] };
      const audit = auditWorldBudget(next, capMicroUsd);
      await tx.appendUnknownContinuationApproval!(structuredClone(captured));
      return { acquired: true, approval: captured, audit };
    });
  }

  async reserve(worldId: string, input: WorldReservationInput): Promise<WorldReserveResult> {
    nonempty(input.requestKey, "requestKey"); nonempty(input.operationFingerprint, "operationFingerprint"); scope(input.scope); money(input.reserveMicroUsd, "reserveMicroUsd", false);
    if (input.requestKey.startsWith(IMPORT_PREFIX)) fail("invalid_input", "Reserved import key prefix");
    // Clone caller data before awaiting storage: mutable inputs cannot change a reservation.
    input = structuredClone(input);
    return this.transact(worldId, async (tx, capMicroUsd) => {
      const existing = tx.snapshot.requests.find(item => item.requestKey === input.requestKey);
      if (existing) {
        if (existing.origin !== "reserved" || existing.scope !== input.scope || existing.operationFingerprint !== input.operationFingerprint || existing.reserveMicroUsd !== input.reserveMicroUsd) fail("key_conflict", "Request key already pins different operation inputs or reservation");
        return { acquired: false, request: structuredClone(existing), audit: auditWorldBudget(tx.snapshot, capMicroUsd) };
      }
      const policy = await this.options.resolveReservationPolicy?.(tx.snapshot, input);
      const cap = policy?.capMicroUsd ?? capMicroUsd;
      const audit = auditWorldBudget(tx.snapshot, cap, policy?.countedUnknownRequestKeys);
      if (audit.held) fail("world_held", "World has unresolved cost, overrun or conflicting evidence; no new request may dispatch");
      if (policy && input.reserveMicroUsd > Math.min(audit.remainingMicroUsd, policy.reservationCapMicroUsd - audit.committedMicroUsd))
        throw new WorldBudgetError("cap_exceeded", "Reservation exceeds its scoped world ceiling", { worldId, ...input });
      if (input.reserveMicroUsd > audit.remainingMicroUsd) fail("cap_exceeded", cap === WORLD_BUDGET_CAP_MICRO_USD ? "Reservation exceeds the five-dollar world budget" : "Reservation exceeds the verified QA world budget");
      const request: WorldBudgetRequest = { ...input, origin: "reserved", state: "pending", unknownReasons: [], conflicts: [] };
      const nextAudit = auditWorldBudget(snapshotWith(tx.snapshot, request), cap, policy?.countedUnknownRequestKeys);
      await tx.createRequest(structuredClone(request));
      return { acquired: true, request, audit: nextAudit };
    });
  }

  /**
   * Writes `requestKey` straight in as a linked alias of a charge already settled
   * for the same operation: the same bill under a second key, counted once.
   *
   * It reserves nothing, so it needs no capacity. Reserving first and settling
   * into the alias, as `settle` does for a key that was reserved and dispatched,
   * refused an answer already paid for whenever the world had less room left than
   * the key's reservation, and no amount of waiting freed that room. It grants no
   * dispatch either, so a held world may record it. Only a new key, or exactly
   * this alias again, is accepted.
   */
  async link(worldId: string, input: WorldLinkInput): Promise<WorldBudgetResult> {
    nonempty(input.requestKey, "requestKey"); nonempty(input.canonicalRequestKey, "canonicalRequestKey"); nonempty(input.operationFingerprint, "operationFingerprint");
    scope(input.scope); money(input.reserveMicroUsd, "reserveMicroUsd", false);
    if (input.requestKey.startsWith(IMPORT_PREFIX)) fail("invalid_input", "Reserved import key prefix");
    if (input.requestKey === input.canonicalRequestKey) fail("invalid_input", "A request cannot be linked to itself");
    input = structuredClone(input);
    return this.transact(worldId, async (tx, capMicroUsd) => {
      const canonical = tx.snapshot.requests.find(item => item.requestKey === input.canonicalRequestKey);
      if (!canonical || canonical.state !== "settled" || canonical.conflicts.length || canonical.scope !== input.scope || canonical.operationFingerprint !== input.operationFingerprint)
        return fail("key_conflict", "A link needs a settled, unconflicted charge for the same scope and operation");
      const existing = tx.snapshot.requests.find(item => item.requestKey === input.requestKey);
      if (existing) {
        if (existing.state !== "linked" || existing.canonicalRequestKey !== input.canonicalRequestKey || existing.origin !== "reserved" || existing.scope !== input.scope
          || existing.operationFingerprint !== input.operationFingerprint || existing.reserveMicroUsd !== input.reserveMicroUsd || !sameEvidence(existing.evidence, canonical.evidence))
          return fail("key_conflict", "Request key already holds something other than this link");
        return { request: structuredClone(existing), audit: auditWorldBudget(tx.snapshot, capMicroUsd) };
      }
      const { canonicalRequestKey, ...terms } = input;
      const request: WorldBudgetRequest = { ...terms, origin: "reserved", state: "linked", evidence: structuredClone(canonical.evidence), canonicalRequestKey, unknownReasons: [], conflicts: [] };
      const audit = auditWorldBudget(snapshotWith(tx.snapshot, request), capMicroUsd);
      await tx.createRequest(structuredClone(request));
      return { request, audit };
    });
  }

  /**
   * Records a charge already incurred whose amount cannot be stated, as its own row held unknown at a
   * conservative estimate (`reserveMicroUsd`). Like `link`, it grants no dispatch and needs no capacity,
   * because the money is already spent, so a held or full world records it too. A person reconciles it
   * like any unknown charge, by settling it (which links it when its receipt is already counted) or by a
   * continuation approval. The same terms again are the same row, as it now stands, reconciled or not; a
   * key that holds anything else, a reservation still pending included, is refused.
   */
  async recordUnknown(worldId: string, input: WorldReservationInput & { reason: string }): Promise<WorldBudgetResult> {
    nonempty(input.requestKey, "requestKey"); nonempty(input.operationFingerprint, "operationFingerprint"); nonempty(input.reason, "reason");
    scope(input.scope); money(input.reserveMicroUsd, "reserveMicroUsd", false);
    if (input.requestKey.startsWith(IMPORT_PREFIX)) fail("invalid_input", "Reserved import key prefix");
    input = structuredClone(input);
    return this.transact(worldId, async (tx, capMicroUsd) => {
      const existing = tx.snapshot.requests.find(item => item.requestKey === input.requestKey);
      if (existing) {
        if (existing.origin !== "reserved" || existing.state === "pending" || existing.scope !== input.scope
          || existing.operationFingerprint !== input.operationFingerprint || existing.reserveMicroUsd !== input.reserveMicroUsd)
          return fail("key_conflict", "Request key already holds something other than this unknown charge");
        return { request: structuredClone(existing), audit: auditWorldBudget(tx.snapshot, capMicroUsd) };
      }
      const { reason, ...terms } = input;
      const request: WorldBudgetRequest = { ...terms, origin: "reserved", state: "unknown", unknownReasons: [reason], conflicts: [] };
      const audit = auditWorldBudget(snapshotWith(tx.snapshot, request), capMicroUsd);
      await tx.createRequest(structuredClone(request));
      return { request, audit };
    });
  }

  /** `onlyPending` preserves a hold another writer already bound, including its exact unknown reasons. */
  async markUnknown(worldId: string, requestKey: string, reason: string, options: { onlyPending?: boolean } = {}): Promise<WorldBudgetResult> {
    nonempty(requestKey, "requestKey"); nonempty(reason, "reason");
    return this.transact(worldId, async (tx, capMicroUsd) => {
      const existing = tx.snapshot.requests.find(item => item.requestKey === requestKey);
      if (!existing) return fail("request_missing", "Cannot mark an unreserved request unknown");
      if (options.onlyPending && existing.state !== "pending") return { request: structuredClone(existing), audit: auditWorldBudget(tx.snapshot, capMicroUsd) };
      // A late timeout/error cannot reopen a successfully settled request.
      if (existing.state === "settled" || existing.state === "linked") return { request: structuredClone(existing), audit: auditWorldBudget(tx.snapshot, capMicroUsd) };
      const request: WorldBudgetRequest = { ...existing, state: "unknown", unknownReasons: [...new Set([...existing.unknownReasons, reason])] };
      await tx.updateRequest(requestKey, structuredClone(request));
      return { request, audit: auditWorldBudget(snapshotWith(tx.snapshot, request), capMicroUsd) };
    });
  }

  private async conflict(tx: WorldBudgetTransaction, request: WorldBudgetRequest, incoming: WorldChargeEvidence, reason: string) {
    const conflicts = request.conflicts.some(item => sameEvidence(item.evidence, incoming)) ? request.conflicts : [...request.conflicts, { reason, evidence: incoming }];
    await tx.updateRequest(request.requestKey, structuredClone({ ...request, conflicts }));
    // Return the error; throwing inside the transaction would roll back the hold.
    return { error: new WorldBudgetError("evidence_conflict", reason) };
  }

  private async persistCharge(tx: WorldBudgetTransaction, request: WorldBudgetRequest, create: boolean, capMicroUsd: WorldBudgetCapMicroUsd) {
    if (create) await tx.createRequest(structuredClone(request));
    else await tx.updateRequest(request.requestKey, structuredClone(request));
    try { return { result: { request, audit: auditWorldBudget(snapshotWith(tx.snapshot, request), capMicroUsd) } }; }
    catch (error) {
      // Each external amount may be a valid safe integer while their sum is not.
      // Keep the exact per-request bill, commit, then fail closed outside this
      // transaction. Subsequent audits/reservations also fail closed; never
      // revert to a smaller pending reservation or manufacture a numeric total.
      if (error instanceof WorldBudgetError && error.code === "arithmetic_overflow") return { error };
      throw error;
    }
  }

  /**
   * Missing/invalid response evidence must be followed by markUnknown, never a retry.
   * `onlyPending`: settle only a request still pending, in the same transaction; one another
   * writer already settled, linked or held as unknown is returned as it is.
   */
  async settle(worldId: string, requestKey: string, incoming: WorldChargeEvidence, options: { onlyPending?: boolean } = {}): Promise<WorldBudgetResult> {
    nonempty(requestKey, "requestKey"); evidence(incoming); incoming = structuredClone(incoming);
    const outcome = await this.transact(worldId, async (tx, capMicroUsd) => {
      const existing = tx.snapshot.requests.find(item => item.requestKey === requestKey);
      if (!existing) return fail("request_missing", "Reserve before dispatch; use importSettled for already-billed external requests");
      if (options.onlyPending && existing.state !== "pending") return { result: { request: structuredClone(existing), audit: auditWorldBudget(tx.snapshot, capMicroUsd) } };
      if (existing.state === "settled" || existing.state === "linked") {
        if (!sameEvidence(existing.evidence, incoming)) return this.conflict(tx, existing, incoming, "A settled request cannot be overwritten by different cost, usage or provider evidence");
        return { result: { request: structuredClone(existing), audit: auditWorldBudget(tx.snapshot, capMicroUsd) } };
      }
      const canonical = tx.snapshot.requests.find(item => item.state === "settled" && chargeIdentity(item.evidence) === chargeIdentity(incoming));
      if (canonical && canonical.state === "settled" && !sameEvidence(canonical.evidence, incoming)) return this.conflict(tx, existing, incoming, "Provider request ID already has conflicting settled evidence");
      if (canonical && (canonical.scope !== existing.scope || canonical.operationFingerprint !== existing.operationFingerprint)) return this.conflict(tx, existing, incoming, "Provider receipt belongs to a different operation scope or fingerprint; reservation remains unresolved");
      const request: WorldBudgetRequest = canonical
        ? { ...existing, state: "linked", evidence: incoming, canonicalRequestKey: canonical.requestKey }
        : { ...existing, state: "settled", evidence: incoming };
      // Persist FULL external cost, even above the reserve or cap. Audit then
      // holds the world; never clamp, substitute zero, or throw away the bill.
      return this.persistCharge(tx, request, false, capMicroUsd);
    });
    if ("error" in outcome) throw outcome.error;
    return outcome.result;
  }

  /**
   * Imports real prior request evidence, never a new network permission.
   * Atlas consumers reuse the returned canonical key; they do not import a cost
   * per cell. De-duplication is per world + provider/account + request ID.
   */
  async importSettled(worldId: string, input: { scope: WorldBudgetScope; operationFingerprint: string; evidence: WorldChargeEvidence }): Promise<WorldBudgetResult> {
    scope(input.scope); nonempty(input.operationFingerprint, "operationFingerprint"); evidence(input.evidence); input = structuredClone(input);
    const outcome = await this.transact(worldId, async (tx, capMicroUsd) => {
      const existing = tx.snapshot.requests.find(item => item.state === "settled" && chargeIdentity(item.evidence) === chargeIdentity(input.evidence));
      if (existing && existing.state === "settled") {
        if (!sameEvidence(existing.evidence, input.evidence)) return this.conflict(tx, existing, input.evidence, "Imported provider request ID conflicts with existing cost or usage");
        if (existing.scope !== input.scope || existing.operationFingerprint !== input.operationFingerprint) return this.conflict(tx, existing, input.evidence, "Imported request metadata must describe the original operation, not a different operation or consuming atlas cell");
        return { result: { request: structuredClone(existing), audit: auditWorldBudget(tx.snapshot, capMicroUsd) } };
      }
      const request: WorldBudgetRequest = { requestKey: `${IMPORT_PREFIX}${chargeIdentity(input.evidence)}`, origin: "imported", state: "settled", scope: input.scope, operationFingerprint: input.operationFingerprint, reserveMicroUsd: 0, evidence: input.evidence, unknownReasons: [], conflicts: [] };
      // Imports must record already incurred costs even when the world is held
      // or this reveals an exceeded cap. This never authorizes another call.
      return this.persistCharge(tx, request, true, capMicroUsd);
    });
    if ("error" in outcome) throw outcome.error;
    return outcome.result;
  }
}

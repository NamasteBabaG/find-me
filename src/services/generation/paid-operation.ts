import { ImageCapacityRefusal, UnsentPaint, type UnsentPaintReason } from "../../domain/generation/image-capacity";
import { historicalReplayChargeReason, retainedChargeReason } from "../../domain/generation/retained-charge";
import { RETAINED_PURCHASE_VERSION, RetainedPurchaseRefused, retainedPayloadDigest, type RetainedPurchase, type RetainedPurchaseStore } from "../../domain/generation/retained-purchase";
export { RETAINED_PURCHASE_VERSION, RetainedPurchaseRefused, retainedPayloadDigest, type RetainedPurchase, type RetainedPurchaseStore } from "../../domain/generation/retained-purchase";
import { WorldBudgetError, canonicalChargeEvidence, sameChargeEvidence } from "./world-budget";
import type { WorldBudgetRequest, WorldChargeEvidence, WorldBudgetScope } from "./world-budget";

/**
 * One purchase that survives being interrupted, and never answers with somebody
 * else's picture.
 *
 * The scripts did reserve → call → settle and kept the bytes afterwards. That
 * leaves two windows where money moves and nothing is left to show for it:
 *
 *   reserve ──► call ──► [A] ──► retain ──► [B] ──► settle
 *
 * At **A** the provider has been paid and the process dies before anything is
 * written down. At **B** the bytes exist, the ledger still says pending, and a
 * naive restart buys the same picture again. So the retained record carries the
 * bytes AND the bill, written as one thing before the ledger settles: a restart
 * after B settles from what was retained; a restart after A refuses, because an
 * unknown charge is not a free one.
 *
 * THE SECOND HALF, and the more dangerous one: a replay has to prove it is
 * replaying the same operation. A first version keyed only on
 * `(worldId, requestKey)` and returned whatever was retained there, so a request
 * whose fingerprint had changed - a different photograph, a different prompt, a
 * different crop - got the previous result handed back as if it were its own.
 * That is not "avoiding a duplicate purchase"; on a product that draws children,
 * it is answering with the wrong child.
 *
 * Every replay therefore checks four things against the authoritative ledger row
 * and the retained envelope: same world, same request, same operation
 * fingerprint, same scope - plus the payload digest and the bill. Anything that
 * does not line up is `unresolved`: a thing for a person to reconcile, never a
 * silent replay and never an automatic second purchase.
 */

/** The narrow slice of the world budget a purchase needs. */
export interface PurchaseLedger {
  readRequest(worldId: string, requestKey: string): Promise<WorldBudgetRequest | null>;
  reserve(worldId: string, input: {
    requestKey: string; scope: WorldBudgetScope; operationFingerprint: string; reserveMicroUsd: number;
  }): Promise<{ acquired: boolean }>;
  settle(worldId: string, requestKey: string, evidence: WorldChargeEvidence): Promise<unknown>;
  markUnknown(worldId: string, requestKey: string, reason: string): Promise<unknown>;
}

export type ImageCapacityBinding = Readonly<{
  worldId: string;
  requestKey: string;
  operationFingerprint: string;
  reserveMicroUsd: number;
  /** Historical hide-image waits omit the scope. Identity owns distinct keys. */
  scope?: "identity" | "judge";
}>;

export type ImageCapacityPermit = {
  claim(binding: ImageCapacityBinding): Promise<"claimed" | { retryAt: number } | null>;
  defer(binding: ImageCapacityBinding, retryAfterMs: number, retryProhibited?: boolean, unsent?: UnsentPaintReason): Promise<number>;
};

export type PurchaseOutcome =
  /** Bought now, or recovered without paying again. */
  | { kind: "bought"; bytes: Buffer; evidence: WorldChargeEvidence; replayed: boolean; settledFromRetained: boolean }
  /**
   * Somebody else holds this reservation and has not come back yet. Nothing is
   * dispatched and NOTHING IS MARKED: a healthy worker still waiting on a
   * provider is not a lost dispatch, and calling it one can hold a whole world.
   * Deciding a lease is dead belongs to whoever owns the lease.
   */
  | { kind: "in-progress"; reason: string }
  /**
   * A charge that may have happened, or a mismatch. Never auto-retried.
   *
   * `bytes` is present when the provider answered and those bytes are still
   * available. The reason states whether they were durably kept; if storage
   * permanently refused them, the owner can retain this returned copy.
   */
  | { kind: "unresolved"; reason: string; bytes?: Buffer }
  /**
   * Nothing was dispatched and nothing was charged: this worker's request ends
   * too soon to buy this and keep what it buys.
   *
   * `reserved` says whether a reservation was taken before that became clear.
   * `false` is the ordinary case and is completely clean - the next tick starts
   * from exactly where this one did. `true` is the pathological one, where the
   * ledger itself took longer than the window: no charge happened, but the
   * reservation is held and a person has to release it, because a ledger whose
   * whole design is "never give back what might have been bought" is not one to
   * teach a release path for a deadline.
   */
  | { kind: "deferred"; reason: string; reserved: boolean; retryAt?: number };

export type PurchaseInput = {
  readonly worldId: string;
  readonly requestKey: string;
  readonly scope: WorldBudgetScope;
  /** Everything that decides what is being bought. A different one is a different purchase. */
  readonly operationFingerprint: string;
  readonly reserveMicroUsd: number;
  /** Resolve a provider-backed reservation for a new dispatch. Returning null refuses the purchase. */
  readonly prepareReservation?: () => Promise<number | null>;
  /** Only for an enrolled image edit whose prior send was proved unaccepted. */
  readonly imageCapacity?: ImageCapacityPermit;
  /**
   * How long this worker has, and what a dispatch needs of it.
   *
   * Checked HERE rather than by the caller, because between a caller deciding
   * there is time and a provider actually being called there are ledger reads
   * and a reservation - and a check that happens before all of that is a check
   * that can be true when it is asked and false when it matters. Omitted when
   * the caller has no deadline.
   */
  readonly dispatchWindow?: {
    readonly deadlineAt: number;
    /** The least a dispatch plus keeping its answer needs, before reserving. */
    readonly needMs: number;
    /** Room left after the call returns, for retaining it and settling. */
    readonly retainMs: number;
  };
  /**
   * Dispatches to the provider. Called at most once per request key, ever.
   *
   * `timeoutMs` is what is left of the window at the moment of the call, minus
   * the room to keep what comes back - null when there is no deadline. An
   * adapter that ignores it can outlive the request that is paying for it.
   *
   * Returns the bill when it can state one, and `unknownReason` when it cannot:
   * an answer whose usage is missing or whose model has no rate is a charge that
   * happened and cannot be described, not a free one.
   */
  readonly buy: (context: { readonly timeoutMs: number | null }) => Promise<{ bytes: Buffer; evidence: WorldChargeEvidence } | { bytes: Buffer; unknownReason: string }>;
};

const settledStates = new Set(["settled", "linked"]);
const capacityWait = (retryAt: number): PurchaseOutcome => ({
  kind: "deferred", reserved: true, reason: "The image provider's capacity retry is queued", retryAt,
});

/** Why this retained record is not this request's, or null when it is. */
function envelopeMismatch(retained: RetainedPurchase, input: PurchaseInput): string | null {
  if (retained.version !== RETAINED_PURCHASE_VERSION) return `retained record is ${retained.version}, not ${RETAINED_PURCHASE_VERSION}`;
  if (retained.worldId !== input.worldId) return `retained record belongs to world ${retained.worldId}`;
  if (retained.requestKey !== input.requestKey) return `retained record belongs to request ${retained.requestKey}`;
  if (retained.scope !== input.scope) return `retained record is scope ${retained.scope}, this request is ${input.scope}`;
  if (retained.operationFingerprint !== input.operationFingerprint) return "retained record is a different operation: the inputs changed";
  if (retainedPayloadDigest(retained.bytes) !== retained.payloadSha256) return "retained bytes do not match their own digest";
  return null;
}

/**
 * Why the ledger row is not this request's, or null when it is.
 *
 * The same three immutable fields `WorldBudget.reserve` pins. The reservation
 * amount is one of them: the ledger rejects a changed one, so accepting it here
 * would make replay the looser of the two paths.
 */
function requestMismatch(existing: WorldBudgetRequest, input: PurchaseInput): string | null {
  if (existing.scope !== input.scope) return `the ledger holds scope ${existing.scope}, this request is ${input.scope}`;
  if (existing.operationFingerprint !== input.operationFingerprint) return "the ledger holds a different operation under this key: the inputs changed";
  if (existing.reserveMicroUsd !== input.reserveMicroUsd) return `the ledger holds a reservation of ${existing.reserveMicroUsd}, this request asks for ${input.reserveMicroUsd}`;
  return null;
}

export async function purchaseOnce(
  deps: { ledger: PurchaseLedger; store: RetainedPurchaseStore },
  input: PurchaseInput,
): Promise<PurchaseOutcome> {
  const { worldId, requestKey } = input;
  const permit = input.scope === "image" ? input.imageCapacity : undefined;
  const existing = await deps.ledger.readRequest(worldId, requestKey);

  if (existing) {
    // Before anything is replayed or reconciled: is this even the same purchase?
    // `WorldBudget.reserve` makes this comparison, and the replay branches used
    // to return before ever reaching it.
    const wrong = requestMismatch(existing, input);
    if (wrong) return { kind: "unresolved", reason: `${requestKey}: ${wrong}` };
  }

  // Validate the durable address and read its contents BEFORE reserving or
  // dispatching, even for a new key. A key accepted by the ledger can still be
  // unusable by the store; discovering that after buying loses a paid answer.
  // A failed read must propagate, never masquerade as an empty slot.
  const retained = await deps.store.get(worldId, requestKey);
  if (retained) {
    const wrong = envelopeMismatch(retained, input);
    if (wrong) return { kind: "unresolved", reason: `${requestKey}: ${wrong}` };
    if (!existing) {
      return { kind: "unresolved", reason: `${requestKey}: a paid result is retained without its ledger reservation; reconcile it before any new purchase`, bytes: retained.bytes };
    }
  }

  if (existing && settledStates.has(existing.state)) {
    const bill = (existing as Extract<WorldBudgetRequest, { state: "settled" }>).evidence;
    if (!retained) {
      // Paid for and not kept. Buying again would charge twice for one picture;
      // calling it free would understate the world.
      return { kind: "unresolved", reason: `${requestKey} was paid for and its result was not kept; re-buying would charge twice` };
    }
    const kept = retained.evidence;
    if (!kept) {
      return { kind: "unresolved", reason: `${requestKey}: the ledger is settled but the retained result carries no bill`, bytes: retained.bytes };
    }
    // Compared with the ledger's OWN equality rule, every field of it. Matching
    // receipt ids are not proof of the same bill: a retained record can carry
    // the same three identifiers with a different amount and a different model,
    // which is a conflict `settle` would refuse.
    if (!sameChargeEvidence(kept, bill)) {
      return { kind: "unresolved", reason: `${requestKey}: the retained result carries a different bill than the settled charge (${kept.providerRequestId} / ${kept.amountMicroUsd}µ vs ${bill.providerRequestId} / ${bill.amountMicroUsd}µ)`, bytes: retained.bytes };
    }
    return { kind: "bought", bytes: retained.bytes, evidence: kept, replayed: true, settledFromRetained: false };
  }

  if (existing) {
    // A reservation with no settlement.
    if (retained) {
      // The call got through and only the last write was lost: settle from what
      // is on disk rather than paying again. This reconciles an `unknown` row
      // too - that is what the retained bill is for.
      if (retained.evidence) return settleFromRetained(deps, worldId, requestKey, { ...retained, evidence: retained.evidence });
      // Answered, kept, and unpriceable. Nothing to settle and nothing to buy -
      // but the hold has to be FINISHED, not merely reported.
      //
      // Retaining the answer and marking the charge unknown are two writes, and
      // dying between them left the row `pending` with an envelope that already
      // proves the charge cannot be stated. A restart saw the problem, said so,
      // and returned - leaving the world free to authorise more purchases on the
      // strength of a hold nobody had finished putting on. Completing it here is
      // idempotent: the row is already unknown on any later pass.
      const why = retained.unknownReason ?? "no reason recorded";
      const reason = input.scope === "image" ? retainedChargeReason(requestKey, why) : historicalReplayChargeReason(requestKey, why);
      if (existing.state !== "unknown") await deps.ledger.markUnknown(worldId, requestKey, reason);
      return { kind: "unresolved", reason, bytes: retained.bytes };
    }
    // Already declared abandoned by whoever owned the lease. Reporting that as
    // "still in flight" leaves a caller waiting forever for work somebody has
    // already given up on, and the world stays held either way.
    if (existing.state === "unknown") {
      const why = existing.unknownReasons.length ? existing.unknownReasons.join("; ") : "no reason recorded";
      return { kind: "unresolved", reason: `${requestKey} was given up on and nothing was retained: ${why}` };
    }
    // Nothing retained, still pending. EITHER a worker waiting on its provider
    // OR a dispatch that was lost - and from here the two look identical, so it
    // says so instead of guessing. Marking it unknown on a guess can hold an
    // entire world while a healthy call is still in flight.
    if (!permit || existing.state !== "pending" || existing.origin !== "reserved" ||
        existing.unknownReasons.length || existing.conflicts.length)
      return { kind: "in-progress", reason: `${requestKey} is reserved with nothing retained yet: either still in flight, or a dispatch that was lost` };
  }

  // Before the money is reserved, not before the caller decided to ask: every
  // read above this line takes time, and a window checked before them is a
  // window that can close while they run. Nothing is reserved and nothing is
  // marked - the next tick starts exactly where this one did.
  const reserveMicroUsd = input.prepareReservation ? await input.prepareReservation() : input.reserveMicroUsd;
  if (reserveMicroUsd === null) {
    return { kind: "unresolved", reason: `${requestKey} was not dispatched: no provider-backed charge bound for this image edit` };
  }
  const window = input.dispatchWindow;
  if (window && window.deadlineAt - Date.now() < window.needMs) {
    if (existing) return { kind: "in-progress", reason: `${requestKey} remains reserved after this turn` };
    return { kind: "deferred", reserved: false, reason: `${requestKey} was not dispatched: this request ends too soon to buy it and keep what it buys` };
  }

  const binding = { worldId, requestKey, operationFingerprint: input.operationFingerprint, reserveMicroUsd };
  if (existing) {
    if (existing.reserveMicroUsd !== reserveMicroUsd)
      return { kind: "unresolved", reason: `${requestKey} has a different retained reservation` };
    const claim = await permit?.claim(binding);
    if (!claim) return { kind: "in-progress", reason: `${requestKey} is reserved with no verified capacity retry` };
    if (claim !== "claimed") return capacityWait(claim.retryAt);
  } else {
    const reserved = await deps.ledger.reserve(worldId, {
      requestKey, scope: input.scope, operationFingerprint: input.operationFingerprint, reserveMicroUsd,
    });
    if (!reserved.acquired) return { kind: "in-progress", reason: `${requestKey} is held by another worker` };
  }

  // And again at the dispatch itself. The reservation is a durable write and it
  // can be slow; what the provider gets is what is ACTUALLY left, so the answer
  // and the writing down of it both happen inside the request that paid for it.
  let timeoutMs: number | null = null;
  if (window) {
    timeoutMs = window.deadlineAt - Date.now() - window.retainMs;
    if (timeoutMs <= 0) {
      if (permit) return capacityWait(await permit.defer(binding, 0, false, "window"));
      return { kind: "deferred", reserved: true,
        reason: `${requestKey} was reserved and NOT dispatched: the ledger itself outlasted the window, so no charge happened and the reservation needs releasing by hand` };
    }
  }

  let bought: Awaited<ReturnType<PurchaseInput["buy"]>>;
  try {
    bought = await input.buy({ timeoutMs });
  } catch (error) {
    if (permit && error instanceof UnsentPaint && error.worldId === worldId && error.requestKey === requestKey &&
        error.fingerprint === binding.operationFingerprint) {
      return capacityWait(await permit.defer(binding, 0, false, error.category));
    }
    if (permit && error instanceof ImageCapacityRefusal)
      return capacityWait(await permit.defer(binding, error.retryAfterMs, error.retryProhibited));
    // Dispatched and lost by this worker, which DOES know its own call failed.
    const reason = `${requestKey} failed after dispatch: ${error instanceof Error ? error.message : String(error)}`;
    await deps.ledger.markUnknown(worldId, requestKey, reason);
    return { kind: "unresolved", reason };
  }

  // Bytes, bill and the identity of the operation, together, BEFORE the ledger
  // is settled. After this line an interruption costs a restart, not a second
  // purchase - and the record can prove whose purchase it was.
  const base = {
    version: RETAINED_PURCHASE_VERSION, worldId, requestKey, scope: input.scope,
    operationFingerprint: input.operationFingerprint,
    payloadSha256: retainedPayloadDigest(bought.bytes), bytes: bought.bytes,
  } as const;

  /** Paid for, and no amount anybody can record. Keep the picture; hold the charge. */
  const unpriceable = async (why: string): Promise<PurchaseOutcome> => {
    // An amount nobody can support recorded as an invoice reads as free, so
    // nothing is settled - but the bytes were bought and are kept regardless.
    try {
      await deps.store.put(worldId, requestKey, { ...base, evidence: null, unknownReason: why });
    } catch (error) {
      if (!(error instanceof RetainedPurchaseRefused) || !error.permanent) throw error;
      // Dropping the bill cannot repair an invalid address or an oversized
      // answer. Finish the conservative hold even when neither envelope can
      // be stored, and let the owning caller retain the returned bytes.
      const reason = `${requestKey}: the provider answered but its result could not be durably retained (${error.message}); the charge is unknown (${why})`;
      await deps.ledger.markUnknown(worldId, requestKey, reason);
      return { kind: "unresolved", reason, bytes: bought.bytes };
    }
    const reason = retainedChargeReason(requestKey, why);
    await deps.ledger.markUnknown(worldId, requestKey, reason);
    return { kind: "unresolved", reason, bytes: bought.bytes };
  };

  if (!("evidence" in bought)) return unpriceable(bought.unknownReason);

  // A BILL THE LEDGER WILL NEVER ACCEPT IS NOT A REASON TO LOSE THE PICTURE.
  //
  // The durable store refuses to keep a bill settlement would refuse, and it is
  // right to - but it refuses the whole record, bytes and all, and it does so
  // BEFORE the settlement path that knows how to handle this. So an adapter
  // returning a malformed receipt threw away a render that had already been
  // paid for and left the request pending with nothing to reconcile from.
  //
  // Canonicalised here, against the ledger's own rule, while there is still
  // somewhere to put the answer. ONE receipt goes to both the store and the
  // ledger, so the two cannot disagree about what was bought: an adapter
  // handing over a wider object than the contract had its answer kept by one
  // side and refused by the other, and a usage map with a prototype key was
  // silently altered on its way to disk and then settled in its altered form.
  let receipt: WorldChargeEvidence;
  try { receipt = canonicalChargeEvidence(bought.evidence); }
  catch (error) {
    if (!(error instanceof WorldBudgetError)) throw error;
    return unpriceable(`the provider's bill cannot be recorded (${error.message})`);
  }

  const record = { ...base, evidence: receipt, unknownReason: null };
  try {
    await deps.store.put(worldId, requestKey, record);
  } catch (error) {
    // A store that will never hold this record must not be the reason a paid
    // answer disappears. Permanent refusals become an unpriceable purchase -
    // the bytes kept, the charge held for a person. A transient one is raised,
    // because retrying it IS the right answer and holding a world over a
    // database blip is not.
    if (!(error instanceof RetainedPurchaseRefused) || !error.permanent) throw error;
    return unpriceable(`the bill was refused by the store that has to keep it (${error.message})`);
  }
  return settleFromRetained(deps, worldId, requestKey, record, false);
}

/**
 * Settle from a retained record, and tell a bill the ledger will never accept
 * apart from a write that merely did not land.
 *
 * Evidence the ledger calls invalid is permanent: retrying it changes nothing,
 * and leaving the row `pending` holds the reservation open forever while the
 * result sits on disk unusable. It becomes an unknown charge, which is what it
 * is. A transient failure keeps the row as it was, so the retained bill can
 * settle it on the next pass.
 */
async function settleFromRetained(
  deps: { ledger: PurchaseLedger }, worldId: string, requestKey: string,
  retained: RetainedPurchase & { evidence: WorldChargeEvidence }, replayed = true,
): Promise<PurchaseOutcome> {
  try {
    await deps.ledger.settle(worldId, requestKey, retained.evidence);
  } catch (error) {
    if (error instanceof WorldBudgetError && error.code === "invalid_input") {
      const reason = `${requestKey}: the provider's bill cannot be recorded (${error.message}); the result is retained and the charge is unknown`;
      await deps.ledger.markUnknown(worldId, requestKey, reason);
      return { kind: "unresolved", reason, bytes: retained.bytes };
    }
    throw error;
  }
  return { kind: "bought", bytes: retained.bytes, evidence: retained.evidence, replayed, settledFromRetained: replayed };
}

/**
 * Give up on a reservation this caller knows is abandoned.
 *
 * Separate from `purchaseOnce` on purpose: only whoever owns the lease can tell
 * a dead worker from a slow provider, and the conservative unknown-charge mark
 * is destructive enough that guessing is worse than waiting.
 */
export async function abandonReservation(ledger: PurchaseLedger, worldId: string, requestKey: string, reason: string): Promise<void> {
  await ledger.markUnknown(worldId, requestKey, `${requestKey} abandoned: ${reason}; the provider may have been billed`);
}

import { QA_PILOT_COMPLETION_CAP_MICRO_USD } from "../../domain/generation/qa-world-budget-policy";
import { QA_KINGDOM_TAIL_CAP } from "../../domain/generation/qa-completion-capacity";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { auditWorldBudget, WorldBudget, WorldBudgetError, type WorldBudgetAudit, type WorldBudgetRepository, type WorldBudgetSnapshot, type WorldReservationInput, type WorldLinkInput, type WorldChargeEvidence, type WorldBudgetOptions, type WorldUnknownContinuationInput, type WorldAutomaticImageRecoveryInput, type WorldAutomaticReviewRecoveryInput, type WorldAutomaticReviewRecoveryV2Input, type WorldAutomaticReviewRecoveryV3Input, type WorldAutomaticReviewRecoveryV4Input, type WorldAutomaticReviewRecoveryV5Input } from "./world-budget";

export const BOARD_WIZARD_CAP_MICRO_USD = 4_000_000;
/** A lean world's ceiling (local-patch-lean/v1): four dollars. A separately authenticated completion grant may authorize one existing source revision. The owner's, 19 October 2026: the
 * target stays under three, and a world a few cents over it must never stop for them. */
export const LEAN_BOARD_WIZARD_CAP_MICRO_USD = 4_000_000;
/** Read-only consumers must show the SAME commercial ceiling as reservations,
 * not the generic ledger's wider5USD maximum. This never grants an extension. */
export function applyBoardWizardBudgetCap(audit: WorldBudgetAudit, capMicroUsd = BOARD_WIZARD_CAP_MICRO_USD): WorldBudgetAudit {
  if (capMicroUsd !== BOARD_WIZARD_CAP_MICRO_USD && capMicroUsd !== LEAN_BOARD_WIZARD_CAP_MICRO_USD && capMicroUsd !== 5_000_000
    && capMicroUsd !== 6_000_000 && capMicroUsd !== QA_KINGDOM_TAIL_CAP && capMicroUsd !== 8_000_000 && capMicroUsd !== 10_000_000 && capMicroUsd !== QA_PILOT_COMPLETION_CAP_MICRO_USD)
    throw new Error("Unsupported verified QA budget cap");
  const overCapMicroUsd = Math.max(0, audit.committedMicroUsd - capMicroUsd), remainingMicroUsd = Math.max(0, capMicroUsd - audit.committedMicroUsd);
  const held = audit.held || overCapMicroUsd > 0;
  return { ...audit, capMicroUsd, overCapMicroUsd, remainingMicroUsd, held, canReserve: !held && remainingMicroUsd > 0,
    state: held ? "held" : remainingMicroUsd === 0 ? "exhausted" : "open" };
}
/** A verified grant above the default ceiling. */
export interface BoardWizardBudgetGrant { worldId: string; capMicroUsd: 5_000_000 | 6_000_000 | typeof QA_KINGDOM_TAIL_CAP | 8_000_000 | 10_000_000 | typeof QA_PILOT_COMPLETION_CAP_MICRO_USD; authorizationSha256: string;
  /** The extra dollar admits only the named new painting. Old pictures replay,
   * and their full ordinary review reservations still use the cumulative cap. */
  readonly imageAboveBaseOnly?: { readonly baseCapMicroUsd: 4_000_000; readonly requestKey: string; readonly reserveMicroUsd: number };
  /** explicit-existing-qa-sunburst-tail-completion/v1: the same rule for a frozen finite set
   * of at most three named Sunburst images, each at exactly its 150000 reservation. Never
   * beside `imageAboveBaseOnly`. */
  readonly imageAboveBaseSet?: { readonly baseCapMicroUsd: 4_000_000; readonly requests: readonly { readonly requestKey: string; readonly reserveMicroUsd: number }[] } }
/** At most this many named images in one finite set. */
export const IMAGE_ABOVE_BASE_SET_MAX = 3;
/** A lean world's lower ceiling (local-patch-lean/v1): never a grant. */
export interface BoardWizardBudgetCeiling { worldId: string;
  /** Four dollars for every lean/Kingdom pin up to v5; the hard ceiling of a kingdom-generation/v6 ($7) or v7 ($6) pin. */
  capMicroUsd: typeof LEAN_BOARD_WIZARD_CAP_MICRO_USD | typeof QA_KINGDOM_TAIL_CAP | 6_000_000; authorizationSha256: string }
export type BoardWizardBudgetExtension = BoardWizardBudgetGrant | BoardWizardBudgetCeiling;
export type BoardWizardBudgetExtensionResolver = (worldId: string) => Promise<BoardWizardBudgetExtension | null>;
/** A worker-local authority. It is never installed as the world's ordinary cap. */
export interface BoardWizardOwnerRepairBudgetGrant {
  kind: "owner-repair";
  worldId: string;
  capMicroUsd: BoardWizardBudgetExtension["capMicroUsd"];
  authorizationSha256: string;
  requests: readonly { scope: "image" | "judge"; requestKey: string; reservationCapMicroUsd: number }[];
  countedUnknownRequestKeys: ReadonlySet<string>;
}
type OwnerRepairBudgetResolver = (snapshot: WorldBudgetSnapshot, baseCapMicroUsd: BoardWizardOwnerRepairBudgetGrant["capMicroUsd"]) => Promise<BoardWizardOwnerRepairBudgetGrant>;
/** paint-width/v1: money a NEW reservation must leave untouched beside its own hold, evaluated against
 * the very ledger revision the reservation commits on (a lost CAS replays it on the fresh snapshot). */
export type BoardWizardReservationHeadroom = (worldId: string, request: { scope: string; requestKey: string; reserveMicroUsd: number },
  snapshot: WorldBudgetSnapshot) => Promise<number>;
const ledgerCap = (cap: BoardWizardOwnerRepairBudgetGrant["capMicroUsd"]) => cap === 4_000_000 ? 5_000_000 : cap;
/** Narrower commercial cap, enforced INSIDE the same serializable transaction.
 * Actual settlements/imports are never discarded, including provider overruns. */
export function boardWizardBudget(repository: WorldBudgetRepository, attempt = 1, options: WorldBudgetOptions = {},
  resolveExtension?: BoardWizardBudgetExtensionResolver, additionalReservationCap?:
    (worldId: string, request: { scope: string; requestKey: string }, snapshot: WorldBudgetSnapshot) => Promise<number | null>,
  resolveOwnerRepair?: OwnerRepairBudgetResolver,
  isolate?: (snapshot: WorldBudgetSnapshot, request?: WorldReservationInput) => Promise<ReadonlySet<string>>,
  reservationHeadroom?: BoardWizardReservationHeadroom) {
  if (attempt !== 1 && attempt !== 2) throw new Error("Only two board attempts are authorized");
  const authorityFor = async (worldId: string) => {
    const extension = await resolveExtension?.(worldId);
    if (!extension) return { cap: BOARD_WIZARD_CAP_MICRO_USD, imageAboveBaseOnly: undefined, imageAboveBaseSet: undefined } as const;
    if (extension.worldId !== worldId || (extension.capMicroUsd !== LEAN_BOARD_WIZARD_CAP_MICRO_USD && extension.capMicroUsd !== 5_000_000
      && extension.capMicroUsd !== 6_000_000 && extension.capMicroUsd !== QA_KINGDOM_TAIL_CAP && extension.capMicroUsd !== 8_000_000 && extension.capMicroUsd !== 10_000_000 && extension.capMicroUsd !== QA_PILOT_COMPLETION_CAP_MICRO_USD) || !/^[a-f0-9]{64}$/.test(extension.authorizationSha256)) {
      throw new WorldBudgetError("invalid_input", "Verified budget extension does not bind this exact world");
    }
    const imageAboveBaseOnly = "imageAboveBaseOnly" in extension ? extension.imageAboveBaseOnly : undefined;
    if (imageAboveBaseOnly && (extension.capMicroUsd !== 5_000_000 || imageAboveBaseOnly.baseCapMicroUsd !== 4_000_000
      || !/^[A-Za-z0-9_:.-]{1,240}$/.test(imageAboveBaseOnly.requestKey)
      || !Number.isSafeInteger(imageAboveBaseOnly.reserveMicroUsd) || imageAboveBaseOnly.reserveMicroUsd <= 0))
      throw new WorldBudgetError("invalid_input", "Finite image capacity must bind one exact request at the original ceiling");
    const imageAboveBaseSet = "imageAboveBaseSet" in extension ? extension.imageAboveBaseSet : undefined;
    if (imageAboveBaseSet && (imageAboveBaseOnly || extension.capMicroUsd !== 5_000_000 || imageAboveBaseSet.baseCapMicroUsd !== 4_000_000
      || !Array.isArray(imageAboveBaseSet.requests) || imageAboveBaseSet.requests.length < 1 || imageAboveBaseSet.requests.length > IMAGE_ABOVE_BASE_SET_MAX
      || new Set(imageAboveBaseSet.requests.map(r => r.requestKey)).size !== imageAboveBaseSet.requests.length
      || imageAboveBaseSet.requests.some(r => !/^[A-Za-z0-9_:.-]{1,240}$/.test(r.requestKey) || r.reserveMicroUsd !== SUNBURST_IMAGE_RESERVE_MICRO_USD)))
      throw new WorldBudgetError("invalid_input", "Finite image set must bind at most three distinct exact requests at the original ceiling");
    return { cap: extension.capMicroUsd, imageAboveBaseOnly, imageAboveBaseSet };
  };
  const capFor = async (worldId: string) => (await authorityFor(worldId)).cap;
  const ownerGrantFor = async (snapshot: WorldBudgetSnapshot) => {
    const baseCap = await capFor(snapshot.worldId);
    const grant = await resolveOwnerRepair!(snapshot, baseCap);
    if (attempt !== 1 || grant.kind !== "owner-repair" || grant.worldId !== snapshot.worldId || !/^[a-f0-9]{64}$/.test(grant.authorizationSha256)
      || grant.capMicroUsd !== baseCap && !((grant.capMicroUsd === 5_000_000 || grant.capMicroUsd === 6_000_000) && grant.capMicroUsd > baseCap))
      throw new WorldBudgetError("invalid_input", "Owner repair budget does not bind this exact world and ceiling");
    return { grant, baseCap };
  };
  const reservationCapFor = async (worldId: string, request: { scope: string; requestKey: string; reserveMicroUsd: number }) => {
    const { cap, imageAboveBaseOnly: only, imageAboveBaseSet: set } = await authorityFor(worldId);
    if (set) {
      // Like the single named image: a named key with the wrong scope or reservation refuses even below four dollars.
      const named = set.requests.find(r => r.requestKey === request.requestKey);
      if (named && (request.scope !== "image" || request.reserveMicroUsd !== named.reserveMicroUsd))
        throw new WorldBudgetError("invalid_input", "Named completion image requires its exact scope and reservation");
      return request.scope !== "judge" && !named ? set.baseCapMicroUsd : cap;
    }
    if (only && request.requestKey === only.requestKey && (request.scope !== "image" || request.reserveMicroUsd !== only.reserveMicroUsd))
      throw new WorldBudgetError("invalid_input", "Named completion image requires its exact scope and reservation");
    return only && request.scope !== "judge" && request.requestKey !== only.requestKey ? only.baseCapMicroUsd : cap;
  };
  const guarded: WorldBudgetRepository = { transactWorld: (worldId, work) => repository.transactWorld(worldId, tx => work({ snapshot: tx.snapshot,
    createRequest: async request => {
      // Only a new reservation asks for capacity. A linked alias's charge is the canonical row's, counted once;
      // an unknown charge recorded as spent (`recordUnknown`) grants no dispatch and must be counted whatever the room.
      const fresh = !resolveOwnerRepair && request.origin === "reserved" && request.state === "pending";
      const committed = fresh ? auditWorldBudget(tx.snapshot).committedMicroUsd : 0;
      const ceiling = fresh ? Math.min(await reservationCapFor(worldId, request),
        await additionalReservationCap?.(worldId, request, tx.snapshot) ?? Infinity) : Infinity;
      if (fresh && committed + request.reserveMicroUsd > ceiling) {
        throw new WorldBudgetError("cap_exceeded", "Reservation exceeds the inclusive authorized QA world ceiling",
          { worldId, requestKey: request.requestKey, scope: request.scope, operationFingerprint: request.operationFingerprint,
            reserveMicroUsd: request.reserveMicroUsd });
      }
      const headroom = fresh && reservationHeadroom ? await reservationHeadroom(worldId, request, tx.snapshot) : 0;
      if (!Number.isSafeInteger(headroom) || headroom < 0) throw new WorldBudgetError("invalid_input", "Reservation headroom must be a nonnegative integer");
      if (headroom && committed + request.reserveMicroUsd + headroom > ceiling) {
        throw new WorldBudgetError("cap_exceeded", "Reservation leaves too little for the reviews already owed in this world",
          { worldId, requestKey: request.requestKey, scope: request.scope, operationFingerprint: request.operationFingerprint,
            reserveMicroUsd: request.reserveMicroUsd });
      }
      return tx.createRequest(request);
    },
    updateRequest: (key, request) => tx.updateRequest(key, request),
    ...(tx.appendUnknownContinuationApproval ? { appendUnknownContinuationApproval: (approval: Parameters<NonNullable<typeof tx.appendUnknownContinuationApproval>>[0]) => tx.appendUnknownContinuationApproval!(approval) } : {}),
  })) };
  const key = (value: string) => attempt === 1 ? value : `attempt-2:${value}`;
  class AttemptBudget extends WorldBudget {
    existingReservationCap(worldId: string, input: Pick<WorldReservationInput, "requestKey" | "scope" | "reserveMicroUsd">) {
      return reservationCapFor(worldId, { ...input, requestKey: key(input.requestKey) });
    }
    override async audit(worldId: string) {
      if (resolveOwnerRepair) return repository.transactWorld(worldId, async tx => {
        const { grant } = await ownerGrantFor(tx.snapshot);
        return applyBoardWizardBudgetCap(auditWorldBudget(tx.snapshot, ledgerCap(grant.capMicroUsd), grant.countedUnknownRequestKeys), grant.capMicroUsd);
      });
      const audit = await super.audit(worldId), capMicroUsd = await capFor(worldId);
      if (isolate && attempt === 1 && capMicroUsd === 6_000_000 && audit.held && audit.unknownRequestKeys.length)
        return repository.transactWorld(worldId, async tx =>
          auditWorldBudget(tx.snapshot, 6_000_000, await isolate(tx.snapshot)));
      return applyBoardWizardBudgetCap(audit, capMicroUsd);
    }
    override reserve(worldId: string, input: WorldReservationInput) { return super.reserve(worldId, { ...input, requestKey: key(input.requestKey) }); }
    override readRequest(worldId: string, requestKey: string) { return super.readRequest(worldId, key(requestKey)); }
    override settle(worldId: string, requestKey: string, evidence: WorldChargeEvidence, options?: { onlyPending?: boolean }) { return super.settle(worldId, key(requestKey), evidence, options); }
    override link(worldId: string, input: WorldLinkInput) { return super.link(worldId, { ...input, requestKey: key(input.requestKey), canonicalRequestKey: key(input.canonicalRequestKey) }); }
    override markUnknown(worldId: string, requestKey: string, reason: string, options?: { onlyPending?: boolean }) { return super.markUnknown(worldId, key(requestKey), reason, options); }
    override recordUnknown(worldId: string, input: WorldReservationInput & { reason: string }) { return super.recordUnknown(worldId, { ...input, requestKey: key(input.requestKey) }); }
    override readContinuationApproval(worldId: string, requestKey: string) { return super.readContinuationApproval(worldId, key(requestKey)); }
    override authorizeUnknownContinuation(worldId: string, input: WorldUnknownContinuationInput) { return super.authorizeUnknownContinuation(worldId, { ...input, requestKey: key(input.requestKey) }); }
    override authorizeAutomaticImageRecovery(worldId: string, input: WorldAutomaticImageRecoveryInput) { return super.authorizeAutomaticImageRecovery(worldId, { ...input, requestKey: key(input.requestKey) }); }
    override authorizeAutomaticReviewRecovery(worldId: string, input: WorldAutomaticReviewRecoveryInput) { return super.authorizeAutomaticReviewRecovery(worldId, { ...input, requestKey: key(input.requestKey) }); }
    override authorizeAutomaticReviewRecoveryV2(worldId: string, input: WorldAutomaticReviewRecoveryV2Input) { return super.authorizeAutomaticReviewRecoveryV2(worldId, { ...input, requestKey: key(input.requestKey) }); }
    override authorizeAutomaticReviewRecoveryV3(worldId: string, input: WorldAutomaticReviewRecoveryV3Input) { return super.authorizeAutomaticReviewRecoveryV3(worldId, { ...input, requestKey: key(input.requestKey) }); }
    override authorizeAutomaticReviewRecoveryV4(worldId: string, input: WorldAutomaticReviewRecoveryV4Input) { return super.authorizeAutomaticReviewRecoveryV4(worldId, { ...input, requestKey: key(input.requestKey) }); }
    override authorizeAutomaticReviewRecoveryV5(worldId: string, input: WorldAutomaticReviewRecoveryV5Input) { return super.authorizeAutomaticReviewRecoveryV5(worldId, { ...input, requestKey: key(input.requestKey) }); }
  }
  return new AttemptBudget(guarded, { ...options,
    // Only this verified resolver can raise the generic maximum for this world.
    resolveCapMicroUsd: async worldId => ledgerCap(await capFor(worldId)),
    resolveReservationPolicy: resolveOwnerRepair ? async (snapshot, request) => {
      const { grant, baseCap } = await ownerGrantFor(snapshot);
      const allowed = grant.requests.find(item => item.requestKey === request.requestKey && item.scope === request.scope);
      if (!allowed) throw new WorldBudgetError("cap_exceeded", "Request is outside the owner repair submission", { worldId: snapshot.worldId, ...request });
      const cap = ledgerCap(grant.capMicroUsd);
      if (auditWorldBudget(snapshot, cap).pendingRequestKeys.length)
        throw new WorldBudgetError("world_held", "A live request blocks a new owner repair reservation");
      const originalRequestCap = grant.capMicroUsd === baseCap ? await reservationCapFor(snapshot.worldId, request) : grant.capMicroUsd;
      return { capMicroUsd: cap, reservationCapMicroUsd: Math.min(originalRequestCap, allowed.reservationCapMicroUsd),
        countedUnknownRequestKeys: grant.countedUnknownRequestKeys };
    } : isolate && attempt === 1 ? async (snapshot, request) => {
      const cap = await capFor(snapshot.worldId);
      const needsProof = cap === 6_000_000 && snapshot.requests.some(r => r.state === "unknown");
      return { capMicroUsd: ledgerCap(cap), reservationCapMicroUsd: await reservationCapFor(snapshot.worldId, request),
        countedUnknownRequestKeys: needsProof ? await isolate(snapshot, request) : new Set<string>() };
    } : undefined,
  });
}

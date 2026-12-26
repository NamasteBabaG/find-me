import { boardReviewKey } from "../../domain/scene/board-review-key";
import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { singleMediumReviewPolicyOf } from "./single-medium-policy";
import { STRUCTURED_SERVER_RETRY } from "./structured-server-marker";
import { structuredServerProof26 } from "./structured-server-recovery";
import { OVERLOAD_CONTINUATION, OVERLOAD_WORLD_BOUND, DEFAULT_OVERLOAD, DEFAULT_OVERLOAD_AFTER_FLEX, isDefaultOverload, eligibleOverload, failedFlexOverload } from "../../domain/generation/review-overload";
import { overloadWorld, firstFlexFault } from "./review-overload-proof";
import { singleTransportChargeSettled } from "../../domain/generation/single-transport-continuation";
import { boardsOfWorlds } from "../world-catalog.service";
import { backgroundPolicyOfIntent } from "./continuity-background";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, isSingleVisualReviewVersion, type SingleVisualReviewVersion } from "../../domain/generation/single-visual-review";
import { singleLowReviewAuthorization as detectivesSingleReviewAuthorization, hasSingleLowCapacity as hasDetectivesLowCapacity } from "./single-low-policy";
import { detectiveAutomaticRecoveryQualified } from "./detective-automatic-recovery";
import { hasLocalPatchCapability } from "../../domain/scene/local-patch-family";
import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { interruptedLocalPatchReviewRequest } from "../../domain/scene/local-patch-review-request";
import { boardWizardBudgetOf, boardWizardWorldId, readBoardWizardBudgetAuthority } from "./board-conditioned-wizard";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { worldCeilingMicroUsdOf } from "./world-cost-rule";
import { boardWizardBudget } from "./board-wizard-budget";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../infra/db/world-budget-repository";
import { admittedUnknownReviewRecovery } from "./unknown-review-recovery";
import { identityRevisionPending } from "./identity-source-revision-state";
import type { prepareLocalPatchBoardReview } from "./local-patch-board-review";
import { fenceLocalPatchImages, LocalPatchRetainedPurchaseStore } from "./local-patch-lifecycle";
import { sha256Bytes } from "./fixed-sprite";
import { WorldBudgetError, type WorldAutomaticReviewRecovery, type WorldAutomaticReviewRecoveryV2, type WorldAutomaticReviewRecoveryV3, type WorldAutomaticReviewRecoveryV4, type WorldAutomaticReviewRecoveryV5 } from "./world-budget";
import { WORLD_AUTOMATIC_REVIEW_RECOVERY_V1_LIMIT, WORLD_AUTOMATIC_REVIEW_RECOVERY_V2_LIMIT, WORLD_AUTOMATIC_REVIEW_RECOVERY_V3_LIMIT, WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT } from "../../domain/generation/world-budget";
import type { QaCompletionReceipt } from "../../domain/generation/qa-completion-capacity";
import { boardConditioningHash } from "./board-conditioned-source";
import type { EvidenceRole, EvidenceStrategy } from "../../domain/scene/local-patch-evidence-policy";
import { dualReviewReserves } from "../../domain/generation/dual-review-reserve";
import { SUBJECT_REVIEW_RECOVERY, subjectUpgradeOf } from "./subject-enrollment";
import { BACKGROUND_REVIEW_TRANSPORT, expiredMediumResponse, type BackgroundReviewRound } from "../../domain/generation/background-review-round";
import type { WorldBudgetRequest } from "../../domain/generation/world-budget";
import type { RetainedPurchase } from "../../domain/generation/retained-purchase";
import { paidRetryOrder, verifiedRetryOrder } from "../../domain/spend-policy";
import { paidRetryProvider } from "./local-patch-spend-pause";
import { backgroundRoundOfKey, backgroundRoundsOnImage, backgroundRoundTerminal, providerEndedFailed } from "./continuity-background";
import { backgroundFailureKind } from "../../domain/generation/background-provider-error";
import { leanFailureAdmission, REVIEW_INTERRUPTION_POLICY_V3 } from "../../domain/generation/lean-review-recovery";
import { leanReviewRecoveryOf } from "./lean-review-recovery-pin";
import { leanCapacityRecoveryOf } from "./lean-capacity-recovery-pin";
import { CAPACITY_REVIEW_POLICY, capacityFailureCode } from "../../domain/generation/lean-capacity-recovery";

export const REVIEW_INTERRUPTION_POLICY = "local-patch-review-interruption/v1" as const;
/** The same rules for a world enrolled in the subject upgrade, once its two v1 records are spent. */
export const REVIEW_INTERRUPTION_POLICY_V2 = "local-patch-review-interruption/v2" as const;
/** A world pinned to local-patch-lean-review-recovery/v1, once its v1 and v2 records are spent. */
export { REVIEW_INTERRUPTION_POLICY_V3 };
type Prepared = Extract<Awaited<ReturnType<typeof prepareLocalPatchBoardReview>>, { ready: true }>;
type Question = { role: EvidenceRole; strategy: EvidenceStrategy; single?: SingleVisualReviewVersion; reserveMicroUsd?: number; continued?: number };
/** A background response the provider itself ended `failed`, with no text and no usage (first seen 19 October, Flex). */
export const PROVIDER_FAILED_SHAPE = "background-provider-failed/v1" as const;

/**
 * The retained shapes an automatic continuation admits, and nothing else:
 *  - `timeout`: no answer at all (a synchronous transport timeout: every field empty);
 *  - `provider-failed`: a background response its provider ended `failed`, with no answer text and no usage, read once
 *    from its own response id. Whether it was billed cannot be stated, so it stays an unknown charge, counted in full.
 * A provider-failed reply that carries usage or text, another status, or another reason is not an interruption.
 */
export function interruptionShape(unknownReason: string | null, reply: Record<string, unknown> | null): "timeout" | "provider-failed" | null {
  if (!reply) return null;
  if (unknownReason === "Grouped review charge could not be verified" && reply.wireFault === "timeout" && reply.costUnknown === true
    && ["raw", "usage", "requestId", "model", "finishReason"].every(key => reply[key] === null)) return "timeout";
  if (unknownReason === "Background review charge could not be verified" && reply.transport === BACKGROUND_REVIEW_TRANSPORT
    && reply.providerStatus === "failed" && reply.wireFault === "http" && reply.costUnknown === true && reply.finishReason === "failed"
    && reply.raw === null && reply.usage === null && typeof reply.requestId === "string" && reply.requestId === reply.responseId) return "provider-failed";
  return null;
}

/**
 * The interruption a retained unknown answer records, when the automatic continuation admits it: its exact shape and,
 * for a provider-declared failure, the failed outcome its own background round recorded for that same response.
 * Reads only; never a provider. A retained payload alone never satisfies it.
 */
export async function admittedInterruption(c: Pick<Container, "db">, gameId: string, worldId: string, requestKey: string,
  retained: { readonly unknownReason: string | null; readonly bytes: Buffer }): Promise<{ shape: "timeout" | "provider-failed"; reply: Record<string, unknown> } | null> {
  let reply: Record<string, unknown> | null;
  try { reply = JSON.parse(retained.bytes.toString()); } catch { return null; }
  const shape = interruptionShape(retained.unknownReason, reply);
  if (!shape || !reply) return null;
  // A background response the provider ended `failed` is admitted only as its round recorded it: that response, unpriced.
  if (shape === "provider-failed") {
    const terminal = await backgroundRoundTerminal(c.db, gameId, worldId, requestKey);
    if (terminal?.kind !== "outcome" || terminal.state !== "unpriced" || terminal.providerStatus !== "failed"
      || terminal.responseId !== reply.requestId) return null;
  }
  return { shape, reply };
}

/** Only the automatic slice can use this evidence. Historical/operator
 * continuations and overload allowances retain their original limits. */
export function expiredReviewInterruption(gameId: string, worldId: string, requestKey: string,
  request: WorldBudgetRequest, retained: RetainedPurchase, round: BackgroundReviewRound) {
  if (request.state !== "unknown" || request.origin !== "reserved" || request.scope !== "judge"
    || request.conflicts.length || "evidence" in request || request.requestKey !== requestKey
    || retained.unknownReason !== "The background response expired before its result was read"
    || retained.evidence || retained.scope !== "judge" || retained.requestKey !== requestKey
    || retained.worldId !== worldId || retained.operationFingerprint !== request.operationFingerprint) return null;
  try {
    const reply = JSON.parse(retained.bytes.toString()) as Record<string, unknown>;
    return expiredMediumResponse(round, { gameId, worldId, requestKey, fingerprint: request.operationFingerprint,
      reserveMicroUsd: request.reserveMicroUsd, unknownReasons: request.unknownReasons }, reply)
      ? { shape: "expired" as const, reply } : null;
  } catch { return null; }
}

/** Older slices explained a missing MEDIUM answer before they could continue it.
 * Match the exact engine text, then prove the named charge against the ledger,
 * retained answer and submitted round. This read never authorizes a purchase. */
export async function verifiedExpiredReviewHold(c: Pick<Container, "db">, gameId: string, reason: string | null, policy: string) {
  const prefix = policy + ": ";
  const suffix = " is an unknown charge the automatic continuation does not admit (The background response expired before its result was read); a person reconciles or authorizes it";
  if (!reason?.startsWith(prefix) || !reason.endsWith(suffix)) return null;
  const key = reason.slice(prefix.length, -suffix.length);
  if (!boardReviewKey(key)) return null;
  const worldId = boardWizardWorldId(gameId);
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(c.db).read(worldId);
  const request = ledger?.snapshot.requests.find(row => row.requestKey === key);
  if (!request || !interruptedLocalPatchReviewRequest(key, request.operationFingerprint)
    || await worldCeilingMicroUsdOf(c.db, gameId) !== 6_000_000) return null;
  const retained = await new PrismaRetainedPurchaseStore(c.db).get(worldId, key);
  const round = retained && await backgroundRoundOfKey(c.db, gameId, worldId, key);
  return retained && round && expiredReviewInterruption(gameId, worldId, key, request, retained, round) ? key : null;
}

/**
 * Why a provider-declared failure may not be continued automatically, or null when it may (local-patch-lean-review-
 * recovery/v1). In every world, its recorded kind: a failure of the request itself, a flagged image or the account is
 * never asked again (a code is recorded only from background-provider-error/v1 on, so no earlier record reads
 * differently). In a pinned world also its image's bound: how many default-tier questions of the same role about the
 * same pixels the provider has ended `failed` (two questions of one round failing side by side count once each, per
 * role). Reads only; never a provider.
 */
export async function providerFailureRefusal(c: Pick<Container, "db">, gameId: string, worldId: string, requestKey: string,
  /** `pinned`: read as a pinned world would read it (a person's plan before the pin is written); default: the world's own pin. */
  options: { pinned?: boolean } = {}): Promise<string | null> {
  const round = await backgroundRoundOfKey(c.db, gameId, worldId, requestKey);
  if (round?.terminal?.kind !== "outcome") return `${requestKey}: its round recorded no outcome`;
  const pinned = options.pinned ?? !!await leanReviewRecoveryOf(c.db, gameId);
  const rounds = pinned ? await backgroundRoundsOnImage(c.db, gameId, round.intent.binding) : [];
  const role = rounds.find(one => one.requestKey === requestKey)?.role;
  const defaultTierFailures = rounds.filter(one => one.role === role && one.tier === "default" && providerEndedFailed(one)).length;
  const decision = leanFailureAdmission({ errorCode: round.terminal.errorCode, defaultTierFailures });
  return decision.admit ? null : `${requestKey}: ${decision.reason}`;
}

/** A new evidence question, never a re-buy or a quality approval. Only an exact
 * retained no-response transport failure, or a background response its provider
 * ended `failed` with no text and no usage, qualifies (`interruptionShape`). The full unknown charge
 * stays reserved; at most two such continuations fit the unchanged world cap,
 * and an enrolled world (subject-enrollment.ts) at most four more (v2). */
export async function recoverPreparedLocalPatchReview(c: Container, prepared: Prepared,
  fence?: (tx: Prisma.TransactionClient) => Promise<void>,
  /** The interrupted question's role and variant, for the image's evidence log. */
  question: Question = { role: "quality", strategy: "standard/v1" }): Promise<boolean> {
  return recoverPreparedLocalPatchReviews(c, prepared, [{ ...question, requestKey: prepared.requestKey, fingerprint: prepared.fingerprint }], fence);
}

/**
 * Every interrupted question about ONE image's unchanged pixels, continued together: a lean world asks its bundle and
 * its continuity question side by side, and both can be interrupted in the same round. Continuing one alone would
 * record that round on the image and make the other's question unreachable (Codex round 16).
 * Every question is checked, and the per-world limits counted (v1 while its two records last, then v2), before any
 * approval is written: an image's questions are continued together or not at all (Codex round 17). One transaction
 * then records them all on the image; its approval audit rows are the receipt that they were (`continuationRecorded`).
 * An approval written whose image never recorded it (a refused fence, a stopped worker) is reused by the next pass,
 * never counted again. `releaseParkedJob: false` leaves the job as it is, for a caller that releases only the hold it
 * observed; it never re-queues a job that is not parked.
 */
export async function recoverPreparedLocalPatchReviews(c: Container, prepared: Prepared,
  questions: readonly InterruptedQuestion[], fence?: (tx: Prisma.TransactionClient) => Promise<void>,
  /** `admitProviderFailed`: only the continuation that re-queues nothing it did not observe admits a provider-declared
   * failure (local-patch-continue-in-slice/v1); every other caller admits the no-response shape alone, as before. */
  options: { releaseParkedJob?: boolean; admitProviderFailed?: boolean; roundCandidates?: readonly InterruptedQuestion[]; why?: { reason?: string; transient?: boolean } } = {}): Promise<boolean> {
  const refuse = (reason: string) => { if (options.why) options.why.reason = reason; return false; };
  if (!questions.length || new Set(questions.map(q => q.requestKey)).size !== questions.length) return refuse("no distinct interrupted questions to continue");
  if (options.admitProviderFailed && options.releaseParkedJob !== false) return refuse("a provider-declared failure is continued only without releasing the job");
  const trial = await (await import('./image26-enrollment')).image26EnrollmentOf(c.db, prepared.game.id);
  const first = questions[0]!;
  // Only one unanswered, reconstructed first question can enter the separate
  // reserved-transport route. No legacy timeout, operator or overload grants.
  if (trial && (![12, 13].includes(trial.version) || !options.admitProviderFailed || options.releaseParkedJob !== false ||
      questions.length !== 1 || first.continued !== 0 || !first.structuredBodySha256 ||
      first.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || first.role !== "quality" || first.strategy !== "standard/v1" ||
      prepared.evidenceReviewAttempt !== 1 || prepared.scene.sceneVersion !== trial.version))
    return refuse("A structured review needs its original settled receipt or a verified first transport failure. Unknown charges remain reserved.");
  if (prepared.scene.sceneVersion === 13 && !await detectiveAutomaticRecoveryQualified(c.db, prepared.game.id))
    return refuse("Detective continuation requires its original fresh-world recovery receipt and exact whole-family pin");
  const upgrade = await subjectUpgradeOf(c.db, prepared.game.id);
  const enrolled = upgrade?.reviewRecovery === SUBJECT_REVIEW_RECOVERY && upgrade.ownerId === prepared.game.ownerId;
  // local-patch-lean-review-recovery/v1: only a world that carries its pin continues past v2, under v3.
  const pinned = enrolled && !!await leanReviewRecoveryOf(c.db, prepared.game.id);
  const capacity = pinned && prepared.scene.sceneVersion !== 13 ? await leanCapacityRecoveryOf(c.db, prepared.game.id) : null;
  const counts = await prepared.budget.countContinuationApprovals(prepared.worldId);
  const singleGrant = await detectivesSingleReviewAuthorization(c.db, prepared.game.id);
  const singleAuthorized = singleGrant && await hasDetectivesLowCapacity(c, prepared.game.id);
  const singleCount = counts[REVIEW_APPROVAL_V5] ?? 0;
  if (trial && (!enrolled || !pinned || !singleAuthorized || singleGrant.kind !== "from-birth" ||
      singleCount >= WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT))
    return refuse("The structured world has no available MEDIUM transport continuation");
  const tail = singleAuthorized && singleCount >= WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT && prepared.scene.sceneVersion === 13
    && questions.some(q => q.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION)
    ? await (await import("./qa-completion-capacity")).readQaKingdomTailReceipt(c.db, prepared.game.id) : null;
  let freeV1 = WORLD_AUTOMATIC_REVIEW_RECOVERY_V1_LIMIT - (counts[REVIEW_APPROVAL_V1] ?? 0);
  let freeV2 = enrolled ? WORLD_AUTOMATIC_REVIEW_RECOVERY_V2_LIMIT - (counts[REVIEW_APPROVAL_V2] ?? 0) : 0;
  let freeV3 = pinned ? WORLD_AUTOMATIC_REVIEW_RECOVERY_V3_LIMIT - (counts[REVIEW_APPROVAL_V3] ?? 0) : 0;
  let freeV4 = capacity ? capacity.maxContinuations - (counts[REVIEW_APPROVAL_V4] ?? 0) : 0;
  const planned: Planned[] = [];
  for (const question of questions) {
    const prior = await prepared.budget.readContinuationApproval(prepared.worldId, question.requestKey);
    const tailReview = tail?.interruptedReview?.requestKey === question.requestKey
      && (singleCount === WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT
        || prior?.version === REVIEW_APPROVAL_V5 && prior.completionGrantSha256 === tail.authorizationSha256) ? tail : null;
    if (prior && prior.version !== REVIEW_APPROVAL_V1 && !(prior.version === REVIEW_APPROVAL_V2 && enrolled) && !(prior.version === REVIEW_APPROVAL_V3 && pinned)
      && !(prior.version === REVIEW_APPROVAL_V4 && capacity && prior.grantSha256 === capacity.authorizationSha256)
      && !(prior.version === REVIEW_APPROVAL_V5 && singleAuthorized && prior.grantSha256 === singleGrant.authorizationSha256
        && (prior.completionGrantSha256 === undefined || !!tailReview)))
      return refuse(`${question.requestKey} already carries a ${prior.version} approval that this continuation does not finish`);
    // Historical grants and explicit Kingdom tails retain their original bounds.
    // Only an evidenced overload can extend the ordinary count or follow a failed Flex continuation.
    const overload = prior ? prior.version === REVIEW_APPROVAL_V5 && (prior.policyId === OVERLOAD_CONTINUATION || isDefaultOverload(prior.policyId))
      : !!singleAuthorized && singleGrant.kind === "from-birth" && !tail && options.admitProviderFailed === true
        && question.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
        && (question.continued === 1 || singleCount >= WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT) && singleCount < OVERLOAD_WORLD_BOUND;
    const release = isSingleVisualReviewVersion(question.single)
      ? singleAuthorized && (!prior || prior.version === REVIEW_APPROVAL_V5)
        && (prior || singleCount < WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT || !!tailReview || overload) ? "v5" : null
      : prior?.version === REVIEW_APPROVAL_V1 ? "v1" : prior?.version === REVIEW_APPROVAL_V2 ? "v2" : prior?.version === REVIEW_APPROVAL_V3 ? "v3" : prior ? "v4"
      : freeV1 > 0 ? (freeV1--, "v1") : freeV2 > 0 ? (freeV2--, "v2") : freeV3 > 0 ? (freeV3--, "v3") : freeV4 > 0 ? (freeV4--, "v4") : null;
    if (!release) return refuse(`the world's automatic review continuations are spent (${counts[REVIEW_APPROVAL_V1] ?? 0}/${WORLD_AUTOMATIC_REVIEW_RECOVERY_V1_LIMIT} under v1`
      + `${enrolled ? `, ${counts[REVIEW_APPROVAL_V2] ?? 0}/${WORLD_AUTOMATIC_REVIEW_RECOVERY_V2_LIMIT} under v2` : ""}`
      + `${pinned ? `, ${counts[REVIEW_APPROVAL_V3] ?? 0}/${WORLD_AUTOMATIC_REVIEW_RECOVERY_V3_LIMIT} under v3` : ""}`
      + `${capacity ? `, ${counts[REVIEW_APPROVAL_V4] ?? 0}/${capacity.maxContinuations} under v4` : ""}); ${question.requestKey} stays reserved in full`
      + " until a person reconciles or authorizes it");
    const one = await checkInterruption(c, prepared, question, release, !!options.admitProviderFailed, options.roundCandidates ?? questions, tailReview, overload, !!trial);
    if (!one) return refuse(`${question.requestKey}: its record no longer matches an interruption this continuation admits on these pixels`);
    // A failure of a kind never asked again, or past its image's bound: refused with exactly why, nothing written.
    if ("refused" in one) return refuse(one.refused);
    planned.push(one);
  }
  if (planned.length !== 1 && planned.some(one => one.authorized.operator))
    return refuse("The operator reviewed one isolated interruption and its ledger has changed");
  // Every permanent ledger refusal (over its cap, a conflict, an overrun, spent limits) was refused above, from what this
  // pass read; one here means the ledger moved under it (a concurrent continuation), so another turn decides.
  for (const one of planned) if (!trial && !one.authorized.operator && !await writeApproval(c, prepared, one)) {
    if (options.why) options.why.transient = true;
    return refuse(`${one.authorized.question.requestKey}: the world ledger refused its continuation`);
  }
  // An enrolled world keeps the last complete proof beside the interruption, so its paid continuity answer about
  // the same pixels can still be reused; a historical world's bytes are unchanged.
  if (await recordInterruptions(c, prepared, planned, fence, enrolled, options.releaseParkedJob !== false)) return true;
  // The image's row moved under this write: a concurrent pass recorded it first, or the image changed.
  if (options.why) options.why.transient = true;
  return refuse(`${questions.map(q => q.requestKey).join(", ")}: the image changed while its continuation was recorded`);
}

export type InterruptedQuestion = Question & { readonly requestKey: string; readonly fingerprint: string; readonly single?: SingleVisualReviewVersion; readonly reserveMicroUsd?: number; readonly continued?: number; readonly structuredBodySha256?: string };
type Authorized = { question: InterruptedQuestion; policyId: string; approvalId: string; proof: Record<string, unknown>;
  reserveMicroUsd: number; shape: "timeout" | "provider-failed" | "expired" | "lost-create"; wireFault: "timeout" | "http";
  operator?: Pick<NonNullable<Awaited<ReturnType<typeof admittedUnknownReviewRecovery>>>, "hold" | "ledgerRevision"> };
type Planned = { authorized: Authorized; recovery: WorldAutomaticReviewRecovery | WorldAutomaticReviewRecoveryV2 | WorldAutomaticReviewRecoveryV3 | WorldAutomaticReviewRecoveryV4 | WorldAutomaticReviewRecoveryV5 };
const REVIEW_APPROVAL_V1 = "world-automatic-review-recovery/v1", REVIEW_APPROVAL_V2 = "world-automatic-review-recovery/v2";
const REVIEW_APPROVAL_V3 = "world-automatic-review-recovery/v3", REVIEW_APPROVAL_V4 = "world-automatic-review-recovery/v4", REVIEW_APPROVAL_V5 = "world-automatic-review-recovery/v5";

/**
 * Whether an automatic review continuation was recorded on its image: its audit row is written only inside the image's
 * own transaction (`recordInterruptions`), so an approval without it is a continuation still to finish.
 */
export async function continuationRecorded(c: Pick<Container, "db">, gameId: string, approval: { version: string; approvalId: string }): Promise<boolean> {
  if (!isAutomaticReviewApproval(approval)) return false;
  return !!await c.db.auditLog.findFirst({ where: { id: approval.approvalId, entityType: "Game", entityId: gameId }, select: { id: true } });
}
export const isAutomaticReviewApproval = (approval: { version: string }) =>
  approval.version === REVIEW_APPROVAL_V1 || approval.version === REVIEW_APPROVAL_V2 || approval.version === REVIEW_APPROVAL_V3 || approval.version === REVIEW_APPROVAL_V4 || approval.version === REVIEW_APPROVAL_V5;

const paidGame = (value: { ownerId: string | null; orders: { userId: string | null; paymentStatus: string; paidAt: Date | null; refundedAt: Date | null }[] }) =>
  value.orders.some(o => o.userId === value.ownerId && o.paymentStatus === "PAID" && o.paidAt && !o.refundedAt)
  && !value.orders.some(o => o.paymentStatus === "REFUNDED" || o.refundedAt);

/** One question's approval, written durably before its image records it; the same record again is a no-op. */
async function writeApproval(c: Container, prepared: Prepared, { recovery }: Planned): Promise<boolean> {
  try {
    if (recovery.version === REVIEW_APPROVAL_V1)
      await boardWizardBudgetOf(c, 1, { authorizeAutomaticReviewRecovery: async captured => JSON.stringify(captured) === JSON.stringify(recovery) })
        .authorizeAutomaticReviewRecovery(prepared.worldId, recovery);
    else if (recovery.version === REVIEW_APPROVAL_V2)
      await boardWizardBudgetOf(c, 1, { authorizeAutomaticReviewRecoveryV2: async captured => JSON.stringify(captured) === JSON.stringify(recovery) })
        .authorizeAutomaticReviewRecoveryV2(prepared.worldId, recovery);
    else if (recovery.version === REVIEW_APPROVAL_V3) await boardWizardBudgetOf(c, 1, { authorizeAutomaticReviewRecoveryV3: async captured => JSON.stringify(captured) === JSON.stringify(recovery) })
      .authorizeAutomaticReviewRecoveryV3(prepared.worldId, recovery);
    else if (recovery.version === REVIEW_APPROVAL_V5) await boardWizardBudgetOf(c, 1, { authorizeAutomaticReviewRecoveryV5: async captured => JSON.stringify(captured) === JSON.stringify(recovery) })
      .authorizeAutomaticReviewRecoveryV5(prepared.worldId, recovery);
    else await boardWizardBudgetOf(c, 1, { authorizeAutomaticReviewRecoveryV4: async captured => JSON.stringify(captured) === JSON.stringify(recovery) })
        .authorizeAutomaticReviewRecoveryV4(prepared.worldId, recovery);
  } catch (error) {
    if (error instanceof WorldBudgetError && ["invalid_input", "invalid_snapshot", "world_held"].includes(error.code)) return false;
    throw error;
  }
  return true;
}

/** Everything one question's continuation must satisfy, and the approval it would write. Reads only. `refused`: an
 * interruption of a kind, or past a bound, that is never continued automatically, and exactly why. */
async function checkInterruption(c: Container, prepared: Prepared, question: InterruptedQuestion, release: "v1" | "v2" | "v3" | "v4" | "v5",
  admitProviderFailed: boolean, roundCandidates: readonly InterruptedQuestion[], tail: QaCompletionReceipt | null, overload: boolean,
  trial: boolean): Promise<Planned | { refused: string } | null> {
  const overloadRound = overload ? await backgroundRoundOfKey(c.db, prepared.game.id, prepared.worldId, question.requestKey) : null;
  const tier = overloadRound && backgroundPolicyOfIntent(overloadRound.intent).serviceTier === "default" ? "default" : "flex";
  const afterFlex = overload && question.continued === 1;
  const singlePolicyId = overload ? afterFlex ? DEFAULT_OVERLOAD_AFTER_FLEX : tier === "default" ? DEFAULT_OVERLOAD : OVERLOAD_CONTINUATION
    : question.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION ? "single-sol-medium-transport-recovery/v1" as const : "single-sol-low-transport-recovery/v1" as const;
  const policyId = release === "v1" ? REVIEW_INTERRUPTION_POLICY : release === "v2" ? REVIEW_INTERRUPTION_POLICY_V2 : release === "v3" ? REVIEW_INTERRUPTION_POLICY_V3 : release === "v4" ? CAPACITY_REVIEW_POLICY : singlePolicyId;
  const { game, scene, request, worldId, budget } = prepared, { requestKey, fingerprint } = question;
  if (!hasLocalPatchCapability(scene.sceneVersion, "integratedQuality") || prepared.extraPlan || request.reviewScope !== "ready-only/v1"
    || request.hides.length !== 1 || interruptedLocalPatchReviewRequest(requestKey, fingerprint, scene.sceneVersion)?.board !== scene.sceneSlug) return null;
  const selected = prepared.entries.find(e => e.hide.id === request.hides[0]!.hideId);
  if (!selected || prepared.protectedRows.has(selected.row.id)) return null;
  const live = await c.db.game.findUnique({ where: { id: game.id }, include: { scenes: true, orders: { include: { events: true } } } });
  if (!live || live.ownerId !== game.ownerId || live.deletedAt || live.configJson || live.readyAt
    || live.status !== "TARGETS_GENERATING" || live.styleVersion !== "local-patch-world-v1"
    || live.scenes.length !== 9 || live.scenes.some(s => s.sceneVersion !== scene.sceneVersion) || !paidGame(live)
    || scene.sceneVersion === 13 && !await detectiveAutomaticRecoveryQualified(c.db, game.id)) return null;
  const audit = await budget.audit(worldId);
  if (audit.overCapMicroUsd || audit.conflictRequestKeys.length || audit.overrunRequestKeys.length) return null;
  const single = release === "v5" ? await detectivesSingleReviewAuthorization(c.db, game.id) : null;
  if (release === "v5" && (!single || !isSingleVisualReviewVersion(question.single) || question.role !== "quality"
    || question.continued !== (afterFlex ? 1 : 0) || !question.reserveMicroUsd || question.reserveMicroUsd > 250_000)) return null;
  if (question.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
    && !await singleMediumReviewPolicyOf(c.db, game.id)) return null;
  const held = await budget.readRequest(worldId, requestKey);
  if (!held || held.state !== "unknown" || held.origin !== "reserved" || held.scope !== "judge"
    || held.operationFingerprint !== fingerprint || !(release === "v5" ? held.reserveMicroUsd === question.reserveMicroUsd : dualReviewReserves(question.role).includes(held.reserveMicroUsd)) || held.conflicts.length) return null;
  const retained = await new LocalPatchRetainedPurchaseStore(c, game.id, budget).get(worldId, requestKey);
  if (!retained || retained.evidence || retained.operationFingerprint !== fingerprint) return null;
  const structured = trial ? await structuredServerProof26(c, game.id, worldId, requestKey) : null;
  if (trial && (!structured || structured.approved || release !== "v5" || overload || tail || !single ||
      structured.intent.bodySha256 !== question.structuredBodySha256 || structured.intent.binding.variantId !== selected.row.id ||
      structured.intent.binding.hideId !== selected.hide.id || structured.intent.binding.imageSha256 !== selected.imageSha256 ||
      structured.intent.binding.geometrySha256 !== selected.geometrySha256 ||
      structured.intent.binding.identitySha256 !== sha256Bytes(prepared.sheet))) return null;
  // HTTP errors, authentication/quota refusals, unpriced usable answers, wrong
  // models and malformed successful replies are not transport interruptions.
  const ordinary = structured ?? await admittedInterruption(c, game.id, worldId, requestKey, retained);
  const recorded = !ordinary && admitProviderFailed && release === "v5" && single?.kind === "from-birth"
    && single.sceneVersion === scene.sceneVersion && (scene.sceneVersion === 12 || scene.sceneVersion === 13)
    && question.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
    ? await backgroundRoundOfKey(c.db, game.id, worldId, requestKey) : null;
  const matching = recorded && recorded.intent.binding.variantId === selected.row.id
    && recorded.intent.binding.imageSha256 === selected.imageSha256
    && recorded.intent.binding.geometrySha256 === selected.geometrySha256
    && recorded.intent.binding.identitySha256 === sha256Bytes(prepared.sheet) ? recorded : null;
  const operator = matching && scene.sceneVersion === 13
    ? await admittedUnknownReviewRecovery(c, game.id, held, retained, matching) : null;
  const expired = matching && !operator && !overload && !tail && question.continued === 0
    && live.paidAt && !live.deliveredAt && audit.capMicroUsd === 6_000_000
    && verifiedRetryOrder(live.orders, live.ownerId, paidRetryProvider(c))
    && matching.intent.binding.hideId === selected.hide.id
    ? expiredReviewInterruption(game.id, worldId, requestKey, held, retained, matching) : null;
  const admitted = ordinary ?? operator ?? expired;
  if (!admitted || admitted.shape === "provider-failed" && !admitProviderFailed) return null;
  const { shape, reply } = admitted;
  // local-patch-lean-review-recovery/v1: a provider-declared failure of a kind never asked again, or past its image's
  // bound, is refused here too, with its reason, whichever version would have continued it.
  let failureKind: string | null = null, errorCode: string | null = null;
  if (shape === "provider-failed") {
    const refusal = await providerFailureRefusal(c, game.id, worldId, requestKey);
    if (refusal) return { refused: refusal };
    const terminal = await backgroundRoundTerminal(c.db, game.id, worldId, requestKey);
    errorCode = terminal?.kind === "outcome" ? terminal.errorCode ?? null : null;
    failureKind = backgroundFailureKind(errorCode === null ? null : { code: errorCode, message: null });
  }
  let firstFlexKey: string | null = null;
  let settledFlexRequestKey: string | undefined;
  if (overload) {
    const round = overloadRound;
    const world = await overloadWorld(c.db, game.id);
    const boards = new Set(boardsOfWorlds([world?.journey ? "journey" : "kingdom"]));
    const binding = round?.intent.binding;
    if (!round || !binding || tail || !failedFlexOverload(held.unknownReasons, { requestKey, responseId: reply.requestId })
      || !world || world.cap !== audit.capMicroUsd || new Set(live.scenes.map(s => s.sceneSlug)).size !== 9 || !live.scenes.every(s => boards.has(s.sceneSlug))
      || !eligibleOverload({
        fresh: single?.kind === "from-birth" && single.sceneVersion === scene.sceneVersion,
        journey: world.journey, kingdomCap: world.journey ? undefined : world.cap, expectedTier: afterFlex ? "default" : tier,
        medium: question.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, ordinary: !!ordinary && !operator,
        cap: audit.capMicroUsd, errorCode, tier: backgroundPolicyOfIntent(round.intent).serviceTier,
        responseFailed: shape === "provider-failed" && providerEndedFailed(round),
        matchingBinding: round.intent.fingerprint === fingerprint && binding.variantId === selected.row.id
          && binding.imageSha256 === selected.imageSha256 && binding.geometrySha256 === selected.geometrySha256
          && binding.identitySha256 === sha256Bytes(prepared.sheet),
      })) return { refused: "No verified overload on an eligible review" };
    if (afterFlex) {
      const previous = await firstFlexFault(c.db, game.id, round);
      if (!previous) return { refused: "Missing prior Flex transport evidence" };
      firstFlexKey = previous.round.intent.requestKey;
      const first = await budget.readContinuationApproval(worldId, firstFlexKey);
      if (previous.settled) {
        if (first || !singleTransportChargeSettled(await budget.readRequest(worldId, firstFlexKey) ?? undefined, previous.round))
          return { refused: "First Flex charge is not settled" };
        settledFlexRequestKey = firstFlexKey;
      } else if (!first || first.version !== REVIEW_APPROVAL_V5 || !failedFlexOverload(first.unknownReasons,
        { requestKey: firstFlexKey, responseId: previous.round.submitted?.responseId })
        || first.variantId !== selected.row.id || first.imageSha256 !== selected.imageSha256
        || first.grantSha256 !== single?.authorizationSha256 || !await continuationRecorded(c, game.id, first))
        return { refused: "The interrupted Default question has no matching Flex overload receipt" };
    }
  }
  if (tail) {
    const pin = tail.interruptedReview, round = await backgroundRoundOfKey(c.db, game.id, worldId, requestKey);
    if (release !== "v5" || question.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION
      || shape !== "provider-failed" || !capacityFailureCode(errorCode) || !pin || !round
      || pin.requestKey !== requestKey || pin.operationFingerprint !== fingerprint || pin.variantId !== selected.row.id
      || pin.imageSha256 !== selected.imageSha256 || pin.geometrySha256 !== selected.geometrySha256
      || tail.state.identitySha256 !== sha256Bytes(prepared.sheet) || tail.state.ownerId !== game.ownerId
      || pin.roundSha256 !== boardConditioningHash({intent:round.intent,terminal:round.terminal})) return null;
  }
  const capacity = release === "v4" ? await leanCapacityRecoveryOf(c.db, game.id) : null;
  let startedFlexRound: object | undefined;
  if (release === "v4") {
    if (!capacity || shape !== "provider-failed" || !capacityFailureCode(errorCode)
      || capacity.identitySha256 !== sha256Bytes(prepared.sheet)) return null;
    const round = await backgroundRoundOfKey(c.db, game.id, worldId, requestKey);
    if (!round || round.intent.binding.variantId !== selected.row.id || round.intent.binding.imageSha256 !== selected.imageSha256
      || round.intent.binding.geometrySha256 !== selected.geometrySha256 || round.intent.binding.identitySha256 !== capacity.identitySha256) return null;
    const { capacityReviewRoundAdmission } = await import("./lean-capacity-started-round");
    const admission = await capacityReviewRoundAdmission(c.db, capacity, round, roundCandidates);
    if (!admission) return null;
    if (admission.kind === "started-flex") startedFlexRound = admission.anchor;
  }
  const wireFault = shape === "provider-failed" ? "http" as const : "timeout" as const;
  const proof = { policyId, gameId: game.id, ownerId: game.ownerId, sceneId: scene.id,
    variantId: selected.row.id, hideId: selected.hide.id, assetId: selected.asset.id, imageSha256: selected.imageSha256,
    geometrySha256: selected.geometrySha256, identitySha256: sha256Bytes(prepared.sheet), attempts: selected.row.attempts,
    evidenceReviewAttempt: prepared.evidenceReviewAttempt, requestKey, operationFingerprint: fingerprint,
    unknownReasons: held.unknownReasons, retainedPayloadSha256: retained.payloadSha256, wireFault,
    ...(structured ? { structuredServer: STRUCTURED_SERVER_RETRY, bodySha256: structured.intent.bodySha256 } : {}),
    ...(shape === "provider-failed" ? { providerFailed: PROVIDER_FAILED_SHAPE, responseId: reply.requestId } : {}),
    ...(shape === "expired" ? { expiredResponse: true, responseId: reply.requestId } : {}),
    ...(shape === "lost-create" ? { lostCreate: true, responseId: null } : {}),
    // Only a v3 proof names what the provider's own record said; every v1 and v2 proof is built exactly as before.
    ...((release === "v3" || release === "v4" || overload) && failureKind ? { failureKind, ...(errorCode ? { errorCode } : {}) } : {}),
    ...(overload ? { initialTier: tier, retryTier: "default", ...(firstFlexKey ? { firstFlexKey } : {}) } : {}),
    ...(capacity ? { grantSha256: capacity.authorizationSha256 } : {}),
    ...(single ? { single: question.single, grantSha256: single.authorizationSha256 } : {}),
    ...(tail ? { completionGrantSha256: tail.authorizationSha256 } : {}),
    ...(operator ? { operatorDispositionSha256: operator.planSha256 } : {}),
    ...(startedFlexRound ? { startedFlexRound } : {}) };
  const proofHash = sha256Bytes(Buffer.from(JSON.stringify(proof)));
  const approvalId = release === "v1" ? `auto-review-${proofHash}` : `auto-review-${release}-${proofHash}`;
  const prior = await budget.readContinuationApproval(worldId, requestKey);
  const base = { worldId, approvalId, requestKey, scope: "judge" as const, operationFingerprint: fingerprint, reserveMicroUsd: held.reserveMicroUsd,
    unknownReasons: held.unknownReasons, authorizationSha256: proofHash };
  const recovery: Planned["recovery"] = release === "v1"
    ? { version: "world-automatic-review-recovery/v1", ...base, policyId: REVIEW_INTERRUPTION_POLICY,
      authorizedAt: prior?.version === "world-automatic-review-recovery/v1" ? prior.authorizedAt : selected.row.updatedAt.toISOString() }
    : release === "v2" ? { version: "world-automatic-review-recovery/v2", ...base, policyId: REVIEW_INTERRUPTION_POLICY_V2,
      authorizedAt: prior?.version === "world-automatic-review-recovery/v2" ? prior.authorizedAt : selected.row.updatedAt.toISOString() }
    : release === "v3" ? { version: "world-automatic-review-recovery/v3", ...base, policyId: REVIEW_INTERRUPTION_POLICY_V3,
      authorizedAt: prior?.version === "world-automatic-review-recovery/v3" ? prior.authorizedAt : selected.row.updatedAt.toISOString() }
    : release === "v4" ? { version: "world-automatic-review-recovery/v4", ...base, policyId: CAPACITY_REVIEW_POLICY, grantSha256: capacity!.authorizationSha256,
      authorizedAt: prior?.version === "world-automatic-review-recovery/v4" ? prior.authorizedAt : selected.row.updatedAt.toISOString() }
    : { version: "world-automatic-review-recovery/v5", ...base, policyId: singlePolicyId, grantSha256: single!.authorizationSha256,
      variantId: selected.row.id, imageSha256: selected.imageSha256,
      ...(settledFlexRequestKey ? { settledFlexRequestKey } : {}),
      ...(tail ? { completionGrantSha256: tail.authorizationSha256 } : {}),
      authorizedAt: prior?.version === "world-automatic-review-recovery/v5" ? prior.authorizedAt : selected.row.updatedAt.toISOString() };
  return { authorized: { question, policyId, approvalId, proof, reserveMicroUsd: held.reserveMicroUsd, shape, wireFault,
    ...(operator ? { operator: { hold: operator.hold, ledgerRevision: operator.ledgerRevision } } : {}) }, recovery };
}

/** One transaction: every authorized question recorded on its image, which goes back to its evidence questions. */
async function recordInterruptions(c: Container, prepared: Prepared, planned: readonly Planned[],
  fence: ((tx: Prisma.TransactionClient) => Promise<void>) | undefined, keepProof: boolean, releaseParkedJob: boolean): Promise<boolean> {
  const authorized = planned.map(one => one.authorized);
  const { game, request } = prepared, selected = prepared.entries.find(e => e.hide.id === request.hides[0]!.hideId)!, first = authorized[0]!;
  const structured = first.proof.structuredServer === STRUCTURED_SERVER_RETRY;
  return withTransactionRetry(c.db, async tx => {
    await fenceLocalPatchImages(tx, game.id); await fence?.(tx);
    // A structured recovery may never unlock the ledger separately from recording which
    // exact candidate can use the one new key. Recheck under the same fence.
    const atomicStore = first.operator || structured ? PrismaWorldBudgetStore.forContinuationApprovalTransaction(tx) : null;
    if (structured) {
      const current = await structuredServerProof26({ db: tx }, game.id, prepared.worldId, first.question.requestKey);
      if (!current || current.approved || current.intent.bodySha256 !== first.proof.bodySha256 ||
          current.payloadSha256 !== first.proof.retainedPayloadSha256 ||
          current.shape !== first.shape || (current.shape === "lost-create" ? current.reply.requestId : current.reply.responseId) !== first.proof.responseId ||
          await identityRevisionPending(tx, game.id)) return false;
    }
    if (first.operator && atomicStore) {
      if (planned.length !== 1 || releaseParkedJob || await identityRevisionPending(tx, game.id)) return false;
      const { hold, ledgerRevision } = first.operator;
      const matched = await tx.generationJob.updateMany({ where: hold, data: { updatedAt: hold.updatedAt } });
      if (matched.count !== 1 || (await atomicStore.read(prepared.worldId))?.revision !== ledgerRevision) return false;
    }
    const currentGame = await tx.game.findUniqueOrThrow({ where: { id: game.id }, include: { scenes: true, orders: { include: { events: true } } } });
    if (currentGame.status !== "TARGETS_GENERATING" || currentGame.ownerId !== game.ownerId || currentGame.configJson
      || currentGame.deletedAt || currentGame.readyAt || !paidGame(currentGame)
      || authorized.some(one => one.shape === "expired") && (!currentGame.paidAt || currentGame.deliveredAt
        || !(structured ? paidRetryOrder : verifiedRetryOrder)(currentGame.orders, currentGame.ownerId, paidRetryProvider(c)))
      || currentGame.scenes.length !== 9 || currentGame.scenes.some(s => s.sceneVersion !== prepared.scene.sceneVersion)
      || prepared.scene.sceneVersion === 13 && !await detectiveAutomaticRecoveryQualified(tx, game.id))
      throw Error("Interrupted review game changed before recovery");
    const prior = JSON.parse(selected.row.judgeJson!), at = new Date().toISOString();
    // The interrupted round counts against this image's fixed evidence total, once: questions interrupted side by side in
    // one round are one failed round. Only a proven cross-tier overload uses the shorter backoff. Every
    // interrupted question is kept in `reviewInterruptions`, with its own continuation. The round is logged under the
    // question the policy had escalated, if any (at most one role per round), so its next question keeps that strategy.
    const logged = authorized.find(one => one.question.strategy !== "standard/v1") ?? first;
    const evidenceAttempts = [...(Array.isArray(prior.evidenceAttempts) ? prior.evidenceAttempts : []), { attempt: prepared.evidenceReviewAttempt,
      role: logged.question.role, kind: "transport", code: logged.wireFault, path: null, strategy: logged.question.strategy, at, imageSha256: selected.imageSha256,
      ...(logged.question.single ? { single: logged.question.single } : {}) }];
    const changed = await tx.targetVariantAsset.updateMany({ where: { id: selected.row.id, status: selected.row.status,
      assetId: selected.asset.id, attempts: selected.row.attempts, judgeJson: selected.row.judgeJson,
      rectJson: selected.row.rectJson, hitRectJson: selected.row.hitRectJson, headAnchorJson: selected.row.headAnchorJson },
      data: { status: "FAILED", lastError: authorized.every(one => one.shape !== "provider-failed") ? "quality-unresolved: review transport interrupted; inspect the same pixels again"
          : "quality-unresolved: the provider ended the review failed; inspect the same pixels again",
        judgeJson: JSON.stringify({ ...prior, reviewState: "board-review-complete", verdict: null, evidenceAttempts,
          wireFault: first.wireFault, reviewInterruption: { ...first.proof, recoveryId: first.approvalId, reservedMicroUsd: first.reserveMicroUsd },
          ...(authorized.length > 1 ? { reviewInterruptions: authorized.map(one => ({ ...one.proof, recoveryId: one.approvalId, reservedMicroUsd: one.reserveMicroUsd })) } : {}),
          boardReview: { version: prepared.reviewVersion, fingerprint: first.question.fingerprint, requestKey: first.question.requestKey, reviewScope: "ready-only/v1",
            ...(request.assessmentMode ? { assessmentMode: request.assessmentMode } : {}),
            reviewedHideIds: [selected.hide.id], evidenceReviewAttempt: prepared.evidenceReviewAttempt,
            evidenceReviewedAt: at, raw: null, model: null, costUnknown: true,
            ...(keepProof && prior.boardReview?.dual ? { dual: prior.boardReview.dual } : {}) } }) } });
    if (changed.count !== 1) return false;
    if (atomicStore) {
      const recovery = planned[0]!.recovery;
      if (recovery.version !== REVIEW_APPROVAL_V5) throw Error("Operator review continuation requires the existing MEDIUM transport policy");
      const tc = { ...c, db: tx as unknown as Container["db"] };
      const budget = boardWizardBudget(new CasWorldBudgetRepository(atomicStore), 1,
        { authorizeAutomaticReviewRecoveryV5: async captured => JSON.stringify(captured) === JSON.stringify(recovery) },
        worldId => readBoardWizardBudgetAuthority(tc, worldId));
      await budget.authorizeAutomaticReviewRecoveryV5(prepared.worldId, recovery);
    }
    await tx.targetInstance.update({ where: { id: selected.row.targetInstanceId }, data: { status: "FAILED" } });
    for (const one of authorized) {
      const entry = await tx.auditLog.upsert({ where: { id: one.approvalId }, update: {}, create: { id: one.approvalId, actorType: "SYSTEM",
        action: one.policyId, entityType: "Game", entityId: game.id, metaJson: JSON.stringify(one.proof) } });
      if (structured && (entry.actorType !== "SYSTEM" || entry.actorId !== null || entry.action !== one.policyId ||
          entry.entityType !== "Game" || entry.entityId !== game.id || entry.metaJson !== JSON.stringify(one.proof)))
        throw Error("Structured review continuation conflicts with an existing authorization");
    }
    if (releaseParkedJob) await tx.generationJob.updateMany({ where: { id: `job_${game.id}`, status: "FAILED", currentStep: "local-patch:needs-release" },
      data: { status: "QUEUED", currentStep: "local-patch", lastError: null } });
    return true;
  }, { timeout: 30_000, ...(first.operator || structured ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } : {}) });
}

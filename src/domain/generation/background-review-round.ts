import { boardReviewKey } from "../scene/board-review-key";
import { explorerHideOnBoard } from "../scene/patch-hide-id";
/**
 * One Sol continuity question asked as an OpenAI background response and polled
 * across worker slices (`openai-responses-background/v1`). Pure: no HTTP or DB.
 *
 * The record is append-only events whose names are their compare-and-set:
 *
 *   intent ─► claim ─► submitted{responseId} ─► [cancel] ─► outcome
 *                   ├► refused   (a documented refusal: nothing was created)
 *                   └► lost      (the create's answer never arrived: unknown)
 *
 * Rules:
 *  1. The intent (world, request key, fingerprint, exact body digest, binding and
 *     reservation) is written BEFORE the one create; the reservation stays whole
 *     until a genuine provider result with usage is retained.
 *  2. There is exactly one create per round, ever. A known response id is only
 *     ever polled. A failed poll is not a failed review: the round waits.
 *  3. A claimed create with no recorded answer may still be in flight in another
 *     worker; once its grace has passed it is `lost`: an unknown charge, kept in
 *     full, recoverable only by a separately admitted new question.
 *  4. A response still running past its cancel deadline is cancelled once and
 *     polled on; whatever it ends as is recorded honestly. One the provider no
 *     longer has (expired, never read) is `missing`: unknown, held.
 */
import { isSingleMediumReviewPolicy, isStructuredMediumPolicy, leanReviewPolicyOf } from "./visual-review-policy";

export const BACKGROUND_REVIEW_ROUND_VERSION = "sol-background-round/v1" as const;
export const BACKGROUND_REVIEW_TRANSPORT = "openai-responses-background/v1" as const;
/** A create's own timeout and the room to record its answer. */
export const BACKGROUND_CREATE_GRACE_MS = 3 * 60_000;
/** A missing read inside this grace window cannot be recorded as final.
 * Keep polling the original response; the deadline itself never buys work. */
export const MEDIUM_MISSING_GRACE_MS = 10 * 60_000;
/** A background HIGH review normally finishes in minutes; past this it is cancelled. */
export const BACKGROUND_CANCEL_AFTER_MS = 25 * 60_000;
/**
 * A lean world's Flex question (local-patch-lean/v1). On the first lean QA world (19 October) eleven of twelve
 * Flex answers took 0:29 to 2:50, and one was still queued at 25 minutes. Past ten minutes it is cancelled, and its
 * appearance's evidence question is asked again, so a stalled answer costs one appearance minutes, not half an hour.
 */
export const LEAN_FLEX_CANCEL_AFTER_MS = 10 * 60_000;
/** Prospective single-MEDIUM rounds get the full wait before abandoning paid reasoning.
 * Recorded rounds without this marker retain their original ten-minute Flex deadline. */
export const SINGLE_MEDIUM_FLEX_WAIT_VERSION = "single-medium-flex-wait/v1" as const;
export function prospectiveBackgroundCancelPolicy(policyVersion: string | undefined) {
  const policy = policyVersion === undefined ? null : leanReviewPolicyOf(policyVersion);
  return policy && policy.serviceTier === "flex" && isSingleMediumReviewPolicy(policy) ? SINGLE_MEDIUM_FLEX_WAIT_VERSION : undefined;
}
/** The cancel deadline of the policy a round was created with: a lean Flex question's, else the historical one. */
export function backgroundCancelAfterMs(intent: Pick<BackgroundReviewIntent, "policyVersion" | "cancelPolicy">): number {
  if (intent.cancelPolicy !== undefined) {
    if (intent.cancelPolicy !== SINGLE_MEDIUM_FLEX_WAIT_VERSION || prospectiveBackgroundCancelPolicy(intent.policyVersion) !== intent.cancelPolicy)
      throw Error("BACKGROUND_REVIEW: a cancel policy must name its exact single MEDIUM Flex contract");
    return BACKGROUND_CANCEL_AFTER_MS;
  }
  return intent.policyVersion !== undefined && leanReviewPolicyOf(intent.policyVersion)?.serviceTier === "flex"
    ? LEAN_FLEX_CANCEL_AFTER_MS : BACKGROUND_CANCEL_AFTER_MS;
}

export type BackgroundReviewBinding = { readonly hideId: string; readonly variantId: string; readonly imageSha256: string;
  readonly geometrySha256: string; readonly identitySha256: string;
  /** v4 only: candidate and authored source/window, attested in the retained answer. */
  readonly authoredReviewBinding?: string };
export type BackgroundReviewIntent = {
  readonly version: typeof BACKGROUND_REVIEW_ROUND_VERSION; readonly roundId: string; readonly gameId: string; readonly worldId: string;
  readonly requestKey: string; readonly fingerprint: string;
  /** Digest of the canonical body. A separately encoded send records its digest on the claim. */
  readonly bodySha256: string;
  readonly reserveMicroUsd: number;
  readonly binding: BackgroundReviewBinding;
  /** A lean world's question (local-patch-lean/v1) names its exact policy; absent on every Sol continuity round before it. */
  readonly policyVersion?: string;
  /** Only new intents opt in; replay preserves this field's presence and value. */
  readonly cancelPolicy?: typeof SINGLE_MEDIUM_FLEX_WAIT_VERSION;
};
export type BackgroundOutcomeState = "answered" | "unusable" | "unpriced" | "missing";
export type BackgroundReviewEvent =
  | { readonly kind: "intent"; readonly intent: BackgroundReviewIntent }
  | { readonly kind: "claim"; readonly at: number; readonly wireBodySha256?: string }
  | { readonly kind: "submitted"; readonly responseId: string; readonly at: number }
  | { readonly kind: "refused"; readonly status: number; readonly errorType: string | null; readonly at: number;
      /** An unambiguous, pre-creation structured 429. Historical refusals do not carry this proof. */
      readonly verifiedRateLimit?: true; readonly retryAfterMs?: number; readonly retryProhibited?: true }
  | { readonly kind: "lost"; readonly reason: string; readonly at: number }
  | { readonly kind: "cancel"; readonly at: number }
  | { readonly kind: "outcome"; readonly state: BackgroundOutcomeState; readonly responseId: string; readonly providerStatus: string; readonly at: number;
    /** The response's own scrubbed error code, when it gave one (background-provider-error/v1); absent on every earlier outcome. */
    readonly errorCode?: string };

export const backgroundEventName = (event: BackgroundReviewEvent) => event.kind;

export type BackgroundReviewRound = {
  readonly intent: BackgroundReviewIntent;
  readonly claimAt: number | null;
  readonly submitted: { readonly responseId: string; readonly at: number } | null;
  readonly cancelAt: number | null;
  /** refused, lost or outcome: the round asks nothing more of the provider. */
  readonly terminal: Extract<BackgroundReviewEvent, { kind: "refused" | "lost" | "outcome" }> | null;
};

/** A delayed read of an acknowledged MEDIUM request can return 404. Never
 * infer expiry from a failed poll, a missing submit receipt or age alone.
 * The caller still needs a fresh-world grant and a new, budgeted verdict. */
type MissingReviewRequest = {
  gameId: string; worldId: string; requestKey: string; fingerprint: string;
  reserveMicroUsd: number; unknownReasons: readonly string[];
};
export function expiredMediumRound(round: BackgroundReviewRound, request: MissingReviewRequest, allowStructured: boolean | "pinned-v12" = false) {
  const { intent, submitted, terminal } = round;
  const policy = intent.policyVersion && leanReviewPolicyOf(intent.policyVersion);
  const b = intent.binding;
  const explorer = allowStructured === "pinned-v12" && b.authoredReviewBinding === undefined &&
    explorerHideOnBoard(b.hideId, boardReviewKey(intent.requestKey)?.board) && !!b.variantId &&
    [b.identitySha256, b.imageSha256, b.geometrySha256, intent.bodySha256].every(d => /^[a-f0-9]{64}$/.test(d));
  // A structured recovery additionally requires the caller's pinned enrollment
  // and a bound authored question. Existing readers retain their old contract.
  if (!policy || !isSingleMediumReviewPolicy(policy)
    || (isStructuredMediumPolicy(policy) && !explorer && (allowStructured !== true || !/^[a-f0-9]{64}$/.test(intent.binding.authoredReviewBinding ?? "")))
    || !submitted || round.cancelAt !== null
    || round.claimAt === null || !Number.isSafeInteger(round.claimAt) || round.claimAt > submitted.at
    || terminal?.kind !== "outcome" || terminal.state !== "missing" || terminal.providerStatus !== "missing"
    || terminal.errorCode !== undefined || terminal.responseId !== submitted.responseId
    || !/^resp_[A-Za-z0-9_-]{1,200}$/.test(submitted.responseId)
    || !Number.isSafeInteger(submitted.at) || !Number.isSafeInteger(terminal.at) || submitted.at <= 0
    || terminal.at - submitted.at < MEDIUM_MISSING_GRACE_MS || intent.gameId !== request.gameId || intent.worldId !== request.worldId
    || intent.requestKey !== request.requestKey || intent.fingerprint !== request.fingerprint
    || intent.reserveMicroUsd !== request.reserveMicroUsd || request.unknownReasons.length !== 1
    || request.unknownReasons[0] !== `${intent.requestKey}: background response ${submitted.responseId} is no longer available; the charge is unknown and kept in full`) return false;
  return { policy, submitted };
}
export function expiredMediumResponse(round: BackgroundReviewRound, request: MissingReviewRequest, reply: Record<string, unknown>, allowStructured: boolean | "pinned-v12" = false) {
  const checked = expiredMediumRound(round, request, allowStructured);
  if (!checked) return false;
  const { policy, submitted } = checked, { intent } = round;
  const expected = { verdict: null, raw: null, usage: null, requestId: submitted.responseId,
    model: null, finishReason: null, wireFault: "timeout", costUnknown: true, policy,
    fingerprint: intent.fingerprint, transport: BACKGROUND_REVIEW_TRANSPORT,
    ...(intent.binding.authoredReviewBinding ? { authoredReviewBinding: intent.binding.authoredReviewBinding } : {}),
    backgroundState: "missing", responseId: submitted.responseId };
  return JSON.stringify(reply) === JSON.stringify(expected);
}

/** The round its events describe. A record that contradicts its own rules is refused, never repaired. */
export function backgroundRoundOf(events: readonly BackgroundReviewEvent[]): BackgroundReviewRound {
  const first = events[0];
  if (!first || first.kind !== "intent") throw Error("BACKGROUND_REVIEW: a round starts with its intent");
  backgroundCancelAfterMs(first.intent);
  const once = (kind: BackgroundReviewEvent["kind"]) => {
    const found = events.filter(e => e.kind === kind);
    if (found.length > 1) throw Error(`BACKGROUND_REVIEW: ${kind} recorded twice`);
    return found[0] ?? null;
  };
  const claim = once("claim") as Extract<BackgroundReviewEvent, { kind: "claim" }> | null;
  if (claim?.wireBodySha256 !== undefined && !/^[a-f0-9]{64}$/.test(claim.wireBodySha256))
    throw Error("BACKGROUND_REVIEW: invalid wire body digest");
  const submitted = once("submitted") as Extract<BackgroundReviewEvent, { kind: "submitted" }> | null;
  const cancel = once("cancel") as Extract<BackgroundReviewEvent, { kind: "cancel" }> | null;
  const terminals = events.filter((e): e is Extract<BackgroundReviewEvent, { kind: "refused" | "lost" | "outcome" }> =>
    e.kind === "refused" || e.kind === "lost" || e.kind === "outcome");
  once("intent");
  if (terminals.length > 1) throw Error("BACKGROUND_REVIEW: a round has one outcome");
  const terminal = terminals[0] ?? null;
  if (terminal?.kind === "refused" && (terminal.retryAfterMs !== undefined || terminal.retryProhibited !== undefined) &&
      (terminal.verifiedRateLimit !== true || terminal.status !== 429 ||
        terminal.retryProhibited !== undefined && terminal.retryProhibited !== true ||
        terminal.retryAfterMs !== undefined && (terminal.retryProhibited || !Number.isSafeInteger(terminal.retryAfterMs) ||
          terminal.retryAfterMs < 0 || !Number.isSafeInteger(terminal.at + terminal.retryAfterMs) ||
          !Number.isFinite(new Date(terminal.at + terminal.retryAfterMs).getTime()))))
    throw Error("BACKGROUND_REVIEW: invalid capacity refusal timing");
  if ((submitted || terminal) && !claim) throw Error("BACKGROUND_REVIEW: nothing is sent without its claim");
  if (submitted && terminal && terminal.kind !== "outcome") throw Error("BACKGROUND_REVIEW: a submitted response ends only in an outcome");
  if (terminal?.kind === "outcome" && (!submitted || terminal.responseId !== submitted.responseId)) throw Error("BACKGROUND_REVIEW: an outcome belongs to the submitted response");
  if (cancel && !submitted) throw Error("BACKGROUND_REVIEW: only a submitted response is cancelled");
  return { intent: first.intent, claimAt: claim?.at ?? null, submitted: submitted ? { responseId: submitted.responseId, at: submitted.at } : null,
    cancelAt: cancel?.at ?? null, terminal };
}

export type BackgroundStep =
  | { readonly step: "create" }
  | { readonly step: "wait"; readonly reason: string }
  | { readonly step: "lost" }
  | { readonly step: "poll"; readonly responseId: string; readonly cancelDue: boolean }
  | { readonly step: "done" };

export function nextBackgroundStep(round: BackgroundReviewRound, now: number): BackgroundStep {
  if (round.terminal) return { step: "done" };
  if (round.claimAt === null) return { step: "create" };
  if (!round.submitted) return now - round.claimAt < BACKGROUND_CREATE_GRACE_MS
    ? { step: "wait", reason: "another worker's create may still be answering" } : { step: "lost" };
  return { step: "poll", responseId: round.submitted.responseId,
    cancelDue: round.cancelAt === null && now - round.submitted.at >= backgroundCancelAfterMs(round.intent) };
}

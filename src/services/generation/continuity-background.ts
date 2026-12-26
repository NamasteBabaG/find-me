import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { env } from '../../lib/env';
import { FACE_CROP, IMAGE26 } from '../../domain/generation/planner/image26';
import { retryWriteConflict } from "../../infra/db/retry-write-conflict";
import { PrismaRetainedPurchaseStore, RetainedPurchaseError } from "../../infra/db/prisma-retained-purchase-store";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { auditWorldBudget, sameChargeEvidence, type WorldBudgetSnapshot } from "../../domain/generation/world-budget";
import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import {
  BACKGROUND_REVIEW_ROUND_VERSION, BACKGROUND_REVIEW_TRANSPORT, MEDIUM_MISSING_GRACE_MS, backgroundEventName, backgroundRoundOf, nextBackgroundStep, prospectiveBackgroundCancelPolicy,
  type BackgroundOutcomeState, type BackgroundReviewBinding, type BackgroundReviewEvent, type BackgroundReviewIntent, type BackgroundReviewRound,
} from "../../domain/generation/background-review-round";
import { isBackgroundReviewPolicy, isLeanReviewPolicy, isSingleMediumReviewPolicy, leanReviewPolicyOf, visualReviewPolicy, type VisualReviewPolicy } from "../../domain/generation/visual-review-policy";
import { isStructuredMediumPolicy, STRUCTURED_MEDIUM_REVIEW } from "../../domain/generation/visual-review-policy";
import { localPatchBoardForVersion } from "../../domain/scene/local-patch-catalog";
import { worldOfBoard } from "../../../content/worlds";
import { boardReviewKey } from "../../domain/scene/board-review-key";
import { SAME_PIXEL_DIRECTION } from "../../domain/generation/structured-medium-review";
import { STRUCTURED_SERVER_DIRECTION } from "./structured-server-marker";
import { solBackgroundReviewBody } from "../../infra/generation/openai-background-review";
import { visualReviewCharge } from "../../infra/generation/visual-review-pricing";
import { BackgroundReviewRefused, type BackgroundReviewReading, type BackgroundReviewTransport } from "../../infra/generation/types";
import { prepareVisualReview, visualReviewMaxCharge, type PreparedVisualReview } from "./visual-review";
import { boardWizardBudgetOf, trialComparisonBudgetOf } from "./board-conditioned-wizard";
import { fenceLocalPatchImages, LocalPatchRetainedPurchaseStore } from "./local-patch-lifecycle";
import { packPlayerArtSceneContext } from "./local-patch-visual-evidence";
import { inventorySelfRepairRequest } from "./local-patch-self-repair";
import { isTheModelWeAsked, type LocalPatchJudgeResult } from "./local-patch-judge";
import { RETAINED_PURCHASE_VERSION, retainedPayloadDigest, type RetainedPurchase } from "./paid-operation";
import { canonicalChargeEvidence, WorldBudgetError, type BudgetJson } from "./world-budget";
import { sanitizeProviderError } from "../../domain/generation/background-provider-error";
import { permanentFailureReason, permanentProviderFailure } from "../../domain/generation/lean-review-recovery";
import { kingdomFlexCreateAllowed, kingdomFlexOverloaded } from '../../domain/generation/kingdom-generation';
import { KINGDOM_GENERATION_V2, kingdomGenerationReleaseOf, kingdomV6RecoveryOf } from './kingdom-generation-release';
import { isKingdomRateLimit, kingdomRateLimitDecision } from '../../domain/generation/kingdom-rate-limit';
import { isStructuredCapacityRefusal, nextStructuredVetoCheck, structuredCapacityRetryAt, structuredRateLimitDirection,
  structuredRateLimitOrdinal, STRUCTURED_RATE_LIMIT_DIRECTION } from '../../domain/generation/structured-review-capacity';
import { recordQaProviderWait } from './qa-progress-waits';
import { qaSandboxTrafficOpen } from './qa-sandbox-traffic';
import { kingdomDefaultTail } from './kingdom-default-tail';
import type { Image26Enrollment } from './image26-enrollment';

/**
 * A new Sol continuity question of an enrolled world, asked once as an OpenAI
 * background response and polled across worker slices (background-review-round.ts).
 *
 * The round uses the dual review's own ledger key and retained store, so nothing
 * downstream changes: once the round has kept the provider's genuine result, the
 * dual review's `purchaseOnce` replays it (settling from the retained bill), and
 * an unpriced or lost result is the same unknown charge every other route holds.
 * A lost create is retained in exactly the no-response shape the interruption
 * recovery recognises, so only a separately admitted new question can follow it.
 */
export const SOL_BACKGROUND_ACTION = "generation:sol-background-review";
/** The retained no-response reason the interruption recovery requires, verbatim. */
const NO_RESPONSE_REASON = "Grouped review charge could not be verified";
const CREATE_NEED_MS = 100_000, POLL_NEED_MS = 35_000;
const KIND_ORDER: readonly BackgroundReviewEvent["kind"][] = ["intent", "claim", "submitted", "refused", "lost", "cancel", "outcome"];
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
export const backgroundRoundIdOf = (worldId: string, requestKey: string) => `sb${sha(JSON.stringify([BACKGROUND_REVIEW_ROUND_VERSION, worldId, requestKey])).slice(0, 30)}`;
const eventId = (roundId: string, name: string) => `aud_sb_${roundId}_${name}`;

/** `running`: the provider has just said the response still runs (a read, not an inference from the record). */
export type BackgroundGate = { readonly kind: "proceed" } | { readonly kind: "waiting" | "held"; readonly reason: string; readonly running?: true; readonly holdType?: "ADMISSION" | "RATE_LIMIT" };
const waiting = (reason: string, running?: true): BackgroundGate =>
  ({ kind: "waiting", reason: `Continuity question in the background: ${reason}`, ...(running ? { running } : {}) });
const held = (reason: string): BackgroundGate => ({ kind: "held", reason: `Continuity question in the background: ${reason}` });
export { STRUCTURED_RATE_LIMIT_DIRECTION } from '../../domain/generation/structured-review-capacity';
export const SAME_PIXEL_ADMISSION_DENIED = 'the prior settled review does not authorize another assessment of these pixels';

class TrialReviewClaimDenied extends Error {}
class TrialReviewTrafficDeferred extends Error {}
class TrialComparisonDeferred extends Error {}
type Fence = (tx: Prisma.TransactionClient) => Promise<void>;
export type BackgroundAsk = {
  readonly gameId: string; readonly worldId: string; readonly requestKey: string; readonly question: PreparedVisualReview;
  readonly reserveMicroUsd: number; readonly binding: BackgroundReviewBinding; readonly fence: Fence; readonly deadlineAt?: number;
  readonly ownerBudgetAuthorizationSha256?: string;
};
type Ctx = Omit<BackgroundAsk, "question"> & {
  readonly trial?: string;
  /** image26-production/v1: the production enrollment of the world, when it is one (it has no trial). */
  readonly production?: Image26Enrollment;
  readonly question: Pick<PreparedVisualReview, "policy" | "fingerprint">;
  readonly c: Container; readonly roundId: string;
  readonly retainFence?: Fence;
  verifyExtraClaim?: (db: Prisma.TransactionClient) => Promise<boolean>;
  verifyOptionalReserve?: (db: Prisma.TransactionClient) => Promise<boolean>;
};
const roomFor = (ctx: Pick<Ctx, "deadlineAt">, needMs: number) => ctx.deadlineAt === undefined || ctx.deadlineAt - Date.now() >= needMs;
/** The Sol continuity question every enrolled world asks in the background (sol-background-round/v1). */
const historicalPolicy = () => visualReviewPolicy("head-continuity", "high", undefined, "responses-background");
/**
 * The policy a recorded round was created with: a lean question names its exact version
 * (local-patch-lean/v1); every other round is the historical Sol continuity question.
 * A named version that is not a known lean policy is refused, never read as the nearest one.
 */
export function backgroundPolicyOfIntent(intent: Pick<BackgroundReviewIntent, "policyVersion">): VisualReviewPolicy {
  if (intent.policyVersion === undefined) return historicalPolicy();
  const lean = leanReviewPolicyOf(intent.policyVersion);
  if (!lean) throw Error("BACKGROUND_REVIEW: a recorded round names an unknown policy");
  return lean;
}

function readRoundRows(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string, roundId: string) {
  return db.auditLog.findMany({ where: { action: SOL_BACKGROUND_ACTION, entityType: "Game", entityId: gameId, id: { startsWith: `aud_sb_${roundId}_` } } });
}
/** Every event of one round, in rule order. A record that cannot be read is refused, not skipped. */
async function readEvents(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string, roundId: string): Promise<BackgroundReviewEvent[]> {
  return eventsOfRows(await readRoundRows(db, gameId, roundId), gameId, roundId);
}
type RoundRow = { id: string; actorType: string; actorId: string | null; metaJson: string | null };
function eventsOfRows(rows: readonly RoundRow[], gameId: string, roundId: string): BackgroundReviewEvent[] {
  const events = rows.map(row => {
    let event: BackgroundReviewEvent | null = null;
    try { event = JSON.parse(row.metaJson ?? "null"); } catch { event = null; }
    if (!event || typeof event !== "object" || !KIND_ORDER.includes(event.kind) || row.actorType !== "SYSTEM" || row.actorId !== null || row.id !== eventId(roundId, backgroundEventName(event))
      || (event.kind === "intent" && (event.intent?.roundId !== roundId || event.intent?.gameId !== gameId)))
      throw Error("BACKGROUND_REVIEW: a round record cannot be read; refusing to guess");
    return event;
  });
  return events.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
}

/**
 * Every appearance whose background question has not ended (`variantId:imageSha256`), read from the record alone
 * in one query. Its board reviews its other appearances first, so one slow answer never keeps a sibling's question
 * unsent: the rule a Message Batches round already follows (`qualityBatchWaiting`). On the first lean QA world
 * (19 October) one Flex answer ran 25 minutes, and its two siblings, painted beside it, waited the whole time.
 */
export async function backgroundReviewWaiting(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string,
  /** `inFlightOnly`: only a round whose create was claimed, so it is bound to end (answered, refused, cancelled at its
   * deadline, or lost after its create grace). withinDeadlineAt limits the result to work still within that window. */
  options: { inFlightOnly?: boolean; withinDeadlineAt?: number; ignoreUnknownRequestKeys?: ReadonlySet<string> } = {}): Promise<Set<string>> {
  const waitingRows = new Set<string>();
  for (const { round } of await recordedRounds(db, gameId)) {
    if (round.terminal || options.ignoreUnknownRequestKeys?.has(round.intent.requestKey) || (options.inFlightOnly && round.claimAt === null)) continue;
    if (options.withinDeadlineAt !== undefined) {
      const step = nextBackgroundStep(round, options.withinDeadlineAt);
      if (step.step !== "wait" && (step.step !== "poll" || step.cancelDue || round.cancelAt !== null)) continue;
    }
    waitingRows.add(`${round.intent.binding.variantId}:${round.intent.binding.imageSha256}`);
  }
  return waitingRows;
}

/** Every appearance (`variantId:imageSha256`) with a round the provider answered, and those rounds' request keys,
 * read from the record alone (local-patch-settled-answer-first/v1). Settlement is the ledger's to state. */
export async function backgroundReviewAnswered(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string): Promise<Map<string, string[]>> {
  const answered = new Map<string, string[]>();
  for (const { round } of await recordedRounds(db, gameId)) {
    if (round.terminal?.kind !== "outcome" || providerEndedFailed(round)) continue;
    const key = `${round.intent.binding.variantId}:${round.intent.binding.imageSha256}`;
    answered.set(key, [...(answered.get(key) ?? []), round.intent.requestKey]);
  }
  return answered;
}

/** Decision and purchase callers must see a complete history or fail. Only the
 * collector may defer a bad group until it has read independent submissions. */
async function recordedRounds(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string,
  deferForSweep?: (fault: Error) => void, pendingRounds?: string[]): Promise<{ round: BackgroundReviewRound; at: number }[]> {
  if (pendingRounds?.length === 0) return [];
  const rows = await db.auditLog.findMany({ where: { action: SOL_BACKGROUND_ACTION, entityType: "Game", entityId: gameId,
    ...(pendingRounds ? { id: { in: pendingRounds.flatMap(id => KIND_ORDER.map(kind => eventId(id, kind))) } } : {}) },
    select: { id: true, actorType: true, actorId: true, metaJson: true, createdAt: true } });
  const byRound = new Map<string, (RoundRow & { createdAt: Date })[]>();
  for (const row of rows) {
    const roundId = /^aud_sb_(sb[0-9a-f]{30})_[a-z]+$/.exec(row.id)?.[1];
    if (!roundId) {
      const fault = Error("BACKGROUND_REVIEW: a round record cannot be read; refusing to guess");
      if (!deferForSweep) throw fault;
      deferForSweep(fault);
      continue;
    }
    byRound.set(roundId, [...(byRound.get(roundId) ?? []), row]);
  }
  const valid: { round: BackgroundReviewRound; at: number }[] = [];
  for (const [roundId, roundRows] of byRound) {
    try {
      const round = backgroundRoundOf(eventsOfRows(roundRows, gameId, roundId));
      valid.push({ round, at: roundRows.find(row => row.id === eventId(roundId, "intent"))!.createdAt.getTime() });
    } catch (error) {
      if (!deferForSweep) throw error;
      deferForSweep(Error("BACKGROUND_REVIEW: a round record cannot be read; refusing to guess"));
    }
  }
  return valid;
}

export async function kingdomFlexOutage(db: Pick<Prisma.TransactionClient, 'auditLog'>, gameId: string) {
  const pin = await kingdomGenerationReleaseOf(db, gameId);
  return pin?.version === KINGDOM_GENERATION_V2 && kingdomFlexOverloaded((await recordedRounds(db, gameId)).map(x => x.round));
}

/** One recorded round about one image's pixels, as its own record states it. */
export type ImageRound = {
  readonly requestKey: string; readonly fingerprint: string; readonly role: VisualReviewPolicy["role"];
  readonly structured?: true;
  /** The tier its policy asked: a lean question's own, the default for every historical one. */
  readonly tier: "flex" | "default"; readonly terminal: BackgroundReviewRound["terminal"]; readonly at: number;
};
/**
 * Every round recorded about exactly these pixels (appearance, variant, image, geometry and identity), oldest first, read
 * from the record alone (local-patch-lean-review-recovery/v1). A record that cannot be read is refused, never skipped.
 */
export async function backgroundRoundsOnImage(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string,
  binding: BackgroundReviewBinding): Promise<ImageRound[]> {
  const same = (other: BackgroundReviewBinding) => other.hideId === binding.hideId && other.variantId === binding.variantId
    && other.imageSha256 === binding.imageSha256 && other.geometrySha256 === binding.geometrySha256 && other.identitySha256 === binding.identitySha256
    && other.authoredReviewBinding === binding.authoredReviewBinding;
  return (await recordedRounds(db, gameId)).filter(({ round }) => same(round.intent.binding))
    .sort((a, b) => isStructuredMediumPolicy(backgroundPolicyOfIntent(a.round.intent)) &&
      isStructuredMediumPolicy(backgroundPolicyOfIntent(b.round.intent)) ? byClaim(a.round, b.round) : a.at - b.at).map(({ round, at }) => {
    const policy = backgroundPolicyOfIntent(round.intent);
    return { requestKey: round.intent.requestKey, fingerprint: round.intent.fingerprint, role: policy.role,
      ...(isStructuredMediumPolicy(policy) ? { structured: true as const } : {}),
      tier: policy.serviceTier ?? "default", terminal: round.terminal, at };
  });
}
/** A round the provider itself ended `failed`: a provider-declared failure, whatever its charge. */
export const providerEndedFailed = (round: Pick<ImageRound, "terminal">) => round.terminal?.kind === "outcome" && round.terminal.providerStatus === "failed";
/**
 * local-patch-lean-review-recovery/v1, in every world with background rounds: the provider's own statement that a question
 * about exactly these pixels can never succeed (its request refused, an image flagged, the account), from any round about
 * them that ended with one, whatever its charge: a settled bill stays settled, an unknown one stays unknown and reserved in
 * full. The exact reason, or null. Reads only.
 */
export async function permanentFailureOnImage(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string,
  binding: BackgroundReviewBinding): Promise<string | null> {
  for (const { requestKey, terminal } of await backgroundRoundsOnImage(db, gameId, binding)) {
    if (terminal?.kind !== "outcome") continue;
    const permanent = permanentProviderFailure(terminal.errorCode);
    if (permanent) return `${requestKey}: ${permanentFailureReason(terminal.providerStatus, permanent)}; nothing more is asked about these pixels until a person decides`;
  }
  return null;
}
/** A round whose genuine answer was kept and settled. */
export const roundAnswered = (round: Pick<ImageRound, "terminal">) => round.terminal?.kind === "outcome" && round.terminal.state === "answered";

/** The round recorded under this request key (its intent names the appearance and pixels it asked about), or null. */
export async function backgroundRoundOfKey(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string, worldId: string, requestKey: string) {
  const events = await readEvents(db, gameId, backgroundRoundIdOf(worldId, requestKey));
  return events.length ? backgroundRoundOf(events) : null;
}
/** How the round under this request key ended, as recorded; null while it runs or when the key has no round. */
export async function backgroundRoundTerminal(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string, worldId: string, requestKey: string) {
  return (await backgroundRoundOfKey(db, gameId, worldId, requestKey))?.terminal ?? null;
}

/** Written once, from the round as it stands inside the write (its intent row locked first). A loser gets nothing. */
async function writeEvent(ctx: Ctx, build: (round: BackgroundReviewRound) => BackgroundReviewEvent | null): Promise<boolean> {
  // Retry only a rolled-back DB transaction. Re-lock and rebuild from the
  // committed round each time. A provider create is never in this closure.
  return retryWriteConflict(() => writeRoundEventOnce(ctx, build));
}

async function writeRoundEventOnce(ctx: Ctx, build: (round: BackgroundReviewRound) => BackgroundReviewEvent | null): Promise<boolean> {
  const built: { name: string | null } = { name: null };
  try {
    await ctx.c.db.$transaction(async tx => {
      await tx.auditLog.updateMany({ where: { id: eventId(ctx.roundId, "intent"), actorType: "SYSTEM" }, data: { actorType: "SYSTEM" } });
      await fenceLocalPatchImages(tx, ctx.gameId); await ctx.fence(tx);
      const round = backgroundRoundOf(await readEvents(tx, ctx.gameId, ctx.roundId));
      const event = build(round);
      if (!event) return;
      if (event.kind === "claim" && isStructuredMediumPolicy(ctx.question.policy)) {
        if (ctx.trial && !await qaSandboxTrafficOpen()) throw new TrialReviewTrafficDeferred();
        // image26-production/v1: the trial's rule beside a QA trial, the production rule (enrolled authority, PayPlus
        // sale, $6 world, daily ceiling) without one.
        const { image26Runtime, image26SpendConfirmed } = await import("./image26-financial");
        if (round.intent.worldId !== ctx.worldId || round.intent.requestKey !== ctx.requestKey ||
            round.intent.fingerprint !== ctx.question.fingerprint || round.intent.reserveMicroUsd !== ctx.reserveMicroUsd ||
            (ctx.verifyExtraClaim && !await ctx.verifyExtraClaim(tx)) ||
            !await image26SpendConfirmed(tx, ctx.gameId, "TARGETS_GENERATING", { scope: "judge", requestKey: ctx.requestKey,
              operationFingerprint: ctx.question.fingerprint, reserveMicroUsd: ctx.reserveMicroUsd }, image26Runtime(ctx.c))) throw new TrialReviewClaimDenied();
      }
      const name = built.name = backgroundEventName(event);
      await tx.auditLog.create({ data: { id: eventId(ctx.roundId, name), actorType: "SYSTEM", action: SOL_BACKGROUND_ACTION,
        entityType: "Game", entityId: ctx.gameId, metaJson: JSON.stringify(event) } });
      if (event.kind === "refused" && event.verifiedRateLimit && !event.retryProhibited && ctx.trial) {
        const prior = capacityHistory(await otherStructuredRounds(tx, ctx));
        const due = structuredCapacityRetryAt(event, prior.active.length + 1, ctx.roundId);
        await recordQaProviderWait(tx, { gameId: ctx.gameId, reason: "judge-capacity", from: event.at,
          until: Math.min(due, event.at + 6 * 60 * 60_000) });
      }
    });
    return built.name !== null;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && built.name) return false;
    throw error;
  }
}

/** A second structured key cannot race the first one under the game fence.
 * An already submitted response keeps its own original poll/settle path. */
async function otherStructuredRounds(db: Pick<Prisma.TransactionClient, 'auditLog'>, ctx: Ctx) {
  return (await recordedRounds(db, ctx.gameId)).map(item => item.round).filter(({ intent }) =>
    intent.requestKey !== ctx.requestKey && intent.binding.imageSha256 === ctx.binding.imageSha256 &&
    (intent.binding.variantId === ctx.binding.variantId || intent.binding.hideId === ctx.binding.hideId));
}

/** A second transport attempt is distinct from re-reading a paid answer with no
 * verdict. Undo only the fixed suffix and tier switch. The original image bytes,
 * labels, target, policy, body and reservation must then reproduce its intent. */
async function interruptedVerifier(ask: BackgroundAsk, first: BackgroundReviewRound, route: ReviewCapacityRoute,
    verifiedHistory: (db: Prisma.TransactionClient) => Promise<WorldBudgetSnapshot | null>) {
  const { question, binding, requestKey, gameId, worldId } = ask;
  const { intent, terminal, submitted } = first;
  const tier = backgroundPolicyOfIntent(intent).serviceTier;
  if (!tier || question.tier !== "default" || ask.ownerBudgetAuthorizationSha256 !== undefined ||
      first.cancelAt !== null || first.claimAt === null) return null;
  // No response id exists for a lost create. Admission still proves the original
  // body, reserve and signed-off continuation again under the claim transaction.
  if (terminal?.kind === "lost") {
    if (submitted) return null;
  } else if (!submitted || terminal?.kind !== "outcome" || terminal.responseId !== submitted.responseId || !(
        terminal.state === "unpriced" && terminal.providerStatus === "failed" && terminal.errorCode === "server_error" ||
        terminal.state === "missing" && terminal.providerStatus === "missing" && terminal.errorCode === undefined
      )) return null;
  const prompt = route.primaryPrompt + structuredRateLimitDirection(route.primaryRefusals.length);
  const original = prepareVisualReview({ ...question, prompt, tier });
  const bound = visualReviewMaxCharge(original);
  const key = requestKey.slice(0, -64) + original.fingerprint;
  if (!bound.ok || bound.microUsd > 250_000 || intent.reserveMicroUsd !== bound.microUsd ||
      key === requestKey || intent.requestKey !== key || intent.roundId !== backgroundRoundIdOf(worldId, key) ||
      intent.worldId !== worldId || intent.gameId !== gameId || intent.policyVersion !== original.policy.version ||
      intent.fingerprint !== original.fingerprint || intent.bodySha256 !== sha(JSON.stringify(solBackgroundReviewBody(original))) ||
      !isDeepStrictEqual(binding, intent.binding)) return null;
  const { structuredServerAdmission26 } = await import("./structured-server-recovery");
  const { coversOtherWork } = await import("./same-pixel-review");
  return async (db: Prisma.TransactionClient) => {
    // Checked before intent, after reserve, and again under the game and claim
    // locks. No new attempt after any other question about these same pixels.
    const ledger = await verifiedHistory(db);
    if (!ledger || !await structuredServerAdmission26({ db }, gameId, worldId, key)) return false;
    const { isolatedAudit } = await import('./isolated-failures');
    const audit = await isolatedAudit(db, ledger, ask.binding);
    const find = (id: string) => ledger.requests.find(r => r.requestKey === id);
    const reserved = find(requestKey);
    if (audit.held || audit.overCapMicroUsd || audit.overrunRequestKeys.length || !audit.unknownRequestKeys.includes(key) ||
        reserved && (reserved.state !== "pending" || reserved.scope !== "judge" || reserved.origin !== "reserved" ||
          reserved.operationFingerprint !== question.fingerprint || reserved.reserveMicroUsd !== ask.reserveMicroUsd ||
          reserved.conflicts.length || reserved.unknownReasons.length)) return false;
    return coversOtherWork(db, ask, audit, !!reserved, async id => find(id));
  };
}

async function writeIntent(ctx: Ctx, intent: BackgroundReviewIntent, previous: readonly string[] = []) {
  const metaJson = JSON.stringify({ kind: "intent", intent } satisfies BackgroundReviewEvent);
  await retryWriteConflict(() => ctx.c.db.$transaction(async tx => {
    const saved = await tx.auditLog.upsert({ where: { id: eventId(ctx.roundId, "intent") }, update: {}, create: { id: eventId(ctx.roundId, "intent"),
      actorType: "SYSTEM", action: SOL_BACKGROUND_ACTION, entityType: "Game", entityId: ctx.gameId, metaJson } });
    // Match every later write's lock order: intent, then game, then job.
    // A competing first caller may have observed no intent before this one committed.
    await fenceLocalPatchImages(tx, ctx.gameId); await ctx.fence(tx);
    if (isStructuredMediumPolicy(ctx.question.policy)) {
      const others = await otherStructuredRounds(tx, ctx);
      if (others.length !== previous.length || others.some(other => !previous.includes(other.intent.requestKey)))
        throw Error('BACKGROUND_REVIEW: structured evidence history changed');
    }
    if (saved.metaJson !== metaJson || saved.actorType !== "SYSTEM" || saved.actorId !== null
      || saved.action !== SOL_BACKGROUND_ACTION || saved.entityType !== "Game" || saved.entityId !== ctx.gameId)
      throw Error("BACKGROUND_REVIEW: this request key already has another intent");
  }));
}

/** Bytes in the dual review's retained shape, so its replay and its recovery read them unchanged. */
function replyBytes(ctx: Pick<Ctx, 'binding' | 'question'>, reply: LocalPatchJudgeResult, extra: Record<string, unknown>) {
  return Buffer.from(JSON.stringify({ ...reply, policy: ctx.question.policy, fingerprint: ctx.question.fingerprint, transport: BACKGROUND_REVIEW_TRANSPORT,
    ...(ctx.binding.authoredReviewBinding ? { authoredReviewBinding: ctx.binding.authoredReviewBinding } : {}), ...extra }));
}
async function keep(ctx: Ctx, bytes: Buffer, outcome: Pick<RetainedPurchase, "evidence" | "unknownReason">) {
  const budget = boardWizardBudgetOf(ctx.c), store = new LocalPatchRetainedPurchaseStore(ctx.c, ctx.gameId, budget, undefined, ctx.retainFence);
  await store.put(ctx.worldId, ctx.requestKey, { version: RETAINED_PURCHASE_VERSION, worldId: ctx.worldId, requestKey: ctx.requestKey, scope: "judge",
    operationFingerprint: ctx.question.fingerprint, payloadSha256: retainedPayloadDigest(bytes), bytes, ...outcome });
}
const NO_REPLY: LocalPatchJudgeResult = { verdict: null, raw: null, usage: null, requestId: null, model: null, finishReason: null, wireFault: "timeout", costUnknown: true };

/** The create's answer never arrived: an unknown charge, kept in full, in the no-response shape. */
async function recordLost(ctx: Ctx, reason: string): Promise<void> {
  // Kept first, then recorded: a restart in between finds the same bytes and records them.
  // Only the claim holder (whose own create failed) or a pass after the create's grace gets here.
  await keep(ctx, replyBytes(ctx, NO_REPLY, { backgroundState: "lost" }), { evidence: null, unknownReason: NO_RESPONSE_REASON });
  await writeEvent(ctx, round => round.terminal || round.submitted ? null : { kind: "lost", reason: reason.slice(0, 300), at: Date.now() });
  const round = backgroundRoundOf(await readEvents(ctx.c.db, ctx.gameId, ctx.roundId));
  if (round.terminal?.kind !== "lost") return;
  // One fixed reason, so a second pass changes nothing a recovery record binds.
  await boardWizardBudgetOf(ctx.c).markUnknown(ctx.worldId, ctx.requestKey, `${ctx.requestKey}: the background create's answer was lost; the charge is unknown and kept in full`);
}

/**
 * A documented refusal settled at zero from the provider's own answer: the kept receipt, then the settlement of
 * the round's reservation. Each step at most once, and a restart after any of them (the refusal recorded, the
 * receipt kept or not) finishes the same record, so a refused round's reservation is never left pending.
 */
async function settleRefusal(ctx: Ctx, namespace: string, status: number, errorType: string | null, verifiedRateLimit?: true): Promise<void> {
  const budget = boardWizardBudgetOf(ctx.c), store = new LocalPatchRetainedPurchaseStore(ctx.c, ctx.gameId, budget);
  const kept = await store.get(ctx.worldId, ctx.requestKey);
  let evidence = kept ? kept.evidence : null;
  if (!kept) {
    const rawUsage = { status, errorType, basis: "documented refusal before any response was created",
      ...(verifiedRateLimit ? { verifiedRateLimit } : {}) };
    evidence = canonicalChargeEvidence({ providerNamespace: namespace, providerRequestId: `unsent/${ctx.roundId}`,
      usageId: sha(JSON.stringify(rawUsage)), rawUsage, model: ctx.question.policy.model, amountMicroUsd: 0, costBasis: "provider-billed" });
    await keep(ctx, replyBytes(ctx, { ...NO_REPLY, wireFault: "http", costUnknown: false }, { backgroundState: "refused", status }), { evidence, unknownReason: null });
  }
  if (!evidence || evidence.amountMicroUsd !== 0 || evidence.costBasis !== "provider-billed" || evidence.providerRequestId !== `unsent/${ctx.roundId}`)
    throw Error("BACKGROUND_REVIEW: a refused round's kept receipt is not its documented zero");
  await budget.settle(ctx.worldId, ctx.requestKey, evidence, { onlyPending: true });
}

/**
 * Finishes the record of a round that ended in a documented refusal (its zero receipt and settlement), as the
 * create that recorded it would have. True when the round was refused and its reservation is now settled: only
 * then may a lean world ask the same question at the default tier (local-patch-lean/v1). Never asks the provider.
 */
export async function reconcileRefusedBackgroundRound(c: Container, gameId: string, worldId: string, requestKey: string): Promise<boolean> {
  const roundId = backgroundRoundIdOf(worldId, requestKey), events = await readEvents(c.db, gameId, roundId);
  if (!events.length) return false;
  const round = backgroundRoundOf(events), terminal = round.terminal;
  if (terminal?.kind !== "refused" || round.intent.requestKey !== requestKey || round.intent.worldId !== worldId) return false;
  const ctx: Ctx = { c, gameId, worldId, roundId, requestKey, reserveMicroUsd: round.intent.reserveMicroUsd, binding: round.intent.binding,
    question: { fingerprint: round.intent.fingerprint, policy: backgroundPolicyOfIntent(round.intent) }, fence: async () => {} };
  await settleRefusal(ctx, c.backgroundReview?.namespace ?? OPENAI_BACKGROUND_NAMESPACE, terminal.status, terminal.errorType, terminal.verifiedRateLimit);
  return (await boardWizardBudgetOf(c).readRequest(worldId, requestKey))?.state === "settled";
}
/** The namespace every OpenAI background transport bills under (OpenAiBackgroundReviews). */
const OPENAI_BACKGROUND_NAMESPACE = "openai:find-me-existing";

/** A refused HTTP request has no assessment. Fail closed unless the terminal
 * event, the immutable provider receipt and the settled ledger all prove the
 * same pre-creation zero. A historical status code alone is insufficient. */
async function zeroRateLimit(db: Prisma.TransactionClient, snapshot: WorldBudgetSnapshot, round: BackgroundReviewRound) {
  const { intent, terminal, claimAt } = round;
  if (terminal?.kind !== 'refused' || terminal.verifiedRateLimit !== true ||
      !isStructuredCapacityRefusal(terminal.status, terminal.errorType, backgroundPolicyOfIntent(intent).serviceTier) ||
      round.submitted || round.cancelAt !== null ||
      !claimAt || !Number.isSafeInteger(claimAt) || !Number.isSafeInteger(terminal.at) ||
      claimAt > terminal.at || terminal.at > Date.now() || intent.worldId !== snapshot.worldId ||
      intent.roundId !== backgroundRoundIdOf(intent.worldId, intent.requestKey) ||
      !intent.requestKey.endsWith(':' + intent.fingerprint) || !/^[a-f0-9]{64}$/.test(intent.bodySha256)) return false;
  const policy = backgroundPolicyOfIntent(intent);
  if (!isStructuredMediumPolicy(policy)) return false;
  const charge = snapshot.requests.find(r => r.requestKey === intent.requestKey);
  if (!charge || charge.origin !== 'reserved' || charge.scope !== 'judge' || charge.state !== 'settled' ||
      charge.operationFingerprint !== intent.fingerprint || charge.reserveMicroUsd !== intent.reserveMicroUsd ||
      charge.conflicts.length || charge.unknownReasons.length) return false;
  const kept = await new PrismaRetainedPurchaseStore(db).original(intent.worldId, intent.requestKey);
  if (!kept?.evidence || kept.unknownReason !== null || kept.scope !== 'judge' ||
      kept.operationFingerprint !== intent.fingerprint || !sameChargeEvidence(kept.evidence, charge.evidence)) return false;
  const rawUsage = { status: 429, errorType: terminal.errorType, basis: 'documented refusal before any response was created',
    verifiedRateLimit: true };
  const zero = canonicalChargeEvidence({ providerNamespace: OPENAI_BACKGROUND_NAMESPACE,
    providerRequestId: 'unsent/' + intent.roundId, usageId: sha(JSON.stringify(rawUsage)), rawUsage,
    model: policy.model, amountMicroUsd: 0, costBasis: 'provider-billed' });
  const bytes = replyBytes({ question: { policy, fingerprint: intent.fingerprint }, binding: intent.binding },
    { ...NO_REPLY, wireFault: 'http', costUnknown: false }, { backgroundState: 'refused', status: 429 });
  return sameChargeEvidence(zero, charge.evidence) && kept.bytes.equals(bytes) && retainedPayloadDigest(bytes) === kept.payloadSha256;
}

type RateLimitRest = { kind: 'wait'; retryAt: number; since: number };

function capacityRefusal(round: BackgroundReviewRound) {
  const { terminal } = round;
  return terminal?.kind === "refused" && terminal.verifiedRateLimit === true &&
    isStructuredCapacityRefusal(terminal.status, terminal.errorType, backgroundPolicyOfIntent(round.intent).serviceTier) ? terminal : null;
}

// A new refusal may share a millisecond with its previous completed answer.
// Verified capacity backoff always separates two consecutive refusals.
const byClaim = (a: BackgroundReviewRound, b: BackgroundReviewRound) => (a.claimAt ?? Infinity) - (b.claimAt ?? Infinity) ||
  Number(!!capacityRefusal(a)) - Number(!!capacityRefusal(b)) || a.intent.requestKey.localeCompare(b.intent.requestKey);


/** A second assessment still requires its original acceptance or interruption
 * proof. Only exact pre-create zeros before or after that round are transparent. */
function capacityHistory(rounds: readonly BackgroundReviewRound[]) {
  const ordered = [...rounds].sort(byClaim);
  const primary = ordered.findIndex(round => !capacityRefusal(round));
  return primary < 0 ? { ordered, primary: null, before: ordered, active: ordered }
    : { ordered, primary: ordered[primary]!, before: ordered.slice(0, primary), active: ordered.slice(primary + 1) };
}

function elapsedCapacitySequence(rounds: readonly BackgroundReviewRound[], nextClaimAt: number) {
  return rounds.every((round, index) => {
    const refusal = capacityRefusal(round), after = rounds[index + 1]?.claimAt ?? nextClaimAt;
    return !!refusal && !refusal.retryProhibited && after >= structuredCapacityRetryAt(refusal, index + 1, round.intent.roundId);
  });
}

type ReviewCapacityRoute = {
  mode: "primary" | "server" | "same-pixels";
  primaryPrompt: string;
  primary: BackgroundReviewRound | null;
  primaryRefusals: readonly BackgroundReviewRound[];
  activeRefusals: readonly BackgroundReviewRound[];
  history: readonly BackgroundReviewRound[];
  retryAt: number | null;
};

function reviewCapacityRoute(ask: BackgroundAsk, other: readonly BackgroundReviewRound[]): ReviewCapacityRoute | null {
  const { question, requestKey, gameId, worldId, binding } = ask;
  const { ordered, primary, before, active } = capacityHistory(other);
  const offset = question.prompt.indexOf(STRUCTURED_RATE_LIMIT_DIRECTION);
  const base = offset === -1 ? question.prompt : question.prompt.slice(0, offset);
  const ordinal = offset === -1 ? 0 : structuredRateLimitOrdinal(question.prompt.slice(offset));
  const mode = base.endsWith(STRUCTURED_SERVER_DIRECTION) ? "server"
    : base.endsWith(SAME_PIXEL_DIRECTION) ? "same-pixels" : "primary";
  const marker = mode === "server" ? STRUCTURED_SERVER_DIRECTION : mode === "same-pixels" ? SAME_PIXEL_DIRECTION : "";
  const primaryPrompt = marker ? base.slice(0, -marker.length) : base;
  const isRecovery = mode !== "primary";
  if (ordinal === null || ordinal !== active.length || !primaryPrompt.trim() || isRecovery !== !!primary ||
      primaryPrompt.includes(SAME_PIXEL_DIRECTION) || primaryPrompt.includes(STRUCTURED_SERVER_DIRECTION) ||
      ordered.some(round => !isDeepStrictEqual(round.intent.binding, binding)) ||
      primary && (primary.claimAt === null || !elapsedCapacitySequence(before, primary.claimAt))) return null;

  const prefix = requestKey.slice(0, -64);
  const matches = (rounds: readonly BackgroundReviewRound[], prompt: string, tier: typeof question.tier) => rounds.every((round, index) => {
    const { intent } = round;
    if (!capacityRefusal(round) || !tier) return false;
    const submitted = prepareVisualReview({ ...question, tier, prompt: prompt + structuredRateLimitDirection(index) });
    const bound = visualReviewMaxCharge(submitted), key = prefix + submitted.fingerprint;
    return bound.ok && bound.microUsd <= 250_000 && intent.reserveMicroUsd === bound.microUsd && key !== requestKey &&
      intent.requestKey === key && intent.gameId === gameId && intent.worldId === worldId &&
      intent.policyVersion === submitted.policy.version && intent.fingerprint === submitted.fingerprint &&
      intent.bodySha256 === sha(JSON.stringify(solBackgroundReviewBody(submitted)));
  });
  if (!matches(active, base, question.tier) || primary && !matches(before, primaryPrompt, backgroundPolicyOfIntent(primary.intent).serviceTier))
    return null;
  const last = active.at(-1);
  if (!elapsedCapacitySequence(active, Infinity) || last && primary?.terminal &&
      active[0]!.claimAt! < primary.terminal.at) return null;
  const retryAt = last ? structuredCapacityRetryAt(capacityRefusal(last)!, active.length, last.intent.roundId) : null;
  return { mode, primaryPrompt, primary, primaryRefusals: primary ? before : [], activeRefusals: active, history: ordered, retryAt };
}

function verifiedReviewHistory(ctx: Ctx, route: ReviewCapacityRoute) {
  return async (db: Prisma.TransactionClient): Promise<WorldBudgetSnapshot | null> => {
    const history = (await recordedRounds(db, ctx.gameId)).map(item => item.round).filter(round =>
      round.intent.requestKey !== ctx.requestKey && round.intent.binding.imageSha256 === ctx.binding.imageSha256).sort(byClaim);
    if (!isDeepStrictEqual(history, route.history) || route.retryAt !== null && Date.now() < route.retryAt) return null;
    const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(ctx.worldId);
    if (!ledger) return null;
    for (const prior of [...route.primaryRefusals, ...route.activeRefusals])
      if (!await zeroRateLimit(db, ledger.snapshot, prior)) return null;
    return ledger.snapshot;
  };
}

/** The initial interruption may follow capacity refusals. They are zero-only,
 * exact appearances with elapsed backoff. After this grant the dispatch fence
 * also reconstructs the question fingerprints of the entire history. */
export async function onlyFirstReviewAfterCapacity(db: Prisma.TransactionClient, snapshot: WorldBudgetSnapshot, first: BackgroundReviewRound) {
  const history = (await recordedRounds(db, first.intent.gameId)).map(item => item.round)
    .filter(round => round.intent.binding.imageSha256 === first.intent.binding.imageSha256);
  const { primary, before, active } = capacityHistory(history);
  if (primary?.intent.requestKey !== first.intent.requestKey || primary.claimAt === null || active.length ||
      before.some(round => !isDeepStrictEqual(first.intent.binding, round.intent.binding)) ||
      !elapsedCapacitySequence(before, primary.claimAt)) return false;
  for (const declined of before)
    if (!await zeroRateLimit(db, snapshot, declined)) return false;
  return true;
}

/** Scheduling hint only. Authorize a new create only after revalidating the
 * entire ordered chain under the game fence. */
export async function structuredRateLimit26(db: Prisma.TransactionClient, gameId: string, includeDue = false) {
  const result = new Map<string, RateLimitRest>();
  const pin = await (await import('./image26-enrollment')).image26EnrollmentOf(db, gameId);
  if (!pin?.structuredReview || (pin.authority.kind === 'production' ? !!env().QA_IMAGE26_TRIAL || env().APP_ENV !== 'production'
    : pin.trial !== env().QA_IMAGE26_TRIAL || env().APP_ENV !== 'qa')) return result;
  const history = (await recordedRounds(db, gameId)).map(item => item.round).sort(byClaim);
  const byImage = new Map<string, BackgroundReviewRound[]>();
  for (const round of history) {
    const sha256 = round.intent.binding.imageSha256;
    const list = byImage.get(sha256);
    if (list) list.push(round);
    else byImage.set(sha256, [round]);
  }
  const waiting = [...byImage.values()].map(capacityHistory).filter(item =>
    item.active.length > 0 && item.active.every(round => capacityRefusal(round)));
  if (!waiting.length) return result;
  const worldId = gameId + ':board-wizard';
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
  if (!ledger || ledger.snapshot.worldId !== worldId) return result;
  const audit = auditWorldBudget(ledger.snapshot, 6_000_000);
  if (audit.conflictRequestKeys.length || audit.overrunRequestKeys.length || audit.overCapMicroUsd) return result;
  const now = Date.now();
  for (const { ordered, active } of waiting) {
    const last = active.at(-1)!, refusal = capacityRefusal(last)!;
    const { binding } = last.intent;
    if (ordered.some(item => item.intent.gameId !== gameId || !isDeepStrictEqual(item.intent.binding, binding)) ||
        !await zeroRateLimit(db, ledger.snapshot, last)) continue;
    const retryAt = refusal.retryProhibited ? nextStructuredVetoCheck(now) : structuredCapacityRetryAt(refusal, active.length, last.intent.roundId);
    if (now < retryAt || includeDue) result.set(binding.variantId + ':' + binding.imageSha256,
      { kind: 'wait', retryAt, since: capacityRefusal(active[0]!)!.at });
  }
  return result;
}

async function structuredRefusalGate(ctx: Ctx, retryProhibited: boolean): Promise<BackgroundGate> {
  const { active } = capacityHistory(await otherStructuredRounds(ctx.c.db, ctx));
  if (active.some(round => !capacityRefusal(round))) return held('the previous evidence does not permit a further create');
  if (retryProhibited) return waiting('the provider declined this create and explicitly disabled retries; generation operations must review this limit');
  return waiting('the provider declined this create before submission; the same pixels are queued for the next authorized attempt');
}

async function rateLimitVerifier(ask: BackgroundAsk,
    verifiedHistory: (db: Prisma.TransactionClient) => Promise<WorldBudgetSnapshot | null>) {
  const { question, binding, requestKey, gameId } = ask;
  const prefix = requestKey.slice(0, -64);
  const { coversOtherWork } = await import('./same-pixel-review');
  const { isolatedAudit } = await import('./isolated-failures');
  const { localPatchPublicationGeometryHash } = await import('./local-patch-publication-policy');
  const { authoredLocalPatchReviewBinding } = await import('./local-patch-authored-return');
  const { singleMediumReviewPolicyOf } = await import('./single-medium-policy');
  return async (db: Prisma.TransactionClient) => {
    const ledger = await verifiedHistory(db);
    if (!ledger) return false;
    const audit = await isolatedAudit(db, ledger, binding);
    const find = (id: string) => ledger.requests.find(r => r.requestKey === id);
    const reserved = find(requestKey);
    if (audit.held || audit.overCapMicroUsd || audit.conflictRequestKeys.length || audit.overrunRequestKeys.length ||
        reserved && (reserved.state !== 'pending' || reserved.scope !== 'judge' || reserved.origin !== 'reserved' ||
          reserved.operationFingerprint !== question.fingerprint || reserved.reserveMicroUsd !== ask.reserveMicroUsd ||
          reserved.conflicts.length || reserved.unknownReasons.length)) return false;
    const policy = await singleMediumReviewPolicyOf(db, gameId);
    if (policy?.identitySha256 !== binding.identitySha256 || policy.worldCapMicroUsd !== 6_000_000 || policy.automaticBudgetExtension) return false;
    const row = await db.targetVariantAsset.findUnique({ where: { id: binding.variantId }, include: {
      targetInstance: { select: { targetId: true, gameScene: { select: { gameId: true, sceneSlug: true, sceneVersion: true } } } },
    } });
    const scene = row?.targetInstance.gameScene;
    if (!row?.assetId || !scene || scene.gameId !== gameId || row.status !== 'GENERATED' ||
        row.provider !== 'local-patch' || row.variant !== 'A' || policy.sceneVersion !== scene.sceneVersion ||
        scene.sceneVersion !== 12 && !binding.authoredReviewBinding ||
        prefix !== 'self-repair:board:' + scene.sceneSlug + ':' ||
        !localPatchBoardForVersion(scene.sceneSlug, scene.sceneVersion)?.hides.some(h =>
          h.id === binding.hideId && h.targetId === row.targetInstance.targetId) ||
        localPatchPublicationGeometryHash(row) !== binding.geometrySha256) return false;
    try {
      const j = JSON.parse(row.judgeJson ?? 'null');
      if (j?.hide !== binding.hideId || j.judgedSha256 !== binding.imageSha256 || j.geometrySha256 !== binding.geometrySha256 ||
          j.reviewState !== 'pending-board-review' || j.boardReview || j.reviewInterruption ||
          authoredLocalPatchReviewBinding({ ...binding, authoredReturn: j.authoredReturn,
            authoredRecovery: j.authoredRecovery }) !== binding.authoredReviewBinding) return false;
    } catch { return false; }
    return coversOtherWork(db, ask, audit, !!reserved, async id => find(id));
  };
}

async function create(ctx: Ctx, transport: BackgroundReviewTransport, question: PreparedVisualReview, intent: BackgroundReviewIntent,
    verifySecond?: () => Promise<boolean>): Promise<BackgroundGate | null> {
  if (!roomFor(ctx, CREATE_NEED_MS)) return waiting("too little of this request is left to create the response");
  const verify = ctx.verifyOptionalReserve;
  const budget = verify ? trialComparisonBudgetOf(ctx.c, async tx => {
    if (!await verify(tx)) throw new TrialComparisonDeferred();
  }) : boardWizardBudgetOf(ctx.c, 1, {}, ctx.ownerBudgetAuthorizationSha256);
  if (ctx.ownerBudgetAuthorizationSha256 !== undefined && (await budget.audit(ctx.worldId)).held)
    return held("the owner repair ledger is held; nothing was sent");
  const images = question.structured?.playerArtV3 ? await packPlayerArtSceneContext(question.images, question.labels) : question.images;
  const body = solBackgroundReviewBody({ ...question, images });
  const wireBodySha256 = question.structured?.playerArtV3 ? sha(JSON.stringify(body)) : undefined;
  if (!roomFor(ctx, CREATE_NEED_MS)) return waiting("too little of this request is left to create the response");
  // In deletion's inventory before anything is reserved or sent under the key.
  await inventorySelfRepairRequest(ctx.c, ctx.gameId, ctx.requestKey, ctx.fence);
  try {
    await budget.reserve(ctx.worldId, { requestKey: ctx.requestKey, scope: "judge", operationFingerprint: ctx.question.fingerprint, reserveMicroUsd: ctx.reserveMicroUsd });
  } catch (error) {
    if (error instanceof TrialComparisonDeferred)
      return { kind: "held", reason: "Continuity question in the background: " + SAME_PIXEL_ADMISSION_DENIED, holdType: "ADMISSION" };
    if (error instanceof WorldBudgetError && error.code === "world_held") return held("the world ledger is held; nothing was sent");
    throw error;
  }
  const reserved = await budget.readRequest(ctx.worldId, ctx.requestKey);
  if (reserved?.state !== "pending") return held(`${ctx.requestKey} is ${reserved?.state ?? "missing"}, not this round's reservation`);
  if (verifySecond && !await verifySecond()) return held('the second review lost its exact purchase or completion coverage');
  if (!roomFor(ctx, CREATE_NEED_MS)) return waiting("too little of this request is left to create the response");
  // The claim before the create: of two workers only one sends it, and only once ever.
  try {
    if (!await writeEvent(ctx, round => {
      if (round.claimAt !== null) return null;
      if (isStructuredMediumPolicy(ctx.question.policy) && JSON.stringify(round.intent) !== JSON.stringify(intent))
        throw new TrialReviewClaimDenied();
      return { kind: "claim", at: Date.now(), ...(wireBodySha256 ? { wireBodySha256 } : {}) };
    })) return waiting("another worker claimed this create");
  } catch (error) {
    if (error instanceof TrialReviewTrafficDeferred) return waiting("QA traffic is draining; the reserved review has not been sent");
    if (error instanceof TrialReviewClaimDenied) return held("the trial review lost payment or financial authority before submission");
    throw error;
  }
  let responseId: string;
  if (ctx.trial && !await (await import('./qa-trial-stop')).qaTrialPurchasesOpen(ctx.c.db, ctx.trial, ctx.gameId))
    return held('the QA trial was stopped before submission');
  // image26-production/v1: the enrolled authority again, just before the create (a resumable pause, never a fault).
  if (ctx.production) {
    const { image26Runtime, requireImage26Send } = await import('./image26-financial');
    await requireImage26Send(ctx.c.db, ctx.production, ctx.gameId, image26Runtime(ctx.c));
  }
  try { ({ responseId } = await transport.create(body)); }
  catch (error) {
    if (error instanceof BackgroundReviewRefused) {
      const { status, errorType } = error;
      const verifiedRateLimit = isStructuredMediumPolicy(ctx.question.policy) &&
        isStructuredCapacityRefusal(status, errorType, ctx.question.policy.serviceTier) &&
        error.verifiedRateLimit === true && transport.namespace === OPENAI_BACKGROUND_NAMESPACE ? true : undefined;
      const timing = verifiedRateLimit ? error.capacityTiming : undefined;
      await writeEvent(ctx, round => round.terminal ? null : { kind: "refused", status, errorType, at: Date.now(),
        ...(verifiedRateLimit ? { verifiedRateLimit, ...timing } : {}) });
      // A documented pre-create refusal has no charge, with or without retry permission.
      await settleRefusal(ctx, transport.namespace, status, errorType, verifiedRateLimit);
      if (verifiedRateLimit) return structuredRefusalGate(ctx, timing?.retryProhibited === true);
      // kingdom-rate-limit-recovery/v1: a v6 world waits out a rate limit and asks a new question; it never parks for it.
      if (!isStructuredMediumPolicy(ctx.question.policy) && isKingdomRateLimit(status, errorType) && await kingdomV6RecoveryOf(ctx.c.db, ctx.gameId))
        return waiting(`the create was rate-limited (${status}); nothing was created or billed, and the same pixels are asked again after a backoff`);
      return held(`the create was refused (${status}${errorType ? ` ${errorType}` : ""}); quota, credential and policy refusals are never asked again automatically`);
    }
    await recordLost(ctx, error instanceof Error ? error.message : String(error));
    return null;
  }
  // The id is written down at once: every later slice polls exactly this response.
  await writeEvent(ctx, round => round.terminal || round.submitted ? null : { kind: "submitted", responseId, at: Date.now() });
  return null;
}

/** What a terminal reading is: the dual review's reply, its bill when it can be stated, and the outcome it records. */
function readTerminal(ctx: Ctx, status: "completed" | "failed" | "cancelled" | "incomplete", reading: BackgroundReviewReading) {
  const { policy } = ctx.question;
  const rightModel = isTheModelWeAsked(reading.model, policy.model);
  // A lean question is priced by the tier its response says served it (flex or default), and
  // only then; the historical question by the default card, as before.
  const lean = isLeanReviewPolicy(policy);
  const charge = lean ? visualReviewCharge(policy, reading.model, reading.usage, reading.serviceTier) : visualReviewCharge(policy, reading.model, reading.usage);
  const tierKnown = lean ? reading.serviceTier === "flex" || reading.serviceTier === "default"
    : reading.serviceTier === null || reading.serviceTier === "default";
  const wireFault: LocalPatchJudgeResult["wireFault"] = status === "failed" || status === "cancelled" ? "http" : status === "incomplete" ? "truncated"
    : isStructuredMediumPolicy(policy) && (reading.structuredIssue || reading.providerError) ? "schema"
    : !rightModel ? "wrong-model" : reading.raw === null ? "no-content" : reading.finishReason !== "stop" ? "truncated" : null;
  const reply: LocalPatchJudgeResult = { verdict: null, raw: reading.raw, usage: reading.usage, requestId: reading.responseId, model: reading.model,
    finishReason: reading.finishReason, wireFault, costUnknown: charge.costUnknown || !tierKnown };
  const evidence = reply.costUnknown || !reading.model ? null : canonicalChargeEvidence({ providerNamespace: `${policy.provider}:find-me-existing`,
    providerRequestId: reading.responseId, usageId: sha(JSON.stringify(reading.usage)), rawUsage: reading.usage as BudgetJson, model: reading.model,
    amountMicroUsd: Math.ceil(charge.costCents * 10_000), costBasis: "conservative-upper-estimate" });
  const state: BackgroundOutcomeState = !evidence ? "unpriced" : wireFault ? "unusable" : "answered";
  return { reply, evidence, state };
}

/**
 * Records the outcome of a result already kept under the key and applies it to the
 * ledger. Every reason is fixed for its response, so a repeat changes nothing a
 * recovery record binds. Only a pending reservation is ever settled.
 */
async function finishFromKept(ctx: Ctx, responseId: string, kept: RetainedPurchase): Promise<void> {
  let wire: { wireFault?: unknown; backgroundState?: unknown; providerStatus?: unknown; providerError?: unknown };
  try { wire = JSON.parse(kept.bytes.toString()); } catch { throw Error("BACKGROUND_REVIEW: a kept result cannot be read"); }
  const providerStatus = typeof wire.providerStatus === "string" ? wire.providerStatus : "missing";
  const state: BackgroundOutcomeState = wire.backgroundState === "missing" ? "missing" : !kept.evidence ? "unpriced" : wire.wireFault ? "unusable" : "answered";
  // Its own error code, read again through the same scrubber: the outcome says why, as far as the provider said.
  const errorCode = sanitizeProviderError(wire.providerError)?.code ?? null;
  await writeEvent(ctx, round => round.terminal ? null : { kind: "outcome", state, responseId, providerStatus, at: Date.now(), ...(errorCode ? { errorCode } : {}) });
  const budget = boardWizardBudgetOf(ctx.c);
  if (kept.evidence) await budget.settle(ctx.worldId, ctx.requestKey, kept.evidence, { onlyPending: true });
  else await budget.markUnknown(ctx.worldId, ctx.requestKey, state === "missing"
    ? `${ctx.requestKey}: background response ${responseId} is no longer available; the charge is unknown and kept in full`
    : `${ctx.requestKey}: background response ${responseId} ended ${providerStatus}${errorCode ? ` (${errorCode})` : ""} without a charge that can be stated`);
}

/** A terminal event can commit before its accounting write. Replay only its existing receipt and pending reservation:
 * no provider, event or retained-byte write, and no change to a hold another writer has already bound. */
async function reconcileTerminalReceipt(ctx: Ctx, round: BackgroundReviewRound, current?: () => Promise<boolean>): Promise<boolean> {
  const terminal = round.terminal;
  if (!terminal || terminal.kind === "refused") return false;
  const budget = boardWizardBudgetOf(ctx.c), request = await budget.readRequest(ctx.worldId, ctx.requestKey);
  if (!request) throw Error("BACKGROUND_REVIEW: a terminal round has no reservation");
  if (request.state !== "pending") return false;
  if (request.scope !== "judge" || request.operationFingerprint !== ctx.question.fingerprint
    || request.reserveMicroUsd !== ctx.reserveMicroUsd || request.conflicts.length)
    throw Error("BACKGROUND_REVIEW: a terminal round has no matching reservation");
  // The immutable terminal classification is always checked against the first read.
  if (ctx.worldId !== ctx.gameId + ":board-wizard") throw Error("BACKGROUND_REVIEW: mismatched world");
  const kept = await new PrismaRetainedPurchaseStore(ctx.c.db).original(ctx.worldId, ctx.requestKey);
  if (!kept || kept.version !== RETAINED_PURCHASE_VERSION || kept.worldId !== ctx.worldId || kept.requestKey !== ctx.requestKey
    || kept.scope !== "judge" || kept.operationFingerprint !== ctx.question.fingerprint || retainedPayloadDigest(kept.bytes) !== kept.payloadSha256)
    throw Error("BACKGROUND_REVIEW: a terminal round has no matching retained receipt");
  let wire: Record<string, unknown>;
  try { wire = JSON.parse(kept.bytes.toString()); }
  catch { throw Error("BACKGROUND_REVIEW: a terminal receipt cannot be read"); }
  if (!wire || typeof wire !== "object" || Array.isArray(wire) || wire.authoredReviewBinding !== ctx.binding.authoredReviewBinding || wire.fingerprint !== ctx.question.fingerprint
    || wire.transport !== BACKGROUND_REVIEW_TRANSPORT || JSON.stringify(wire.policy) !== JSON.stringify(ctx.question.policy))
    throw Error("BACKGROUND_REVIEW: a terminal receipt differs from its question");
  let unknownReason: string;
  if (terminal.kind === "lost") {
    if (round.submitted || kept.evidence || kept.unknownReason !== NO_RESPONSE_REASON || wire.backgroundState !== "lost"
      || Object.entries(NO_REPLY).some(([key, value]) => wire[key] !== value))
      throw Error("BACKGROUND_REVIEW: a lost create's receipt differs from its terminal record");
    unknownReason = `${ctx.requestKey}: the background create's answer was lost; the charge is unknown and kept in full`;
  } else {
    const responseId = terminal.responseId;
    const missing = wire.backgroundState === "missing";
    const state: BackgroundOutcomeState = missing ? "missing" : !kept.evidence ? "unpriced" : wire.wireFault ? "unusable" : "answered";
    const providerStatus = typeof wire.providerStatus === "string" ? wire.providerStatus : "missing";
    const errorCode = sanitizeProviderError(wire.providerError)?.code ?? null;
    if (round.submitted?.responseId !== responseId || wire.requestId !== responseId || wire.responseId !== responseId
      || state !== terminal.state || providerStatus !== terminal.providerStatus || errorCode !== (terminal.errorCode ?? null)
      || (missing && (kept.evidence || Object.entries({ ...NO_REPLY, requestId: responseId }).some(([key, value]) => wire[key] !== value)))
      || (kept.evidence && (wire.costUnknown !== false || kept.evidence.providerRequestId !== responseId
        || kept.evidence.providerNamespace !== `${ctx.question.policy.provider}:find-me-existing` || kept.evidence.model !== wire.model
        || kept.evidence.usageId !== sha(JSON.stringify(wire.usage)))))
      throw Error("BACKGROUND_REVIEW: a response receipt differs from its terminal record");
    unknownReason = missing
      ? `${ctx.requestKey}: background response ${responseId} is no longer available; the charge is unknown and kept in full`
      : `${ctx.requestKey}: background response ${responseId} ended ${providerStatus}${errorCode ? ` (${errorCode})` : ""} without a charge that can be stated`;
  }
  if (current) {
    // The independent collector has no generation claim. It can account only
    // for a submitted response with its original, independently priced bill.
    if (terminal.kind !== "outcome" || !round.submitted || round.claimAt === null || !Number.isSafeInteger(round.claimAt)
      || round.claimAt <= 0 || round.claimAt > round.submitted.at || !Number.isSafeInteger(terminal.at)
      || terminal.at < round.submitted.at || terminal.at > Date.now() || request.origin !== "reserved"
      || request.unknownReasons.length || !kept.bytes.equals(Buffer.from(JSON.stringify(wire))))
      throw Error("BACKGROUND_REVIEW: invalid terminal collection proof");
    if (kept.evidence) {
      const tier = wire.servedServiceTier;
      if ((tier !== "flex" && tier !== "default") || !isDeepStrictEqual(wire.usage, kept.evidence.rawUsage)
        || !["completed", "failed", "cancelled", "incomplete"].includes(terminal.providerStatus))
        throw Error("BACKGROUND_REVIEW: invalid terminal usage");
      const price = visualReviewCharge(ctx.question.policy, kept.evidence.model, wire.usage as Record<string, unknown>, tier);
      if (price.costUnknown || price.costCents <= 0 || kept.evidence.costBasis !== "conservative-upper-estimate"
        || kept.evidence.amountMicroUsd !== Math.ceil(price.costCents * 10_000))
        throw Error("BACKGROUND_REVIEW: terminal bill does not match its usage");
    } else if (wire.costUnknown !== true || kept.unknownReason !== (terminal.state === "missing"
      ? "The background response expired before its result was read" : "Background review charge could not be verified")) {
      throw Error("BACKGROUND_REVIEW: terminal unknown receipt differs");
    }
    // Recheck after all reads. A concurrent hold is protected by onlyPending.
    if (!await current()) return false;
  }
  if (kept.evidence) await budget.settle(ctx.worldId, ctx.requestKey, kept.evidence, { onlyPending: true });
  else await budget.markUnknown(ctx.worldId, ctx.requestKey, unknownReason, { onlyPending: true });
  return true;
}

function validSubmission(submitted: NonNullable<BackgroundReviewRound["submitted"]>, structured: boolean) {
  return typeof submitted.responseId === "string" && submitted.responseId.length > 0 &&
    (!structured || (Number.isSafeInteger(submitted.at) && submitted.at > 0 && /^resp_[A-Za-z0-9_-]{1,200}$/.test(submitted.responseId)));
}

const collectionStopped = waiting("the independent collection window has closed");
async function poll(ctx: Ctx, transport: BackgroundReviewTransport, responseId: string, cancelDue: boolean,
  submitted: BackgroundReviewRound["submitted"], current?: () => Promise<boolean>, sweepFaults?: Error[]): Promise<BackgroundGate | null> {
  if (!submitted || submitted.responseId !== responseId) throw Error("BACKGROUND_REVIEW: missing submission proof");
  const structured = isStructuredMediumPolicy(ctx.question.policy);
  if (!validSubmission(submitted, structured))
    throw Error("BACKGROUND_REVIEW: invalid structured submission");
  // A result kept by a pass that stopped before recording it is that result: never read twice.
  const store = new LocalPatchRetainedPurchaseStore(ctx.c, ctx.gameId, boardWizardBudgetOf(ctx.c));
  let already: RetainedPurchase | null;
  try { already = await store.get(ctx.worldId, ctx.requestKey); }
  catch (error) {
    // Only a local decode error on this first read is independent of other
    // submitted IDs. Never overwrite the receipt or GET this response again.
    // Authority, DB, billing and all later writes still fail immediately.
    if (!sweepFaults || !(error instanceof RetainedPurchaseError) ||
        (error.code !== "corrupt" && error.code !== "invalid-record")) throw error;
    sweepFaults.push(error);
    return null;
  }
  if (already) { await finishFromKept(ctx, responseId, already); return null; }
  if (!roomFor(ctx, POLL_NEED_MS)) return waiting("too little of this request is left to read the response");
  let state: Awaited<ReturnType<BackgroundReviewTransport["retrieve"]>>;
  let captured: typeof state | null = null;
  if (structured && env().APP_ENV === "qa" && process.env.QA_IMAGE26_REVIEW_DIGESTS) {
    try { captured = await new PrismaRetainedPurchaseStore(ctx.c.db).cachedSubmittedGet(ctx.worldId, ctx.requestKey, responseId); }
    catch { return waiting("the submitted response could not be read; the same id is polled later"); }
  }
  // Receipt/cache checks may outlive the scheduler lease. Recheck authority
  // immediately before GET, outside transport error handling. A GET already in
  // flight may still finish retaining its paid reply, but cannot start another.
  if (current && (!await current() || !roomFor(ctx, POLL_NEED_MS))) return collectionStopped;
  // A failed read is not a failed review and never a reason to ask again: the same response is read later.
  const requestedAt = Date.now();
  try {
    state = captured ?? (structured ? await transport.retrieve(responseId, STRUCTURED_MEDIUM_REVIEW) : await transport.retrieve(responseId));
  }
  catch (error) { return structured ? waiting("the submitted response could not be read; the same id is polled later")
    : waiting(`the response could not be read (${error instanceof Error ? error.message.slice(0, 200) : "unknown"}); it is read again later`); }
  if (state.status === "queued" || state.status === "in_progress") {
    if (!cancelDue) return waiting(`the response is ${state.status}`, true);
    try { await transport.cancel(responseId); }
    catch (error) { return waiting(`the cancel was not acknowledged (${error instanceof Error ? error.message.slice(0, 200) : "unknown"})`); }
    await writeEvent(ctx, round => round.cancelAt === null && !round.terminal ? { kind: "cancel", at: Date.now() } : null);
    return waiting("cancelled at its deadline; whatever it ends as is recorded when it ends");
  }
  // Kept before it is recorded: a restart after this line finishes from the same bytes, never a second read.
  if (state.status === "missing") {
    // A new response may be temporarily invisible. The first observation
    // cannot age into evidence by itself: require a new GET after the grace.
    if (isSingleMediumReviewPolicy(ctx.question.policy) && requestedAt - submitted.at < MEDIUM_MISSING_GRACE_MS)
      return waiting("the newly submitted review is not visible yet; read the same response again", true);
    // Expired or never readable: the charge is unknown and held. Never a free fallback.
    await keep(ctx, replyBytes(ctx, { ...NO_REPLY, requestId: responseId }, { backgroundState: "missing", responseId }),
      { evidence: null, unknownReason: "The background response expired before its result was read" });
  } else if ("reading" in state) {
    if (structured && state.reading.responseId !== responseId) return waiting("the response differs from its submission");
    const { reply, evidence } = readTerminal(ctx, state.status, state.reading);
    // A response that did not complete keeps its scrubbed error beside it (background-provider-error/v1): the field is
    // new, so every earlier retained reply, its digest and its admission read exactly as before.
    const structuredIssue = structured && state.reading.structuredIssue;
    const providerError = structuredIssue === 'refusal' ? { code: 'content_filter', message: null } :
      !structured && state.status === "completed" ? null : sanitizeProviderError(state.reading.providerError);
    await keep(ctx, replyBytes(ctx, reply, { responseId, providerStatus: state.status, servedServiceTier: state.reading.serviceTier,
      ...(structuredIssue ? { structuredIssue } : {}), ...(providerError ? { providerError } : {}) }),
      evidence ? { evidence, unknownReason: null } : { evidence: null, unknownReason: "Background review charge could not be verified" });
  } else throw Error("BACKGROUND_REVIEW: unexpected nonterminal response state");
  const kept = await new LocalPatchRetainedPurchaseStore(ctx.c, ctx.gameId, boardWizardBudgetOf(ctx.c)).get(ctx.worldId, ctx.requestKey);
  if (!kept) throw Error("BACKGROUND_REVIEW: a kept result was not found");
  await finishFromKept(ctx, responseId, kept);
  return null;
}

/**
 * Advance one round as far as it can go now. `proceed` means the round's result is
 * retained under the dual review's key (answered, unusable, unpriced, missing or
 * lost) and the dual review's ordinary replay decides it. Transport failures wait;
 * a refusal holds; ledger and record failures are raised.
 */
export async function askContinuityInBackground(c: Container, ask: BackgroundAsk): Promise<BackgroundGate> {
  const { question } = ask;
  if (ask.binding.authoredReviewBinding !== undefined && !/^[a-f0-9]{64}$/.test(ask.binding.authoredReviewBinding))
    throw Error("BACKGROUND_REVIEW: invalid authored candidate attestation");
  // The historical Sol continuity contract, or exactly one of a lean world's policies (local-patch-lean/v1).
  const lean = isLeanReviewPolicy(question.policy) ? leanReviewPolicyOf(question.policy.version) : null;
  if (!isBackgroundReviewPolicy(question.policy) || (lean ? lean.role !== question.role : question.role !== "head-continuity"))
    throw Error("BACKGROUND_REVIEW: only a Sol background continuity question");
  if (JSON.stringify(question.policy) !== JSON.stringify(lean ?? historicalPolicy()))
    throw Error("BACKGROUND_REVIEW: v1 records only the pinned Sol HIGH background contract");
  const enrolled = await (await import('./image26-enrollment')).image26EnrollmentOf(c.db, ask.gameId);
  if (!!enrolled !== isStructuredMediumPolicy(question.policy))
    throw Error('BACKGROUND_REVIEW: unbound structured question');
  if (enrolled) {
    const rebuilt = prepareVisualReview(question), bound = visualReviewMaxCharge(rebuilt);
    const board = boardReviewKey(ask.requestKey)?.board;
    if (!enrolled.structuredReview || enrolled.gameId !== ask.gameId || ask.worldId !== ask.gameId + ':board-wizard' ||
        !board || worldOfBoard(board)?.slug !== enrolled.world ||
        !localPatchBoardForVersion(board, enrolled.version)?.hides.some(h => h.id === ask.binding.hideId) ||
        !question.structured || question.structured.hideId !== ask.binding.hideId ||
        question.structured.candidateSha256 !== ask.binding.imageSha256 || enrolled.version === 13 && !question.structured.neighbors ||
        rebuilt.fingerprint !== question.fingerprint || JSON.stringify(rebuilt.policy) !== JSON.stringify(question.policy) ||
        !ask.requestKey.endsWith(':' + rebuilt.fingerprint) ||
        !bound.ok || bound.microUsd !== ask.reserveMicroUsd || bound.microUsd > 250_000)
      throw Error('BACKGROUND_REVIEW: unbound structured question');
  }
  // image26-production/v1 (enrollment step 7): a production enrollment has no trial. It is a structured question like
  // the trial's, under its own spend gates: its enrolled authority before the reservation and the create, the
  // production rule at the claim, and the production reservation guard (authority, $6 world, daily ceiling).
  const production = enrolled?.authority.kind === 'production' ? enrolled : undefined;
  if (enrolled && enrolled.trial === null && !production) throw Error('BACKGROUND_REVIEW: an enrollment without a trial must be a production one');
  const ctx: Ctx = { ...ask, c, trial: enrolled?.trial ?? undefined, ...(production ? { production } : {}),
    roundId: backgroundRoundIdOf(ask.worldId, ask.requestKey) };
  // Retries and collection rebuild the canonical question. Lossless request
  // compression only runs at POST and cannot change the paid request key.
  const bodySha256 = sha(JSON.stringify(solBackgroundReviewBody(question)));
  let events = await readEvents(c.db, ask.gameId, ctx.roundId);
  let previous: readonly string[] = [];
  let verifySecond: (() => Promise<boolean>) | undefined;
  if (enrolled && (!events.length || backgroundRoundOf(events).claimAt === null)) {
    if (production) {
      // A withdrawn authority may still poll and settle prior responses, never create: a resumable pause.
      if (env().APP_ENV !== 'production' || env().GENERATION_MODEL !== IMAGE26 || env().GENERATION_PROVIDER !== 'openai')
        return held('the production review authority is inactive');
      const { image26Runtime, requireImage26Send } = await import('./image26-financial');
      await requireImage26Send(c.db, production, ask.gameId, image26Runtime(c));
    } else {
    // A disabled trial may still poll and settle prior responses, never create.
    if (env().APP_ENV !== 'qa' || env().QA_IMAGE26_TRIAL !== enrolled.trial || env().GENERATION_MODEL !== IMAGE26 ||
        env().GENERATION_ENABLED !== 'on' || env().GENERATION_PROVIDER !== 'openai' || env().PAYMENT_PROVIDER !== 'mock')
      return held('the synthetic review trial is inactive');
    if (!await (await import('./qa-trial-stop')).qaTrialPurchasesOpen(c.db, enrolled.trial!, ask.gameId))
      return held('the QA trial was stopped before reservation');
    }
    const route = reviewCapacityRoute(ask, await otherStructuredRounds(c.db, ctx));
    if (!route) return held('the prior rounds do not authorize this structured question');
    previous = route.history.map(round => round.intent.requestKey);
    const liveHistory = verifiedReviewHistory(ctx, route);
    if (route.retryAt !== null) {
      if (ask.ownerBudgetAuthorizationSha256 !== undefined) return held('the structured capacity retry cannot change its funding');
      if (Date.now() < route.retryAt) return waiting('the structured rate-limit retry is in backoff');
      // A worker can stop after saving the refusal but before settling zero.
      // Recover only that exact pending reservation, never recreate missing settled evidence.
      const last = route.activeRefusals.at(-1)!;
      const pending = await boardWizardBudgetOf(c).readRequest(ask.worldId, last.intent.requestKey);
      if (pending?.state === 'pending' && pending.scope === 'judge' && pending.origin === 'reserved' &&
          !pending.conflicts.length && !pending.unknownReasons.length && pending.reserveMicroUsd === last.intent.reserveMicroUsd &&
          pending.operationFingerprint === last.intent.fingerprint)
        await reconcileRefusedBackgroundRound(c, ask.gameId, ask.worldId, last.intent.requestKey);
    }
    if (route.mode === "server") {
      const verify = await interruptedVerifier(ask, route.primary!, route, liveHistory);
      if (!verify || !await verify(c.db)) return held('the prior interruption does not authorize another assessment');
      ctx.verifyExtraClaim = verify;
      verifySecond = () => verify(c.db);
    } else if (route.mode === "same-pixels") {
      const { admitSamePixelReview, approvedSiblingReservations26, samePixelReservationFits } = await import('./same-pixel-review');
      const capacity = { primary: route.primaryRefusals.length, secondary: route.activeRefusals.length };
      verifySecond = async () => !!await liveHistory(c.db) && admitSamePixelReview(c, ask, enrolled, route.primary!, capacity);
      if (!await verifySecond())
        return { kind: "held", reason: "Continuity question in the background: " + SAME_PIXEL_ADMISSION_DENIED, holdType: "ADMISSION" };
      if (enrolled.source === FACE_CROP)
        ctx.verifyOptionalReserve = async tx => samePixelReservationFits(tx, ask, enrolled,
          (await import('./image26-financial')).image26Runtime(c));
      ctx.verifyExtraClaim = async db => !!await liveHistory(db) && approvedSiblingReservations26(db, ask.gameId, ask.binding);
    } else if (route.retryAt !== null) {
      const verify = await rateLimitVerifier(ask, liveHistory);
      if (!await verify(c.db)) return held('the original refusals do not prove a funded zero-charge continuation');
      ctx.verifyExtraClaim = verify;
      verifySecond = () => verify(c.db);
    }
  }
  const createBlock = async () => {
    const pin = await kingdomGenerationReleaseOf(c.db, ask.gameId);
    const flex = question.policy.serviceTier === 'flex', v2 = pin?.version === KINGDOM_GENERATION_V2;
    if (!pin || !flex && !v2) return null;
    if (pin.worldId !== ask.worldId) return held('the question differs from its pinned Kingdom world');
    if (flex && pin.initialTier === 'default') return held('the pinned Kingdom release starts in Default');
    const rounds = (await recordedRounds(c.db, ask.gameId)).map(x => x.round);
    const overloaded = v2 && kingdomFlexOverloaded(rounds);
    if (flex) {
      if (kingdomFlexCreateAllowed(rounds, ask.requestKey, Date.now(), v2)) return null;
      return overloaded ? held('Kingdom Flex stopped after a recorded provider overload')
        : waiting('waiting for the current review or the Kingdom Flex overload cooldown');
    }
    if (!overloaded) return null;
    const onImage = await backgroundRoundsOnImage(c.db, ask.gameId, ask.binding);
    if (onImage.some(round => round.requestKey !== ask.requestKey && round.tier === 'default'))
      return held('the same Kingdom appearance already has a Default review round after the Flex overload');
    if (onImage.some(roundAnswered)) return held('the same Kingdom appearance already has a retained answer');
    const tail = await kingdomDefaultTail(c, ask.gameId, ask.worldId, {
      variantId: ask.binding.variantId, requestKey: ask.requestKey, fingerprint: question.fingerprint, reserveMicroUsd: ask.reserveMicroUsd,
    });
    return tail.fits ? null : tail.pending ? waiting(tail.reason) : held(tail.reason);
  };
  const cancelPolicy = events.length ? backgroundRoundOf(events).intent.cancelPolicy : prospectiveBackgroundCancelPolicy(lean?.version);
  const intent: BackgroundReviewIntent = { version: BACKGROUND_REVIEW_ROUND_VERSION, roundId: ctx.roundId, gameId: ask.gameId, worldId: ask.worldId,
    requestKey: ask.requestKey, fingerprint: question.fingerprint, bodySha256, reserveMicroUsd: ask.reserveMicroUsd, binding: ask.binding,
    ...(lean ? { policyVersion: lean.version } : {}), ...(cancelPolicy ? { cancelPolicy } : {}) };
  const transport = c.backgroundReview;
  if (!events.length) {
    if (!transport) return held("the background transport is not configured; nothing was reserved or sent");
    const blocked = await createBlock();
    if (blocked) return blocked;
    // kingdom-rate-limit-recovery/v1: before a NEW question about pixels the provider rate-limited, wait out the backoff;
    // past the per-image bound, park for a person with an alert. Nothing is reserved meanwhile.
    if (await kingdomV6RecoveryOf(c.db, ask.gameId)) {
      const limited = (await backgroundRoundsOnImage(c.db, ask.gameId, ask.binding))
        .filter(r => r.terminal?.kind === "refused" && isKingdomRateLimit(r.terminal.status, r.terminal.errorType)).map(r => (r.terminal as { at: number }).at);
      const decision = kingdomRateLimitDecision(limited, Date.now());
      if (decision.action === "park") return held(`the provider rate-limited ${decision.refusals} questions about these pixels; a person decides`);
      if (decision.action === "wait") return waiting(`rate-limited ${decision.refusals} times; the next question waits until ${new Date(decision.retryAt).toISOString()}`);
    }
    const existing = await boardWizardBudgetOf(c).readRequest(ask.worldId, ask.requestKey);
    if (existing) return held(`${ask.requestKey} is already ${existing.state} outside a background round`);
    await writeIntent(ctx, intent, previous);
    events = await readEvents(c.db, ask.gameId, ctx.roundId);
  }
  let round = backgroundRoundOf(events);
  if (JSON.stringify(round.intent) !== JSON.stringify(intent)) throw Error("BACKGROUND_REVIEW: the question differs from its round's intent");
  for (let turn = 0; turn < 4; turn++) {
    const step = nextBackgroundStep(round, Date.now());
    if (step.step === "done") {
      if (round.terminal?.kind !== "refused") {
        await reconcileTerminalReceipt(ctx, round);
        return { kind: "proceed" };
      }
      // A refusal recorded by a create that stopped before its zero settlement is finished here, never left pending.
      await settleRefusal(ctx, transport?.namespace ?? OPENAI_BACKGROUND_NAMESPACE, round.terminal.status, round.terminal.errorType,
        round.terminal.verifiedRateLimit);
      if (isStructuredMediumPolicy(question.policy) && round.terminal.verifiedRateLimit)
        return structuredRefusalGate(ctx, round.terminal.retryProhibited === true);
      if (!enrolled && isKingdomRateLimit(round.terminal.status, round.terminal.errorType) && await kingdomV6RecoveryOf(c.db, ask.gameId))
        return waiting(`the create was rate-limited (${round.terminal.status}); the same pixels are asked again after a backoff`);
      return held(`the create was refused (${round.terminal.status})`);
    }
    if (step.step === "wait") return waiting(step.reason);
    if (!transport) return waiting("the background transport is not configured; the round keeps its reservation");
    let gate: BackgroundGate | null = null;
    if (step.step === "create") {
      const blocked = await createBlock();
      if (blocked) return blocked;
      gate = await create(ctx, transport, question, intent, verifySecond);
    }
    else if (step.step === "lost") await recordLost(ctx, "the create was claimed and its answer never arrived within its grace");
    else gate = await poll(ctx, transport, step.responseId, step.cancelDue, round.submitted);
    if (gate) return gate;
    round = backgroundRoundOf(await readEvents(c.db, ask.gameId, ctx.roundId));
  }
  return waiting("the round is still advancing");
}

/**
 * Reconcile already-created responses independently of which hide the review picker
 * chooses. This sends only GET/cancel for recorded ids, never creates or reserves.
 * It also runs while the job is held, so another known bill cannot expire merely
 * because an unrelated question held generation. The v1 intent's policy is fixed
 * by askContinuityInBackground; no image or prompt needs to be invented to poll.
 * `running` receives each response the provider has just said still runs
 * (`variantId:imageSha256`): its board's review has nothing to move until it ends
 * (local-patch-slice-pacing/v1). A round the pass did not read is not named. A world
 * slice also passes `turn` (its claim counter, one step per slice): the pass starts a
 * response further on each time, so one slow every time never keeps the others from their reads.
 */
export async function advanceContinuityInBackground(c: Container, gameId: string,
  options: { deadlineAt?: number; running?: Set<string>; turn?: number;
    collection?: { current: () => Promise<boolean>; fence: Fence; retainFence?: Fence } } = {}): Promise<number> {
  const { running, turn, collection, ...window } = options;
  // Prioritise expiring submitted responses over accounting for receipts
  // already on disk. Rotate among the live IDs, not every historical intent.
  // An unreadable round still blocks new work. First preserve answers that
  // already have their own valid submission, binding and ledger reservation.
  const faults: Error[] = [];
  const worldId = `${gameId}:board-wizard`, budget = boardWizardBudgetOf(c);
  // A parked game has no regular turn to finish a terminal event whose
  // settlement failed. Limit the collector's event reads to open reviews.
  const pending = collection ? (await PrismaWorldBudgetStore.forReadOnlyTransaction(c.db).read(worldId))?.snapshot.requests
    .filter(r => r.scope === "judge" && r.state === "pending" && r.requestKey.startsWith("self-repair:board:"))
    .map(r => backgroundRoundIdOf(worldId, r.requestKey)) ?? [] : undefined;
  const recorded = (await recordedRounds(c.db, gameId, fault => faults.push(fault), pending)).sort((a, b) =>
    a.at - b.at || a.round.intent.roundId.localeCompare(b.round.intent.roundId));
  const live = recorded.filter(({ round }) => round.submitted && !round.terminal);
  const start = turn !== undefined && live.length ? turn % live.length : 0;
  const intents = [...live.slice(start), ...live.slice(0, start),
    ...recorded.filter(({ round }) => collection ? round.submitted && round.terminal?.kind === "outcome"
      : !round.submitted || round.terminal)];
  let advanced = 0;
  for (const { round: snapshot } of intents) {
    if (!roomFor(window, POLL_NEED_MS)) break;
    const { intent } = snapshot;
    if (intent.version !== BACKGROUND_REVIEW_ROUND_VERSION || intent.gameId !== gameId || intent.worldId !== worldId
      || typeof intent.requestKey !== "string" || !intent.binding
      || intent.roundId !== backgroundRoundIdOf(worldId, intent.requestKey) || !/^[a-f0-9]{64}$/.test(intent.fingerprint)
      || !/^[a-f0-9]{64}$/.test(intent.bodySha256) || !intent.requestKey.endsWith(`:${intent.fingerprint}`)
      || (intent.policyVersion !== undefined && !leanReviewPolicyOf(intent.policyVersion))
      || (intent.binding.authoredReviewBinding !== undefined && !/^[a-f0-9]{64}$/.test(intent.binding.authoredReviewBinding))) {
      faults.push(Error("BACKGROUND_REVIEW: invalid recorded sweep binding"));
      continue;
    }
    // Do not swallow a failed database read or an accounting/lease error.
    // Only isolate local evidence validation after the read succeeds.
    const current = await readRoundRows(c.db, gameId, intent.roundId);
    let round: BackgroundReviewRound;
    try {
      round = backgroundRoundOf(eventsOfRows(current, gameId, intent.roundId));
    } catch {
      faults.push(Error("BACKGROUND_REVIEW: a round record cannot be read; refusing to guess"));
      continue;
    }
    if (!isDeepStrictEqual(round.intent, intent) || (snapshot.submitted && !isDeepStrictEqual(snapshot.submitted, round.submitted))) {
      faults.push(Error("BACKGROUND_REVIEW: sweep intent changed"));
      continue;
    }
    if (round.submitted && !validSubmission(round.submitted, isStructuredMediumPolicy(backgroundPolicyOfIntent(intent)))) {
      faults.push(Error("BACKGROUND_REVIEW: invalid recorded submission"));
      continue;
    }
    const step = nextBackgroundStep(round, Date.now());
    if (collection && (!round.submitted || !isStructuredMediumPolicy(backgroundPolicyOfIntent(intent))
      || step.step !== "poll" && round.terminal?.kind !== "outcome")) continue;
    // A refusal whose zero settlement a stopped create never wrote: finished here, so its reservation never strands.
    if (round.terminal?.kind === "refused") { await reconcileRefusedBackgroundRound(c, gameId, worldId, intent.requestKey); continue; }
    const ctx: Ctx = { c, gameId, worldId, roundId: intent.roundId, requestKey: intent.requestKey, reserveMicroUsd: intent.reserveMicroUsd,
      binding: intent.binding, question: { fingerprint: intent.fingerprint, policy: backgroundPolicyOfIntent(intent) },
      fence: collection?.fence ?? (async () => {}), retainFence: collection?.retainFence, ...window };
    if (round.terminal) {
      if (collection && !await collection.current()) break;
      if (await reconcileTerminalReceipt(ctx, round, collection?.current)) advanced++;
      continue;
    }
    if (!c.backgroundReview) continue;
    if (step.step !== "poll" && step.step !== "lost") continue;
    const reserved = await budget.readRequest(worldId, intent.requestKey);
    if (!reserved || reserved.scope !== "judge" || reserved.operationFingerprint !== intent.fingerprint
      || reserved.reserveMicroUsd !== intent.reserveMicroUsd || reserved.conflicts.length) {
      faults.push(Error("BACKGROUND_REVIEW: recorded response has no matching reservation"));
      continue;
    }
    if (step.step === "lost") await recordLost(ctx, "the create was claimed and its answer never arrived within its grace");
    else {
      if (collection && !await collection.current()) break;
      const gate = await poll(ctx, c.backgroundReview, step.responseId, !collection && step.cancelDue, round.submitted, collection?.current, faults);
      if (gate === collectionStopped) break;
      if (running && gate?.kind === "waiting" && gate.running) running.add(`${intent.binding.variantId}:${intent.binding.imageSha256}`);
    }
    advanced++;
  }
  // Do not let the caller plan a new purchase from incomplete history.
  if (faults.length) throw faults[0];
  return advanced;
}

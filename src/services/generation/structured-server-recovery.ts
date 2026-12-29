import { isPaintingKey } from "../../domain/generation/owner-image-interruption";
import { boardReviewKey } from "../../domain/scene/board-review-key";
import { explorerHideOnBoard } from "../../domain/scene/patch-hide-id";
import type { Prisma } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { sanitizeProviderError } from "../../domain/generation/background-provider-error";
import { BACKGROUND_REVIEW_TRANSPORT, expiredMediumResponse, type BackgroundReviewRound } from "../../domain/generation/background-review-round";
import { IMAGE26 } from "../../domain/generation/planner/image26";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../domain/generation/single-visual-review";
import { isStructuredMediumPolicy } from "../../domain/generation/visual-review-policy";
import { auditWorldBudget, getMatchingUnknownContinuationApproval, WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT } from "../../domain/generation/world-budget";
import { productionPaidOrder, verifiedRetryOrder } from "../../domain/spend-policy";
import { localPatchBoardForVersion } from "../../domain/scene/local-patch-catalog";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { env } from "../../lib/env";
import { backgroundPolicyOfIntent, backgroundRoundOfKey, onlyFirstReviewAfterCapacity } from "./continuity-background";
import { sha256Bytes } from "./fixed-sprite";
import { image26EnrollmentOf, image26Selection } from "./image26-enrollment";
import { productionAuthorityLive } from "./image26-financial";
import { authoredLocalPatchReviewBinding } from "./local-patch-authored-return";
import { localPatchPublicationGeometryHash } from "./local-patch-publication-policy";
import { singleMediumReviewPolicyOf } from "./single-medium-policy";
import { STRUCTURED_SERVER_RETRY, structuredServerRetry26 } from "./structured-server-marker";
export { STRUCTURED_SERVER_DIRECTION, structuredServerRetry26 } from "./structured-server-marker";

type Reader = { db: Prisma.TransactionClient };
const v5 = "world-automatic-review-recovery/v5";
const digest = /^[0-9a-f]{64}$/;

function failedWithoutAnswer(round: BackgroundReviewRound, wire: Record<string, unknown>, reasons: readonly string[]) {
  const { intent, terminal, submitted } = round, policy = backgroundPolicyOfIntent(intent);
  if (!submitted || terminal?.kind !== "outcome" || terminal.state !== "unpriced" || terminal.providerStatus !== "failed" ||
      terminal.errorCode !== "server_error" || reasons.length !== 1 ||
      reasons[0] !== intent.requestKey + ": background response " + submitted.responseId + " ended failed (server_error) without a charge that can be stated") return false;
  const providerError = sanitizeProviderError(wire.providerError);
  if (providerError?.code !== "server_error" || wire.servedServiceTier !== "flex" && wire.servedServiceTier !== "default") return false;
  return isDeepStrictEqual(wire, {
    verdict: null, raw: null, usage: null, requestId: submitted.responseId, model: policy.model,
    finishReason: "failed", wireFault: "http", costUnknown: true, policy, fingerprint: intent.fingerprint,
    transport: BACKGROUND_REVIEW_TRANSPORT,
    ...(intent.binding.authoredReviewBinding ? { authoredReviewBinding: intent.binding.authoredReviewBinding } : {}),
    responseId: submitted.responseId, providerStatus: "failed", servedServiceTier: wire.servedServiceTier, providerError,
  });
}

// A missing create acknowledgement may have been billed. Require the exact
// immutable, answer-free receipt recorded by recordLost, not an arbitrary timeout.
function lostWithoutId(round: BackgroundReviewRound, wire: Record<string, unknown>, reasons: readonly string[]) {
  const { intent } = round;
  return round.terminal?.kind === "lost" && !round.submitted && reasons.length === 1 &&
    reasons[0] === intent.requestKey + ": the background create's answer was lost; the charge is unknown and kept in full" &&
    isDeepStrictEqual(wire, {
      verdict: null, raw: null, usage: null, requestId: null, model: null, finishReason: null,
      wireFault: "timeout", costUnknown: true, policy: backgroundPolicyOfIntent(intent),
      fingerprint: intent.fingerprint, transport: BACKGROUND_REVIEW_TRANSPORT,
      ...(intent.binding.authoredReviewBinding ? { authoredReviewBinding: intent.binding.authoredReviewBinding } : {}),
      backgroundState: "lost",
    });
}

/** The same sealed classifier is used for QA and for paid production releases. */
export async function structuredReviewRecoveryPin(db: Prisma.TransactionClient, gameId: string) {
  const settings = env(), pin = await image26EnrollmentOf(db, gameId);
  if (!pin?.structuredReview || ![12, 13].includes(pin.version) || settings.GENERATION_MODEL !== IMAGE26) return null;
  const live = pin.authority.kind === "production"
    ? !settings.QA_IMAGE26_TRIAL && productionAuthorityLive(pin, { paymentId: settings.PAYMENT_PROVIDER, storageId: settings.STORAGE_PROVIDER })
    : settings.APP_ENV === "qa" && !!settings.QA_IMAGE26_TRIAL && pin.trial === settings.QA_IMAGE26_TRIAL && settings.PAYMENT_PROVIDER === "mock";
  return live ? pin : null;
}

/** A first unanswered structured MEDIUM request on a paid v12/v13 world.
 * Read-only, including when called inside the dispatch transaction. A paid
 * answer, cancellation, second failure or unrelated hold grants nothing. */
async function readProof({ db }: Reader, gameId: string, worldId: string, requestKey: string, reservationOnly: boolean) {
  const pin = await structuredReviewRecoveryPin(db, gameId);
  if (!pin || worldId !== gameId + ":board-wizard") return null;
  const production = pin.authority.kind === "production";
  const round = await backgroundRoundOfKey(db, gameId, worldId, requestKey);
  if (!round || round.claimAt === null || round.cancelAt !== null || !round.terminal) return null;
  const { intent, terminal, submitted } = round, { binding } = intent;
  const board = boardReviewKey(requestKey)?.board;
  const explorer = pin.version === 12 && pin.level === "explorers" && binding.authoredReviewBinding === undefined &&
    explorerHideOnBoard(binding.hideId, board) && [binding.imageSha256, binding.identitySha256, binding.geometrySha256].every(v => digest.test(v));
  if (!board || !isStructuredMediumPolicy(backgroundPolicyOfIntent(intent)) ||
      intent.gameId !== gameId || intent.worldId !== worldId || intent.requestKey !== requestKey ||
      !requestKey.endsWith(":" + intent.fingerprint) || !digest.test(intent.bodySha256) ||
      !explorer && !digest.test(binding.authoredReviewBinding ?? "") || intent.reserveMicroUsd > 250_000 ||
      ![round.claimAt, terminal.at].every(at => Number.isSafeInteger(at) && at > 0) || round.claimAt > terminal.at) return null;
  if (terminal.kind === "lost") {
    if (submitted) return null;
  } else if (terminal.kind !== "outcome" || !submitted || !Number.isSafeInteger(submitted.at) ||
      !/^resp_[A-Za-z0-9_-]{1,200}$/.test(submitted.responseId) || submitted.responseId !== terminal.responseId ||
      round.claimAt > submitted.at || submitted.at > terminal.at) return null;
  const record = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
  if (!record) return null;
  const { snapshot } = record, held = snapshot.requests.find(r => r.requestKey === requestKey);
  const audit = auditWorldBudget(snapshot, 6_000_000);
  if (snapshot.worldId !== worldId || audit.conflictRequestKeys.length || audit.overrunRequestKeys.length || audit.overCapMicroUsd ||
      held?.state !== "unknown" || held.origin !== "reserved" || held.scope !== "judge" || "evidence" in held ||
      held.reserveMicroUsd !== intent.reserveMicroUsd || held.operationFingerprint !== intent.fingerprint) return null;
  const saved = await new PrismaRetainedPurchaseStore(db).original(worldId, requestKey);
  if (!saved || sha256Bytes(saved.bytes) !== saved.payloadSha256 || saved.evidence !== null || saved.scope !== "judge" || saved.operationFingerprint !== intent.fingerprint) return null;
  let wire: Record<string, unknown>;
  try { wire = JSON.parse(saved.bytes.toString()); } catch { return null; }
  if (!saved.bytes.equals(Buffer.from(JSON.stringify(wire)))) return null;
  const shape = saved.unknownReason === "Background review charge could not be verified" && failedWithoutAnswer(round, wire, held.unknownReasons)
    ? "provider-failed" as const : saved.unknownReason === "The background response expired before its result was read" &&
      expiredMediumResponse(round, { ...held, gameId, worldId, fingerprint: held.operationFingerprint }, wire, explorer ? "pinned-v12" : true)
      ? "expired" as const : saved.unknownReason === "Grouped review charge could not be verified" &&
        lostWithoutId(round, wire, held.unknownReasons) ? "lost-create" as const : null;
  if (!shape) return null;
  const game = await db.game.findUnique({ where: { id: gameId }, select: {
    ownerId: true, paidAt: true, status: true, readyAt: true, deletedAt: true, configJson: true, deliveredAt: true,
    styleVersion: true, searchLevel: true, scenes: { select: { id: true, sceneSlug: true, sceneVersion: true } },
    childProfile: { select: { ownerId: true, deletedAt: true } },
    orders: { select: { userId: true, provider: true, providerPaymentId: true, paymentStatus: true, paidAt: true,
      refundedAt: true, events: { select: { kind: true, provider: true, providerEventId: true } } } },
  } });
  if (!game?.ownerId || !game.paidAt || game.deletedAt || game.deliveredAt || game.styleVersion !== "local-patch-world-v1" ||
      !(production ? productionPaidOrder(game.orders, game.ownerId) : verifiedRetryOrder(game.orders, game.ownerId, "mock"))) return null;
  if (production && (game.childProfile?.ownerId !== game.ownerId || game.childProfile.deletedAt)) return null;
  const building = game.status === "TARGETS_GENERATING" && !game.readyAt && !game.configJson;
  const ready = production && reservationOnly && game.status === "READY" && !!game.readyAt && !!game.configJson;
  const selection = image26Selection(game.scenes, game.searchLevel);
  if ((!building && !ready) || selection.world !== pin.world || selection.level !== pin.level) return null;
  const policy = await singleMediumReviewPolicyOf(db, gameId);
  if (!policy || policy.worldCapMicroUsd !== 6_000_000 || policy.sceneVersion !== pin.version || policy.identitySha256 !== binding.identitySha256) return null;
  const row = await db.targetVariantAsset.findUnique({ where: { id: binding.variantId }, include: { targetInstance: true } });
  const scene = game.scenes.find(s => s.sceneSlug === board && s.sceneVersion === pin.version);
  if (!scene || !row?.assetId || row.variant !== "A" || row.provider !== "local-patch" || row.targetInstance.gameSceneId !== scene.id ||
      !localPatchBoardForVersion(board, pin.version)?.hides.some(h => h.id === binding.hideId && h.targetId === row.targetInstance.targetId) ||
      !reservationOnly && localPatchPublicationGeometryHash(row) !== binding.geometrySha256) return null;
  let j;
  if (!reservationOnly) try {
    j = JSON.parse(row.judgeJson ?? "null");
    if (j?.hide !== binding.hideId || j.judgedSha256 !== binding.imageSha256 || j.geometrySha256 !== binding.geometrySha256 ||
        authoredLocalPatchReviewBinding({ ...binding, authoredReturn: j.authoredReturn, authoredRecovery: j.authoredRecovery }) !== binding.authoredReviewBinding) return null;
  } catch { return null; }
  const approval = getMatchingUnknownContinuationApproval(snapshot, requestKey);
  if (!approval) {
    if (reservationOnly) return null;
    const approvals = snapshot.unknownContinuationApprovals?.filter(a => a.version === v5) ?? [];
    // Bound this exception to one lost create per game, even across different images.
    if (shape === "lost-create" && approvals.some(a => a.unknownReasons.some(reason =>
        reason === a.requestKey + ": the background create's answer was lost; the charge is unknown and kept in full"))) return null;
    if (approvals.length >= WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT ||
        approvals.some(a => a.variantId === row.id && a.imageSha256 === binding.imageSha256) ||
        row.status !== "GENERATED" || j.reviewState !== "pending-board-review" || j.boardReview || j.reviewInterruption ||
        !await onlyFirstReviewAfterCapacity(db, snapshot, round)) return null;
  } else {
    if (approval.version !== v5 || approval.policyId !== "single-sol-medium-transport-recovery/v1" ||
        approval.approvalId !== "auto-review-v5-" + approval.authorizationSha256 ||
        approval.grantSha256 !== policy.priorAuthorizationSha256 || approval.imageSha256 !== binding.imageSha256 ||
        approval.variantId !== row.id || !reservationOnly && !structuredServerRetry26(row)) return null;
    const log = await db.auditLog.findUnique({ where: { id: approval.approvalId } });
    if (!log || log.actorType !== "SYSTEM" || log.actorId !== null || log.action !== approval.policyId ||
        log.entityType !== "Game" || log.entityId !== gameId || !log.metaJson ||
        sha256Bytes(Buffer.from(log.metaJson)) !== approval.authorizationSha256) return null;
    let proof;
    try { proof = JSON.parse(log.metaJson); } catch { return null; }
    if (proof?.structuredServer !== STRUCTURED_SERVER_RETRY || proof.policyId !== approval.policyId ||
        proof.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || proof.evidenceReviewAttempt !== 1 ||
        proof.hideId !== binding.hideId || proof.imageSha256 !== binding.imageSha256 || proof.geometrySha256 !== binding.geometrySha256 ||
        proof.gameId !== gameId || proof.sceneId !== scene.id || proof.ownerId !== game.ownerId ||
        proof.variantId !== row.id || proof.requestKey !== requestKey ||
        proof.operationFingerprint !== intent.fingerprint || proof.identitySha256 !== binding.identitySha256 ||
        proof.bodySha256 !== intent.bodySha256 || proof.responseId !== (submitted?.responseId ?? null) ||
        proof.retainedPayloadSha256 !== saved.payloadSha256 || proof.grantSha256 !== approval.grantSha256 ||
        !isDeepStrictEqual(proof.unknownReasons, held.unknownReasons) ||
        proof.lostCreate !== (shape === "lost-create" ? true : undefined) ||
        (shape === "lost-create" ? proof.wireFault !== "timeout" || proof.expiredResponse !== undefined || proof.providerFailed !== undefined
          : shape === "expired" ? proof.expiredResponse !== true || proof.wireFault !== "timeout" || proof.providerFailed !== undefined
          : proof.providerFailed !== "background-provider-failed/v1" || proof.wireFault !== "http" || proof.expiredResponse !== undefined)) return null;
    if (!reservationOnly && (proof.attempts !== row.attempts || !isDeepStrictEqual(j.reviewInterruption,
        { ...proof, recoveryId: approval.approvalId, reservedMicroUsd: held.reserveMicroUsd }))) return null;
  }
  return { shape, reply: wire, intent, payloadSha256: saved.payloadSha256, approved: !!approval };
}

export function structuredServerProof26(c: Reader, gameId: string, worldId: string, requestKey: string) {
  return readProof(c, gameId, worldId, requestKey, false);
}

/** An already approved reservation stays fully counted when a different hide
 * is considered. Its immutable evidence survives a later verdict or repaint.
 * Never use this historical check to authorize a send on the failed request. */
export async function structuredServerReservation26(c: Reader, gameId: string, worldId: string, requestKey: string) {
  return (await readProof(c, gameId, worldId, requestKey, true))?.approved === true;
}

/** Keep every unresolved amount in exposure. A first paint requires its own
 * verified interruption record, independent of the structured review proof. */
export async function productionReviewReservesConfirmed(db: Prisma.TransactionClient, gameId: string, keys: readonly string[]) {
  if (keys.length > WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT) return false;
  const worldId = gameId + ":board-wizard";
  for (const key of keys) {
    if (isPaintingKey(key)) {
      const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
      if (!ledger || !await (await import("./image-interruption-reservation")).confirmedImageReservation(db, gameId, ledger.snapshot, key)) return false;
    } else if (!await structuredServerReservation26({ db }, gameId, worldId, key)) return false;
  }
  return true;
}

export async function structuredServerFailure26(c: Reader, gameId: string, worldId: string, requestKey: string) {
  return !!await structuredServerProof26(c, gameId, worldId, requestKey);
}

export async function structuredServerAdmission26(c: Reader, gameId: string, worldId: string, requestKey: string) {
  return (await structuredServerProof26(c, gameId, worldId, requestKey))?.approved === true;
}

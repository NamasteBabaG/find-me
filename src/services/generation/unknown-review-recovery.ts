import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import type { Container } from "../container";
import { BACKGROUND_REVIEW_TRANSPORT, type BackgroundReviewRound } from "../../domain/generation/background-review-round";
import { backgroundFailureKind, sanitizeProviderError } from "../../domain/generation/background-provider-error";
import { singleMediumReviewPolicy } from "../../domain/generation/visual-review-policy";
import { readSingleVisualReview } from "../../domain/generation/single-visual-review";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { DbStorage } from "../../infra/storage/db";
import { boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { backgroundPolicyOfIntent, backgroundRoundOfKey, backgroundRoundsOnImage } from "./continuity-background";
import { detectiveAutomaticRecoveryQualified } from "./detective-automatic-recovery";
import { parkedHoldSha256 } from "./lean-review-recovery-pin";
import { LocalPatchRetainedPurchaseStore } from "./local-patch-lifecycle";
import { localPatchPublicationGeometryHash } from "./local-patch-publication-policy";
import type { RetainedPurchase } from "./paid-operation";
import { singleLowReviewAuthorization } from "./single-low-policy";
import { singleMediumReviewPolicyOf } from "./single-medium-policy";
import type { WorldBudgetRequest } from "./world-budget";

const ACTION = "generation:unknown-single-medium-review-disposition/v1";
const PARKED = "local-patch:needs-release";
const EXPLANATION = "local-patch-continue-in-slice/v1: ";
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const key = z.string().regex(/^self-repair:board:[a-z0-9-]+:[a-f0-9]{64}$/);
const bindingSchema = z.object({
  gameId: id, worldId: z.string(), jobId: id, jobAttempts: z.number().int().nonnegative(),
  holdSha256: hex, requestKey: key, reserveMicroUsd: z.number().int().positive().max(250_000),
  committedMicroUsd: z.number().int().nonnegative(), remainingMicroUsd: z.number().int().nonnegative(), capMicroUsd: z.number().int().positive(),
  ledgerRevision: z.number().int().nonnegative(), requestSha256: hex, roundSha256: hex,
  retainedPayloadSha256: hex, candidateSha256: hex, mediumPolicySha256: hex,
}).strict();
const receiptSchema = z.object({ binding: bindingSchema, operatorId: id, authorizedAt: z.string().datetime(), planSha256: hex }).strict();
type Reader = Pick<Prisma.TransactionClient, "auditLog">;
type AuditRow = NonNullable<Awaited<ReturnType<Reader["auditLog"]["findFirst"]>>>;
type Job = { id: string; attempts: number; updatedAt: Date; lastError: string | null };
const jobSelection = { id: true, attempts: true, updatedAt: true, lastError: true, status: true, currentStep: true } as const;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const gamePrefix = (gameId: string) => "aud_unknown_single_medium_" + hash(gameId) + "_";
const holdPrefix = (gameId: string, attempts: number, holdSha256: string) => gamePrefix(gameId) + hash([attempts, holdSha256]) + "_";
const auditId = (binding: z.infer<typeof bindingSchema>, planSha256: string) =>
  holdPrefix(binding.gameId, binding.jobAttempts, binding.holdSha256) + planSha256;
const parseRecord = (text: string | null): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(text ?? "null");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
};
function demand(ok: unknown): asserts ok {
  if (!ok) throw Error("UNKNOWN_REVIEW_RECOVERY: the exact paid world, parked review and retained failure did not qualify");
}
const nonJsonText = (value: unknown): value is string => {
  if (typeof value !== "string" || !value.trim() || readSingleVisualReview(value)) return false;
  try { JSON.parse(value); return false; } catch { return true; }
};

function decodeDisposition(row: AuditRow, gameId: string) {
  const parsed = receiptSchema.safeParse(parseRecord(row.metaJson));
  if (!parsed.success) return null;
  const receipt = parsed.data;
  return row.id === auditId(receipt.binding, receipt.planSha256) && row.actorType === "ADMIN" && row.actorId === receipt.operatorId
    && row.action === ACTION && row.entityType === "Game" && row.entityId === gameId
    && receipt.binding.jobId === "job_" + gameId && receipt.binding.gameId === gameId && receipt.binding.worldId === boardWizardWorldId(gameId)
    && receipt.planSha256 === hash(receipt.binding) ? receipt : null;
}

async function currentDisposition(db: Reader, gameId: string, job: Job, requireValid = false) {
  const holdSha256 = parkedHoldSha256(job);
  const row = await db.auditLog.findFirst({
    where: { id: { startsWith: holdPrefix(gameId, job.attempts, holdSha256) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (!row) return null;
  const receipt = decodeDisposition(row, gameId);
  const matching = receipt?.binding.jobId === job.id && receipt.binding.jobAttempts === job.attempts
    && receipt.binding.holdSha256 === holdSha256 ? receipt : null;
  if (requireValid) demand(matching);
  return matching ? { ...matching, createdAt: row.createdAt } : null;
}

/** The admin disposition is for this exact parked hold. It cannot wake a later hold. */
export async function boundUnknownReviewRecoveryHold(db: Reader, gameId: string, job: Job) {
  const receipt = await currentDisposition(db, gameId, job);
  return receipt ? { heldRequestKeys: [receipt.binding.requestKey], planSha256: receipt.planSha256 } : null;
}

/** Only a transient failed MEDIUM/Flex reply without usage or a complete JSON answer qualifies. */
function failedReply(gameId: string, request: WorldBudgetRequest, retained: RetainedPurchase, round: BackgroundReviewRound) {
  const { intent, terminal, submitted } = round;
  const policy = singleMediumReviewPolicy("flex"), reply = parseRecord(retained.bytes.toString());
  if (request.state !== "unknown" || request.scope !== "judge" || request.origin !== "reserved" || request.conflicts.length
    || !key.safeParse(request.requestKey).success || !request.requestKey.endsWith(":" + request.operationFingerprint)
    || request.reserveMicroUsd < 1 || request.reserveMicroUsd > 250_000
    || intent.gameId !== gameId || intent.worldId !== boardWizardWorldId(gameId) || intent.requestKey !== request.requestKey
    || intent.fingerprint !== request.operationFingerprint || intent.reserveMicroUsd !== request.reserveMicroUsd
    || backgroundPolicyOfIntent(intent).version !== policy.version
    || terminal?.kind !== "outcome" || terminal.state !== "unpriced" || terminal.providerStatus !== "failed"
    || submitted?.responseId !== terminal.responseId || backgroundFailureKind({ code: terminal.errorCode ?? null, message: null }) !== "provider-transient"
    || retained.evidence || retained.scope !== "judge" || retained.operationFingerprint !== request.operationFingerprint
    || retained.unknownReason !== "Background review charge could not be verified" || !reply
    || reply.fingerprint !== request.operationFingerprint || hash(reply.policy) !== hash(policy)
    || reply.transport !== BACKGROUND_REVIEW_TRANSPORT || reply.providerStatus !== "failed" || reply.finishReason !== "failed"
    || reply.servedServiceTier !== "flex" || reply.wireFault !== "http" || reply.costUnknown !== true || reply.verdict !== null
    || reply.requestId !== terminal.responseId || reply.responseId !== terminal.responseId || reply.usage !== null
    || sanitizeProviderError(reply.providerError)?.code !== terminal.errorCode || reply.authoredReviewBinding !== intent.binding.authoredReviewBinding
    || !nonJsonText(reply.raw)) return null;
  return reply;
}

async function inspectCandidate(c: Pick<Container, "db">, gameId: string, requestKey: string, round: BackgroundReviewRound) {
  const binding = round.intent.binding;
  const row = await c.db.targetVariantAsset.findUnique({ where: { id: binding.variantId },
    select: { id: true, variant: true, status: true, provider: true, attempts: true, assetId: true, judgeJson: true,
      rectJson: true, hitRectJson: true, headAnchorJson: true,
      targetInstance: { select: { gameScene: { select: { id: true, gameId: true, sceneSlug: true, sceneVersion: true } } } } } });
  const asset = row?.assetId ? await c.db.asset.findUnique({ where: { id: row.assetId },
    select: { ownerId: true, storagePath: true, type: true, provider: true, providerRequestId: true, visibility: true, status: true, deletedAt: true } }) : null;
  const scene = row?.targetInstance.gameScene, paint = parseRecord(row?.judgeJson ?? null);
  if (!(row && scene && paint && asset && scene.gameId === gameId && scene.sceneVersion === 13
    && requestKey.startsWith("self-repair:board:" + scene.sceneSlug + ":")
    && row.variant === "A" && row.status === "GENERATED" && row.provider === "local-patch" && row.attempts > 0
    && paint.hide === binding.hideId && paint.reviewState === "pending-board-review" && !paint.boardReview
    && paint.judgedSha256 === binding.imageSha256 && paint.geometrySha256 === binding.geometrySha256
    && localPatchPublicationGeometryHash(row) === binding.geometrySha256 && asset.type === "TARGET_SPRITE"
    && asset.provider === "local-patch" && asset.providerRequestId === gameId && asset.visibility === "GAME"
    && asset.status === "READY" && !asset.deletedAt)) return null;
  return { ownerId: asset.ownerId, storagePath: asset.storagePath,
    candidateSha256: hash([binding, row.id, row.attempts, row.assetId, row.judgeJson, scene.id, asset.ownerId]) };
}

async function inspect(c: Container, gameId: string, transaction?: Prisma.TransactionClient) {
  demand(id.safeParse(gameId).success && c.storage.id === "db");
  const worldId = boardWizardWorldId(gameId), db = c.db;
  const store = transaction ? PrismaWorldBudgetStore.forReadOnlyTransaction(transaction) : new PrismaWorldBudgetStore(db);
  const [state, game, job, grant, policy, qualified] = await Promise.all([
    store.read(worldId),
    db.game.findUnique({ where: { id: gameId }, select: { status: true, styleVersion: true, ownerId: true, deletedAt: true, configJson: true,
      readyAt: true, deliveredAt: true, scenes: { select: { sceneVersion: true } },
      orders: { select: { userId: true, paymentStatus: true, paidAt: true, refundedAt: true } } } }),
    db.generationJob.findUnique({ where: { id: "job_" + gameId }, select: jobSelection }),
    singleLowReviewAuthorization(db, gameId),
    singleMediumReviewPolicyOf(db, gameId),
    detectiveAutomaticRecoveryQualified(db, gameId),
  ]);
  demand(game && game.status === "TARGETS_GENERATING" && game.styleVersion === "local-patch-world-v1" && game.ownerId
    && !game.deletedAt && !game.configJson && !game.readyAt && !game.deliveredAt
    && game.orders.some(o => o.userId === game.ownerId && o.paymentStatus === "PAID" && o.paidAt && !o.refundedAt)
    && game.orders.every(o => o.paymentStatus !== "REFUNDED" && !o.refundedAt)
    && game.scenes.length === 9 && game.scenes.every(scene => scene.sceneVersion === 13)
    && qualified && grant?.kind === "from-birth" && grant.sceneVersion === 13 && policy?.sceneVersion === 13
    && job?.status === "FAILED" && job.currentStep === PARKED && job.lastError?.startsWith(EXPLANATION) && state);
  const budget = boardWizardBudgetOf(c), audit = await budget.audit(worldId);
  demand((await store.read(worldId))?.revision === state.revision);
  const requestKey = audit.unknownRequestKeys[0], request = state.snapshot.requests.find(r => r.requestKey === requestKey);
  demand(request && audit.held && audit.unknownRequestKeys.length === 1 && !audit.pendingRequestKeys.length
    && !audit.conflictRequestKeys.length && !audit.overrunRequestKeys.length && audit.overCapMicroUsd === 0
    && audit.capMicroUsd === policy.worldCapMicroUsd && !state.snapshot.unknownContinuationApprovals?.length
    && job.lastError === EXPLANATION + request.requestKey + " is an unknown charge the automatic continuation does not admit (Background review charge could not be verified); a person reconciles or authorizes it");
  const [retained, round] = await Promise.all([
    new LocalPatchRetainedPurchaseStore(c, gameId, budget).get(worldId, request.requestKey),
    backgroundRoundOfKey(db, gameId, worldId, request.requestKey),
  ]);
  demand(retained && round && failedReply(gameId, request, retained, round) && round.intent.binding.identitySha256 === grant.identitySha256);
  const [candidate, imageRounds] = await Promise.all([
    inspectCandidate(c, gameId, request.requestKey, round), backgroundRoundsOnImage(db, gameId, round.intent.binding),
  ]);
  demand(candidate && imageRounds.length === 1 && imageRounds[0]?.requestKey === request.requestKey && candidate.ownerId === game.ownerId
    && createHash("sha256").update(await c.storage.get(candidate.storagePath)).digest("hex") === round.intent.binding.imageSha256);
  const binding = bindingSchema.parse({ gameId, worldId, jobId: job.id, jobAttempts: job.attempts, holdSha256: parkedHoldSha256(job),
    requestKey: request.requestKey, reserveMicroUsd: request.reserveMicroUsd, ledgerRevision: state.revision, requestSha256: hash(request),
    committedMicroUsd: audit.committedMicroUsd, remainingMicroUsd: audit.remainingMicroUsd, capMicroUsd: audit.capMicroUsd,
    roundSha256: hash(round), retainedPayloadSha256: retained.payloadSha256, candidateSha256: candidate.candidateSha256,
    mediumPolicySha256: policy.authorizationSha256 });
  return { binding, job };
}

export async function planUnknownReviewRecovery(c: Container, gameId: string) {
  const { binding, job } = await inspect(c, gameId);
  const planSha256 = hash(binding), current = await currentDisposition(c.db, gameId, job, true);
  demand(current?.planSha256 !== planSha256);
  const { reserveMicroUsd, committedMicroUsd, remainingMicroUsd, capMicroUsd } = binding;
  return { planSha256, reserveMicroUsd, committedMicroUsd, remainingMicroUsd, capMicroUsd };
}

/** Only pins the disposition. The existing parked worker owns continuation, queue, spend and publication. */
export async function applyUnknownReviewRecovery(c: Container, input: { gameId: string; operatorId: string; expectedPlanSha256: string }) {
  demand(id.safeParse(input.gameId).success && id.safeParse(input.operatorId).success && hex.safeParse(input.expectedPlanSha256).success);
  const apply = async (tx: Prisma.TransactionClient) => {
    const operator = await tx.user.findUnique({ where: { id: input.operatorId }, select: { email: true } });
    demand(operator && c.adminEmails?.some(email => email.trim().toLowerCase() === operator.email.toLowerCase()));
    const prior = await tx.auditLog.findFirst({
      where: { id: { startsWith: gamePrefix(input.gameId), endsWith: "_" + input.expectedPlanSha256 } },
    });
    if (prior) {
      const old = decodeDisposition(prior, input.gameId);
      demand(old?.operatorId === input.operatorId && old.planSha256 === input.expectedPlanSha256);
      return;
    }
    const tc = { ...c, db: tx as unknown as Container["db"], storage: new DbStorage(tx) };
    const { binding, job } = await inspect(tc, input.gameId, tx), planSha256 = hash(binding);
    demand(planSha256 === input.expectedPlanSha256);
    const current = await currentDisposition(tx, input.gameId, job, true);
    // Keep an unambiguous append order even when the database clock exposes only whole seconds.
    const now = new Date(), createdAt = new Date(Math.max(now.getTime(), (current?.createdAt.getTime() ?? -1) + 1));
    const receipt = receiptSchema.parse({ binding, operatorId: input.operatorId, planSha256, authorizedAt: now.toISOString() });
    await tx.auditLog.create({ data: { id: auditId(binding, planSha256), createdAt, actorType: "ADMIN", actorId: input.operatorId,
      action: ACTION, entityType: "Game", entityId: input.gameId, metaJson: JSON.stringify(receipt) } });
  };
  const transaction = () => withTransactionRetry(c.db, apply, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
  try { await transaction(); }
  catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    await transaction();
  }
}

/** Called only by the normal v5 parked recovery. An approval written by a prior pass may be resumed idempotently. */
export async function admittedUnknownReviewRecovery(c: Pick<Container, "db">, gameId: string,
  request: WorldBudgetRequest, retained: RetainedPurchase, round: BackgroundReviewRound) {
  const job = await c.db.generationJob.findUnique({ where: { id: "job_" + gameId }, select: jobSelection });
  if (job?.status !== "FAILED" || job.currentStep !== PARKED) return null;
  const receipt = await currentDisposition(c.db, gameId, job);
  if (!receipt) return null;
  const binding = receipt.binding;
  if (binding.requestKey !== request.requestKey || binding.requestSha256 !== hash(request)
    || binding.retainedPayloadSha256 !== retained.payloadSha256 || binding.roundSha256 !== hash(round)) return null;
  const policy = await singleMediumReviewPolicyOf(c.db, gameId);
  if (job.id !== binding.jobId || policy?.authorizationSha256 !== binding.mediumPolicySha256) return null;
  const reply = failedReply(gameId, request, retained, round);
  if (!reply || (await inspectCandidate(c, gameId, request.requestKey, round))?.candidateSha256 !== binding.candidateSha256) return null;
  return { shape: "provider-failed" as const, reply, planSha256: receipt.planSha256, ledgerRevision: binding.ledgerRevision,
    hold: { id: job.id, attempts: job.attempts, status: job.status, currentStep: job.currentStep,
      lastError: job.lastError, updatedAt: job.updatedAt } };
}

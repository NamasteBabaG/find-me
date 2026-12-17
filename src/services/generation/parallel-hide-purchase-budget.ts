import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { z } from "zod";
import { env } from "../../lib/env";
import { bindListBatches } from "../../infra/db/bind-list-batches";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../infra/db/world-budget-repository";
import { SUNBURST_REVIEW_COVERAGE_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { localPatchReadyReviewOwed } from "../../domain/scene/local-patch-progress";
import { PilotIdentitySendCancelled } from "../../domain/generation/retained-purchase";
import type { Container } from "../container";
import { GenerationPaused } from "./board-conditioned-wizard";
import { boardWizardBudget } from "./board-wizard-budget";
import { dailyGenerationSpend } from "./daily-generation-spend";
import { retainedPayloadDigest, type PurchaseLedger, type RetainedPurchase } from "./paid-operation";
import { WorldBudgetError, sameChargeEvidence, type WorldBudgetSnapshot, type WorldReservationInput } from "./world-budget";
import { hasParallelHides, isolatedParallelPilotDatabase, parallelEmpiricalBoundAccepted, parallelPilotMatches, qaParallelPilotEnrolled } from "./parallel-hide-release";
import type { LocalPatchSubmission } from "../../infra/generation/openai-local-patch";
import type { IdentityHttpDispatch } from "../../infra/generation/types";
import { repeatedParallelHideFailure, type ParallelHideFailure } from "../../domain/generation/parallel-hide-wave";
import { ParallelHideSourceChanged } from "./parallel-hide-inputs";
import type { WorldChargeEvidence } from "./world-budget";
import { sameLocalPatchSubmission } from "../../infra/generation/bounded-local-patch-edit";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { PENDING_IMAGE_LEASE_MS } from "../../domain/generation/pending-image-lease";
import { fixedSourceFailureReceiptSchema, fixedSourceRateLimitBackoffMs } from "../../infra/generation/fixed-source-diagnostics";
import { LocalPatchDeleted } from "./local-patch-lifecycle";
import { paintSendKey, paintSendNumber } from "../../domain/generation/parallel-paint-key";

const action = "local-patch:parallel-paint-reservation/v1";
const assessmentAction = "local-patch:parallel-assessment-reservation/v1";
const lockId = "parallel-paint-admission-lock-v1";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Keep the original ticket addresses for already reserved/settled work.
const markerId = (variantId: string, attempt: number, requestKey?: string) =>
  `parallel-paint-${digest(requestKey && /:render:\d+:send:\d+$/.test(requestKey) ? [variantId, attempt, requestKey] : [variantId, attempt])}`;
const wireAction = "local-patch:parallel-paint-dispatch/v1";
const chargeAction = "local-patch:parallel-charge-reservation/v1";
const identitySendAction = "local-patch:parallel-identity-dispatch/v1";
const controlAction = "local-patch:parallel-paint-control/v1";
const controlId = (gameId: string) => `parallel-control-${digest(gameId)}`;
const dispatchId = (gameId: string, requestKey: string) => `parallel-send-${digest([gameId, requestKey])}`;
const chargeId = (gameId: string, requestKey: string) => `parallel-charge-${digest([gameId, requestKey])}`;
export const PILOT_IDENTITY_RESERVE_MICRO_USD = 500_000;

const controlSchema = z.object({
  stopped: z.boolean(), notBefore: z.number().int().nonnegative(),
  holdReason: z.enum(["operator", "world-ceiling", "daily-ceiling", "accounting"]).optional(),
  overrun: z.object({ requestKey: z.string(), amountMicroUsd: z.number().int(), reserveMicroUsd: z.number().int() }).optional(),
  failures: z.array(z.object({ requestKey: z.string().min(1), identitySha256: z.string().regex(/^[0-9a-f]{64}$/),
    failure: z.enum(["subject", "head", "provider"]) })),
});
type PaintControl = z.infer<typeof controlSchema>;
type AuditDb = Pick<Prisma.TransactionClient, "auditLog">;

export class ParallelPaintBackoff extends Error {
  constructor(readonly retryAt: number) { super("Parallel paint is waiting for the provider's Retry-After"); }
}

async function readPaintControl(db: AuditDb, gameId: string): Promise<PaintControl> {
  const row = await db.auditLog.findUnique({ where: { id: controlId(gameId) } });
  if (!row) return { stopped: false, notBefore: 0, failures: [] };
  if (row.action !== controlAction || row.actorType !== "SYSTEM" || row.entityType !== "Game" || row.entityId !== gameId)
    throw new WorldBudgetError("world_held", "Invalid pilot stop or backoff record");
  return controlSchema.parse(JSON.parse(row.metaJson ?? "null"));
}

async function savePaintControl(tx: AuditDb, gameId: string, control: PaintControl) {
  const id = controlId(gameId), metaJson = JSON.stringify(control);
  await tx.auditLog.upsert({ where: { id }, update: { metaJson }, create: {
    id, action: controlAction, actorType: "SYSTEM", entityType: "Game", entityId: gameId, metaJson,
  } });
}

export async function setParallelPilotStopped(c: Pick<Container, "db">, gameId: string, stopped: boolean,
  reason: PaintControl["holdReason"] = "operator") {
  return withParallelAdmissionLock(c.db, async tx => {
    const control = await readPaintControl(tx, gameId);
    if (!stopped) {
      if (!await hasParallelHides(tx, gameId)) throw new WorldBudgetError("world_held", "The named game is not enrolled");
      const budget = boardWizardBudget(new CasWorldBudgetRepository(PrismaWorldBudgetStore.forReadOnlyTransaction(tx)));
      const audit = await budget.audit(`${gameId}:board-wizard`);
      if (control.overrun || audit.held || audit.pendingRequestKeys.length || audit.unknownRequestKeys.length)
        throw new WorldBudgetError("world_held", "Cannot resume with unresolved pilot charges");
    }
    await savePaintControl(tx, gameId, { ...control, stopped, holdReason: stopped ? reason : undefined });
  });
}

export async function parallelPilotStopped(c: Pick<Container, "db">, gameId: string) {
  const control = await readPaintControl(c.db, gameId);
  return control.stopped || !!control.overrun;
}

export async function parallelPilotControl(c: Pick<Container, "db">, gameId: string) {
  return readPaintControl(c.db, gameId);
}

export async function allowNewParallelPurchase(db: AuditDb, gameId: string) {
  if (!parallelPilotMatches(gameId) || env().GENERATION_ENABLED === "off") return false;
  const control = await readPaintControl(db, gameId);
  return !control.stopped && !control.overrun;
}

type PaintIncident = Pick<ParallelHidePurchaseBinding, "gameId" | "requestKey" | "identitySha256">;
export async function recordParallelPaintIncident(c: Pick<Container, "db">, binding: PaintIncident,
  incident: { retryAt?: number; failure?: ParallelHideFailure }) {
  return withParallelAdmissionLock(c.db, async tx => {
    const control = await readPaintControl(tx, binding.gameId);
    if (incident.retryAt !== undefined) control.notBefore = Math.max(control.notBefore, incident.retryAt);
    if (incident.failure && !control.failures.some(row => row.requestKey === binding.requestKey && row.failure === incident.failure))
      control.failures.push({ requestKey: binding.requestKey, identitySha256: binding.identitySha256, failure: incident.failure });
    await savePaintControl(tx, binding.gameId, control);
  });
}

function paintBlock(control: PaintControl, identitySha256: string) {
  const repeated = repeatedParallelHideFailure(control.failures
    .filter(row => row.failure === "provider" || row.identitySha256 === identitySha256).map(row => row.failure));
  if (repeated) return new WorldBudgetError("world_held", `Parallel paints stopped after repeated ${repeated} failures`);
  if (control.notBefore > Date.now()) return new ParallelPaintBackoff(control.notBefore);
}

function cancellation(id: string, submission: LocalPatchSubmission): WorldChargeEvidence {
  return { providerNamespace: "internal:parallel-paint", providerRequestId: id, usageId: id, model: "parallel-edit-cancellation",
    amountMicroUsd: 0, costBasis: "verified-not-dispatched", rawUsage: { ...submission, dispatch: "cancelled" } };
}

type RetainedEdit = { submission?: LocalPatchSubmission; unboundCharge?: unknown; chargeBoundViolation?: boolean;
  failureReceipt?: unknown; providerAnsweredAt?: number };
const submissionSchema = z.object({ worldId: z.string().min(1), requestKey: z.string().min(1),
  operationFingerprint: z.string().regex(/^[0-9a-f]{64}$/), wireFingerprint: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const dispatchSchema = z.object({ submission: submissionSchema, reason: z.string().min(1).nullable() }).strict();

export async function readParallelPaintDispatch(db: AuditDb, gameId: string, requestKey: string) {
  const id = dispatchId(gameId, requestKey);
  const row = await db.auditLog.findUnique({ where: { id } });
  if (!row) return null;
  const result = dispatchSchema.parse(JSON.parse(row.metaJson ?? "null"));
  if (row.action !== wireAction || row.actorType !== "SYSTEM" || row.entityType !== "Game" || row.entityId !== gameId
    || result.submission.worldId !== `${gameId}:board-wizard` || result.submission.requestKey !== requestKey) throw new WorldBudgetError("world_held", "Pilot dispatch record changed");
  return { ...result, createdAt: row.createdAt, evidence: result.reason === null ? null : cancellation(id, result.submission) };
}

export async function retainParallelPaintSignal(c: Pick<Container, "db">, binding: PaintIncident, kept: RetainedPurchase) {
  if (kept.evidence?.costBasis === "verified-not-dispatched") return;
  const payload = JSON.parse(kept.bytes.toString()) as RetainedEdit;
  const receipt = fixedSourceFailureReceiptSchema.safeParse(payload.failureReceipt).data;
  if (payload.unboundCharge || !payload.chargeBoundViolation && (!receipt || !payload.providerAnsweredAt)) return;
  const dispatch = await readParallelPaintDispatch(c.db, binding.gameId, binding.requestKey);
  if (!dispatch || dispatch.reason !== null || !sameLocalPatchSubmission(dispatch.submission, payload.submission)) return;
  if (payload.chargeBoundViolation) await setParallelPilotStopped(c, binding.gameId, true);
  if (!receipt || !payload.providerAnsweredAt || receipt.worldId !== dispatch.submission.worldId
    || receipt.requestKey !== binding.requestKey || receipt.fingerprint !== dispatch.submission.wireFingerprint) return;
  const wait = fixedSourceRateLimitBackoffMs(receipt);
  if (wait) await recordParallelPaintIncident(c, binding, { retryAt: payload.providerAnsweredAt + wait });
  else if ((receipt.httpStatus ?? 0) >= 400) await recordParallelPaintIncident(c, binding, { failure: "provider" });
}

export async function claimParallelPaintDispatch(c: Pick<Container, "db">, binding: ParallelHidePurchaseBinding,
  submission: LocalPatchSubmission, fence: (tx: Prisma.TransactionClient) => Promise<void>, dispatchBy: number | null = null) {
  const deadlineReason = "The worker reached its deadline before sending";
  const expired = () => dispatchBy !== null && Date.now() >= dispatchBy;
  const id = dispatchId(binding.gameId, binding.requestKey);
  const stopped = await withParallelAdmissionLock(c.db, async tx => {
    const { gameId, requestKey } = binding;
    const marker = await tx.auditLog.findUnique({ where: { id: markerId(binding.variantId, binding.attempt, requestKey) } });
    const { operationFingerprint } = submissionSchema.parse(submission);
    if (marker?.action !== action || marker.entityId !== gameId || marker.metaJson !== reservationMeta(binding, operationFingerprint)
      || submission.worldId !== `${gameId}:board-wizard` || submission.requestKey !== requestKey)
      throw new WorldBudgetError("world_held", "Cannot dispatch without the matching pilot reservation");
    const control = await readPaintControl(tx, gameId);
    let reason = control.stopped || control.overrun || !parallelPilotMatches(gameId) || env().GENERATION_ENABLED === "off" ? "Parallel painting was stopped before sending"
      : expired() ? deadlineReason : paintBlock(control, binding.identitySha256)?.message ?? null;
    if (!reason) try { await fence(tx); }
    catch (error) {
      if (!(error instanceof ParallelHideSourceChanged)) throw error;
      reason = error.message;
    }
    if (!reason && expired()) reason = deadlineReason;
    await tx.auditLog.create({ data: { id, action: wireAction, actorType: "SYSTEM", entityType: "Game", entityId: gameId,
      metaJson: JSON.stringify({ submission, reason }) } });
    return reason;
  });
  if (stopped) return { reason: stopped, evidence: cancellation(id, submission) };
  return { cancelBeforeSend: async () => {
    // Only the worker that created the unique permission can certify that it
    // has not called buy(), even if commit itself used the last of the window.
    const changed = await c.db.auditLog.updateMany({ where: { id, metaJson: JSON.stringify({ submission, reason: null }) },
      data: { metaJson: JSON.stringify({ submission, reason: deadlineReason }) } });
    if (changed.count !== 1) throw new WorldBudgetError("world_held", "Pilot send permission changed before cancellation");
    return { reason: deadlineReason, evidence: cancellation(id, submission) };
  } };
}

function refuseOverrun(amountMicroUsd: number, reserveMicroUsd: number) {
  if (amountMicroUsd > reserveMicroUsd)
    throw new WorldBudgetError("world_held", "Parallel paint provider exceeded its charge bound; the actual charge and image are retained for review");
}

export interface ParallelHidePurchaseBinding {
  readonly gameId: string;
  readonly variantId: string;
  readonly hideId: string;
  readonly targetId: string;
  readonly pose: string;
  readonly attempt: number;
  readonly requestKey: string;
  readonly identitySha256: string;
  readonly beforeReserve?: (tx: Prisma.TransactionClient) => Promise<void>;
}

function reservationMeta(binding: ParallelHidePurchaseBinding, operationFingerprint: string) {
  const { gameId, variantId, hideId, targetId, pose, attempt, requestKey, identitySha256 } = binding;
  return JSON.stringify({ worldId: `${gameId}:board-wizard`, gameId, variantId, hideId, targetId, pose, attempt, requestKey, identitySha256, operationFingerprint });
}

/** Track assessment room from the durable image admission until the same
 * attempt leaves PENDING, then from the GENERATED appearance until reviewed.
 * Counting per variant avoids charging both states at a transition. */
export type ParallelAssessmentBinding = { readonly variantId: string; readonly imageSha256: string; readonly completeRoles?: true };

async function reviewCoverage(tx: Prisma.TransactionClient, gameId: string, includeDaily: boolean, assessment?: ParallelAssessmentBinding) {
  const active = await tx.targetVariantAsset.findMany({
    where: { variant: "A", status: { in: ["PENDING", "GENERATED"] }, targetInstance: { gameScene: includeDaily
      ? { game: { status: "TARGETS_GENERATING", deletedAt: null } } : { gameId } } },
    select: { id: true, attempts: true, status: true, judgeJson: true, targetInstance: { select: { gameScene: { select: { gameId: true } } } } },
  });
  const marked = new Map<string, string>();
  const tickets = active.map(row => {
    // A new send pin must not inherit the cancelled ticket's review cover.
    // Legacy judge metadata is not necessarily JSON.
    let key: string | undefined;
    if (row.judgeJson?.includes(":send:")) {
      try { key = JSON.parse(row.judgeJson)?.parallelPaint?.requestKey; } catch { /* legacy ticket */ }
    }
    return { row, ticket: markerId(row.id, row.attempts, key) };
  });
  for (const ids of bindListBatches(tickets.filter(({row}) => row.attempts > 0).map(({ticket}) => ticket))) {
    const markers = await tx.auditLog.findMany({ where: { id: { in: ids }, action, actorType: "SYSTEM", entityType: "Game" },
      select: { id: true, entityId: true } });
    for (const marker of markers) marked.set(marker.id, marker.entityId);
  }
  const covered = tickets.flatMap(({row, ticket}) => {
    const id = row.targetInstance.gameScene.gameId, admitted = marked.get(ticket) === id;
    const owed = row.status === "PENDING" ? admitted
      : (admitted || id === gameId) && localPatchReadyReviewOwed(row, { required: true });
    return owed ? [{ ...row, gameId: id }] : [];
  });
  const byVariant = new Map(covered.map(row => [row.id, SUNBURST_REVIEW_COVERAGE_MICRO_USD]));
  for (const games of bindListBatches([...new Set(covered.map(row => row.gameId))])) {
    const conversions = await tx.auditLog.findMany({ where: { action: assessmentAction, actorType: "SYSTEM", entityType: "Game",
      entityId: { in: games } }, select: { entityId: true, metaJson: true } });
    if (!conversions.length) continue;
    const ledgers = await tx.worldBudgetLedger.findMany({ where: { worldId: { in: games.map(id => `${id}:board-wizard`) } },
      select: { worldId: true, snapshotJson: true } });
    const requests = new Map(ledgers.map(ledger => [ledger.worldId, new Map((JSON.parse(ledger.snapshotJson) as WorldBudgetSnapshot)
      .requests.map(request => [request.requestKey, request]))]));
    for (const conversion of conversions) {
      const value = JSON.parse(conversion.metaJson ?? "null") as ParallelAssessmentBinding & { attempts: number; requestKey: string };
      const target = covered.find(row => row.id === value.variantId && row.attempts === value.attempts && row.gameId === conversion.entityId);
      if (!target || JSON.parse(target.judgeJson ?? "null")?.judgedSha256 !== value.imageSha256) continue;
      const request = requests.get(`${target.gameId}:board-wizard`)?.get(value.requestKey);
      if (!request || request.scope !== "judge") throw new WorldBudgetError("world_held", "Assessment cover is missing its reservation");
      if (value.completeRoles && request.state === "settled" && request.evidence.amountMicroUsd > 0) {
        byVariant.set(target.id, 0);
        continue;
      }
      const committed = request.state === "settled" ? request.evidence.amountMicroUsd : request.state === "linked" ? 0 : request.reserveMicroUsd;
      byVariant.set(target.id, Math.max(0, byVariant.get(target.id)! - committed));
    }
  }
  const transferable = assessment && covered.find(row => row.id === assessment.variantId && row.gameId === gameId
    && row.status === "GENERATED" && JSON.parse(row.judgeJson ?? "null")?.judgedSha256 === assessment.imageSha256);
  return {
    world: covered.filter(row => row.gameId === gameId).reduce((sum, row) => sum + byVariant.get(row.id)!, 0),
    daily: [...byVariant.values()].reduce((sum, amount) => sum + amount, 0),
    transferable: transferable ? { ...assessment!, attempts: transferable.attempts, remaining: byVariant.get(transferable.id)! } : null,
  };
}

export async function withParallelAdmissionLock<T>(db: Container["db"], work: (tx: Prisma.TransactionClient) => Promise<T>) {
  return db.$transaction(async tx => {
    // A real update locks this row through commit across independent workers.
    await tx.auditLog.upsert({ where: { id: lockId }, update: { metaJson: "{}" },
      create: { id: lockId, actorType: "SYSTEM", action: "generation:parallel-paint-lock", entityType: "GenerationBudget", entityId: lockId, metaJson: "{}" } });
    return work(tx);
  }, { maxWait: 10_000, timeout: 20_000 });
}

async function reserveParallelPurchase(c: Pick<Container, "db">, gameId: string, input: WorldReservationInput,
  options: { assessment?: ParallelAssessmentBinding; paint?: {
    identitySha256: string;
    check(tx: Prisma.TransactionClient, existing: boolean): Promise<void>;
    record(tx: Prisma.TransactionClient): Promise<unknown>;
  } } = {}) {
  const worldId = `${gameId}:board-wizard`;
  const dailyCeiling = (env().GENERATION_DAILY_CENTS ?? 0) * 10_000;
  if (!Number.isSafeInteger(dailyCeiling) || dailyCeiling < 0) throw new WorldBudgetError("invalid_input", "Invalid daily generation ceiling");
  return withParallelAdmissionLock(c.db, async tx => {
    const terms = { worldId, ...input };
    const local = boardWizardBudget(new CasWorldBudgetRepository(PrismaWorldBudgetStore.forReservationTransaction(tx, terms)));
    const existing = await local.readRequest(worldId, input.requestKey);
    await options.paint?.check(tx, !!existing);
    if (existing) return local.reserve(worldId, input);
    const control = await readPaintControl(tx, gameId);
    if (control.stopped || control.overrun) throw new WorldBudgetError("world_held", "The pilot is stopped");
    const stopped = options.paint && paintBlock(control, options.paint.identitySha256);
    if (stopped) throw stopped;
    const cover = await reviewCoverage(tx, gameId, dailyCeiling > 0, options.assessment);
    const transfer = input.scope === "judge" ? Math.min(input.reserveMicroUsd, cover.transferable?.remaining ?? 0) : 0;
    const newCommitment = input.reserveMicroUsd + (options.paint ? SUNBURST_REVIEW_COVERAGE_MICRO_USD : 0) - transfer;
    const audit = await local.audit(worldId);
    if (audit.held) throw new WorldBudgetError("world_held", "The pilot ledger is held");
    if (audit.remainingMicroUsd < cover.world + newCommitment)
      throw new WorldBudgetError("cap_exceeded", "The request and all outstanding assessments do not fit the world ceiling", terms);
    if (dailyCeiling > 0) {
      const daily = await dailyGenerationSpend(tx);
      const projected = daily.ledgerMicroUsd + (daily.legacyAssetCents + daily.legacySpotCents) * 10_000 + cover.daily + newCommitment;
      if (!Number.isSafeInteger(projected) || projected > dailyCeiling) {
        if (isolatedParallelPilotDatabase()) throw new WorldBudgetError("cap_exceeded", "The pilot daily ceiling cannot admit this purchase", terms);
        throw new GenerationPaused("daily-ceiling");
      }
    }
    const reservation = await local.reserve(worldId, input);
    await options.paint?.record(tx);
    if (!options.paint) await tx.auditLog.create({ data: { id: chargeId(gameId, input.requestKey), action: chargeAction,
      actorType: "SYSTEM", entityType: "Game", entityId: gameId, metaJson: chargeTerms(worldId, input) } });
    if (cover.transferable && input.scope === "judge") {
      const { variantId, attempts, imageSha256 } = cover.transferable;
      await tx.auditLog.create({ data: { id: `parallel-assessment-${createHash("sha256").update(JSON.stringify([worldId, input.requestKey])).digest("hex")}`,
        actorType: "SYSTEM", action: assessmentAction, entityType: "Game", entityId: gameId,
        metaJson: JSON.stringify({ variantId, attempts, imageSha256, requestKey: input.requestKey,
          ...(options.assessment?.completeRoles ? { completeRoles: true } : {}) }) } });
    }
    return reservation;
  });
}

/** The ordinary QA budget still serves old games. Only enrolled pilot jobs make new purchases through this lock. */
export async function reserveParallelBoardWizardPurchase(c: Pick<Container, "db">, worldId: string, input: WorldReservationInput,
  assessment?: ParallelAssessmentBinding) {
  if (!worldId.endsWith(":board-wizard")) return null;
  const gameId = worldId.slice(0, -":board-wizard".length);
  if (!parallelPilotMatches(gameId) || !await hasParallelHides(c.db, gameId)) {
    if (isolatedParallelPilotDatabase()) throw new GenerationPaused("kill-switch");
    return null;
  }
  if (input.scope === "image") throw new WorldBudgetError("invalid_input", "Pilot images require the exact bounded paint adapter");
  if (input.scope === "identity" && env().LOCAL_PATCH_PARALLEL_PILOT_GAME_ID === gameId
    && (!parallelEmpiricalBoundAccepted() || input.reserveMicroUsd !== PILOT_IDENTITY_RESERVE_MICRO_USD))
    throw new WorldBudgetError("invalid_input", "Pilot identity generation requires the accepted empirical reservation");
  return reserveParallelPurchase(c, gameId, input, { assessment });
}

function chargeTerms(worldId: string, input: WorldReservationInput) {
  return JSON.stringify([worldId, input.requestKey, input.scope, input.operationFingerprint, input.reserveMicroUsd]);
}

/** The ticket commits before any HTTP can start. The final check and invocation
 * share the operator's lock; the provider response is awaited outside it. */
export function parallelPilotIdentityDispatch(c: Pick<Container, "db">, gameId: string, purchase: {
  requestKey: string; scope: "identity" | "judge"; operationFingerprint: string;
}, fence: (tx: Prisma.TransactionClient) => Promise<void>): IdentityHttpDispatch {
  const { requestKey } = purchase;
  const worldId = `${gameId}:board-wizard`;
  const id = `parallel-identity-send-${digest([worldId, requestKey])}`;
  const address = { worldId, ...purchase };
  return async (dispatchBy, start) => {
    const ticket = await withParallelAdmissionLock(c.db, async tx => {
      const budget = boardWizardBudget(new CasWorldBudgetRepository(PrismaWorldBudgetStore.forReadOnlyTransaction(tx)));
      const booked = await budget.readRequest(worldId, requestKey);
      const marker = await tx.auditLog.findUnique({ where: { id: chargeId(gameId, requestKey) } });
      if (booked?.state !== "pending" || booked.scope !== purchase.scope || booked.operationFingerprint !== purchase.operationFingerprint
        || booked.origin !== "reserved" || booked.conflicts.length || booked.unknownReasons.length
        || marker?.action !== chargeAction || marker.actorType !== "SYSTEM" || marker.actorId !== null
        || marker.entityType !== "Game" || marker.entityId !== gameId || marker.metaJson !== chargeTerms(worldId, booked))
        throw new WorldBudgetError("world_held", "Identity send requires its exact pending pilot reservation");
      const terms = { ...address, reserveMicroUsd: booked.reserveMicroUsd };
      await tx.auditLog.create({ data: { id, action: identitySendAction, actorType: "SYSTEM", entityType: "Game", entityId: gameId,
        metaJson: JSON.stringify({ ...terms, cancelled: null }) } });
      return terms;
    });
    const outcome = await withParallelAdmissionLock(c.db, async tx => {
      const open = JSON.stringify({ ...ticket, cancelled: null });
      let reason = !parallelEmpiricalBoundAccepted() || env().LOCAL_PATCH_PARALLEL_PILOT_GAME_ID !== gameId
        || !await qaParallelPilotEnrolled(tx, gameId) || !await allowNewParallelPurchase(tx, gameId)
        ? "The pilot stopped before sending the identity request" : null;
      if (!reason) {
        const current = await tx.auditLog.findUnique({ where: { id } });
        if (current?.action !== identitySendAction || current.actorType !== "SYSTEM" || current.actorId !== null
          || current.entityType !== "Game" || current.entityId !== gameId || current.metaJson !== open)
          throw new WorldBudgetError("world_held", "Identity send ticket changed before dispatch");
        await fence(tx);
      }
      if (!reason && Date.now() >= dispatchBy) reason = "The identity dispatch window expired before sending";
      if (reason) {
        // A committed cancellation and its zero bill either both exist or neither does.
        const changed = await tx.auditLog.updateMany({ where: { id, action: identitySendAction, actorType: "SYSTEM", actorId: null,
          entityType: "Game", entityId: gameId, metaJson: open }, data: { metaJson: JSON.stringify({ ...ticket, cancelled: reason }) } });
        if (changed.count !== 1) throw new WorldBudgetError("world_held", "Identity send ticket changed before cancellation");
        const proof: WorldChargeEvidence = { providerNamespace: "internal:parallel-identity", providerRequestId: id, usageId: id,
          model: "identity-send-cancellation", amountMicroUsd: 0, costBasis: "verified-not-dispatched", rawUsage: { ...ticket, reason } };
        const budget = boardWizardBudget(new CasWorldBudgetRepository(PrismaWorldBudgetStore.forIdentityCancellationTransaction(tx, address, proof)));
        const result = await budget.settle(worldId, requestKey, proof, { onlyPending: true });
        if (result.request.state !== "settled" || !sameChargeEvidence(result.request.evidence, proof))
          throw new WorldBudgetError("world_held", "Identity reservation changed before cancellation");
        return { cancelled: reason };
      }
      const response = start();
      // This may reject before the DB commit returns. The returned promise still carries the failure.
      void response.catch(() => {});
      return { response };
    });
    if (outcome.cancelled !== undefined) throw new PilotIdentitySendCancelled(outcome.cancelled);
    return outcome.response;
  };
}

/** Commit the stop under the admission lock before recording the known bill.
 * There is no provider invocation under this lock. Its stop survives a lost
 * settlement write, a disabled gate and a worker takeover. */
export async function stopForParallelOverrun(c: Pick<Container, "db">, worldId: string, requestKey: string,
  evidence: WorldChargeEvidence, validatedPaint = false): Promise<boolean> {
  if (!worldId.endsWith(":board-wizard")) return false;
  const gameId = worldId.slice(0, -":board-wizard".length);
  if (!validatedPaint && (!isolatedParallelPilotDatabase() || !await qaParallelPilotEnrolled(c.db, gameId))) return false;
  const booked = await boardWizardBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(c.db))).readRequest(worldId, requestKey);
  if (!booked || evidence.amountMicroUsd <= booked.reserveMicroUsd) return false;
  if (!validatedPaint) {
    const record = await c.db.auditLog.findUnique({ where: { id: chargeId(gameId, requestKey) } });
    if (record?.action !== chargeAction || record.actorType !== "SYSTEM" || record.entityId !== gameId
      || record.metaJson !== chargeTerms(worldId, booked)) return false;
  }
  return withParallelAdmissionLock(c.db, async tx => {
    const control = await readPaintControl(tx, gameId);
    if (control.overrun) return false;
    await savePaintControl(tx, gameId, { ...control, stopped: true,
      overrun: { requestKey, amountMicroUsd: evidence.amountMicroUsd, reserveMicroUsd: booked.reserveMicroUsd } });
    return true;
  });
}

/** Each bounded image dispatch gets one durable ticket. The lock is a short
 * database write shared by admitted worlds, including across separate workers.
 * No provider call runs inside the transaction or before its commit. */
export function parallelHidePurchaseLedger(c: Pick<Container, "db">, budget: PurchaseLedger,
  binding: ParallelHidePurchaseBinding): PurchaseLedger & { settleDeleted(value: RetainedPurchase): Promise<unknown>;
    settleRetained(value: RetainedPurchase & { evidence: WorldChargeEvidence }): Promise<unknown> } {
  const { gameId, variantId, hideId, targetId, pose, attempt, requestKey, identitySha256, beforeReserve } = binding;
  const baseKey = `${hideId}:${pose}:render:${attempt}`, send = paintSendNumber(baseKey, requestKey);
  if (!gameId || !variantId || !hideId || !targetId || !pose || !send
    || !Number.isInteger(attempt) || attempt < 1 || !/^[0-9a-f]{64}$/.test(identitySha256))
    throw new WorldBudgetError("invalid_input", "Invalid parallel paint binding");
  const worldId = `${gameId}:board-wizard`, id = markerId(variantId, attempt, requestKey);
  const requireAddress = (world: string, key: string) => {
    if (world !== worldId || key !== requestKey) throw new WorldBudgetError("invalid_input", "Parallel paint request does not match its binding");
  };
  const markerMeta = (operationFingerprint: string) => reservationMeta(binding, operationFingerprint);
  const verifyMarker = async (db: Pick<Prisma.TransactionClient, "auditLog">, fingerprint: string) => {
    const marker = await db.auditLog.findUnique({ where: { id }, select: { actorType: true, action: true, entityType: true, entityId: true, metaJson: true } });
    if (!marker || marker.actorType !== "SYSTEM" || marker.action !== action || marker.entityType !== "Game" || marker.entityId !== gameId
      || marker.metaJson !== markerMeta(fingerprint)) throw new WorldBudgetError("key_conflict", "Parallel paint reservation changed its binding");
  };

  return {
    async settleRetained(value) {
      requireAddress(value.worldId, value.requestKey);
      try { return await this.settle(worldId, requestKey, value.evidence); }
      catch (error) {
        if (!(error instanceof WorldBudgetError) || error.code !== "invalid_input") throw error;
        const game = await c.db.game.findUnique({ where: { id: gameId }, select: { status: true, deletedAt: true } });
        if (!game || (!game.deletedAt && game.status !== "DELETED")) throw error;
        await this.settleDeleted(value);
        throw new LocalPatchDeleted();
      }
    },
    async settleDeleted(value) {
      requireAddress(value.worldId, value.requestKey);
      if (value.evidence?.costBasis === "verified-not-dispatched") return this.settle(worldId, requestKey, value.evidence);
      const game = await c.db.game.findUnique({ where: { id: gameId }, select: { status: true, deletedAt: true } });
      const dispatch = await readParallelPaintDispatch(c.db, gameId, requestKey);
      const payload = JSON.parse(value.bytes.toString()) as RetainedEdit;
      if (!game || (!game.deletedAt && game.status !== "DELETED") || !dispatch || dispatch.reason !== null
        || value.scope !== "image" || value.operationFingerprint !== dispatch.submission.operationFingerprint
        || value.payloadSha256 !== retainedPayloadDigest(value.bytes)
        || payload.unboundCharge || !sameLocalPatchSubmission(dispatch.submission, payload.submission) || !value.evidence)
        throw new WorldBudgetError("invalid_input", "A deleted game's pilot bill is missing its exact dispatch proof");
      await verifyMarker(c.db, value.operationFingerprint);
      // Deletion won the Game lock. Record the known bill without recreating
      // the photo-bearing envelope.
      await stopForParallelOverrun(c, worldId, requestKey, value.evidence, true);
      const result = await budget.settle(worldId, requestKey, value.evidence);
      return result;
    },
    async readRequest(world, key) {
      requireAddress(world, key);
      const existing = await budget.readRequest(world, key);
      if (existing) {
        await verifyMarker(c.db, existing.operationFingerprint);
        if (existing.state === "settled" || existing.state === "linked") refuseOverrun(existing.evidence.amountMicroUsd, existing.reserveMicroUsd);
      }
      return existing;
    },
    async reserve(world, input) {
      requireAddress(world, input.requestKey);
      if (input.scope !== "image" || !/^[0-9a-f]{64}$/.test(input.operationFingerprint))
        throw new WorldBudgetError("invalid_input", "Parallel paint reservation is missing its image binding");
      if (!Number.isSafeInteger(input.reserveMicroUsd) || input.reserveMicroUsd <= 0)
        throw new WorldBudgetError("invalid_input", "Parallel paint has no provider charge bound");
      return reserveParallelPurchase(c, gameId, input, { paint: {
        identitySha256,
        check: async (tx, existing) => {
          if (existing) return verifyMarker(tx, input.operationFingerprint);
          await beforeReserve?.(tx);
          if (send > 1) {
            // Re-check under the same lock that reserves the replacement.
            // A zero bill alone, a stale PENDING pin or a missing reply is not proof.
            const priorKey = paintSendKey(baseKey, send - 1);
            const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(worldId);
            const prior = ledger?.snapshot.requests.find(r => r.requestKey === priorKey);
            const dispatch = await readParallelPaintDispatch(tx, gameId, priorKey);
            const marker = await tx.auditLog.findUnique({ where: { id: markerId(variantId, attempt, priorKey) } });
            // The identity may have changed before the cancelled send. The
            // current one is fenced independently above and on dispatch.
            const priorIdentity = JSON.parse(marker?.metaJson ?? "null")?.identitySha256;
            if (prior?.state !== "settled" || prior.origin !== "reserved" || prior.scope !== "image" || prior.conflicts.length
              || prior.evidence.amountMicroUsd !== 0 || prior.evidence.costBasis !== "verified-not-dispatched"
              || !dispatch?.evidence || dispatch.submission.operationFingerprint !== prior.operationFingerprint
              || !sameChargeEvidence(prior.evidence, dispatch.evidence)
              || marker?.actorType !== "SYSTEM" || marker.action !== action || marker.entityType !== "Game" || marker.entityId !== gameId
              || !/^[0-9a-f]{64}$/.test(priorIdentity)
              || marker.metaJson !== reservationMeta({ ...binding, requestKey: priorKey, identitySha256: priorIdentity }, prior.operationFingerprint))
              throw new WorldBudgetError("key_conflict", "Previous paint ticket has no matching cancellation proof");
          }
          const row = await tx.targetVariantAsset.findFirst({ where: { id: variantId, variant: "A", status: "PENDING", attempts: attempt,
            targetInstance: { targetId, gameScene: { gameId } } }, select: { judgeJson: true } });
          const pinned = JSON.parse(row?.judgeJson ?? "null")?.parallelPaint;
          if (pinned?.variantId !== variantId || pinned.hideId !== hideId || pinned.requestKey !== requestKey
            || pinned.attempt !== attempt || pinned.identitySha256 !== identitySha256)
            throw new WorldBudgetError("key_conflict", "Parallel paint target changed before reservation");
        },
        record: tx => tx.auditLog.create({ data: { id, actorType: "SYSTEM", action, entityType: "Game", entityId: gameId,
          metaJson: markerMeta(input.operationFingerprint) } }),
      } });
    },
    async settle(world, key, evidence) {
      requireAddress(world, key);
      const reservation = await budget.readRequest(world, key);
      if (!reservation) throw new WorldBudgetError("request_missing", "Parallel settlement has no reservation");
      await verifyMarker(c.db, reservation.operationFingerprint);
      const dispatch = await readParallelPaintDispatch(c.db, gameId, key);
      if (evidence.costBasis === "verified-not-dispatched") {
        if (!dispatch?.evidence || dispatch.submission.operationFingerprint !== reservation.operationFingerprint
          || !sameChargeEvidence(dispatch.evidence, evidence))
          throw new WorldBudgetError("invalid_input", "Pilot cancellation is missing its no-send proof");
      } else {
        const retained = await new PrismaRetainedPurchaseStore(c.db).get(world, key);
        const payload = retained && JSON.parse(retained.bytes.toString()) as RetainedEdit | null;
        if (!dispatch || dispatch.reason !== null || dispatch.submission.operationFingerprint !== reservation.operationFingerprint
          || retained?.operationFingerprint !== reservation.operationFingerprint || !retained.evidence || !sameChargeEvidence(evidence, retained.evidence)
          || !payload || payload.unboundCharge || !sameLocalPatchSubmission(dispatch.submission, payload.submission))
          throw new WorldBudgetError("invalid_input", "Pilot settlement requires the retained exact submission and bill");
      }
      // purchaseOnce has already retained the complete reply. Preserve the
      // actual bill before withholding the paid image from publication.
      await stopForParallelOverrun(c, world, key, evidence, true);
      const result = await budget.settle(world, key, evidence);
      refuseOverrun(evidence.amountMicroUsd, reservation.reserveMicroUsd);
      return result;
    },
    markUnknown(world, key, reason) { requireAddress(world, key); return budget.markUnknown(world, key, reason); },
  };
}

async function parallelPurchaseInventory(db: AuditDb, gameId: string) {
  const records = await db.auditLog.findMany({ where: { action, actorType: "SYSTEM", entityType: "Game", entityId: gameId },
    select: { id: true, metaJson: true } });
  const worldId = `${gameId}:board-wizard`;
  return records.map(record => {
    const binding = JSON.parse(record.metaJson ?? "null") as ParallelHidePurchaseBinding & { worldId: string; operationFingerprint: string };
    if (record.id !== markerId(binding.variantId, binding.attempt, binding.requestKey) || binding.gameId !== gameId || binding.worldId !== worldId)
      throw new WorldBudgetError("world_held", "Invalid pilot settlement inventory");
    return binding;
  });
}

export async function parallelPaintRequestKeys(db: AuditDb, gameId: string) {
  return (await parallelPurchaseInventory(db, gameId)).map(({ requestKey }) => requestKey);
}

/** Historical proof is independent of today's admission switch. A suffix in
 * the ledger or a mutable judge receipt alone cannot identify a paid hide. */
export async function parallelResendsForHide(db: AuditDb, gameId: string,
  target: Pick<ParallelHidePurchaseBinding, "variantId" | "hideId" | "targetId" | "pose" | "identitySha256"> & { attempts: number }) {
  const resends: LocalPatchSubmission[] = [];
  for (const binding of await parallelPurchaseInventory(db, gameId)) {
    const { attempt, requestKey, operationFingerprint } = binding;
    if (binding.variantId !== target.variantId || binding.hideId !== target.hideId || binding.targetId !== target.targetId
      || binding.pose !== target.pose || binding.identitySha256 !== target.identitySha256
      || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > target.attempts) continue;
    const base = `${target.hideId}:${target.pose}:render:${attempt}`;
    if ((paintSendNumber(base, requestKey) ?? 0) < 2) continue;
    const dispatch = await readParallelPaintDispatch(db, gameId, requestKey);
    if (dispatch?.reason === null && dispatch.submission.operationFingerprint === operationFingerprint)
      resends.push(dispatch.submission);
  }
  return resends;
}

/** Settle previously booked pilot edits even while new pilot admissions are disabled. */
export async function reconcileParallelPaintPurchases(c: Pick<Container, "db">, gameId: string,
  takeover?: { readonly claim: number; readonly fence: (tx: Prisma.TransactionClient) => Promise<void> }) {
  if (!await qaParallelPilotEnrolled(c.db, gameId)) return false;
  const bindings = await parallelPurchaseInventory(c.db, gameId);
  if (!bindings.length) return false;
  const budget = boardWizardBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(c.db)));
  const store = new PrismaRetainedPurchaseStore(c.db);
  const worldId = `${gameId}:board-wizard`;
  for (const binding of bindings) {
    const key = binding.requestKey;
    const reservation = await budget.readRequest(worldId, key);
    if (reservation?.state !== "pending" && reservation?.state !== "unknown") continue;
    if (reservation.operationFingerprint !== binding.operationFingerprint || reservation.scope !== "image")
      throw new WorldBudgetError("world_held", "Pilot settlement cannot prove the reserved request");
    let dispatch = await readParallelPaintDispatch(c.db, gameId, key);
    if (!dispatch && takeover) {
      dispatch = await withParallelAdmissionLock(c.db, async tx => {
        await takeover.fence(tx);
        const live = await readParallelPaintDispatch(tx, gameId, key);
        if (live) return live;
        const variant = await tx.targetVariantAsset.findUnique({ where: { id: binding.variantId }, select: { judgeJson: true } });
        const paint = JSON.parse(variant?.judgeJson ?? "null")?.parallelPaint;
        if (paint?.requestKey !== key || paint?.attempt !== binding.attempt || !Number.isSafeInteger(paint.wave) || paint.wave >= takeover.claim)
          return null;
        // The previous claim can no longer send. There is no committed dispatch
        // permission for this key, so this closure establishes a zero charge.
        const id = dispatchId(gameId, key), submission = { worldId, requestKey: key,
          operationFingerprint: binding.operationFingerprint, wireFingerprint: binding.operationFingerprint };
        const reason = "The prior worker lost its claim before authorizing a send";
        await tx.auditLog.create({ data: { id, action: wireAction, actorType: "SYSTEM", entityType: "Game", entityId: gameId,
          metaJson: JSON.stringify({ submission, reason }) } });
        return readParallelPaintDispatch(tx, gameId, key);
      });
    }
    if (!dispatch || dispatch.submission.operationFingerprint !== reservation.operationFingerprint) continue;
    const guarded = parallelHidePurchaseLedger(c, budget, binding);
    if (dispatch.evidence) {
      await guarded.settle(worldId, key, dispatch.evidence);
      continue;
    }
    const kept = await store.get(worldId, key);
    if (!kept) {
      if (takeover && reservation.state === "pending" && Date.now() - dispatch.createdAt.getTime() >= PENDING_IMAGE_LEASE_MS)
        await budget.markUnknown(worldId, key, "The previous pilot worker authorized a send; no bound reply is retained", { onlyPending: true });
      continue;
    }
    if (kept.operationFingerprint !== reservation.operationFingerprint) continue;
    await retainParallelPaintSignal(c, binding, kept);
    if (!kept.evidence) {
      if (reservation.state === "pending") await budget.markUnknown(worldId, key, "The pilot retained a reply without a bound charge", { onlyPending: true });
      continue;
    }
    const payload = JSON.parse(kept.bytes.toString()) as RetainedEdit;
    if (!payload.unboundCharge && sameLocalPatchSubmission(dispatch.submission, payload.submission)) {
      await guarded.settleRetained({ ...kept, evidence: kept.evidence });
      if (payload.chargeBoundViolation) throw new WorldBudgetError("world_held", "Parallel paint provider exceeded a certified token limit");
    }
  }
  return true;
}

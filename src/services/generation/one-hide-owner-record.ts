import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { auditWorldBudget, type WorldBudgetRequest, type WorldBudgetSnapshot } from "../../domain/generation/world-budget";

export const ONE_HIDE_STEP = "local-patch:owner-one-hide";
export const ONE_HIDE_HOLD = "local-patch:recovery-exhausted";
export const ONE_HIDE_ACTION = "local-patch:owner-one-hide";
export const OWNER_HIDE_SET = "owner-hide-set/v2";
export const ownerHideSetKey = (gameId: string) => `aud_owner_hide_set_${gameId}`;
export const oneHideKey = (gameId: string, mode: "saved" | "repair") => `aud_one_hide_${mode}_${gameId}`;
export const oneHideDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const amount = z.number().int().nonnegative();
const authority = z.object({
  gameId: z.string(), jobId: z.string(), operatorId: z.string(), ownerId: z.string(),
  identityAssetId: z.string(), identitySha256: digest, authoritySha256: digest,
  siblingsSha256: digest, createdAtMs: z.number().int().positive(),
  baselineMicroUsd: amount, worldCapMicroUsd: amount,
});
const decision = z.object({
  sceneId: z.string(), hideId: z.string(), variantId: z.string(), targetId: z.string(),
  initialRowSha256: digest, attemptsBefore: z.number().int().min(1).max(4),
  choice: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("saved"), assetId: z.string(), imageSha256: digest, geometrySha256: digest,
      reason: z.string().trim().min(10).max(500) }).strict(),
    z.object({ mode: z.literal("repair"), extraCapMicroUsd: amount.positive(), imageRequestKey: z.string() }).strict(),
  ]),
}).strict();
export const oneHideRecord = z.object({
  version: z.literal("owner-one-hide/v1"),
  ...authority.pick({ gameId: true, jobId: true, operatorId: true, ownerId: true }).shape,
  ...decision.pick({ sceneId: true, hideId: true, variantId: true, targetId: true }).shape,
  ...authority.pick({ identityAssetId: true, identitySha256: true, authoritySha256: true, siblingsSha256: true }).shape,
  ...decision.pick({ initialRowSha256: true, attemptsBefore: true }).shape,
  ...authority.pick({ createdAtMs: true, baselineMicroUsd: true, worldCapMicroUsd: true }).shape,
  choice: decision.shape.choice,
}).strict();
export const ownerHideSetRecord = authority.extend({ version: z.literal(OWNER_HIDE_SET), decisions: z.array(decision).min(1).max(2) })
  .strict().refine(({ decisions }) => new Set(decisions.map(item => item.hideId)).size === decisions.length
    && new Set(decisions.map(item => item.variantId)).size === decisions.length
    && decisions.every(item => item.choice.mode === "saved" || item.attemptsBefore <= 3), "Distinct, finite hide decisions are required");
export type OneHideRecord = z.infer<typeof oneHideRecord>;
export type OwnerHideDecisionRecord = z.infer<typeof decision>;
type OwnerHideSetRecord = z.infer<typeof ownerHideSetRecord>;
export type OwnerHidePlan = OneHideRecord | (Omit<OwnerHideSetRecord, "decisions"> & OwnerHideDecisionRecord & { batchSha256: string });
type AuditReader = Pick<Prisma.TransactionClient, "auditLog">;

export async function readOneHideRecord(db: AuditReader, gameId: string, mode: OneHideRecord["choice"]["mode"]) {
  const entry = await db.auditLog.findUnique({ where: { id: oneHideKey(gameId, mode) } });
  if (!entry) return null;
  const parsed = oneHideRecord.safeParse(JSON.parse(entry.metaJson ?? "null"));
  if (entry.action !== ONE_HIDE_ACTION || entry.actorType !== "ADMIN" || entry.entityType !== "Game" || entry.entityId !== gameId
    || !parsed.success || parsed.data.gameId !== gameId || parsed.data.operatorId !== entry.actorId || parsed.data.choice.mode !== mode)
    throw Error("ONE_HIDE: invalid authority");
  return parsed.data;
}

export async function readOwnerHideSet(db: AuditReader, gameId: string) {
  const entry = await db.auditLog.findUnique({ where: { id: ownerHideSetKey(gameId) } });
  if (!entry) return null;
  const parsed = ownerHideSetRecord.safeParse(JSON.parse(entry.metaJson ?? "null"));
  if (entry.action !== OWNER_HIDE_SET || entry.actorType !== "ADMIN" || entry.entityType !== "Game" || entry.entityId !== gameId
    || !parsed.success || parsed.data.gameId !== gameId || parsed.data.jobId !== `job_${gameId}` || parsed.data.operatorId !== entry.actorId)
    throw Error("ONE_HIDE: invalid authority");
  const { decisions, ...shared } = parsed.data;
  return decisions.map(item => ({ ...shared, ...item, batchSha256: oneHideDigest(parsed.data) }));
}

export async function readOwnerHidePlan(db: AuditReader, gameId: string, mode: OneHideRecord["choice"]["mode"], variantId: string) {
  const batch = await readOwnerHideSet(db, gameId);
  const saved = batch ? batch.find(item => item.variantId === variantId && item.choice.mode === mode) : await readOneHideRecord(db, gameId, mode);
  return saved?.variantId === variantId ? saved : null;
}

export async function ownerFourthAttemptAuthorized(db: AuditReader, input: {
  gameId: string; sceneVersion: number; variantId: string; hideId: string; attempts: number; judgeJson: string | null;
}): Promise<boolean> {
  if (input.attempts !== 4 || input.sceneVersion !== 13 || !input.judgeJson) return false;
  const proof = JSON.parse(input.judgeJson)?.ownerOneHideRepair;
  if (typeof proof !== "string") return false;
  const saved = await readOwnerHidePlan(db, input.gameId, "repair", input.variantId);
  return !!saved && saved.variantId === input.variantId && saved.hideId === input.hideId
    && saved.attemptsBefore + 1 === input.attempts && oneHideDigest(saved) === proof;
}

export async function ownerSavedAppearanceAuthorized(db: AuditReader, input: {
  gameId: string; variantId: string; hideId: string; identityAssetId: string; identitySha256: string;
  assetId: string; imageSha256: string; geometrySha256: string; attempts: number;
}): Promise<boolean> {
  const saved = await readOwnerHidePlan(db, input.gameId, "saved", input.variantId);
  return !!saved && saved.choice.mode === "saved" && saved.variantId === input.variantId && saved.hideId === input.hideId
    && saved.identityAssetId === input.identityAssetId && saved.identitySha256 === input.identitySha256
    && saved.choice.assetId === input.assetId && saved.choice.imageSha256 === input.imageSha256
    && saved.choice.geometrySha256 === input.geometrySha256 && saved.attemptsBefore === input.attempts;
}

export const ONE_HIDE_REVIEW_ACTION = "local-patch:owner-one-hide-review";
export const oneHideReviewId = (gameId: string, variantId?: string) =>
  variantId ? `aud_owner_hide_review_${oneHideDigest([gameId, variantId])}` : `aud_one_hide_review_${gameId}`;

export async function readOwnerReviewKey(db: AuditReader, plan: OwnerHidePlan): Promise<string | null> {
  const entry = await db.auditLog.findUnique({ where: { id: oneHideReviewId(plan.gameId, plan.version === OWNER_HIDE_SET ? plan.variantId : undefined) } });
  if (!entry) return null;
  const data = JSON.parse(entry.metaJson ?? "null");
  if (entry.action !== ONE_HIDE_REVIEW_ACTION || entry.actorType !== "SYSTEM" || entry.entityType !== "Game" || entry.entityId !== plan.gameId
    || data?.plan !== oneHideDigest(plan) || typeof data?.key !== "string") throw Error("ONE_HIDE: invalid review authority");
  return data.key;
}

/** A linked request reuses a charge already counted elsewhere in the world. */
export function ownerRepairCost(request: WorldBudgetRequest | null | undefined) {
  return request?.state === "settled" ? request.evidence.amountMicroUsd : request?.state === "pending" || request?.state === "unknown"
    ? request.reserveMicroUsd : 0;
}

export async function oneHideReservationCap(db: AuditReader & Pick<Prisma.TransactionClient, "game" | "generationJob">, worldId: string,
  request: { scope: string; requestKey: string }, snapshot?: WorldBudgetSnapshot) {
  if (!worldId.endsWith(":board-wizard")) return null;
  const gameId = worldId.slice(0, -":board-wizard".length);
  const batch = await readOwnerHideSet(db, gameId);
  if (batch) {
    const game = await db.game.findUnique({ where: { id: gameId }, select: { readyAt: true, status: true } });
    // A published Crown has its own repair contract and authority.
    if (game?.readyAt && (game.status === "READY" || game.status === "DELIVERED")) return null;
    if (!snapshot || game?.status !== "TARGETS_GENERATING" || Date.now() - batch[0]!.createdAtMs >= 60 * 60_000) return 0;
    const job = await db.generationJob.findUnique({ where: { id: batch[0]!.jobId }, select: { gameId: true, status: true, currentStep: true, lastError: true } });
    if (job?.gameId !== gameId || job.status !== "RUNNING" || job.currentStep !== ONE_HIDE_STEP || job.lastError !== OWNER_HIDE_SET) return 0;
    for (const plan of batch) {
      if (plan.choice.mode !== "repair") continue;
      const imageKey = plan.choice.imageRequestKey;
      const reviewKey = await readOwnerReviewKey(db, plan);
      if (!(request.scope === "image" && request.requestKey === imageKey)
        && !(request.scope === "judge" && request.requestKey === reviewKey)) continue;
      const repairCost = snapshot.requests.filter(row => row.requestKey === imageKey || row.requestKey === reviewKey)
        .reduce((cost, row) => cost + ownerRepairCost(row), 0);
      const otherCost = auditWorldBudget(snapshot).committedMicroUsd - repairCost;
      return Math.min(plan.worldCapMicroUsd, otherCost + plan.choice.extraCapMicroUsd);
    }
    return 0;
  }
  const plan = await readOneHideRecord(db, gameId, "repair");
  if (!plan || plan.choice.mode !== "repair") return null;
  const cap = Math.min(plan.worldCapMicroUsd, plan.baselineMicroUsd + plan.choice.extraCapMicroUsd);
  if (request.scope === "image" && request.requestKey === plan.choice.imageRequestKey) return cap;
  const judge = request.scope === "judge" ? await db.auditLog.findUnique({ where: { id: oneHideReviewId(gameId) } }) : null;
  return judge?.action === ONE_HIDE_REVIEW_ACTION && judge.actorType === "SYSTEM" && judge.entityType === "Game" && judge.entityId === gameId
    && judge.metaJson === JSON.stringify({ plan: oneHideDigest(plan), key: request.requestKey }) ? cap : 0;
}

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";

export const ONE_HIDE_STEP = "local-patch:owner-one-hide";
export const ONE_HIDE_HOLD = "local-patch:recovery-exhausted";
export const ONE_HIDE_ACTION = "local-patch:owner-one-hide";
export const oneHideKey = (gameId: string, mode: "saved" | "repair") => `aud_one_hide_${mode}_${gameId}`;
export const oneHideDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const amount = z.number().int().nonnegative();
export const oneHideRecord = z.object({
  version: z.literal("owner-one-hide/v1"),
  gameId: z.string(), jobId: z.string(), operatorId: z.string(), ownerId: z.string(),
  sceneId: z.string(), hideId: z.string(), variantId: z.string(), targetId: z.string(),
  identityAssetId: z.string(), identitySha256: digest, authoritySha256: digest,
  siblingsSha256: digest, initialRowSha256: digest, attemptsBefore: z.number().int().min(1).max(4), createdAtMs: z.number().int().positive(),
  baselineMicroUsd: amount, worldCapMicroUsd: amount,
  choice: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("saved"), assetId: z.string(), imageSha256: digest, geometrySha256: digest,
      reason: z.string().trim().min(10).max(500) }).strict(),
    z.object({ mode: z.literal("repair"), extraCapMicroUsd: amount.positive(), imageRequestKey: z.string() }).strict(),
  ]),
}).strict();
export type OneHideRecord = z.infer<typeof oneHideRecord>;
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

export async function ownerFourthAttemptAuthorized(db: AuditReader, input: {
  gameId: string; sceneVersion: number; variantId: string; hideId: string; attempts: number; judgeJson: string | null;
}): Promise<boolean> {
  if (input.attempts !== 4 || input.sceneVersion !== 13 || !input.judgeJson) return false;
  const proof = JSON.parse(input.judgeJson)?.ownerOneHideRepair;
  if (typeof proof !== "string") return false;
  const saved = await readOneHideRecord(db, input.gameId, "repair");
  return !!saved && saved.variantId === input.variantId && saved.hideId === input.hideId
    && saved.attemptsBefore + 1 === input.attempts && oneHideDigest(saved) === proof;
}

export async function ownerSavedAppearanceAuthorized(db: AuditReader, input: {
  gameId: string; variantId: string; hideId: string; identityAssetId: string; identitySha256: string;
  assetId: string; imageSha256: string; geometrySha256: string; attempts: number;
}): Promise<boolean> {
  const saved = await readOneHideRecord(db, input.gameId, "saved");
  return !!saved && saved.choice.mode === "saved" && saved.variantId === input.variantId && saved.hideId === input.hideId
    && saved.identityAssetId === input.identityAssetId && saved.identitySha256 === input.identitySha256
    && saved.choice.assetId === input.assetId && saved.choice.imageSha256 === input.imageSha256
    && saved.choice.geometrySha256 === input.geometrySha256 && saved.attemptsBefore === input.attempts;
}

export const ONE_HIDE_REVIEW_ACTION = "local-patch:owner-one-hide-review";
export const oneHideReviewId = (gameId: string) => `aud_one_hide_review_${gameId}`;

export async function oneHideReservationCap(db: AuditReader, worldId: string, request: { scope: string; requestKey: string }) {
  if (!worldId.endsWith(":board-wizard")) return null;
  const gameId = worldId.slice(0, -":board-wizard".length);
  const plan = await readOneHideRecord(db, gameId, "repair");
  if (!plan || plan.choice.mode !== "repair") return null;
  const cap = Math.min(plan.worldCapMicroUsd, plan.baselineMicroUsd + plan.choice.extraCapMicroUsd);
  if (request.scope === "image" && request.requestKey === plan.choice.imageRequestKey) return cap;
  const judge = request.scope === "judge" ? await db.auditLog.findUnique({ where: { id: oneHideReviewId(gameId) } }) : null;
  return judge?.action === ONE_HIDE_REVIEW_ACTION && judge.actorType === "SYSTEM" && judge.entityType === "Game" && judge.entityId === gameId
    && judge.metaJson === JSON.stringify({ plan: oneHideDigest(plan), key: request.requestKey }) ? cap : 0;
}

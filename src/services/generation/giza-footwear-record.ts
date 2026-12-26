import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { GIZA_FOOTWEAR_AUTHORING_SHA256 } from "../../../content/detectives/giza-footwear-return-v1";
import { GIZA_FOOTWEAR_HIDE, GIZA_FOOTWEAR_RETURN } from "../../domain/generation/giza-footwear-return";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import type { SpareChoice } from "./spare-choice";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
export const GIZA_FOOTWEAR_ACTION = "generation:" + GIZA_FOOTWEAR_RETURN;
export const gizaFootwearReceipt = z.strictObject({
  policy: z.literal(GIZA_FOOTWEAR_RETURN), authoritySha256: z.literal(GIZA_FOOTWEAR_AUTHORING_SHA256),
  gameId: id, variantId: id, hideId: z.literal(GIZA_FOOTWEAR_HIDE), sourceAttempt: z.literal(2), attempts: z.literal(3),
  spareChoiceSha256: sha, oldShotSha256: sha, sourceArtSha256: sha, sourceRawSha256: sha,
  sourcePurchaseSha256: sha, oldImageSha256: sha, newImageSha256: sha, geometrySha256: sha,
  identitySha256: sha, assetId: id,
}).refine(receipt => receipt.oldImageSha256 !== receipt.newImageSha256);
export type GizaFootwearReceipt = z.infer<typeof gizaFootwearReceipt>;
type Scope = Pick<GizaFootwearReceipt, "gameId" | "variantId">;
type Reader = Pick<Prisma.TransactionClient, "auditLog">;
const receiptId = (scope: Scope) => "aud_giza_footwear_" + hash([scope.gameId, scope.variantId]);

export async function readGizaFootwearReceipt(db: Reader, scope: Scope): Promise<GizaFootwearReceipt | null> {
  const row = await db.auditLog.findUnique({ where: { id: receiptId(scope) } });
  if (!row) return null;
  if (row.entityType !== "Game" || row.entityId !== scope.gameId || row.actorType !== "SYSTEM" ||
      row.actorId !== null || row.action !== GIZA_FOOTWEAR_ACTION || !row.metaJson) throw Error("Invalid Giza footwear audit");
  const result = gizaFootwearReceipt.parse(JSON.parse(row.metaJson));
  if (result.gameId !== scope.gameId || result.variantId !== scope.variantId) throw Error("Foreign Giza footwear audit");
  return result;
}

export async function storeGizaFootwearReceipt(tx: Reader, value: GizaFootwearReceipt) {
  const proof = gizaFootwearReceipt.parse(value);
  await tx.auditLog.create({ data: { id: receiptId(proof), entityType: "Game", entityId: proof.gameId,
    actorType: "SYSTEM", action: GIZA_FOOTWEAR_ACTION, metaJson: JSON.stringify(proof) } });
}

/** Restore the primary geometry for the new assessment. The spare claim
 * remains spent, and the receipt is never a visual approval. */
export async function gizaFootwearUsesPrimary(db: Reader, gameId: string, spare: SpareChoice) {
  if (spare.second.hideId !== GIZA_FOOTWEAR_HIDE) return false;
  const proof = await readGizaFootwearReceipt(db, { gameId, variantId: spare.second.rowId });
  if (!proof) return false;
  if (proof.spareChoiceSha256 !== spare.choiceSha256 || proof.identitySha256 !== spare.second.identitySha256)
    throw Error("Giza footwear differs from the spent spare");
  return true;
}

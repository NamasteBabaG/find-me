import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { correctedTokyoSpare, TOKYO_SPARE_HIDE, TOKYO_SPARE_PARENT_SHA256, TOKYO_SPARE_PROTECTED_SHA256, TOKYO_SPARE_WINDOW } from "../../../content/detectives/tokyo-spare-window-v1";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import type { SpareRelease } from "../../domain/scene/spare-placement";
import { retainedPurchaseKey } from "../../infra/db/prisma-retained-purchase-store";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { readFinalArtShot } from "./player-art-final-receipt";
import type { SpareChoice } from "./spare-choice";

export const TOKYO_SPARE_WINDOW_ACTION = "generation:" + TOKYO_SPARE_WINDOW;
const requestKey = TOKYO_SPARE_HIDE + ":crouching:render:3";
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
const receiptSchema = z.strictObject({
  version: z.literal(TOKYO_SPARE_WINDOW), gameId: id, variantId: id,
  parentSha256: z.literal(TOKYO_SPARE_PARENT_SHA256), projectedSha256: sha,
  scenerySha256: z.literal(TOKYO_SPARE_PROTECTED_SHA256), choiceSha256: sha,
  previousJudgeSha256: sha, previousImageSha256: sha, identitySha256: sha,
  requestKey: z.literal(requestKey), previousAttempt: z.literal(2),
});
const auditId = (gameId: string, variantId: string) => "aud_tokyo_spare_window_" + hash([gameId, variantId]);

function expectedReceipt(gameId: string, selected: SpareRelease, choice: SpareChoice) {
  const projected = correctedTokyoSpare(selected);
  if (!projected) return null;
  if (choice.gameId !== gameId || choice.releaseSha256 !== selected.sha256 || choice.requestKey !== requestKey ||
      choice.second.hideId !== TOKYO_SPARE_HIDE || choice.second.attempt !== 2)
    throw Error("TOKYO_SPARE_WINDOW: original claim differs");
  const receipt = receiptSchema.parse({
    version: TOKYO_SPARE_WINDOW, gameId, variantId: choice.second.rowId,
    parentSha256: selected.sha256, projectedSha256: projected.sha256,
    scenerySha256: TOKYO_SPARE_PROTECTED_SHA256, choiceSha256: choice.choiceSha256,
    previousJudgeSha256: choice.second.receiptSha256, previousImageSha256: choice.second.imageSha256,
    identitySha256: choice.second.identitySha256, requestKey, previousAttempt: 2,
  });
  return { receipt, projected };
}

/** The game's saved spare claim stays the authority for its purchase. This
 * companion changes only the first unbought attempt's placement. */
export async function readTokyoSpareWindow(db: Pick<Prisma.TransactionClient, "auditLog">,
  gameId: string, selected: SpareRelease, choice: SpareChoice): Promise<SpareRelease | null> {
  const expected = expectedReceipt(gameId, selected, choice);
  if (!expected) return null;
  const row = await db.auditLog.findUnique({ where: { id: auditId(gameId, choice.second.rowId) } });
  if (!row) return null;
  if (row.action !== TOKYO_SPARE_WINDOW_ACTION || row.entityType !== "Game" || row.entityId !== gameId ||
      row.actorType !== "SYSTEM" || row.actorId !== null || row.metaJson !== JSON.stringify(expected.receipt))
    throw Error("TOKYO_SPARE_WINDOW: conflicting immutable receipt");
  return expected.projected;
}

/** Called only inside the Giza wake transaction with Game and held Job fenced.
 * The purchase path freezes the variant before any reservation or image write. */
export async function pinUnstartedTokyoSpareWindow(tx: Prisma.TransactionClient, input: {
  gameId: string; ownerId: string; identitySha256: string; selected: SpareRelease; choice: SpareChoice;
}): Promise<boolean> {
  const { gameId, ownerId, identitySha256, selected, choice } = input;
  const expected = expectedReceipt(gameId, selected, choice);
  if (!expected) return false;
  if (await readTokyoSpareWindow(tx, gameId, selected, choice)) return true;

  const row = await tx.targetVariantAsset.findFirst({
    where: { id: choice.second.rowId, variant: "A",
      targetInstance: { targetId: "hide-3", gameScene: { gameId, sceneVersion: 13, sceneSlug: "tokyo" } } },
    select: { id: true, attempts: true, status: true, judgeJson: true, assetId: true },
  });
  const worldId = gameId + ":board-wizard";
  const [ledger, kept, thirdShot] = await Promise.all([
    PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(worldId),
    tx.fileBlob.findUnique({ where: { key: retainedPurchaseKey(worldId, requestKey) }, select: { key: true } }),
    readFinalArtShot(tx, { gameId, variantId: choice.second.rowId }, 3),
  ]);
  if (!row || !ledger) throw Error("TOKYO_SPARE_WINDOW: original variant or ledger is missing");
  // An existing start or retained answer stays on the original recipe.
  if (row.attempts >= 3 || kept || thirdShot || ledger.snapshot.requests.some(entry => entry.requestKey === requestKey)) return false;

  const judge = JSON.parse(row.judgeJson ?? "null");
  const shot = await readFinalArtShot(tx, { gameId, variantId: row.id }, 2);
  if (judge?.placementGuide?.attempt === 3 || judge?.spareChoiceSha256) return false;
  if (row.status !== "FAILED" || row.attempts !== 2 || !shot?.assetId || row.assetId !== shot.assetId ||
      identitySha256 !== choice.second.identitySha256 || hash(row.judgeJson) !== choice.second.receiptSha256 ||
      judge?.judgedSha256 !== choice.second.imageSha256 ||
      !await tx.asset.findFirst({ where: { id: row.assetId, ownerId, providerRequestId: gameId, provider: "local-patch",
        status: "READY", deletedAt: null }, select: { id: true } }))
    throw Error("TOKYO_SPARE_WINDOW: the claimed spare is missing its exact closed second paint");

  // The caller resolves and validates the projected placement before releasing the held job.
  await tx.auditLog.create({ data: { id: auditId(gameId, row.id), actorType: "SYSTEM", entityType: "Game",
    entityId: gameId, action: TOKYO_SPARE_WINDOW_ACTION, metaJson: JSON.stringify(expected.receipt) } });
  return true;
}

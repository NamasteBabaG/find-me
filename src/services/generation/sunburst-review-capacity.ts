import type { Container } from "../container";
import type { Prisma } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { localPatchBoardForVersion } from "../../domain/scene/local-patch-catalog";
import { trialFirstPaintFloor } from "../../domain/generation/image26-rolling-floor";
import { auditWorldBudget, type WorldBudgetAudit } from "../../domain/generation/world-budget";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { image26Selection, type Image26Enrollment } from "./image26-enrollment";
import { localPatchReadyReviewOwed } from "../../domain/scene/local-patch-progress";
import { sunburstPaintRequiredCapacity } from "../../domain/generation/sunburst-painter";

/** Called under the game's generation lease before a new purchase. A complete
 * assessment of every other unpaid review stays covered, even across boards. */
export async function sunburstRequiredPaintCapacity(c: Pick<Container, "db">, gameId: string, replacingRowId: string) {
  const rows = await c.db.targetVariantAsset.findMany({ where: { variant: "A", status: "GENERATED",
    targetInstance: { gameScene: { gameId } } }, select: { id: true, status: true, judgeJson: true } });
  const owed = rows.filter(row => row.id !== replacingRowId && localPatchReadyReviewOwed(row, { required: true })).length;
  return sunburstPaintRequiredCapacity(owed);
}

/** For an optional same-pixel question only. A paid repair is never another
 * distinct first paint. Read the very wallet revision used to price the ask. */
export async function trialRemainingCapacity(db: Prisma.TransactionClient, pin: Image26Enrollment,
    audit: WorldBudgetAudit, owed: number) {
  const worldId = pin.gameId + ":board-wizard";
  if (audit.worldId !== worldId || audit.held || audit.overCapMicroUsd || audit.overrunRequestKeys.length) return null;
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
  if (!ledger || !isDeepStrictEqual(auditWorldBudget(ledger.snapshot, 6_000_000), audit)) return null;
  const game = await db.game.findUniqueOrThrow({ where: { id: pin.gameId }, select: { searchLevel: true,
    scenes: { select: { sceneVersion: true, sceneSlug: true } } } });
  const selection = image26Selection(game.scenes, game.searchLevel);
  if (pin.version !== game.scenes[0]?.sceneVersion || selection.world !== pin.world || selection.level !== pin.level) return null;
  const firstKeys = new Set(game.scenes.flatMap(scene =>
    localPatchBoardForVersion(scene.sceneSlug, pin.version)?.hides.map(hide => hide.id + ":" + hide.pose + ":render:1") ?? []));
  return trialFirstPaintFloor(ledger.snapshot, firstKeys, owed);
}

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
import type { BoardWizardReservationHeadroom } from "./board-wizard-budget";

/** Called under the game's generation lease before a new purchase. A complete
 * assessment of every other unpaid review stays covered, even across boards. */
export async function sunburstRequiredPaintCapacity(c: Pick<Container, "db">, gameId: string, replacingRowId: string) {
  const rows = await c.db.targetVariantAsset.findMany({ where: { variant: "A", status: "GENERATED",
    targetInstance: { gameScene: { gameId } } }, select: { id: true, status: true, judgeJson: true } });
  const owed = rows.filter(row => row.id !== replacingRowId && localPatchReadyReviewOwed(row, { required: true })).length;
  return sunburstPaintRequiredCapacity(owed);
}

/** paint-width/v1: the same floor, evaluated INSIDE the reservation's ledger CAS, so paints of one world
 * started together cannot each see the same remaining money. Beside every unreviewed picture it also
 * counts another appearance whose current painting is already reserved but not yet a reviewed picture
 * (pending, unknown, or settled while its row is still PENDING): that picture owes its review too.
 * A PENDING row whose request key cannot be named is counted, never guessed away. */
export function sunburstReservationHeadroom(c: Pick<Container, "db">, gameId: string, paint: { readonly rowId: string; readonly requestKey: string },
    renderKeyOf: (row: { readonly sceneSlug: string; readonly targetId: string; readonly attempts: number }) => string | null): BoardWizardReservationHeadroom {
  return async (_worldId, request, snapshot) => {
    if (request.requestKey !== paint.requestKey || request.scope !== "image") return 0;
    const rows = await c.db.targetVariantAsset.findMany({ where: { variant: "A", status: { in: ["GENERATED", "PENDING"] },
      targetInstance: { gameScene: { gameId } } }, select: { id: true, status: true, judgeJson: true, attempts: true,
        targetInstance: { select: { targetId: true, gameScene: { select: { sceneSlug: true } } } } } });
    const reserved = new Set(snapshot.requests.map(entry => entry.requestKey));
    const owed = rows.filter(row => {
      if (row.id === paint.rowId) return false;
      if (row.status === "GENERATED") return localPatchReadyReviewOwed(row, { required: true });
      if (row.attempts < 1) return false;
      const key = renderKeyOf({ sceneSlug: row.targetInstance.gameScene.sceneSlug, targetId: row.targetInstance.targetId, attempts: row.attempts });
      return key === null || reserved.has(key);
    }).length;
    return Math.max(0, sunburstPaintRequiredCapacity(owed) - request.reserveMicroUsd);
  };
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

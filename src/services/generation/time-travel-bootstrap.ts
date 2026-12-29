import type { Prisma } from "@prisma/client";
import { sourcePlacementCanonical } from "../../domain/scene/source-placement-release";
import { timeAction, timelineId, timelineReceipt, verifyTimelineSelection } from "./time-travel-runtime";
import { sourcePlacementReleaseOf } from "./source-placement-release";
import { boardSpareSelectionOf } from "./board-spare-release";
import {
  registerLocalTimeline,
  registerReleasedTimeline,
  timelineReleased,
  timeEntry,
} from "../../../content/time-travel/registry";
import { timeTravelPin, timeTravelPlacements } from "./time-travel-placement";

function immutable<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) immutable(item);
    Object.freeze(value);
  }
  return value;
}

function catalog() {
  return (["explorers", "detectives"] as const).map((level) => {
    const pin = timeTravelPin(level),
      family = timeTravelPlacements(pin),
      base = family.project([]);
    if (
      family.world.slug !== "time-travel" ||
      family.world.active ||
      family.scenes.some((s) => s.active || s.artStatus !== "draft") ||
      family.spares.length !== 27 ||
      base.rows.length !== 27
    )
      throw Error("TIMELINE: expected an inactive complete family");
    const revised = timeTravelPlacements(pin, "listener-v1");
    return immutable({ pin, family, base, listener:{pin, family:revised, base:revised.project([])} });
  });
}

export function installLocalTimeTravel() {
  if (!timeEntry(12) || !timeEntry(13)) registerLocalTimeline(catalog());
}
/** Installed even with sales off so previously paid worlds can be completed and read. */
export function installReleasedTimeTravel() {
  if (!timelineReleased()) registerReleasedTimeline(catalog());
}

/** Only a new, unpaid and untouched local draft can acquire this source family. */
export async function pinTimeTravelDraft(tx: Prisma.TransactionClient, gameId: string, version: 12 | 13) {
  const game = await verifyTimelineSelection(tx, gameId, version);
  const child = game.childProfileId && (await tx.childProfile.findUnique({ where: { id: game.childProfileId } }));
  if (
    timelineReleased() ||
    game.status !== "DRAFT" ||
    game.paidAt ||
    game.readyAt ||
    game.configJson ||
    !child ||
    !game.ownerId ||
    child.ownerId !== game.ownerId ||
    child.deletedAt ||
    child.avatarAssetId ||
    child.originalPhotoAssetId ||
    child.identityAssetId ||
    (await tx.order.findFirst({ where: { gameId } })) ||
    (await tx.generationJob.findFirst({ where: { gameId } })) ||
    (await tx.targetVariantAsset.findFirst({ where: { targetInstance: { gameScene: { gameId } }, attempts: { gt: 0 } } })) ||
    (await tx.worldBudgetLedger.findUnique({ where: { worldId: gameId + ":board-wizard" } })) ||
    (await sourcePlacementReleaseOf(tx, gameId))
  )
    throw Error("TIMELINE: only a fresh local draft");
  await tx.auditLog.create({
    data: {
      id: timelineId(gameId),
      actorType: "SYSTEM",
      entityType: "Game",
      entityId: gameId,
      action: timeAction,
      metaJson: sourcePlacementCanonical(timelineReceipt(gameId, version)),
    },
  });
  if (!(await sourcePlacementReleaseOf(tx, gameId)) || !(await boardSpareSelectionOf(tx, gameId)).completion)
    throw Error("TIMELINE: incomplete policy");
}

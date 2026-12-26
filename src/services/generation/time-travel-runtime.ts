import { createHash } from "node:crypto";
import { leanReleaseReceipt } from "./lean-release";
import type { LocalPatchHide } from "../../domain/scene/local-patch-hides";
import { timeEntry } from "../../../content/time-travel/registry";
import { sourcePlacementCanonical, sourcePlacementSha256 } from "../../domain/scene/source-placement-release";
import type { Prisma } from "@prisma/client";

/** A seal made from the approved catalog, never from a request or the row being validated. */
export function timelineReceipt(gameId: string, version: number) {
  const entry = timeEntry(version);
  if (!entry) throw Error("TIMELINE: inactive");
  const { pin, family } = entry;
  return {
    ...pin,
    gameId,
    baseSceneVersion: pin.sceneVersion,
    worldSlug: "time-travel" as const,
    manifestSha256: pin.sha256,
    familyId: "time-travel/v1" as const,
    releaseId: "local-timeline/v1" as const,
    leanPinSha256: createHash("sha256")
      .update(JSON.stringify(leanReleaseReceipt(gameId)))
      .digest("hex"),
    coverage: entry.base.rows.map(({ boardId, hide, contract }) => ({
      boardId,
      hideId: hide.id,
      contractSha256: contract.sourceNeighbors!.contractSha256,
    })),
    sparesSha256: sourcePlacementSha256(family.spares.map((s) => s.sha256)),
  };
}
export const timeAction = "generation:time-travel-placement/v1";
export async function verifyTimelineSelection(
  reader: Pick<Prisma.TransactionClient, "game">,
  gameId: string,
  version: number,
) {
  const entry = timeEntry(version);
  const game = await reader.game.findUniqueOrThrow({ where: { id: gameId }, include: { scenes: true } });
  if (
    !entry ||
    game.deletedAt ||
    game.styleVersion !== "local-patch-world-v1" ||
    game.searchLevel !== entry.pin.level ||
    game.scenes.length !== 9 ||
    !entry.family.boards.every((b) => game.scenes.some((s) => s.sceneSlug === b.board && s.sceneVersion === version))
  )
    throw Error("TIMELINE: invalid world selection");
  return game;
}

export const timelineId = (gameId: string) => "aud_source_family_" + gameId;
export function timelinePinOf(
  row: {
    actorId: string | null;
    actorType: string;
    entityType: string;
    entityId: string;
    action: string;
    metaJson: string | null;
  },
  gameId: string,
) {
  const version = JSON.parse(row.metaJson ?? "null")?.sceneVersion;
  const expected = timelineReceipt(gameId, version);
  if (
    row.actorId !== null ||
    row.actorType !== "SYSTEM" ||
    row.action !== timeAction ||
    row.entityType !== "Game" ||
    row.entityId !== gameId ||
    row.metaJson !== sourcePlacementCanonical(expected)
  )
    throw Error("TIMELINE: mismatched family");
  return Object.freeze(expected);
}

export function timelineScenery(id: string, placement: LocalPatchHide["placement"], mask?: LocalPatchHide["mask"]) {
  if (!id.startsWith("time-")) return null;
  return (
    timeEntry(12)?.family.sceneryFor(id, placement, mask) ?? timeEntry(13)?.family.sceneryFor(id, placement, mask) ?? null
  );
}

import { explorerSizes, turtlePrimary } from "../../../content/time-travel/turtle-listener-v1";
import { LISTENER, listener, runner, listenerId, listenerSize } from "../../../content/time-travel/listener-v1";
import { timeMeasurements } from "../../domain/generation/time-size";
import { isSizedStorybook, isStorybookRender, plateHashFor, matchesStorybookLevel, TIME_RENDER, type TimeRender } from "../../domain/generation/time-render";
import { createHash } from "node:crypto";
import { leanReleaseReceipt } from "./lean-release";
import type { LocalPatchHide } from "../../domain/scene/local-patch-hides";
import { timeEntry } from "../../../content/time-travel/registry";
import { sourcePlacementCanonical, sourcePlacementSha256 } from "../../domain/scene/source-placement-release";
import type { Prisma } from "@prisma/client";

/** A seal made from the approved catalog, never from a request or the row being validated. */
export function timelineReceipt(gameId: string, version: number, render?: TimeRender, layout?: typeof LISTENER) {
  const entry = timeEntry(version, undefined, layout);
  if (layout !== undefined && (layout !== LISTENER || !isSizedStorybook(render))) throw Error("TIMELINE: invalid layout");
  if (!entry || (render !== undefined && render !== TIME_RENDER && !matchesStorybookLevel(render, version))) throw Error("TIMELINE: inactive");
  const { pin, family } = entry;
  return {
    ...pin,
    ...(layout ? {layout} : {}),
    ...(render ? { render } : {}),
    ...(isSizedStorybook(render) ? { sizeSha256: sourcePlacementSha256(layout ? [timeMeasurements[pin.level],version === 13 ? listenerSize : explorerSizes] : timeMeasurements[pin.level]) } : {}),
    ...(isStorybookRender(render) ? { plateSha256: plateHashFor(render) } : {}),
    gameId,
    baseSceneVersion: pin.sceneVersion,
    worldSlug: "time-travel" as const,
    manifestSha256: family.layoutDigest,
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
  const data = JSON.parse(row.metaJson ?? "null");
  const expected = timelineReceipt(gameId, data?.sceneVersion, data?.render === TIME_RENDER ? TIME_RENDER :
    isStorybookRender(data?.render) ? data.render : undefined, data?.layout);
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

// The spare keeps the mission id. Only a complete registered placement can
// resolve a revised foreground or size, including on a cold replay.
export function timelineLayoutFor(id: string, placement: LocalPatchHide["placement"]) {
  const place = turtlePrimary(id);
  if (place && placement?.support === place.hide.placement.support ||
      id === listenerId && placement?.support === listener.placement.support ||
      id.startsWith("time-flying-sandals-explorers-hide-") && placement?.support === runner.placement.support)
    return LISTENER;
}

export function timelineScenery(id: string, placement: LocalPatchHide["placement"], mask?: LocalPatchHide["mask"]) {
  if (!id.startsWith("time-")) return null;
  const layout = timelineLayoutFor(id, placement);
  return (
    timeEntry(12, undefined, layout)?.family.sceneryFor(id, placement, mask) ?? timeEntry(13, undefined, layout)?.family.sceneryFor(id, placement, mask) ?? null
  );
}

/** Do not read rollout settings during a retry, review, or publication. */
export async function timelineRenderFor(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string, subject: string): Promise<TimeRender | undefined> {
  if (!subject.startsWith("time-")) return;
  const row = await db.auditLog.findUnique({ where: { id: timelineId(gameId) } });
  if (!row) throw Error("TIMELINE: missing render authority");
  const pin = timelinePinOf(row, gameId);
  if (!pin.coverage.some(h => h.boardId === subject || h.hideId === subject))
    throw Error("TIMELINE: render subject outside selected family");
  return pin.render;
}

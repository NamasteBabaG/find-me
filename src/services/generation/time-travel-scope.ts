import { LISTENER } from "../../../content/time-travel/listener-v1";
import { sizedStorybookFor, storybookFor, TIME_RENDER, type TimeRender } from "../../domain/generation/time-render";
import type { Prisma } from "@prisma/client";
import { timeEntry, timelineForSale, timelineReleased } from "../../../content/time-travel/registry";
import {
  sourcePlacementCanonical as canonical,
  sourcePlacementSha256 as digest,
} from "../../domain/scene/source-placement-release";
import { storedSearchLevel } from "../../domain/search-level";
import { timeAction, timelineId, timelineReceipt, verifyTimelineSelection } from "./time-travel-runtime";
import { detectiveSourceScopeOf, sealDetectiveSourceFamily } from "./source-family-scope";
import { detectivesOperationalPolicyOf, pinDetectivesOperationalPolicy } from "./detectives-operational-policy";
import { explorersOperationalPolicyOf } from "./explorers-operational-policy";
import { boardSpareSelectionOf } from "./board-spare-release";
import { sourcePlacementReleaseOf } from "./source-placement-release";
import { worldCeilingMicroUsdOf } from "./world-cost-rule";

type Reader = Pick<Prisma.TransactionClient, "auditLog">;
const action = "generation:time-travel-scope/v1";
const id = (gameId: string) => "aud_timeline_scope_" + gameId;
function requireScope(ok: unknown): asserts ok {
  if (!ok) throw Error("TIMELINE: missing or inconsistent prospective authority");
}

// The ordinary draft is sealed before a parent chooses a world. Bind a separate
// option to its original source and spare receipts without editing either.
async function scopeBody(tx: Reader, gameId: string, version: number, render?: TimeRender, layout?: typeof LISTENER) {
  const names = [version === 12 ? "aud_source_placement_" : "aud_source_scope_", "aud_board_spare_catalog_"];
  const originals = await Promise.all(names.map((prefix) => tx.auditLog.findUnique({ where: { id: prefix + gameId } })));
  const hashes = originals.map((row) => {
    requireScope(
      row &&
        row.entityType === "Game" &&
        row.entityId === gameId &&
        row.actorType === "SYSTEM" &&
        row.actorId === null &&
        row.metaJson,
    );
    return digest([row.id, row.action, row.metaJson]);
  });
  return canonical({ gameId, version, hashes, ...(layout ? {layout} : {}), receipt: digest(timelineReceipt(gameId, version, render, layout)) });
}
function scopedLayout(row: { metaJson: string | null } | null) {
  return JSON.parse(row?.metaJson ?? "null")?.layout === LISTENER ? LISTENER : undefined;
}
function scopedRender(row: { metaJson: string | null } | null, gameId: string, version: number) {
  const receipt = JSON.parse(row?.metaJson ?? "null")?.receipt;
  const sized = sizedStorybookFor(version);
  if (sized && receipt === digest(timelineReceipt(gameId, version, sized, scopedLayout(row)))) return sized;
  const storybook = storybookFor(version);
  if (storybook && receipt === digest(timelineReceipt(gameId, version, storybook))) return storybook;
  return receipt === digest(timelineReceipt(gameId, version, TIME_RENDER)) ? TIME_RENDER : undefined;
}
export async function timelineAuthorized(tx: Reader, gameId: string, version: number, selected?: { render?: TimeRender; layout?: typeof LISTENER }) {
  if (!timelineReleased() || !timeEntry(version)) return false;
  const row = await tx.auditLog.findUnique({ where: { id: id(gameId) } });
  const render = scopedRender(row, gameId, version);
  return (
    !!row &&
    (!selected || (selected.render === render && selected.layout === scopedLayout(row))) &&
    row.actorId === null &&
    row.actorType === "SYSTEM" &&
    row.action === action &&
    row.entityType === "Game" &&
    row.entityId === gameId &&
    row.metaJson === (await scopeBody(tx, gameId, version, render, scopedLayout(row)))
  );
}
async function untouched(tx: Prisma.TransactionClient, gameId: string) {
  return (
    !(await tx.order.findFirst({ where: { gameId } })) &&
    !(await tx.generationJob.findFirst({ where: { gameId } })) &&
    !(await tx.targetVariantAsset.findFirst({
      where: { targetInstance: { gameScene: { gameId } }, attempts: { gt: 0 } },
    })) &&
    !(await tx.worldBudgetLedger.findUnique({ where: { worldId: gameId + ":board-wizard" } }))
  );
}
export async function pinTimelineOption(tx: Prisma.TransactionClient, gameId: string, version: number) {
  if (!timelineForSale()) return;
  const entry = timeEntry(version);
  const game = await tx.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
  const child = game.childProfile;
  requireScope(
    entry &&
      game.status === "DRAFT" &&
      game.styleVersion === "local-patch-world-v1" &&
      storedSearchLevel(game.searchLevel) === entry.pin.level &&
      !game.deletedAt &&
      !game.readyAt &&
      !game.paidAt &&
      !game.configJson &&
      !child?.originalPhotoAssetId &&
      !child?.avatarAssetId &&
      !child?.identityAssetId &&
      !child?.deletedAt &&
      !(await tx.auditLog.findUnique({ where: { id: timelineId(gameId) } })) &&
      (await untouched(tx, gameId)),
  );
  requireScope(version === 12 ? await explorersOperationalPolicyOf(tx, gameId) : await detectiveSourceScopeOf(tx, gameId));
  requireScope(
    (await boardSpareSelectionOf(tx, gameId)).releases.length && (await worldCeilingMicroUsdOf(tx, gameId)) === 6_000_000,
  );
  await tx.auditLog.create({
    data: {
      id: id(gameId),
      entityType: "Game",
      entityId: gameId,
      actorType: "SYSTEM",
      action,
      // The only rollout switch. Never reinterpret existing drafts when this changes.
      metaJson: await scopeBody(tx, gameId, version, process.env.TIME_TRAVEL_RENDER === "modelled-v1" ? TIME_RENDER :
        process.env.TIME_TRAVEL_RENDER === "storybook-v3" ? sizedStorybookFor(version) :
        process.env.TIME_TRAVEL_RENDER === "storybook-v2" ? storybookFor(version) : undefined,
        process.env.TIME_TRAVEL_RENDER === "storybook-v3" && process.env.TIME_TRAVEL_PLACEMENT === LISTENER ? LISTENER : undefined),
    },
  });
}

export async function sealSelectedSource(
  tx: Prisma.TransactionClient,
  gameId: string,
  scenes: readonly { sceneSlug: string; sceneVersion: number }[],
) {
  if (!scenes.some((s) => s.sceneSlug.startsWith("time-"))) return sealDetectiveSourceFamily(tx, gameId);
  const version = scenes[0]!.sceneVersion;
  const game = await verifyTimelineSelection(tx, gameId, version);
  requireScope(await timelineAuthorized(tx, gameId, version));
  const old = await tx.auditLog.findUnique({ where: { id: timelineId(gameId) } });
  if (!old) {
    const child = game.childProfileId && (await tx.childProfile.findUnique({ where: { id: game.childProfileId } }));
    requireScope(
      timelineForSale() &&
        ["PACKAGE_SELECTED", "CHECKOUT_PENDING", "PAYMENT_FAILED"].includes(game.status) &&
        !game.paidAt &&
        !game.readyAt &&
        !game.configJson &&
        child &&
        !child.deletedAt &&
        game.ownerId &&
        child.ownerId === game.ownerId &&
        child.originalPhotoAssetId &&
        !child.identityAssetId &&
        !child.avatarAssetId &&
        (await untouched(tx, gameId)),
    );
    const draft = await tx.auditLog.findUnique({ where: { id: id(gameId) } });
    const scope = version === 13 ? await detectiveSourceScopeOf(tx, gameId) : null;
    requireScope(version === 12 ? await explorersOperationalPolicyOf(tx, gameId) : scope);
    await tx.auditLog.create({
      data: {
        id: timelineId(gameId),
        actorType: "SYSTEM",
        entityType: "Game",
        entityId: gameId,
        action: timeAction,
        metaJson: canonical(timelineReceipt(gameId, version, scopedRender(draft, gameId, version), scopedLayout(draft))),
      },
    });
    if (scope) await pinDetectivesOperationalPolicy(tx, gameId, scope.operationalRelease, scope.storageId, true);
  }
  const selected = await sourcePlacementReleaseOf(tx, gameId);
  requireScope(
    selected?.version === "time-travel-placement/v1" &&
      selected.baseSceneVersion === version &&
      (version === 13 ? await detectivesOperationalPolicyOf(tx, gameId) : await explorersOperationalPolicyOf(tx, gameId)) &&
      (await boardSpareSelectionOf(tx, gameId)).completion,
  );
}

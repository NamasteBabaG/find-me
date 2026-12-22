import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { localPatchBoardsForVersion } from "../../domain/scene/local-patch-catalog";
import amazon from "../../../content/spares/journey-v12/amazon.json";
import antarctica from "../../../content/spares/journey-v12/antarctica.json";
import giza from "../../../content/spares/journey-v12/giza.json";
import greatWall from "../../../content/spares/journey-v12/greatwall.json";
import marrakech from "../../../content/spares/journey-v12/marrakech.json";
import newYork from "../../../content/spares/journey-v12/newyork.json";
import paris from "../../../content/spares/journey-v12/paris.json";
import sydney from "../../../content/spares/journey-v12/sydney.json";
import tokyo from "../../../content/spares/journey-v12/tokyo.json";
import castleGate from "../../../content/spares/kingdom-v12/castlegate.json";
import cloudCity from "../../../content/spares/kingdom-v12/cloudcity.json";
import dragonCave from "../../../content/spares/kingdom-v12/dragoncave.json";
import fairyForest from "../../../content/spares/kingdom-v12/fairyforest.json";
import giantLibrary from "../../../content/spares/kingdom-v12/giantlibrary.json";
import icePalace from "../../../content/spares/kingdom-v12/icepalace.json";
import nightCarnival from "../../../content/spares/kingdom-v12/nightcarnival.json";
import sweetWorkshop from "../../../content/spares/kingdom-v12/sweetworkshop.json";
import underwater from "../../../content/spares/kingdom-v12/underwater.json";
import castlegateDetectives from "../../../content/spares/kingdom-v13/castlegate.json";
import cloudcityDetectives from "../../../content/spares/kingdom-v13/cloudcity.json";
import dragoncaveDetectives from "../../../content/spares/kingdom-v13/dragoncave.json";
import fairyforestDetectives from "../../../content/spares/kingdom-v13/fairyforest.json";
import giantlibraryDetectives from "../../../content/spares/kingdom-v13/giantlibrary.json";
import icepalaceDetectives from "../../../content/spares/kingdom-v13/icepalace.json";
import nightcarnivalDetectives from "../../../content/spares/kingdom-v13/nightcarnival.json";
import sweetworkshopDetectives from "../../../content/spares/kingdom-v13/sweetworkshop.json";
import underwaterDetectives from "../../../content/spares/kingdom-v13/underwater.json";
import amazonDetectives from "../../../content/spares/journey-v13/amazon.json";
import antarcticaDetectives from "../../../content/spares/journey-v13/antarctica.json";
import gizaDetectives from "../../../content/spares/journey-v13/giza.json";
import greatwallDetectives from "../../../content/spares/journey-v13/greatwall.json";
import marrakechDetectives from "../../../content/spares/journey-v13/marrakech.json";
import newyorkDetectives from "../../../content/spares/journey-v13/newyork.json";
import parisDetectives from "../../../content/spares/journey-v13/paris.json";
import sydneyDetectives from "../../../content/spares/journey-v13/sydney.json";
import tokyoDetectives from "../../../content/spares/journey-v13/tokyo.json";
import { QA_FLOWERS_SHA256 } from "../../../content/detectives/spare-release";
import { GREAT_WALL_PRIMARY_HEADS_SHA256 } from "../../../content/adventures/greatwall-primary-heads";
import { spareProfileSchema, type SpareRelease } from "../../domain/scene/spare-placement";
import { sourcePlacementCanonical, sourcePlacementSha256 } from "../../domain/scene/source-placement-release";
import { playerArtReviewOf, readIdentitySourcePin } from "./identity-source-release";

export const BOARD_SPARE_RELEASE_ACTION = "generation:board-spare-release/v1";
const auditId = (gameId: string) => "aud_board_spare_catalog_" + gameId;
const authoredPlaces = [
  amazon, antarctica, giza, greatWall, marrakech, newYork, paris, sydney, tokyo,
  castleGate, cloudCity, dragonCave, fairyForest, giantLibrary, icePalace, nightCarnival, sweetWorkshop, underwater,
  castlegateDetectives, cloudcityDetectives, dragoncaveDetectives, fairyforestDetectives, giantlibraryDetectives,
  icepalaceDetectives, nightcarnivalDetectives, sweetworkshopDetectives, underwaterDetectives,
  amazonDetectives, antarcticaDetectives, gizaDetectives, greatwallDetectives, marrakechDetectives,
  newyorkDetectives, parisDetectives, sydneyDetectives, tokyoDetectives,
];
export const AUTHORED_BOARD_SPARES: readonly SpareRelease[] = authoredPlaces.flatMap(place => place.records).map(raw => {
  const profile = spareProfileSchema.parse(raw);
  if (profile.version !== "spare-placement/v2") throw Error("BOARD_SPARE: invalid authored record");
  return { profile, sha256: sourcePlacementSha256(profile) };
});
const primaryPlacements = {
  greatWallPrimarySha256: GREAT_WALL_PRIMARY_HEADS_SHA256,
  parisPrimarySha256: QA_FLOWERS_SHA256,
} as const;
const listSchema = z.strictObject({ gameId: z.string(), records: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1),
  greatWallPrimarySha256: z.literal(primaryPlacements.greatWallPrimarySha256).optional(),
  parisPrimarySha256: z.literal(primaryPlacements.parisPrimarySha256).optional() });
const hashes = AUTHORED_BOARD_SPARES.map(record => record.sha256);
const required = [12, 13].flatMap(version => localPatchBoardsForVersion(version).flatMap(board =>
  board.hides.map(hide => [version, board.board, hide.id].join(":"))));
export function authoredBoardSpareGaps() {
  const covered = new Set(AUTHORED_BOARD_SPARES.flatMap(({ profile }) => profile.version === "spare-placement/v2" ?
    [[profile.sceneVersion, profile.boardId, profile.hideId].join(":")] : []));
  return required.filter(key => !covered.has(key));
}

export function pinnedBoardSpareSubset(catalog: readonly SpareRelease[], selected: readonly string[]) {
  if (new Set(selected).size !== selected.length) throw Error("BOARD_SPARE: duplicate pinned record");
  const entries = new Map(catalog.map(record => [record.sha256, record]));
  return selected.map(digest => {
    const record = entries.get(digest);
    if (!record || sourcePlacementSha256(record.profile) !== digest) throw Error("BOARD_SPARE: original authored record is unavailable");
    return record;
  });
}
type Reader = Pick<Prisma.TransactionClient, "auditLog">;

/** The partial authored catalog qualifies the synthetic fixture. A production
 * draft can enroll only after all 36 boards and all 108 slot mappings exist. */
export async function pinBoardSpareRelease(tx: Prisma.TransactionClient, gameId: string): Promise<void> {
  if (!await playerArtReviewOf(tx, gameId)) return;
  const pin = await readIdentitySourcePin(tx, gameId);
  if (pin?.authority?.kind === "production" && authoredBoardSpareGaps().length)
    throw Error("BOARD_SPARE: incomplete catalog for a new production draft");
  await tx.auditLog.create({ data: { id: auditId(gameId), actorType: "SYSTEM", action: BOARD_SPARE_RELEASE_ACTION, entityType: "Game",
    entityId: gameId, metaJson: sourcePlacementCanonical({ gameId, records: hashes, ...primaryPlacements }) } });
}

export async function boardSpareSelectionOf(db: Reader, gameId: string): Promise<{
  releases: readonly SpareRelease[]; greatWallPrimarySha256?: string; parisPrimarySha256?: string;
}> {
  const row = await db.auditLog.findUnique({ where: { id: auditId(gameId) } });
  if (!row) return { releases: [] };
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== BOARD_SPARE_RELEASE_ACTION || row.entityType !== "Game" ||
    row.entityId !== gameId || !row.metaJson || !await playerArtReviewOf(db, gameId))
    throw Error("BOARD_SPARE: authored release does not match the original draft");
  const saved = listSchema.safeParse(JSON.parse(row.metaJson));
  if (!saved.success || saved.data.gameId !== gameId || row.metaJson !== sourcePlacementCanonical(saved.data))
    throw Error("BOARD_SPARE: invalid authored record list");
  return { releases: pinnedBoardSpareSubset(AUTHORED_BOARD_SPARES, saved.data.records),
    greatWallPrimarySha256: saved.data.greatWallPrimarySha256, parisPrimarySha256: saved.data.parisPrimarySha256 };
}
export async function boardSpareReleasesOf(db: Reader, gameId: string): Promise<readonly SpareRelease[]> {
  return (await boardSpareSelectionOf(db, gameId)).releases;
}

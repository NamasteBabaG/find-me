import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { localPatchBoardsForVersion } from "../../domain/scene/local-patch-catalog";
import greatWall from "../../../content/spares/journey-v12/greatwall.json";
import { spareProfileSchema, type SpareRelease } from "../../domain/scene/spare-placement";
import { sourcePlacementCanonical, sourcePlacementSha256 } from "../../domain/scene/source-placement-release";
import { playerArtReviewOf, readIdentitySourcePin } from "./identity-source-release";

export const BOARD_SPARE_RELEASE_ACTION = "generation:board-spare-release/v1";
const auditId = (gameId: string) => "aud_board_spare_catalog_" + gameId;
export const AUTHORED_BOARD_SPARES: readonly SpareRelease[] = greatWall.records.map(raw => {
  const profile = spareProfileSchema.parse(raw);
  if (profile.version !== "spare-placement/v2") throw Error("BOARD_SPARE: invalid authored record");
  return { profile, sha256: sourcePlacementSha256(profile) };
});
const listSchema = z.strictObject({ gameId: z.string(), records: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1) });
const metadata = (gameId: string, records: readonly string[]) => sourcePlacementCanonical({ gameId, records });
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
    entityId: gameId, metaJson: metadata(gameId, hashes) } });
}

export async function boardSpareReleasesOf(db: Reader, gameId: string): Promise<readonly SpareRelease[]> {
  const row = await db.auditLog.findUnique({ where: { id: auditId(gameId) } });
  if (!row) return [];
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== BOARD_SPARE_RELEASE_ACTION || row.entityType !== "Game" ||
    row.entityId !== gameId || !row.metaJson || !await playerArtReviewOf(db, gameId))
    throw Error("BOARD_SPARE: authored release does not match the original draft");
  const saved = listSchema.safeParse(JSON.parse(row.metaJson));
  if (!saved.success || saved.data.gameId !== gameId || row.metaJson !== metadata(gameId, saved.data.records))
    throw Error("BOARD_SPARE: invalid authored record list");
  return pinnedBoardSpareSubset(AUTHORED_BOARD_SPARES, saved.data.records);
}

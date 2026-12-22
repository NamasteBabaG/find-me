import type { Prisma } from "@prisma/client";
import greatWall from "../../../content/spares/journey-v12/greatwall.json";
import { spareProfileSchema, type SpareRelease } from "../../domain/scene/spare-placement";
import { sourcePlacementCanonical, sourcePlacementSha256 } from "../../domain/scene/source-placement-release";
import { playerArtReviewOf, readIdentitySourcePin } from "./identity-source-release";

const action = "generation:board-spare-release/v1";
const auditId = (gameId: string) => "aud_board_spare_catalog_" + gameId;
export const AUTHORED_BOARD_SPARES: readonly SpareRelease[] = greatWall.records.map(raw => {
  const profile = spareProfileSchema.parse(raw);
  if (profile.version !== "spare-placement/v2") throw Error("BOARD_SPARE: invalid authored record");
  return { profile, sha256: sourcePlacementSha256(profile) };
});
const digest = sourcePlacementSha256(AUTHORED_BOARD_SPARES.map(record => record.sha256));
const metadata = (gameId: string) => sourcePlacementCanonical({ gameId, digest });
type Reader = Pick<Prisma.TransactionClient, "auditLog">;

/** The partial authored catalog qualifies the synthetic fixture. A production
 * draft can enroll only after all 36 boards and all 108 slot mappings exist. */
export async function pinBoardSpareRelease(tx: Prisma.TransactionClient, gameId: string): Promise<void> {
  if (!await playerArtReviewOf(tx, gameId)) return;
  const pin = await readIdentitySourcePin(tx, gameId);
  if (pin?.authority?.kind !== "qa-trial" && AUTHORED_BOARD_SPARES.length !== 108) return;
  await tx.auditLog.create({ data: { id: auditId(gameId), actorType: "SYSTEM", action, entityType: "Game",
    entityId: gameId, metaJson: metadata(gameId) } });
}

export async function boardSpareReleasesOf(db: Reader, gameId: string): Promise<readonly SpareRelease[]> {
  const row = await db.auditLog.findUnique({ where: { id: auditId(gameId) } });
  if (!row) return [];
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== action || row.entityType !== "Game" ||
    row.entityId !== gameId || row.metaJson !== metadata(gameId) || !await playerArtReviewOf(db, gameId))
    throw Error("BOARD_SPARE: authored release does not match the original draft");
  return AUTHORED_BOARD_SPARES;
}

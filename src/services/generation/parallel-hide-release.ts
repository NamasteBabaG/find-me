import type { Prisma } from "@prisma/client";
import { env } from "../../lib/env";

export const PARALLEL_HIDES_RELEASE = "local-patch-parallel-hides/v1";
const keyOf = (gameId: string) => `aud_parallel_hides_${gameId}`;

export const parallelHideAdmissionsEnabled = () => env().LOCAL_PATCH_PARALLEL_HIDES === "on";

export function isolatedParallelPilotDatabase() {
  const { APP_ENV, DATABASE_URL } = env();
  if (APP_ENV !== "qa" || !DATABASE_URL || !URL.canParse(DATABASE_URL)) return false;
  const url = new URL(DATABASE_URL);
  return (url.protocol === "postgres:" || url.protocol === "postgresql:")
    && url.searchParams.getAll("schema").join(",") === "qa_parallel_pilot";
}

export const parallelEmpiricalBoundAccepted = () => parallelHideAdmissionsEnabled()
  && isolatedParallelPilotDatabase() && env().LOCAL_PATCH_PARALLEL_EMPIRICAL_BOUND === "accepted";

export function parallelPilotMatches(gameId: string) {
  const selected = env().LOCAL_PATCH_PARALLEL_PILOT_GAME_ID;
  return parallelHideAdmissionsEnabled() && (!selected || selected === gameId);
}

export async function parallelHidesEnabledForGame(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string, sceneVersion?: number) {
  return sceneVersion === 13 && parallelPilotMatches(gameId) && await hasParallelHides(db, gameId);
}

export async function qaParallelPilotEnrolled(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  return env().APP_ENV === "qa" && await hasParallelHides(db, gameId);
}

export async function isIsolatedParallelPilotWorld(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  return isolatedParallelPilotDatabase() && await hasParallelHides(db, gameId);
}

export async function pinParallelHides(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  await db.auditLog.create({ data: {
    id: keyOf(gameId), action: PARALLEL_HIDES_RELEASE, actorType: "SYSTEM", entityType: "Game", entityId: gameId,
    metaJson: JSON.stringify({ version: PARALLEL_HIDES_RELEASE, gameId }),
  } });
}

export async function hasParallelHides(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  const row = await db.auditLog.findUnique({ where: { id: keyOf(gameId) } });
  if (!row) return false;
  if (row.action !== PARALLEL_HIDES_RELEASE || row.actorType !== "SYSTEM" || row.entityType !== "Game" || row.entityId !== gameId
    || row.metaJson !== JSON.stringify({ version: PARALLEL_HIDES_RELEASE, gameId })) throw Error("LOCAL_PATCH_PARALLEL: invalid world release");
  return true;
}

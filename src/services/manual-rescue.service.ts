import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { israelDate } from "@/domain/business-stats";
import { MANUAL_RESCUE_ACTION, MANUAL_RESCUE_VERSION, type ManualRescue } from "@/domain/manual-rescue";
import type { Container } from "./container";

/**
 * Records that a person released this paid game. It changes nothing about the game. The same rescue sent twice on one
 * Israel day (a double click, a retry) is one record. Returns false for a game that was never paid for or is deleted.
 */
export async function recordManualRescue(c: Pick<Container, "db">, input: { gameId: string; adminId: string; rescue: ManualRescue },
  now: Date = new Date()): Promise<boolean> {
  const { gameId, adminId, rescue } = input;
  const game = await c.db.game.findUnique({ where: { id: gameId }, select: { paidAt: true, deletedAt: true } });
  if (!game?.paidAt || game.deletedAt) return false;
  const id = "aud_manual_rescue_" + createHash("sha256")
    .update(JSON.stringify([gameId, rescue.kind, rescue.reason, rescue.commit, israelDate(now)])).digest("hex").slice(0, 40);
  try {
    await c.db.auditLog.create({ data: { id, actorType: "ADMIN", actorId: adminId, action: MANUAL_RESCUE_ACTION, entityType: "Game",
      entityId: gameId, metaJson: JSON.stringify({ version: MANUAL_RESCUE_VERSION, ...rescue }), createdAt: now } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
  }
  return true;
}

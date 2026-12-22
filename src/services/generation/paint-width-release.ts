import type { Prisma } from "@prisma/client";
import { env } from "../../lib/env";
import { PENDING_IMAGE_LEASE_MS } from "../../domain/generation/pending-image-lease";
import { fairPaintShares, paintWidthReceipt, PAINT_WIDTH_VERSION, PLAYER_ART_PAINT_SLOTS, type PaintWidth } from "../../domain/generation/paint-width";

import { playerArtReviewOf } from "./identity-source-release";

/** paint-width/v1: a separate immutable row written at draft creation only, like the identity review pin.
 * A game without it (every existing and in-flight game) paints one hide at a time, as before. */
export const PAINT_WIDTH_ACTION = "generation:paint-width";
export const paintWidthAuditId = (gameId: string) => `aud_paint_width_${gameId}`;
const LOCAL_PATCH_STYLE = "local-patch-world-v1";

/** Called inside fresh-draft creation only, never by a retry, resume or operator action. */
export async function pinPaintWidth(tx: Prisma.TransactionClient, gameId: string) {
  if (env().LOCAL_PATCH_PAINT_WIDTH !== "3") return;
  const width: PaintWidth = 3;
  const game = await tx.game.findUniqueOrThrow({ where: { id: gameId } });
  if (game.status !== "DRAFT" || game.styleVersion !== LOCAL_PATCH_STYLE || game.deletedAt || game.readyAt || game.configJson || game.paidAt
    || await tx.order.findFirst({ where: { gameId } }) || await tx.generationJob.findFirst({ where: { gameId } }))
    throw Error("PAINT_WIDTH: only an unstarted local-patch draft may be pinned");
  await tx.auditLog.create({ data: { id: paintWidthAuditId(gameId), actorType: "SYSTEM", action: PAINT_WIDTH_ACTION,
    entityType: "Game", entityId: gameId, metaJson: JSON.stringify(paintWidthReceipt(gameId, width)) } });
}

const exact = (row: { actorType: string; actorId: string | null; action: string; entityType: string; entityId: string; metaJson: string | null }, gameId: string) =>
  row.actorType === "SYSTEM" && row.actorId === null && row.action === PAINT_WIDTH_ACTION && row.entityType === "Game"
  && row.entityId === gameId && row.metaJson === JSON.stringify(paintWidthReceipt(gameId, 3));

/** 1 without a pin. Anything other than the exact receipt refuses a fallback to a guessed width. */
export async function readPaintWidth(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string): Promise<PaintWidth> {
  const row = await db.auditLog.findUnique({ where: { id: paintWidthAuditId(gameId) } });
  if (!row) return 1;
  if (!exact(row, gameId)) throw Error(`PAINT_WIDTH: pinned ${PAINT_WIDTH_VERSION} receipt is invalid; refusing a fallback`);
  return 3;
}

/**
 * This world's fair share of the shared paint slots right now. Competitors are the local-patch worlds
 * that are generating and due within a minute (a claimed slice, or one queued to run), oldest job first.
 * Another world's damaged pin counts as width 1 there; only this world's own pin refuses.
 * Reads only: no lock is taken, so the Game→Job order of the claim and fence is untouched.
 */
export async function paintShareForSlice(db: Pick<Prisma.TransactionClient, "auditLog" | "generationJob">, gameId: string, now = Date.now()) {
  const own = await readPaintWidth(db, gameId);
  if (own === 1) return { width: 1, competitors: 1 };
  const jobs = await db.generationJob.findMany({
    where: { status: { in: ["QUEUED", "RUNNING"] },
      game: { status: "TARGETS_GENERATING", deletedAt: null, styleVersion: LOCAL_PATCH_STYLE },
      // A world not yet claimed has no step; a parked or specially waiting one has another step and holds no slot.
      AND: [{ OR: [{ currentStep: "local-patch" }, { currentStep: null }] },
        { OR: [{ nextEligibleAt: null }, { nextEligibleAt: { lte: new Date(now + 60_000) } }] }] },
    select: { gameId: true, status: true, updatedAt: true, createdAt: true }, orderBy: [{ createdAt: "asc" }, { gameId: "asc" }],
  });
  // An abandoned claim is no competitor until somebody takes it over.
  const live = jobs.filter(job => job.gameId === gameId || job.status === "QUEUED" || now - job.updatedAt.getTime() < PENDING_IMAGE_LEASE_MS);
  const ids = [...new Set([gameId, ...live.map(job => job.gameId)])];
  const pins = await db.auditLog.findMany({ where: { id: { in: ids.map(paintWidthAuditId) } } });
  const cap = (id: string) => id === gameId ? own : pins.some(row => row.id === paintWidthAuditId(id) && exact(row, id)) ? 3 : 1;
  const ordered = [...new Set(live.map(job => job.gameId))];
  if (!ordered.includes(gameId)) ordered.push(gameId);
  const gamePolicy = await playerArtReviewOf(db, gameId);
  const shares = fairPaintShares(ordered.map(id => ({ id, cap: cap(id) })), gamePolicy ? PLAYER_ART_PAINT_SLOTS : undefined);
  return { width: shares.get(gameId)!, competitors: ordered.length };
}

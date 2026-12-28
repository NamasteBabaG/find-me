import { ownerAnsweredAt, ownerArtWaitActive } from "./generation/owner-art-choice-record";
import type { Prisma } from "@prisma/client";
import { activity, generationHealthConcern } from "@/domain/generation-stall";
import { QA_HIDE_PUBLICATION, QA_IDENTITY_SELECTION } from "@/domain/generation/qa-progress";
import type { Container } from "./container";

export const stallFields = {
  id: true, ownerId: true, status: true, updatedAt: true, paidAt: true, readyAt: true, deliveredAt: true, deletedAt: true, styleVersion: true,
  childProfile: { select: { identityAssetId: true } },
  orders: { select: { paymentStatus: true, paidAt: true, refundedAt: true } },
  jobs: { select: { status: true, attempts: true, currentStep: true, updatedAt: true, noProgressSince: true, noProgressClaims: true },
    orderBy: { updatedAt: "desc" }, take: 1 },
} satisfies Prisma.GameSelect;
type Game = Prisma.GameGetPayload<{ select: typeof stallFields }>;

function fields(s: string | null) {
  try {
    const data: unknown = JSON.parse(s ?? "null");
    return data && typeof data === "object" ? data as Record<string, unknown> : null;
  } catch { return null; }
}

// Only the first committed approval of each slot advances the clock. Never use
// a ledger refresh, another drawing, a worker lease or a rejected review.
// Unlike a QA timeout this observation must also recognize late recoveries.
async function progress(c: Container, game: Game, paidAt: Date, now: number) {
  const identity = game.childProfile?.identityAssetId;
  const rows = await c.db.auditLog.findMany({
    where: { actorType: "SYSTEM", actorId: null, createdAt: { gte: paidAt, lte: new Date(now) }, OR: [
      { entityType: "Game", entityId: game.id, action: QA_HIDE_PUBLICATION },
      ...(identity ? [{ entityType: "Asset", entityId: identity, action: QA_IDENTITY_SELECTION }] : []),
    ] }, orderBy: { createdAt: "asc" }, select: { action: true, createdAt: true, metaJson: true },
  });
  let selected: Date | undefined;
  const slots = new Map<string, number>();
  for (const row of rows) {
    const m = fields(row.metaJson);
    if (row.action === QA_IDENTITY_SELECTION && (m?.approved === true || m?.ownerSheet !== undefined) && m?.identityAssetId === identity &&
        m.automaticSelection && typeof m.automaticSelection === "object" && "selectedIdentityAssetId" in m.automaticSelection &&
        m.automaticSelection.selectedIdentityAssetId === identity) selected ??= row.createdAt;
    if (row.action === QA_HIDE_PUBLICATION && m?.decision === "allowed-by-policy" && m.gameId === game.id &&
        (!identity || m.identityAssetId === identity) && typeof m.variantId === "string" && m.variantId && !slots.has(m.variantId))
      slots.set(m.variantId, row.createdAt.getTime());
  }
  return { progressAt: new Date(Math.max(selected?.getTime() ?? paidAt.getTime(), ...slots.values(), await ownerAnsweredAt(c.db, game.id, now))),
    awaitingIdentity: !selected && slots.size === 0, count: slots.size };
}

export async function observeStall(c: Container, game: Game, now: number) {
  const paid = game.orders.find(o => o.paymentStatus === "PAID" && o.paidAt && o.paidAt.getTime() <= now)?.paidAt;
  if (!paid || await ownerArtWaitActive(c.db, game.id, game.jobs[0])) return null;
  const paidAt = game.paidAt ?? paid;
  if (game.status === "NEEDS_NEW_PHOTO") {
    const requested = await c.db.auditLog.findFirst({ where: { entityType: "Game", entityId: game.id,
      action: { startsWith: "status:", endsWith: "->NEEDS_NEW_PHOTO" }, createdAt: { gte: paidAt } },
      orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    const progressAt = requested?.createdAt ?? game.updatedAt;
    const reason = generationHealthConcern({ ...game, paidAt, progressAt }, now);
    const since = progressAt.getTime();
    return reason === null ? null : { since, reason, episode: `stall:photo:${since}`, photoWait: true };
  }
  const milestones = game.styleVersion === "local-patch-world-v1" && !game.readyAt
    ? await progress(c, game, paidAt, now) : undefined;
  const observed = { ...game, paidAt, ...milestones };
  const reason = generationHealthConcern(observed, now);
  if (!reason) return null;
  const since = activity(observed).getTime();
  const stage = game.readyAt ? "ready" : milestones ? milestones.awaitingIdentity ? "identity" : "hide" + milestones.count : "job";
  return { since, reason, episode: `stall:${stage}:${since}`, photoWait: false };
}

export async function readStall(c: Container, gameId: string) {
  const game = await c.db.game.findUniqueOrThrow({ where: { id: gameId }, select: stallFields });
  const incident = await observeStall(c, game, Date.now());
  return incident && { ...incident, game };
}

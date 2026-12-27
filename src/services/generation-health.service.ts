import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Container } from "./container";
import { sendAdminAlert } from "./admin-alert.service";
import { TEAM_MIN_INTERVAL_MS, reminderDelay, watchedStatuses } from "@/domain/generation-stall";
import { alertRecipients } from "@/domain/team-notices";
import { observeStall, stallFields } from "./generation-stall-observation";

export { generationHealthConcern, generationConcern } from "@/domain/generation-stall";

const ACTION = "generation:health-alert";
const PAGE_SIZE = 50;
const SEND_LIMIT = 5;
const LEASE_MS = 60_000;
const HISTORY_PAGE_SIZE = 100;

type Claim = { lastSentAt: number | null; episode: string; sequence: number; state: "sending" | "pending" | "done"; leaseUntil: number; nextAttemptAt: number };

function claimId(gameId: string): string {
  return `aud_ghealth_${createHash("sha256").update(gameId).digest("hex").slice(0, 40)}`;
}

function metadata(value: string | null): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value ?? "null");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

// Migrate pre-episode success receipts once. Never infer success from just
// the latest page, and never silence a newer incident because an old one sent.
async function legacySuccess(c: Container, gameId: string, since: number, deadlineAt: number) {
  let cursor: string | undefined;
  while (deadlineAt - Date.now() >= 4_000) {
    const rows = await c.db.auditLog.findMany({
      where: { entityType: "Game", entityId: gameId, createdAt: { gte: new Date(since) },
        action: { in: [ACTION, "admin-alert:generation-stalled", "admin-alert:notification-sent"] } },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: HISTORY_PAGE_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, action: true, metaJson: true, createdAt: true },
    });
    for (const row of rows) {
      const meta = metadata(row.metaJson);
      const success = row.action === ACTION ? meta?.state === "done"
        : row.action === "admin-alert:generation-stalled" ? Array.isArray(meta?.sentTo) && meta.sentTo.some(to => typeof to === "string" && to.trim())
        : meta?.version === "admin-alert-notification/v1" && meta.kind === "generation-stalled" && meta.state === "sent";
      if (success) return row.createdAt.getTime();
    }
    if (rows.length < HISTORY_PAGE_SIZE) return null;
    cursor = rows.at(-1)!.id;
  }
  return undefined;
}

type Incident = NonNullable<Awaited<ReturnType<typeof observeStall>>>;
async function reserve(c: Container, gameId: string, incident: Incident, deadlineAt: number, firstOnly: boolean) {
  const { episode, since, photoWait } = incident;
  const id = claimId(gameId);
  const previous = await c.db.auditLog.findUnique({ where: { id } });
  const prior = metadata(previous?.metaJson ?? null);
  const now = Date.now();
  if (Number(prior?.leaseUntil) > now) return;
  let lastSentAt = typeof prior?.lastSentAt === "number" ? prior.lastSentAt : null;
  if (lastSentAt !== null && lastSentAt + TEAM_MIN_INTERVAL_MS > now) return;
  let sequence = 0, seedUntil = 0;
  if (prior?.episode === episode) {
    if (Number(prior.nextAttemptAt) > now) return;
    sequence = Number(prior.sequence) + (prior.state === "done" ? 1 : 0);
    if (!Number.isSafeInteger(sequence) || sequence < 0) return;
  } else if (!prior?.episode || prior.state !== "done") {
    // A separate outbox retry might have succeeded while this clock was pending.
    const sent = await legacySuccess(c, gameId, Math.min(since, now - TEAM_MIN_INTERVAL_MS), deadlineAt);
    if (sent === undefined) return;
    if (sent !== null) {
      lastSentAt = sent;
      if (sent < since) {
        if (sent + TEAM_MIN_INTERVAL_MS > now) return;
      } else if (sent + reminderDelay(0, photoWait) > now) seedUntil = sent + reminderDelay(0, photoWait);
      else sequence = 1;
    }
  }
  if (deadlineAt - Date.now() < 4_000) return;
  if (firstOnly && sequence > 0) return "reminder";
  const claim: Claim = { lastSentAt, episode, sequence, state: seedUntil ? "done" : "sending",
    leaseUntil: seedUntil ? 0 : now + LEASE_MS, nextAttemptAt: seedUntil };
  const metaJson = JSON.stringify(claim);
  if (previous) {
    const won = await c.db.auditLog.updateMany({ where: { id, action: ACTION, metaJson: previous.metaJson }, data: { metaJson } });
    if (won.count !== 1) return;
  } else {
    try {
      await c.db.auditLog.create({ data: { id, actorType: "SYSTEM", action: ACTION, entityType: "Game", entityId: gameId, metaJson } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return;
      throw error;
    }
  }
  if (!seedUntil) return { id, claim, metaJson };
}

// Keep one CAS-protected clock per game. A late sweep sends at most one
// notification and schedules the next interval from now, never a backlog.
export async function alertStalledGeneration(c: Container, options: { deadlineAt?: number } = {}): Promise<{ attempted: number }> {
  const deadlineAt = Math.min(options.deadlineAt ?? Infinity, Date.now() + 15_000);
  let attempted = 0;
  if (!alertRecipients(c).length) return { attempted };
  // Defer reminders without taking a lease or consuming a send slot. New
  // episodes on later pages get first use of the bounded mail budget.
  const reminders: { gameId: string; incident: Incident }[] = [];
  async function dispatch(gameId: string, incident: Incident, firstOnly: boolean) {
    const won = await reserve(c, gameId, incident, deadlineAt, firstOnly);
    if (!won) return;
    if (won === "reminder") {
      if (reminders.length < SEND_LIMIT) reminders.push({ gameId, incident });
      return;
    }
    const { claim, id, metaJson } = won;
    attempted++;
    const result = await sendAdminAlert(c, { gameId, kind: "generation-stalled",
      dedupeKey: `${incident.episode}:${claim.sequence}`, problems: [incident.reason] }, { deadlineAt });
    const recorded = result.failed.length === 0 && result.sent.length + result.skipped.length === alertRecipients(c).length;
    const finishedAt = Date.now();
    const outcome: Claim = { ...claim, state: recorded ? "done" : "pending", leaseUntil: 0,
      lastSentAt: recorded || result.sent.length ? finishedAt : claim.lastSentAt,
      nextAttemptAt: finishedAt + (recorded ? reminderDelay(claim.sequence, incident.photoWait) : 60_000) };
    await c.db.auditLog.updateMany({ where: { id, action: ACTION, metaJson }, data: { metaJson: JSON.stringify(outcome) } });
  }
  const passAt = new Date();
  let cursor: string | undefined;
  try {
    while (deadlineAt - Date.now() >= 4_000 && attempted < SEND_LIMIT) {
      const rows = await c.db.game.findMany({
        where: { deletedAt: null, deliveredAt: null, status: { in: watchedStatuses },
          orders: { some: { paymentStatus: "PAID", paidAt: { lte: passAt }, refundedAt: null },
            none: { OR: [{ paymentStatus: "REFUNDED" }, { refundedAt: { not: null } }] } }, createdAt: { lte: passAt } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: PAGE_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: stallFields,
      });
      for (const game of rows) {
        if (deadlineAt - Date.now() < 4_000 || attempted >= SEND_LIMIT) break;
        try {
          const incident = await observeStall(c, game, Date.now());
          if (!incident) continue;
          await dispatch(game.id, incident, true);
        } catch { console.error("[generation-health] one observation failed"); }
      }
      if (rows.length < PAGE_SIZE) break;
      cursor = rows.at(-1)!.id;
    }
    for (const { gameId, incident } of reminders) {
      if (deadlineAt - Date.now() < 4_000 || attempted >= SEND_LIMIT) break;
      try { await dispatch(gameId, incident, false); }
      catch { console.error("[generation-health] one reminder failed"); }
    }
  } catch { console.error("[generation-health] bounded alert sweep failed"); }
  return { attempted };
}

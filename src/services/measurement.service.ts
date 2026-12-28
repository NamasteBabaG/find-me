import { israelDayStartDaysAgo } from "@/domain/business-stats";
import { auditWorldBudget, WORLD_BUDGET_SCOPES, type WorldBudgetScope, type WorldBudgetSnapshot } from "@/domain/generation/world-budget";
import { MANUAL_RESCUE_ACTION } from "@/domain/manual-rescue";
import { measurementPeriod, type AuditFact, type CostFact, type GameFacts, type MeasurementPeriod } from "@/domain/measurement";
import { isSearchLevel } from "@/domain/search-level";
import { bindListBatches } from "@/infra/db/bind-list-batches";
import { checkoutScreenReports, type CheckoutScreenReports } from "./checkout-steps.service";
import type { Container } from "./container";
import { worldForBoard } from "./world-catalog.service";

/** The only till whose orders are sales. Mock orders are trials. */
const SALES_PROVIDER = "payplus";
const LEDGER_SUFFIX = ":board-wizard";
/** Ledgers are the one large row read here. */
const LEDGERS_AT_ONCE = 20;

/** Israel calendar days, today included. */
export const MEASUREMENT_PERIODS = { last7Days: 7, last30Days: 30, last90Days: 90 } as const;
type PeriodName = keyof typeof MEASUREMENT_PERIODS;

export interface MeasurementReport {
  generatedAt: string;
  /** When the first manual rescue was recorded, or null when none ever was. */
  rescuesRecordedSince: string | null;
  /** Games left out because an internal address owns or paid for them. Anonymous test drafts cannot be told apart. */
  internalGamesExcluded: number;
  /** The checkout screen, counted anonymously, so it cannot be split by world or matched to the games below. */
  checkoutScreen: CheckoutScreenReports<PeriodName>;
  periods: Record<PeriodName, MeasurementPeriod>;
}

/** What the rules read from a game's own trail, besides every ADMIN row. */
const GAME_ACTIONS = ["local-patch:ready", "production-hold:open", "production-hold:cleared", "local-patch:owner-art-choice-decided/v1",
  "local-patch:ceiling-refund", "photo_paid", MANUAL_RESCUE_ACTION];

function costOf(worldId: string, snapshotJson: string): CostFact | null {
  try {
    const snapshot = JSON.parse(snapshotJson) as WorldBudgetSnapshot;
    if (snapshot.worldId !== worldId) return null;
    const audit = auditWorldBudget(snapshot);
    return { settledMicroUsd: audit.settledMicroUsd, reservedMicroUsd: audit.reservedMicroUsd,
      settledByScope: Object.fromEntries(WORLD_BUDGET_SCOPES.map(s => [s, audit.byScope[s].settledMicroUsd])) as Record<WorldBudgetScope, number>,
      estimated: snapshot.requests.some(r => r.state === "settled" && r.evidence.costBasis === "conservative-upper-estimate") };
  } catch { return null; } // an unreadable ledger is an unknown cost, never a free game
}

/** A mail to the parent about the ready game; one sent to the fallback inbox did not reach them. */
function isParentsReadyMail(metaJson: string | null): boolean {
  try { const meta = JSON.parse(metaJson ?? "null"); return meta?.kind === "ready" && meta.viaFallback !== true; }
  catch { return false; }
}

/**
 * The owner's measurement report (GET /api/internal/stats/measurement). Read-only, aggregates only.
 *
 * Rows are read into memory without names, addresses or pictures, and only counts and sums come out. The internal
 * addresses are matched in the database and never returned. Deleted games stay in: leaving them out would flatter
 * every number.
 */
export async function measurementReport(c: Pick<Container, "db">, options: { internalEmails: string[]; now?: Date }): Promise<MeasurementReport> {
  const { db } = c, now = options.now ?? new Date();
  const starts = Object.entries(MEASUREMENT_PERIODS).map(([name, days]) => [name as PeriodName, israelDayStartDaysAgo(now, days - 1)] as const);
  const since = new Date(Math.min(...starts.map(([, start]) => start.getTime())));

  const internalEmails = [...new Set(options.internalEmails.map(e => e.trim().toLowerCase()).filter(Boolean))];
  const [internalUsers, rows, firstRescue, checkoutScreen] = await Promise.all([
    internalEmails.length ? db.user.findMany({ where: { email: { in: internalEmails } }, select: { id: true } }) : [],
    db.game.findMany({
      where: { OR: [{ createdAt: { gte: since } }, { orders: { some: { provider: SALES_PROVIDER, paidAt: { gte: since } } } }] },
      select: { id: true, ownerId: true, familyChildId: true, childProfileId: true, status: true, locale: true, searchLevel: true,
        createdAt: true, readyAt: true, deliveredAt: true, deletedAt: true,
        scenes: { select: { sceneSlug: true }, orderBy: { orderIndex: "asc" }, take: 1 },
        orders: { where: { provider: SALES_PROVIDER }, orderBy: { createdAt: "asc" }, select: { userId: true, paidAt: true, refundedAt: true,
          paymentStatus: true, providerPaymentId: true, amountAgorot: true, currency: true } } },
    }),
    db.auditLog.findFirst({ where: { action: MANUAL_RESCUE_ACTION }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    checkoutScreenReports(db, starts),
  ]);
  const internal = new Set(internalUsers.map(u => u.id));
  const games = rows.filter(g => !(g.ownerId && internal.has(g.ownerId)) && !g.orders.some(o => internal.has(o.userId)));

  const audits = new Map<string, AuditFact[]>(games.map(g => [g.id, []]));
  const readyMails = new Map<string, Date[]>(), costs = new Map<string, CostFact | null>(), played = new Set<string>();
  for (const ids of bindListBatches(games.map(g => g.id))) {
    const [trail, mails, sessions] = await Promise.all([
      db.auditLog.findMany({ where: { entityType: "Game", entityId: { in: ids },
        OR: [{ actorType: "ADMIN" }, { action: { startsWith: "status:" } }, { action: { in: GAME_ACTIONS } }] },
        select: { entityId: true, action: true, actorType: true, createdAt: true } }),
      db.auditLog.findMany({ where: { entityType: "Game", entityId: { in: ids }, action: "local-patch:notification-sent" },
        select: { entityId: true, metaJson: true, createdAt: true } }),
      db.playSession.findMany({ where: { gameId: { in: ids }, events: { some: { eventType: "scene_started" } } },
        select: { gameId: true }, distinct: ["gameId"] }),
    ]);
    for (const row of trail) audits.get(row.entityId)!.push({ action: row.action, admin: row.actorType === "ADMIN", at: row.createdAt });
    for (const mail of mails) if (isParentsReadyMail(mail.metaJson))
      readyMails.set(mail.entityId, [...(readyMails.get(mail.entityId) ?? []), mail.createdAt]);
    for (const session of sessions) played.add(session.gameId);
  }

  // Only paid games are asked about people's work on them and what they cost.
  const paid = games.filter(g => g.orders.some(o => o.paidAt)), paidIds = paid.map(g => g.id);
  const gamesOf = new Map<string, string[]>();
  for (const g of paid) if (g.childProfileId) gamesOf.set(g.childProfileId, [...(gamesOf.get(g.childProfileId) ?? []), g.id]);
  for (const ids of bindListBatches(paidIds)) {
    const targets = await db.targetInstance.findMany({ where: { gameScene: { gameId: { in: ids } } },
      select: { id: true, gameScene: { select: { gameId: true } } } });
    for (const target of targets) gamesOf.set(target.id, [target.gameScene.gameId]);
  }
  for (const ids of bindListBatches(gamesOf.keys())) {
    const work = await db.auditLog.findMany({ where: { actorType: "ADMIN", entityType: { in: ["TargetInstance", "ChildProfile"] }, entityId: { in: ids } },
      select: { entityId: true, action: true, createdAt: true } });
    for (const row of work) for (const id of gamesOf.get(row.entityId) ?? []) audits.get(id)!.push({ action: row.action, admin: true, at: row.createdAt });
  }
  for (let i = 0; i < paidIds.length; i += LEDGERS_AT_ONCE) {
    const ledgers = await db.worldBudgetLedger.findMany({ where: { worldId: { in: paidIds.slice(i, i + LEDGERS_AT_ONCE).map(id => id + LEDGER_SUFFIX) } },
      select: { worldId: true, snapshotJson: true } });
    for (const ledger of ledgers) costs.set(ledger.worldId.slice(0, -LEDGER_SUFFIX.length), costOf(ledger.worldId, ledger.snapshotJson));
  }

  // A returning purchase: this child already had a paid world when the draft was made.
  const firstSale = new Map<string, Date>();
  for (const ids of bindListBatches(new Set(games.flatMap(g => g.familyChildId ? [g.familyChildId] : [])))) {
    const sales = await db.order.findMany({ where: { provider: SALES_PROVIDER, paidAt: { not: null }, game: { familyChildId: { in: ids } } },
      select: { paidAt: true, game: { select: { familyChildId: true } } } });
    for (const { paidAt, game } of sales) {
      const known = firstSale.get(game.familyChildId!);
      if (!known || paidAt! < known) firstSale.set(game.familyChildId!, paidAt!);
    }
  }

  const facts = games.map((g): GameFacts => {
    const earlierSale = g.familyChildId ? firstSale.get(g.familyChildId) : undefined;
    const board = g.scenes[0]?.sceneSlug;
    return {
      createdAt: g.createdAt, readyAt: g.readyAt, deliveredAt: g.deliveredAt, deleted: !!g.deletedAt,
      waitingForPhoto: g.status === "NEEDS_NEW_PHOTO", played: played.has(g.id),
      segments: {
        purchase: earlierSale && earlierSale < g.createdAt ? "returning" : "first",
        world: (board && worldForBoard(board)?.slug) || "none",
        level: g.searchLevel === null ? "explorers" : isSearchLevel(g.searchLevel) ? g.searchLevel : "unknown",
        locale: g.locale,
        currency: (g.orders.find(o => o.paidAt) ?? g.orders.at(-1))?.currency ?? "none",
      },
      orders: g.orders.map(o => ({ paidAt: o.paidAt, refunded: o.paymentStatus === "REFUNDED" || !!o.refundedAt,
        pageOpened: !!o.providerPaymentId, amountMinor: o.amountAgorot, currency: o.currency })),
      audits: audits.get(g.id)!, readyMails: readyMails.get(g.id) ?? [], cost: costs.get(g.id) ?? null,
    };
  });

  const rescuesRecordedSince = firstRescue?.createdAt ?? null;
  return {
    generatedAt: now.toISOString(),
    rescuesRecordedSince: rescuesRecordedSince?.toISOString() ?? null,
    internalGamesExcluded: rows.length - games.length,
    checkoutScreen,
    periods: Object.fromEntries(starts.map(([name, start]) =>
      [name, measurementPeriod({ games: facts, since: start, now, rescuesRecordedSince })])) as MeasurementReport["periods"],
  };
}

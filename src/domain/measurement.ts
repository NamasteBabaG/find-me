import { moneyByCurrency, type Money } from "./business-stats";
import { WORLD_BUDGET_SCOPES, type WorldBudgetScope } from "./generation/world-budget";
import { MANUAL_RESCUE_ACTION } from "./manual-rescue";

/**
 * The owner's measurement report: where parents stop, what a world costs, how long delivery takes and how many paid
 * games were delivered with nobody's help. Pure counting rules; src/services/measurement.service.ts reads the facts.
 *
 * The unit is a game, never a person. Everything returned is an aggregate: no id, name, address or link.
 */

/** Below this many games a share or a P90 says nothing, so only the counts are given. */
export const MIN_SAMPLE = 20;
/** Unpaid drafts are closed after a week, so a younger one can still move on. */
export const DRAFT_OPEN_DAYS = 7;
/** A game paid for less than this long ago is not yet held against the hands-off share. */
export const HANDS_OFF_MATURITY_HOURS = 48;
export const COST_TARGET_MICRO_USD = 4_000_000;
export const COST_ALERT_MICRO_USD = 5_000_000;
export const COST_CEILING_MICRO_USD = 6_000_000;

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

export const FUNNEL_STAGES = ["draftCreated", "photoSent", "photoApproved", "worldChosen", "checkoutSent", "paymentPageOpened",
  "paid", "ready", "delivered", "played"] as const;
export type FunnelStage = (typeof FUNNEL_STAGES)[number];

export const SEGMENTS = ["purchase", "world", "level", "locale", "currency"] as const;
export type Segment = (typeof SEGMENTS)[number];

export interface AuditFact { action: string; admin: boolean; at: Date }

export interface OrderFact {
  paidAt: Date | null;
  refunded: boolean;
  /** The provider opened a payment page. `checkoutUrl` cannot say so: closing the checkout clears it. */
  pageOpened: boolean;
  amountMinor: number;
  currency: string;
}

export interface CostFact {
  settledMicroUsd: number;
  reservedMicroUsd: number;
  settledByScope: Record<WorldBudgetScope, number>;
  estimated: boolean;
}

/** One game as the rules read it. Real (payplus) orders only. */
export interface GameFacts {
  createdAt: Date;
  segments: Record<Segment, string>;
  orders: OrderFact[];
  /** The game's audit trail, with the ADMIN rows of its hiding places and rendering profile. */
  audits: AuditFact[];
  /** When each ready mail that went to the parent was queued. */
  readyMails: Date[];
  readyAt: Date | null;
  deliveredAt: Date | null;
  deleted: boolean;
  waitingForPhoto: boolean;
  played: boolean;
  /** Null when there is no ledger, or it cannot be read: unknown, never free. */
  cost: CostFact | null;
}

const statusTo = (audit: AuditFact) => /^status:[A-Z_]+->([A-Z_]+)$/.exec(audit.action)?.[1] ?? null;
const earliest = (dates: (Date | null)[]): Date | null =>
  dates.reduce<Date | null>((min, d) => (d && (!min || d < min) ? d : min), null);
const reachedStatus = (f: GameFacts, ...statuses: string[]) => f.audits.some(a => statuses.includes(statusTo(a) ?? ""));

export const firstPaidAt = (f: GameFacts) => earliest(f.orders.map(o => o.paidAt));

const readyTimes = (f: GameFacts) =>
  f.audits.filter(a => a.action === "local-patch:ready" || statusTo(a) === "READY").map(a => a.at);

/** The live engine writes READY without a status row, and a republish rewrites `readyAt`: the first record wins. */
export const firstReadyAt = (f: GameFacts) => earliest(readyTimes(f)) ?? f.readyAt;

/**
 * The first time the mail provider accepted the parent's mail. A game published again is delivered again and its
 * `deliveredAt` moves, so a mail queued before the last publication is the better witness (it was queued as the
 * game became ready, and leaves within minutes).
 */
export function firstDeliveredAt(f: GameFacts): Date | null {
  if (!f.deliveredAt) return null;
  const readies = readyTimes(f);
  const republished = readies.length > 1 ? new Date(Math.max(...readies.map(d => d.getTime()))) : null;
  return earliest([f.deliveredAt, ...f.audits.filter(a => statusTo(a) === "DELIVERED").map(a => a.at),
    ...(republished ? f.readyMails.filter(at => at < republished) : [])]);
}

/** A game that was made without a sale (a mock order, an internal trial) is no part of the shop's numbers. */
export const madeWithoutSale = (f: GameFacts) => !firstPaidAt(f) && !!(firstReadyAt(f) || f.deliveredAt);

/** The furthest stage the game ever reached, 0-based. Never its current status: a draft that expired reads CANCELLED. */
export function furthestStage(f: GameFacts): number {
  const reached: boolean[] = [true, reachedStatus(f, "PHOTO_UPLOADED"), reachedStatus(f, "PHOTO_APPROVED"),
    reachedStatus(f, "PACKAGE_SELECTED"), f.orders.length > 0, f.orders.some(o => o.pageOpened), !!firstPaidAt(f),
    !!firstReadyAt(f), !!f.deliveredAt, f.played];
  return reached.lastIndexOf(true);
}

/** Shares are given only for a sample that can carry one. */
const share = (part: number, whole: number) => whole < MIN_SAMPLE ? null : Math.round((part / whole) * 1000) / 1000;

export interface Spread { count: number; median: number | null; p90: number | null; max: number | null }

export function spread(values: number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  if (!n) return { count: 0, median: null, p90: null, max: null };
  const middle = n % 2 ? sorted[(n - 1) / 2]! : Math.round((sorted[n / 2 - 1]! + sorted[n / 2]!) / 2);
  return { count: n, median: middle, p90: n < MIN_SAMPLE ? null : sorted[Math.ceil(n * 0.9) - 1]!, max: sorted[n - 1]! };
}

export interface FunnelReport {
  stages: Record<FunnelStage, number>;
  /** Drafts young enough to still move on: until they close, the shares below can only rise. */
  stillOpen: number;
  photoRejected: number;
  paymentDeclined: number;
  /** Paid photo checks, all before payment. Their price is not recorded, so only the count is known. */
  photoChecks: number;
  shares: { draftToPhotoApproved: number | null; photoApprovedToPaid: number | null; pageOpenedToPaid: number | null };
}

export function funnelReport(games: GameFacts[], now: Date): FunnelReport {
  const furthest = games.map(furthestStage);
  const stages = Object.fromEntries(FUNNEL_STAGES.map((stage, i) => [stage, furthest.filter(f => f >= i).length])) as Record<FunnelStage, number>;
  const openSince = now.getTime() - DRAFT_OPEN_DAYS * 24 * HOUR_MS;
  return {
    stages,
    stillOpen: games.filter(g => !firstPaidAt(g) && !g.deleted && g.createdAt.getTime() > openSince).length,
    photoRejected: games.filter(g => reachedStatus(g, "PHOTO_REJECTED")).length,
    paymentDeclined: games.filter(g => reachedStatus(g, "PAYMENT_FAILED")).length,
    photoChecks: games.reduce((n, g) => n + g.audits.filter(a => a.action === "photo_paid").length, 0),
    shares: {
      draftToPhotoApproved: share(stages.photoApproved, stages.draftCreated),
      photoApprovedToPaid: share(stages.paid, stages.photoApproved),
      pageOpenedToPaid: share(stages.paid, stages.paymentPageOpened),
    },
  };
}

export interface CostReport {
  /** Upper estimates from token use, not an invoice, unless `estimatedGames` is 0. */
  perGameMicroUsd: Spread;
  settledMicroUsd: number;
  /** Charges still unresolved. Shown apart, never added to the cost and never read as zero. */
  unresolvedMicroUsd: number;
  unresolvedGames: number;
  /** Paid games with no readable ledger. While there are any, every total here is too low. */
  unknownGames: number;
  estimatedGames: number;
  /** Every paid game's cost, failed and refunded ones too, over the games that were delivered. */
  perDeliveredMicroUsd: number | null;
  settledByScopeMicroUsd: Record<WorldBudgetScope, number>;
  aboveTarget: number;
  aboveAlert: number;
  /** Settled and unresolved together reach six dollars, or the service refunded the game at its ceiling. */
  atCeiling: number;
  revenue: Money;
  refunded: Money;
}

export function costReport(paid: GameFacts[]): CostReport {
  const costs = paid.flatMap(g => g.cost ? [g.cost] : []);
  const settledMicroUsd = costs.reduce((n, c) => n + c.settledMicroUsd, 0);
  const delivered = paid.filter(g => g.deliveredAt).length;
  const orders = paid.flatMap(g => g.orders.filter(o => o.paidAt));
  const money = (rows: OrderFact[]) => moneyByCurrency(rows.map(o => ({ currency: o.currency, amount: o.amountMinor })));
  return {
    perGameMicroUsd: spread(costs.map(c => c.settledMicroUsd)),
    settledMicroUsd,
    unresolvedMicroUsd: costs.reduce((n, c) => n + c.reservedMicroUsd, 0),
    unresolvedGames: costs.filter(c => c.reservedMicroUsd > 0).length,
    unknownGames: paid.length - costs.length,
    estimatedGames: costs.filter(c => c.estimated).length,
    perDeliveredMicroUsd: delivered && costs.length ? Math.round(settledMicroUsd / delivered) : null,
    settledByScopeMicroUsd: Object.fromEntries(WORLD_BUDGET_SCOPES.map(scope =>
      [scope, costs.reduce((n, c) => n + c.settledByScope[scope], 0)])) as Record<WorldBudgetScope, number>,
    aboveTarget: costs.filter(c => c.settledMicroUsd > COST_TARGET_MICRO_USD).length,
    aboveAlert: costs.filter(c => c.settledMicroUsd > COST_ALERT_MICRO_USD).length,
    atCeiling: paid.filter(g => (g.cost && g.cost.settledMicroUsd + g.cost.reservedMicroUsd >= COST_CEILING_MICRO_USD)
      || g.audits.some(a => a.action === "local-patch:ceiling-refund")).length,
    revenue: money(orders),
    refunded: money(orders.filter(o => o.refunded)),
  };
}

/** Time after payment in which the game waited for the parent to send another photo. */
export function photoWaitMs(f: GameFacts, from: Date, until: Date): number {
  const rows = f.audits.filter(a => a.action.startsWith("status:")).sort((a, b) => a.at.getTime() - b.at.getTime());
  const waits = rows.flatMap((row, i) => {
    if (statusTo(row) !== "NEEDS_NEW_PHOTO") return [];
    const end = rows.slice(i + 1).find(next => next.action.startsWith("status:NEEDS_NEW_PHOTO->"));
    return [[row.at.getTime(), end ? end.at.getTime() : until.getTime()] as const];
  });
  return waits.reduce((ms, [start, end]) =>
    ms + Math.max(0, Math.min(end, until.getTime()) - Math.max(start, from.getTime())), 0);
}

export interface DeliveryReport {
  /** Minutes from the first payment until the mail provider accepted the ready mail. Not proof the parent opened it. */
  paidToDeliveredMinutes: Spread;
  paidToReadyMinutes: Spread;
  readyToDeliveredMinutes: Spread;
  /** The first number without the time spent waiting for the parent's new photo. */
  withoutPhotoWaitMinutes: Spread;
  /** Paid games that are neither delivered, refunded nor deleted, and the age of each since payment. */
  waiting: number;
  waitingMinutes: Spread;
  delivered: number;
  deliveredAndPlayed: number;
}

const minutes = (from: Date, to: Date) => Math.max(0, Math.round((to.getTime() - from.getTime()) / MINUTE_MS));

export function deliveryReport(paid: GameFacts[], now: Date): DeliveryReport {
  const total: number[] = [], toReady: number[] = [], toMail: number[] = [], ours: number[] = [], waiting: number[] = [];
  for (const game of paid) {
    const paidAt = firstPaidAt(game)!, delivered = firstDeliveredAt(game), ready = firstReadyAt(game);
    if (!delivered) {
      if (undeliveredState(game) !== "refunded" && undeliveredState(game) !== "deleted") waiting.push(minutes(paidAt, now));
      continue;
    }
    total.push(minutes(paidAt, delivered));
    ours.push(Math.max(0, Math.round((delivered.getTime() - paidAt.getTime() - photoWaitMs(game, paidAt, delivered)) / MINUTE_MS)));
    if (ready) { toReady.push(minutes(paidAt, ready)); toMail.push(minutes(ready, delivered)); }
  }
  return {
    paidToDeliveredMinutes: spread(total), paidToReadyMinutes: spread(toReady), readyToDeliveredMinutes: spread(toMail),
    withoutPhotoWaitMinutes: spread(ours), waiting: waiting.length, waitingMinutes: spread(waiting),
    delivered: total.length, deliveredAndPlayed: paid.filter(g => g.deliveredAt && g.played).length,
  };
}

/** ADMIN rows that are not work on the game itself: its links, its money, and closing it. */
const NOT_A_RESCUE = [/^share-link:/, /^payment:/, /^status:[A-Z_]+->(REFUNDED|DELETED|CANCELLED)$/, /delete/];

/** The owner chooses a drawing from the mail: a person decided, although the row is written by SYSTEM. */
const OWNER_CHOICE = "local-patch:owner-art-choice-decided/v1";

export function helpedByPerson(f: GameFacts): boolean {
  const from = firstPaidAt(f), until = firstDeliveredAt(f);
  return f.audits.some(a => {
    // Written by hand, often after the game went out: it names the rescue, whenever it was filed.
    if (a.action === MANUAL_RESCUE_ACTION) return true;
    if (!a.admin && a.action !== OWNER_CHOICE) return false;
    if (NOT_A_RESCUE.some(rule => rule.test(a.action))) return false;
    return !!from && a.at >= from && (!until || a.at <= until);
  });
}

/** A hold keeps its row and only changes its name when it clears. */
export function wasHeld(f: GameFacts): boolean {
  const until = firstDeliveredAt(f);
  return f.audits.some(a => (a.action === "production-hold:open" || a.action === "production-hold:cleared") && (!until || a.at <= until));
}

export type UndeliveredState = "refunded" | "deleted" | "waitingForPhoto" | "held" | "inProgress";

export function undeliveredState(f: GameFacts): UndeliveredState {
  const paid = f.orders.filter(o => o.paidAt);
  if (paid.length > 0 && paid.every(o => o.refunded)) return "refunded";
  if (f.deleted) return "deleted";
  if (f.waitingForPhoto) return "waitingForPhoto";
  return f.audits.some(a => a.action === "production-hold:open") ? "held" : "inProgress";
}

export interface HandsOffReport {
  paid: number;
  /** Delivered with no hold and nobody's help. */
  handsOff: number;
  heldThenRecovered: number;
  helpedByPerson: number;
  notDelivered: number;
  notDeliveredBy: Record<UndeliveredState, number>;
  /** Games paid for at least HANDS_OFF_MATURITY_HOURS ago, those of them that were hands-off, and the share. */
  mature: number;
  matureHandsOff: number;
  share: number | null;
  /** True while some of these games were paid before rescues were first recorded: the share is then "at most". */
  shareIsUpperBound: boolean;
}

export function handsOffReport(paid: GameFacts[], now: Date, rescuesRecordedSince: Date | null): HandsOffReport {
  const matureUntil = now.getTime() - HANDS_OFF_MATURITY_HOURS * HOUR_MS;
  const notDeliveredBy: Record<UndeliveredState, number> = { refunded: 0, deleted: 0, waitingForPhoto: 0, held: 0, inProgress: 0 };
  const report = { paid: paid.length, handsOff: 0, heldThenRecovered: 0, helpedByPerson: 0, notDelivered: 0, mature: 0, matureHandsOff: 0 };
  for (const game of paid) {
    const mature = firstPaidAt(game)!.getTime() <= matureUntil;
    if (mature) report.mature += 1;
    if (!game.deliveredAt) { report.notDelivered += 1; notDeliveredBy[undeliveredState(game)] += 1; }
    else if (helpedByPerson(game)) report.helpedByPerson += 1;
    else if (wasHeld(game)) report.heldThenRecovered += 1;
    else { report.handsOff += 1; if (mature) report.matureHandsOff += 1; }
  }
  return { ...report, notDeliveredBy, share: share(report.matureHandsOff, report.mature),
    shareIsUpperBound: !rescuesRecordedSince || paid.some(g => firstPaidAt(g)! < rescuesRecordedSince) };
}

export interface MeasurementSection { funnel: FunnelReport; cost: CostReport; delivery: DeliveryReport; handsOff: HandsOffReport }

export interface MeasurementPeriod extends MeasurementSection {
  /** Israel midnight on the period's first day. */
  since: string;
  segments: Record<Segment, Record<string, MeasurementSection>>;
}

export interface MeasurementInput { games: GameFacts[]; since: Date; now: Date; rescuesRecordedSince: Date | null }

/** The funnel counts games by the day the draft was made; everything else by the day of the first payment. */
export function measurementPeriod({ games, since, now, rescuesRecordedSince }: MeasurementInput): MeasurementPeriod {
  const shop = games.filter(g => !madeWithoutSale(g));
  const section = (of: GameFacts[]): MeasurementSection => {
    const paid = of.filter(g => { const at = firstPaidAt(g); return !!at && at >= since; });
    return { funnel: funnelReport(of.filter(g => g.createdAt >= since), now), cost: costReport(paid),
      delivery: deliveryReport(paid, now), handsOff: handsOffReport(paid, now, rescuesRecordedSince) };
  };
  const segments = Object.fromEntries(SEGMENTS.map(segment => {
    const values = [...new Set(shop.map(g => g.segments[segment]))].sort();
    return [segment, Object.fromEntries(values.map(value => [value, section(shop.filter(g => g.segments[segment] === value))]))];
  })) as MeasurementPeriod["segments"];
  return { since: since.toISOString(), ...section(shop), segments };
}

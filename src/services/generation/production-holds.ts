import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { EVENT_HOLD_REASONS, PARENT_WAITING_STATUSES, parentDelayOverdue, PRODUCTION_HOLD_VERSION, PROVIDER_CAPACITY_NOTICE_MS, productionHolds, type ProductionHold, type ProductionHoldReason,
  type ProductionWorldObservation } from "../../domain/generation/production-hold";
import { QA_PLANNER_FAULT, QA_PLANNER_STOPS } from "../../domain/generation/qa-generation-watch";
import { auditWorldBudget } from "../../domain/generation/world-budget";
import { productionPaidOrder } from "../../domain/spend-policy";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { retryDatabaseWrite } from "../../infra/db/retry-write-conflict";
import { env } from "../../lib/env";
import type { Container } from "../container";
import { collectSubmittedReviews } from "./collect-submitted-reviews";
import { gameDelayedEmail } from "../email/templates";
import { image26EnrollmentOf } from "./image26-enrollment";
import { image26Runtime, productionAuthorityLive, productionEnrollment } from "./image26-financial";
import { providerCapacitySince } from "./provider-capacity-watch";
import { observeAvatarCapacity } from "./local-patch-image-capacity";
import { LOCAL_PATCH_NEEDS_RELEASE, STRUCTURED_REVIEW_HOLD_26, UNBOUND_REVIEW_LEDGER, UNSENT_PAINT_STOP } from "./structured-server-marker";
import { OWNER_ART_STEP, ownerArtWaitActive } from "./owner-art-choice-record";
import { deliverWatchNotice, watchDigest } from "./qa-watch-notice";

/**
 * image26-production/v1 (enrollment step 9): production must never stall silently. Every hold of a paid production
 * world of the new engine is an AuditLog record with a named reason, and one minimal alert to the alerts inbox per hold
 * episode (game id and codes only: no child name, no parent address, no engine text). A hold the watch no longer sees
 * is cleared, so the next one is a new episode with its own alert. QA worlds are never read or written here: every
 * entry point returns before any write unless the world is a production enrollment on a production deployment.
 *
 * Reasons named where they happen (the ready mail's refusals, a failed deletion) are recorded at that place; the rest
 * are observed by the minute watch (maintenance cron), which reads the same authority, job and ledger the engine does.
 */
export const PRODUCTION_HOLD_OPEN = "production-hold:open";
export const PRODUCTION_HOLD_CLEARED = "production-hold:cleared";
const READY_REFUSALS = "production-hold:ready-mail-refusals";
const LOCAL_PATCH_STYLE = "local-patch-world-v1";
const NOTICE_ACTIONS = ["local-patch:notification-pending", "local-patch:notification-unknown"];
const PAGE = 50;
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const holdId = (gameId: string, reason: ProductionHoldReason, episode: number) => "aud_phold_" + sha([gameId, reason, episode]).slice(0, 40);
type Meta = { version: typeof PRODUCTION_HOLD_VERSION; reason: ProductionHoldReason; detail: string; episode: number; openedAt: number; clearedAt?: number };

function metaOf(json: string | null): Meta | null {
  try {
    const value = JSON.parse(json ?? "null");
    return value?.version === PRODUCTION_HOLD_VERSION && typeof value.reason === "string" && Number.isSafeInteger(value.episode) ? value : null;
  } catch { return null; }
}

/** The production enrollment of a game on a production deployment, or null (a QA trial, a legacy world, QA). */
async function productionPin(c: Container, gameId: string) {
  if (env().APP_ENV !== "production") return null;
  return productionEnrollment(await image26EnrollmentOf(c.db, gameId));
}

async function holdRows(c: Container, gameId: string) {
  const rows = await c.db.auditLog.findMany({ where: { entityType: "Game", entityId: gameId,
    action: { in: [PRODUCTION_HOLD_OPEN, PRODUCTION_HOLD_CLEARED] } }, select: { id: true, action: true, metaJson: true } });
  return rows.flatMap(row => { const meta = metaOf(row.metaJson); return meta ? [{ ...row, meta }] : []; });
}

async function alert(c: Container, gameId: string, meta: Meta) {
  const { sendAdminAlert } = await import("../admin-alert.service");
  await sendAdminAlert(c, { gameId, kind: "production-held", dedupeKey: `${meta.reason}#${meta.episode}`,
    problems: [`${meta.reason}: ${meta.detail}`, `hold episode ${meta.episode}`] });
}

/** Opens the hold (one record per episode) and tells the alerts inbox. An open episode is told again only if its notice
 * was never made (the notice itself is idempotent). */
async function openHold(c: Container, gameId: string, hold: ProductionHold, rows?: Awaited<ReturnType<typeof holdRows>>) {
  const mine = (rows ?? await holdRows(c, gameId)).filter(row => row.meta.reason === hold.reason);
  const open = mine.find(row => row.action === PRODUCTION_HOLD_OPEN);
  if (open) { await alert(c, gameId, open.meta); return false; }
  const meta: Meta = { version: PRODUCTION_HOLD_VERSION, reason: hold.reason, detail: hold.detail.slice(0, 120),
    episode: mine.length, openedAt: Date.now() };
  try {
    await retryDatabaseWrite(() => c.db.auditLog.create({ data: { id: holdId(gameId, hold.reason, meta.episode), actorType: "SYSTEM",
      action: PRODUCTION_HOLD_OPEN, entityType: "Game", entityId: gameId, metaJson: JSON.stringify(meta) } }));
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    return false; // another watcher opened this episode
  }
  console.warn(`[production-hold] ${gameId}: ${hold.reason} (${meta.detail}), episode ${meta.episode}`);
  await alert(c, gameId, meta);
  return true;
}

async function clearHold(c: Container, row: { id: string; metaJson: string | null; meta: Meta }) {
  const changed = await retryDatabaseWrite(() => c.db.auditLog.updateMany({ where: { id: row.id, action: PRODUCTION_HOLD_OPEN, metaJson: row.metaJson },
    data: { action: PRODUCTION_HOLD_CLEARED, metaJson: JSON.stringify({ ...row.meta, clearedAt: Date.now() }) } }));
  return changed.count === 1;
}

/** A hold named where it happens. Production enrollments only; never throws (the caller's own outcome stands). */
export async function recordProductionHold(c: Container, gameId: string, hold: ProductionHold): Promise<void> {
  try { if (await productionPin(c, gameId)) await openHold(c, gameId, hold); }
  catch { console.error("[production-hold] hold record unavailable"); }
}

/** The ready mail was refused at its boundary: released and retried silently, so it is counted here. Production only. */
export async function noteProductionReadyMailRefusal(c: Container, gameId: string): Promise<void> {
  try {
    if (!await productionPin(c, gameId)) return;
    const id = "aud_prmr_" + sha([gameId]).slice(0, 40);
    const row = await c.db.auditLog.findUnique({ where: { id } });
    const count = (row ? Number(JSON.parse(row.metaJson ?? "{}").refusals) || 0 : 0) + 1;
    const metaJson = JSON.stringify({ version: PRODUCTION_HOLD_VERSION, refusals: count });
    if (!row) await c.db.auditLog.create({ data: { id, actorType: "SYSTEM", action: READY_REFUSALS, entityType: "Game", entityId: gameId, metaJson } })
      .catch(error => { if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error; });
    else await c.db.auditLog.updateMany({ where: { id, metaJson: row.metaJson }, data: { metaJson } });
  } catch { console.error("[production-hold] ready-mail refusal count unavailable"); }
}

/** What the watch reads of one production world: the same authority, job, pictures and ledger the engine reads. */
export async function observeProductionWorld(c: Container, gameId: string): Promise<ProductionWorldObservation | null> {
  const pin = await productionPin(c, gameId);
  if (!pin) return null;
  const game = await c.db.game.findUnique({ where: { id: gameId }, select: { status: true, lastError: true, paidAt: true,
    deletedAt: true, ownerId: true, orders: { select: { paymentStatus: true, refundedAt: true } } } });
  if (!game) return null;
  const now = Date.now();
  const job = await c.db.generationJob.findUnique({ where: { id: "job_" + gameId }, select: { status: true, currentStep: true, updatedAt: true } });
  const snapshot = (await PrismaWorldBudgetStore.forReadOnlyTransaction(c.db as unknown as Prisma.TransactionClient).read(gameId + ":board-wizard"))?.snapshot;
  const audit = snapshot ? auditWorldBudget(snapshot, 6_000_000) : null;
  const generating = game.status === "AVATAR_GENERATING" || game.status === "TARGETS_GENERATING";
  const canAssessCapacity = generating && game.paidAt && now - game.paidAt.getTime() >= PROVIDER_CAPACITY_NOTICE_MS && job?.status !== "FAILED";
  const avatarWait = canAssessCapacity && game.status === "AVATAR_GENERATING" ? (await observeAvatarCapacity(c.db, gameId, now)).waiting : null;
  const providerWaitSince = avatarWait?.since ?? (canAssessCapacity && game.status === "TARGETS_GENERATING"
    ? await providerCapacitySince(c.db, gameId) : null);
  const providerWaitDetail = avatarWait ? `${avatarWait.code}:${avatarWait.veto ? "provider-veto" : avatarWait.retrying ? "retry-in-flight"
    : avatarWait.retryAt <= now ? "retry-overdue" : "retry-scheduled"}` : undefined;
  let paintedAt: number | null = null, publicationRefusal: string | null = null;
  if (game.status === "TARGETS_GENERATING") {
    const rows = await c.db.targetVariantAsset.findMany({ where: { variant: "A", targetInstance: { gameScene: { gameId } } },
      select: { status: true, assetId: true, judgeJson: true, updatedAt: true } });
    const reviewed = rows.length === 27 && rows.every(row => {
      if (row.status !== "GENERATED" || !row.assetId) return false;
      try {
        const receipt = JSON.parse(row.judgeJson ?? "null");
        return receipt?.reviewState === "board-review-complete" && receipt.qualityDisposition?.state === "acceptable";
      } catch { return false; }
    });
    if (reviewed) {
      paintedAt = Math.max(...rows.map(row => row.updatedAt.getTime()));
      const { productionPublicationRefusal } = await import("./image26-publication");
      publicationRefusal = await productionPublicationRefusal(c, c.db as unknown as Prisma.TransactionClient, gameId,
        { kind: "publish", ownerId: game.ownerId }, pin);
    }
  }
  let readyMail: ProductionWorldObservation["readyMail"] = null;
  if (game.status === "READY") {
    const notices = await c.db.auditLog.findMany({ where: { entityType: "Game", entityId: gameId, action: { in: NOTICE_ACTIONS } },
      select: { metaJson: true } });
    const attempts = Math.max(0, ...notices.map(row => { try { const n = JSON.parse(row.metaJson ?? "null");
      return n?.kind === "ready" && Number.isSafeInteger(n.attempts) ? n.attempts : 0; } catch { return 0; } }));
    const counter = await c.db.auditLog.findUnique({ where: { id: "aud_prmr_" + sha([gameId]).slice(0, 40) } });
    const refusals = counter ? Number(JSON.parse(counter.metaJson ?? "{}").refusals) || 0 : 0;
    readyMail = { attempts, refusals };
  }
  return { now, authorityLive: !env().QA_IMAGE26_TRIAL && productionAuthorityLive(pin, image26Runtime(c)),
    status: game.status, lastError: game.lastError, paid: !!game.paidAt, paidAt: game.paidAt?.getTime() ?? null, deleted: !!game.deletedAt,
    refunded: game.orders.some(order => order.paymentStatus === "REFUNDED" || !!order.refundedAt),
    job: job ? { status: job.status, currentStep: job.currentStep, updatedAt: job.updatedAt.getTime() } : null,
    paintedAt, publicationRefusal, providerWaitSince, providerWaitDetail,
    ledger: audit && snapshot ? { pending: audit.pendingRequestKeys.length, unknown: audit.unknownRequestKeys.length,
      conflicts: audit.conflictRequestKeys.length,
      judgeOpen: snapshot.requests.filter(r => r.scope === "judge" && (r.state === "pending" || r.state === "unknown")).length } : null,
    readyMail };
}

const OWNER_ART_PARENT_DELAY_MS = 30 * 60_000;
function ownerArtDelayDue(job: ProductionWorldObservation["job"], now: number) {
  return env().LOCAL_PATCH_OWNER_ART_CHOICE !== "off" && job?.status === "QUEUED" &&
    job.currentStep === OWNER_ART_STEP && now - job.updatedAt >= OWNER_ART_PARENT_DELAY_MS;
}

async function parentDelayRecipient(c: Container, gameId: string) {
  if (env().GENERATION_PARENT_DELAY_EMAIL !== "on" || !await productionPin(c, gameId)) return null;
  const game = await c.db.game.findFirst({
    where: { id: gameId, styleVersion: LOCAL_PATCH_STYLE, status: { in: PARENT_WAITING_STATUSES }, paidAt: { not: null },
      deletedAt: null, readyAt: null, deliveredAt: null, configJson: null },
    select: { ownerId: true, status: true, lastError: true, locale: true, owner: { select: { email: true } },
      jobs: { where: { id: "job_" + gameId }, select: { status: true, currentStep: true, updatedAt: true } },
      childProfile: { select: { ownerId: true, deletedAt: true } },
      orders: { select: { id: true, userId: true, provider: true, paymentStatus: true, paidAt: true, refundedAt: true,
        providerPaymentId: true, events: { select: { provider: true, providerEventId: true, kind: true } } } } },
  });
  const buyer = z.email().safeParse(game?.owner?.email.trim().toLowerCase());
  const sale = game?.orders.find(order => order.paymentStatus === "PAID");
  if (!game?.ownerId || !buyer.success || !game.childProfile || game.childProfile.deletedAt ||
      game.childProfile.ownerId !== game.ownerId || !sale || !productionPaidOrder(game.orders, game.ownerId) ||
      (game.locale !== "he" && game.locale !== "en")) return null;
  const job = game.jobs[0], drawing = game.status === "TARGETS_GENERATING";
  const overdue = !!sale.paidAt && parentDelayOverdue(game, sale.paidAt.getTime(), Date.now());
  const plannerStopped = drawing && job?.status === "FAILED" && QA_PLANNER_STOPS.some(step => step === job.currentStep);
  if (!overdue && !plannerStopped && (!drawing || !job || !ownerArtDelayDue({ ...job, updatedAt: job.updatedAt.getTime() }, Date.now()) ||
      !await ownerArtWaitActive(c.db, gameId, job))) return null;
  return { orderId: sale.id, ownerId: game.ownerId, email: buyer.data, locale: game.locale } as const;
}

async function sendParentDelay(c: Container, gameId: string, deadlineAt: number) {
  const recipient = await parentDelayRecipient(c, gameId);
  if (!recipient) return;
  const key = watchDigest("delay", recipient.orderId);
  await deliverWatchNotice(c, gameId, { key, mail: gameDelayedEmail(recipient.email, recipient.locale) }, deadlineAt,
    async () => {
      const current = await parentDelayRecipient(c, gameId);
      return current !== null && current.orderId === recipient.orderId && current.ownerId === recipient.ownerId &&
        current.email === recipient.email && current.locale === recipient.locale;
    }, "production-delay");
}

/** One world: open what it is held by, clear what no longer holds it. Event reasons are left as recorded. */
export async function watchProductionWorld(c: Container, gameId: string, deadlineAt = Date.now() + 20_000): Promise<{ opened: number; cleared: number }> {
  const observed = await observeProductionWorld(c, gameId);
  if (!observed) return { opened: 0, cleared: 0 };
  const holds = productionHolds(observed), rows = await holdRows(c, gameId);
  let opened = 0, cleared = 0;
  for (const hold of holds) if (await openHold(c, gameId, hold, rows)) opened++;
  for (const row of rows) if (row.action === PRODUCTION_HOLD_OPEN && !EVENT_HOLD_REASONS.has(row.meta.reason) &&
      !holds.some(hold => hold.reason === row.meta.reason) && await clearHold(c, row)) cleared++;
  if (env().GENERATION_PARENT_DELAY_EMAIL === "on" && c.email.id === "resend" && deadlineAt - Date.now() >= 4_000 &&
      (holds.some(hold => hold.reason === "planner-stop") || ownerArtDelayDue(observed.job, observed.now) ||
        observed.paidAt != null && parentDelayOverdue(observed, observed.paidAt, observed.now))) {
    await sendParentDelay(c, gameId, deadlineAt);
  }
  return { opened, cleared };
}

/** Protect the already submitted IDs before the general hold scan. */
export async function collectProductionHeldReviews(c: Container, options: { deadlineAt: number }): Promise<number> {
  if (env().APP_ENV !== "production" || env().QA_IMAGE26_TRIAL || !c.backgroundReview) return 0;
  const jobs = await c.db.generationJob.findMany({ where: { status: "FAILED", OR: [
    { currentStep: QA_PLANNER_FAULT, lastError: UNBOUND_REVIEW_LEDGER },
    { currentStep: QA_PLANNER_FAULT, lastError: { startsWith: UNSENT_PAINT_STOP } },
    { currentStep: LOCAL_PATCH_NEEDS_RELEASE, lastError: STRUCTURED_REVIEW_HOLD_26 },
  ], game: { status: "TARGETS_GENERATING", styleVersion: LOCAL_PATCH_STYLE, deletedAt: null, paidAt: { not: null },
    orders: { none: { OR: [{ paymentStatus: "REFUNDED" }, { refundedAt: { not: null } }] } },
  } }, orderBy: { gameId: "asc" }, select: { gameId: true } });
  const games = [...new Set(jobs.map(job => job.gameId))];
  if (!games.length) return 0;
  const minute = Math.floor(Date.now() / 60_000);
  const start = minute % games.length, turn = Math.floor(minute / games.length);
  let failed = 0;
  for (const gameId of [...games.slice(start), ...games.slice(0, start)]) {
    if (options.deadlineAt - Date.now() < 40_000) break;
    try {
      await collectSubmittedReviews(c, gameId, { ...options, turn, current: async () => Date.now() < options.deadlineAt });
    } catch { failed++; console.error("[production-hold] submitted review collection unavailable"); }
  }
  return failed;
}

/**
 * The minute watch: every paid, live local-patch world of a production deployment that is a production enrollment.
 * Bounded by the deadline; one world's failure never stops another's.
 */
export async function watchProductionHolds(c: Container, options: { deadlineAt: number }): Promise<{ watched: number; opened: number; cleared: number; failed: number }> {
  const outcome = { watched: 0, opened: 0, cleared: 0, failed: 0 };
  if (env().APP_ENV !== "production") return outcome;
  let cursor: string | undefined;
  for (;;) {
    if (options.deadlineAt - Date.now() < 4_000) return outcome;
    const games = await c.db.game.findMany({ where: { styleVersion: LOCAL_PATCH_STYLE, deletedAt: null, paidAt: { not: null },
      status: { notIn: ["DELIVERED", "DELETED", "REFUNDED", "CANCELLED"] } }, orderBy: { id: "asc" }, take: PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: { id: true } });
    for (const { id } of games) {
      if (options.deadlineAt - Date.now() < 4_000) return outcome;
      try {
        const result = await watchProductionWorld(c, id, options.deadlineAt);
        outcome.watched++; outcome.opened += result.opened; outcome.cleared += result.cleared;
      } catch { outcome.failed++; console.error("[production-hold] world watch unavailable"); }
    }
    if (games.length < PAGE) break;
    cursor = games.at(-1)!.id;
  }
  // A world that finished (delivered, refunded, deleted) is no longer held by what the watch saw.
  const stale = await c.db.auditLog.findMany({ where: { action: PRODUCTION_HOLD_OPEN, entityType: "Game" }, select: { id: true, entityId: true, metaJson: true }, take: 200 });
  for (const row of stale) {
    if (Date.now() >= options.deadlineAt) return outcome;
    const meta = metaOf(row.metaJson);
    if (!meta) continue;
    const game = await c.db.game.findUnique({ where: { id: row.entityId }, select: { status: true, deletedAt: true } });
    const gone = !game || !!game.deletedAt || game.status === "DELETED";
    // A failed deletion is held until a deletion succeeds; anything else until the world finished.
    if (EVENT_HOLD_REASONS.has(meta.reason) ? !gone : !gone && !["DELIVERED", "REFUNDED", "CANCELLED"].includes(game!.status)) continue;
    if (await clearHold(c, { id: row.id, metaJson: row.metaJson, meta })) outcome.cleared++;
  }
  return outcome;
}

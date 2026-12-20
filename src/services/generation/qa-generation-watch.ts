import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { QA_ACTIVE_GAME_STATES, qaGenerationIncident } from '@/domain/generation/qa-generation-watch';
import { auditWorldBudget } from '@/domain/generation/world-budget';
import { spendAllowedFor, verifiedRetryOrder } from '@/domain/spend-policy';
import { alertRecipients } from '@/domain/team-notices';
import { retainedPurchaseKeysFor } from '@/infra/db/prisma-retained-purchase-store';
import { PrismaWorldBudgetStore } from '@/infra/db/prisma-world-budget-store';
import { env, spendGuard } from '@/lib/env';
import type { Container } from '../container';
import { escapeHtml } from '../email/html';
import { gameDelayedEmail } from '../email/templates';
import { image26EnrollmentOf, image26Selection, image26TrialGameIds, permittedSyntheticSource } from './image26-enrollment';
import { parkedHoldSha256 } from './lean-review-recovery-pin';
import { deliverWatchNotice, watchDigest, type QaWatchMessage } from './qa-watch-notice';

export const QA_WATCH_SERVICE_ACTION = 'generation:qa-service-required/v1';
type WatchOptions = { deadlineAt: number; current?: () => Promise<boolean> };
const mailbox = z.email();

function configured(c: Container) {
  const e = env();
  return e.APP_ENV === 'qa' && e.QA_WIZARD_MOCK === 'off' && e.QA_IMAGE26_TRIAL &&
    e.GENERATION_PROVIDER === 'openai' && e.PAYMENT_PROVIDER === 'mock' && e.EMAIL_PROVIDER === 'resend' &&
    c.payment.id === 'mock' && c.email.id === 'resend' && c.storage.id === 'db';
}

// Read only timestamps of settled, retained purchases. A fresh claim, poll,
// documented zero refusal, unknown bill or backoff must not reset the clock.
async function receipts(c: Container, gameId: string) {
  const worldId = gameId + ':board-wizard';
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(c.db).read(worldId);
  if (!ledger || ledger.snapshot.worldId !== worldId) return null;
  const audit = auditWorldBudget(ledger.snapshot, 6_000_000);
  const settled = ledger.snapshot.requests.filter(r => r.state === 'settled' && r.evidence.amountMicroUsd > 0)
    .map(r => r.requestKey);
  const latest = settled.length && await c.db.fileBlob.findFirst({
    where: { key: { in: retainedPurchaseKeysFor(worldId, settled) } },
    orderBy: { createdAt: 'desc' }, select: { createdAt: true },
  });
  return { at: latest ? latest.createdAt.getTime() : 0, unknown: audit.unknownRequestKeys.length,
    pending: audit.pendingRequestKeys.length, remainingMicroUsd: audit.remainingMicroUsd };
}

async function paidOwner(c: Container, gameId: string) {
  if (!configured(c)) return null;
  const game = await c.db.game.findUnique({ where: { id: gameId }, select: {
    status: true, ownerId: true, paidAt: true, deliveredAt: true, deletedAt: true, readyAt: true, locale: true,
    styleVersion: true, searchLevel: true, owner: { select: { email: true } },
    childProfile: { select: { id: true, deletedAt: true, ownerId: true, identityAssetId: true, originalPhotoAssetId: true } },
    orders: { select: { id: true, userId: true, provider: true, providerPaymentId: true, paymentStatus: true, paidAt: true, refundedAt: true,
      events: { select: { kind: true, providerEventId: true, provider: true } } } },
    jobs: { where: { id: 'job_' + gameId }, select: { id: true, status: true, currentStep: true, updatedAt: true, lastError: true } },
    scenes: { select: { sceneSlug: true, sceneVersion: true } },
  } });
  const child = game?.childProfile, email = game?.owner?.email.trim().toLowerCase();
  const order = game?.orders[0];
  if (!game?.ownerId || !game.paidAt || game.deletedAt || game.readyAt || game.deliveredAt ||
      game.styleVersion !== 'local-patch-world-v1' || !QA_ACTIVE_GAME_STATES.some(status => status === game.status) ||
      !child?.originalPhotoAssetId || child.deletedAt || child.ownerId !== game.ownerId ||
      !email || !mailbox.safeParse(email).success || !spendAllowedFor(spendGuard(), email) ||
      !order?.paidAt || !verifiedRetryOrder(game.orders, game.ownerId, 'mock') ||
      (game.locale !== 'he' && game.locale !== 'en')) return null;
  const paidAt = Math.max(game.paidAt.getTime(), order.paidAt.getTime());
  const authority = watchDigest(gameId, env().QA_IMAGE26_TRIAL, order.id, game.ownerId, email, game.locale, child.id,
    child.originalPhotoAssetId, paidAt, order.events.find(event => event.kind === 'PAID')?.providerEventId);
  return { game, child, email, order, paidAt, authority };
}

async function incident(c: Container, gameId: string) {
  const bound = await paidOwner(c, gameId);
  if (!bound) return null;
  const { game, child, email, order, paidAt, authority } = bound;
  const pin = await image26EnrollmentOf(c.db, gameId);
  if (!pin || pin.trial !== env().QA_IMAGE26_TRIAL) return null;
  const selection = image26Selection(game.scenes, game.searchLevel);
  if (selection.world !== pin.world || selection.level !== pin.level) return null;
  const [ledger, rows] = await Promise.all([
    // Missing accounting evidence must never hide an otherwise visible stop.
    receipts(c, gameId).catch(() => null),
    c.db.targetVariantAsset.findMany({ where: { targetInstance: { gameScene: { gameId } }, variant: 'A', assetId: { not: null } },
      select: { updatedAt: true, status: true, assetId: true } }),
  ]);
  const assetIds = [child.identityAssetId, ...rows.map(r => r.assetId)].filter((id): id is string => !!id);
  const newest = assetIds.length && await c.db.asset.findFirst({
    where: { id: { in: assetIds }, ownerId: game.ownerId, deletedAt: null, status: 'READY' },
    orderBy: { createdAt: 'desc' }, select: { createdAt: true },
  });
  const progress = Math.max(paidAt, ledger?.at ?? 0, newest ? newest.createdAt.getTime() : 0,
    ...rows.filter(r => r.status === 'APPROVED').map(r => r.updatedAt.getTime()));
  const job = game.jobs[0];
  const concern = qaGenerationIncident({ gameStatus: game.status, job, lastProgressAt: progress, now: Date.now() });
  if (!concern) return null;
  // A new parked job is a new incident. A stale running job is keyed by
  // its last output, never by an ever-changing lease or attempt counter.
  const episode = watchDigest(order.id, concern.kind, job?.status === 'FAILED' ? parkedHoldSha256(job) : progress);
  if (!child.originalPhotoAssetId) return null;
  const original = await c.db.asset.findFirst({ where: { id: child.originalPhotoAssetId, deletedAt: null, ownerId: game.ownerId,
    type: 'ORIGINAL_PHOTO', visibility: 'PRIVATE', status: 'READY' }, select: { storagePath: true } });
  if (!original || !permittedSyntheticSource(await c.storage.get(original.storagePath))) return null;
  return { gameId, episode, concern, authority, orderId: order.id, email, locale: game.locale as 'he' | 'en',
    progress, approved: rows.filter(r => r.status === 'APPROVED').length, ledger };
}
type Incident = NonNullable<Awaited<ReturnType<typeof incident>>>;

function messages(c: Container, issue: Incident): QaWatchMessage[] {
  const subject = '[Find Me QA] ' + issue.concern.kind + ' · ' + issue.gameId;
  const action = issue.concern.kind === 'NO_PATH'
    ? 'Order service must resolve the paid order. Do not retry spending or request approval from the family.'
    : 'Generation operations should inspect the job and outstanding provider receipts.';
  const orderPath = '/admin/orders/' + encodeURIComponent(issue.gameId);
  const text = [subject, action, 'Incident ' + issue.episode.slice(0, 16),
    c.appUrl === 'https://qa.findmeworlds.com' ? c.appUrl + orderPath : orderPath].join('\n\n');
  const result: QaWatchMessage[] = alertRecipients({ alertEmails: c.alertEmails }).filter(to => mailbox.safeParse(to).success)
    .map(to => ({ key: watchDigest('operator', issue.episode, to),
      mail: { tag: 'admin-alert', to, subject, text, html: '<p>' + escapeHtml(text).replaceAll('\n\n', '</p><p>') + '</p>' } }));
  if (issue.concern.notifyOwner) result.push({ key: watchDigest('delay', issue.orderId),
    mail: gameDelayedEmail(issue.email, issue.locale) });
  return result;
}

/** One independently actionable, order-bound service item. The trial never
 * refunds, changes status, spends money or assumes the family can fix a hold. */
async function requireService(c: Container, issue: Incident) {
  const id = 'aud_qaservice_' + issue.episode;
  const existing = await c.db.auditLog.findUnique({ where: { id } });
  if (existing) {
    if (existing.action !== QA_WATCH_SERVICE_ACTION || existing.actorType !== 'SYSTEM' || existing.actorId !== null ||
        existing.entityType !== 'Game' || existing.entityId !== issue.gameId) throw Error('QA_WATCH_CONFLICT');
    return;
  }
  try {
    await c.db.auditLog.create({ data: { id, actorType: 'SYSTEM', actorId: null, action: QA_WATCH_SERVICE_ACTION,
      entityType: 'Game', entityId: issue.gameId, metaJson: JSON.stringify({
        orderId: issue.orderId, owner: issue.concern.owner, code: issue.concern.kind, episode: issue.episode,
        lastProgressAt: issue.progress, approved: issue.approved, unknown: issue.ledger?.unknown ?? null,
        pending: issue.ledger?.pending ?? null, remainingMicroUsd: issue.ledger?.remainingMicroUsd ?? null,
      }) } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
  }
}

/** The minute cron calls this even without an active scheduler lease. It
 * observes only this trial's sealed seats, independently of generation
 * discovery or budget admission. One broken game cannot suppress another. */
export async function watchQaTrial(c: Container, options: WatchOptions) {
  if (!configured(c) || !Number.isFinite(options.deadlineAt)) return { sent: 0, failed: 1 };
  const trial = env().QA_IMAGE26_TRIAL;
  const current = async () => options.deadlineAt > Date.now() && trial === env().QA_IMAGE26_TRIAL &&
    (!options.current || await options.current());
  let sent = 0, failed = 0;
  if (!await current()) return { sent, failed };
  const operators = alertRecipients({ alertEmails: c.alertEmails });
  if (!operators.length || operators.some(address => !mailbox.safeParse(address).success)) failed++;
  const ids = await image26TrialGameIds(c.db);
  await Promise.all(ids.map(async gameId => {
    try {
      const issue = await incident(c, gameId);
      if (!issue || !await current()) return;
      await requireService(c, issue);
      const items = messages(c, issue);
      // The operator and the owner can claim their own notices concurrently.
      // Do not overtake a pending authority check for this order (e.g. while
      // it observes a refund). Re-read for each recipient. No mail transport
      // and no other game waits in this queue.
      let checking = Promise.resolve();
      const authorized = async (item: QaWatchMessage) => {
        if (!await current()) return false;
        const latest = await incident(c, gameId);
        return !!latest && latest.authority === issue.authority && latest.episode === issue.episode &&
          messages(c, latest).some(candidate => candidate.key === item.key && candidate.mail.to === item.mail.to) &&
          await current() && (await paidOwner(c, gameId))?.authority === issue.authority;
      };
      const outcomes = await Promise.allSettled(items.map(item => deliverWatchNotice(c, gameId, item, options.deadlineAt, () => {
        const decision = checking.then(() => authorized(item));
        checking = decision.then(() => undefined, () => undefined);
        return decision;
      })));
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected' || outcome.value === 'failed') failed++;
        else if (outcome.value === 'sent') sent++;
      }
    } catch { failed++; }
  }));
  return { sent, failed };
}

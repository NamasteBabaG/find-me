import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { QA_ACTIVE_GAME_STATES, QA_AVATAR_CAPACITY_EXPIRED, qaAvatarCapacityDeadline, qaGenerationIncident, qaPaidAt } from '@/domain/generation/qa-generation-watch';
import { PROVIDER_CAPACITY_NOTICE_MS } from '@/domain/generation/production-hold';
import { spendAllowedFor, verifiedRetryOrder } from '@/domain/spend-policy';
import { alertRecipients } from '@/domain/team-notices';
import { retryDatabaseWrite } from '@/infra/db/retry-write-conflict';
import { env, spendGuard } from '@/lib/env';
import type { Container } from '../container';
import { escapeHtml } from '../email/html';
import { gameDelayedEmail } from '../email/templates';
import { image26EnrollmentOf, image26Selection, image26TrialGameIds, permittedSyntheticSource } from './image26-enrollment';
import { deliverWatchNotice, watchDigest, type QaWatchMessage } from './qa-watch-notice';
import { qaTrialProgress, qaTrialStopReason, stopQaTrial } from './qa-trial-stop';
import { ownerArtWaitActive } from './owner-art-choice-record';
import { providerCapacitySince } from './provider-capacity-watch';
import { qaWorkerOutageSince } from './qa-progress-waits';

export const QA_WATCH_SERVICE_ACTION = 'generation:qa-service-required/v1';
type WatchOptions = { deadlineAt: number; current?: () => Promise<boolean> };
const mailbox = z.email();
const WORKER_OUTAGE_NOTICE_MS = 5 * 60_000;

function configured(c: Container) {
  const e = env();
  return e.APP_ENV === 'qa' && e.QA_WIZARD_MOCK === 'off' && e.QA_IMAGE26_TRIAL &&
    e.GENERATION_PROVIDER === 'openai' && e.PAYMENT_PROVIDER === 'mock' && e.EMAIL_PROVIDER === 'resend' &&
    c.payment.id === 'mock' && c.email.id === 'resend' && c.storage.id === 'db';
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
  const paidAt = qaPaidAt(game.paidAt, order.paidAt, Date.now());
  if (paidAt === null) return null;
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
  let selection;
  try { selection = image26Selection(game.scenes, game.searchLevel); } catch { selection = null; }
  const validWorld = selection?.world === pin.world && selection.level === pin.level;
  // The seal and payment are valid but a damaged selection cannot be
  // serviced automatically. Escalate to operations without mailing the owner.
  if (!validWorld) await stopQaTrial(c.db, pin.trial, { kind: 'FAULT', gameId });
  const job = game.jobs[0];
  const ownerWaiting = await ownerArtWaitActive(c.db, gameId, job);
  const { progress, approved, ledger, identityApproved, waits, avatarCapacity } =
    await qaTrialProgress(c.db, gameId, child.ownerId!, paidAt, true);
  let observed = ownerWaiting ? null
    : qaGenerationIncident({ gameStatus: game.status, job, lastProgressAt: progress, now: Date.now(), waits,
    avatarCapacityUntil: avatarCapacity?.waiting ? qaAvatarCapacityDeadline(avatarCapacity.waiting.since) : null,
    avatarResumeUntil: avatarCapacity?.resumeUntil });
  // A pre-dispatch guard can close the seat before either notifier wakes
  // up. A late provider result or a lease change cannot cancel that alert.
  if (observed?.kind === 'STALLED' && env().LOCAL_PATCH_OWNER_ART_CHOICE !== 'off') {
    const latestJob = await c.db.generationJob.findUnique({ where: { id: 'job_' + gameId },
      select: { status: true, currentStep: true } });
    if (await ownerArtWaitActive(c.db, gameId, latestJob)) observed = null;
    else {
      const fresh = await qaTrialProgress(c.db, gameId, child.ownerId!, paidAt, true);
      observed = qaGenerationIncident({ gameStatus: game.status, job: latestJob ?? undefined, lastProgressAt: fresh.progress,
        now: Date.now(), waits: fresh.waits,
        avatarCapacityUntil: fresh.avatarCapacity?.waiting ? qaAvatarCapacityDeadline(fresh.avatarCapacity.waiting.since) : null,
        avatarResumeUntil: fresh.avatarCapacity?.resumeUntil });
    }
  }
  if (observed) await stopQaTrial(c.db, pin.trial, { kind: observed.kind, gameId });
  const kind = await qaTrialStopReason(c.db, pin.trial, gameId) ?? await qaTrialStopReason(c.db, pin.trial);
  if (!kind) return null;
  const concern = { kind, notifyOwner: validWorld && kind !== QA_AVATAR_CAPACITY_EXPIRED,
    owner: kind === 'NO_PATH' ? 'order-service' : 'generation-operations' };
  // A frozen trial never reopens a seat. Use one incident across retries
  // and both clocks, even if the job subsequently enters a different state.
  const episode = watchDigest(order.id, pin.trial, 'closed');
  if (!child.originalPhotoAssetId) return null;
  const original = await c.db.asset.findFirst({ where: { id: child.originalPhotoAssetId, deletedAt: null, ownerId: game.ownerId,
    type: 'ORIGINAL_PHOTO', visibility: 'PRIVATE', status: 'READY' }, select: { storagePath: true } });
  if (!original || !permittedSyntheticSource(await c.storage.get(original.storagePath))) return null;
  return { gameId, episode, concern, authority, orderId: order.id, trial: pin.trial, email, locale: game.locale as 'he' | 'en',
    progress, approved, ledger, identityApproved };
}
type Incident = NonNullable<Awaited<ReturnType<typeof incident>>>;

function messages(c: Container, issue: Incident): QaWatchMessage[] {
  if (issue.concern.kind === QA_AVATAR_CAPACITY_EXPIRED) return providerWaitMessages(c, issue.gameId, issue.trial, true);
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
    await retryDatabaseWrite(() => c.db.auditLog.create({ data: { id, actorType: 'SYSTEM', actorId: null, action: QA_WATCH_SERVICE_ACTION,
      entityType: 'Game', entityId: issue.gameId, metaJson: JSON.stringify({
        orderId: issue.orderId, owner: issue.concern.owner, code: issue.concern.kind, episode: issue.episode,
        lastProgressAt: issue.progress, identityApproved: issue.identityApproved, approved: issue.approved,
        unknown: issue.ledger?.unknown ?? null,
        pending: issue.ledger?.pending ?? null, remainingMicroUsd: issue.ledger?.remainingMicroUsd ?? null,
      }) } }));
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
  }
}

function providerWaitMessages(c: Container, gameId: string, trial: string, avatar: boolean): QaWatchMessage[] {
  const subject = '[Find Me QA] Provider capacity wait · ' + gameId;
  const text = avatar ? 'The identity stage is delayed by a verified provider capacity refusal. Inspect the job for its next eligible time.'
    : 'The game is still queued after an authenticated provider capacity refusal.';
  return alertRecipients({ alertEmails: c.alertEmails }).filter(to => mailbox.safeParse(to).success).map(to => ({
    key: watchDigest('provider-capacity', gameId, trial, to), mail: {
      tag: 'admin-alert', to, subject, text, html: '<p>' + escapeHtml(text) + '</p>',
    },
  }));
}

/** The early provider notice and the later QA authority expiry use the same operator delivery. */
async function providerWaitNotice(c: Container, gameId: string, deadlineAt: number, current: () => Promise<boolean>) {
  const bound = await paidOwner(c, gameId), trial = env().QA_IMAGE26_TRIAL;
  if (!trial || !bound || Date.now() - bound.paidAt < PROVIDER_CAPACITY_NOTICE_MS ||
      !['AVATAR_GENERATING', 'TARGETS_GENERATING'].includes(bound.game.status) || bound.game.jobs[0]?.status === 'FAILED' ||
      (await image26EnrollmentOf(c.db, gameId))?.trial !== trial) return [];
  const avatar = bound.game.status === 'AVATAR_GENERATING';
  const since = await providerCapacitySince(c.db, gameId, avatar);
  if (since === null || Date.now() - since < PROVIDER_CAPACITY_NOTICE_MS) return [];
  return Promise.allSettled(providerWaitMessages(c, gameId, trial, avatar).map(item =>
    deliverWatchNotice(c, gameId, item, deadlineAt, async () => await current() &&
      (await paidOwner(c, gameId))?.authority === bound.authority && trial === env().QA_IMAGE26_TRIAL &&
      await providerCapacitySince(c.db, gameId, avatar) === since &&
      alertRecipients({ alertEmails: c.alertEmails }).includes(item.mail.to))));
}

async function workerOutageNotice(c: Container, gameId: string, deadlineAt: number, current: () => Promise<boolean>) {
  const since = await qaWorkerOutageSince(c.db, Date.now());
  if (since === null || Date.now() - since < WORKER_OUTAGE_NOTICE_MS) return [];
  const bound = await paidOwner(c, gameId), trial = env().QA_IMAGE26_TRIAL;
  if (!trial || !bound || !['PAID', 'AVATAR_GENERATING', 'TARGETS_GENERATING', 'SCENES_COMPOSING'].includes(bound.game.status) ||
      (await image26EnrollmentOf(c.db, gameId))?.trial !== trial || await ownerArtWaitActive(c.db, gameId, bound.game.jobs[0])) return [];
  const text = 'The independent QA worker is unavailable. The paid game is queued. Maintenance can collect submitted reviews and use saved artwork while work awaits a worker.';
  const subject = '[Find Me QA] Worker unavailable · ' + gameId;
  const messages: QaWatchMessage[] = alertRecipients({ alertEmails: c.alertEmails }).filter(to => mailbox.safeParse(to).success)
    .map(to => ({ key: watchDigest('worker-outage', gameId, trial, since, to), mail: {
      tag: 'admin-alert', to, subject, text, html: '<p>' + escapeHtml(text) + '</p>',
    } }));
  return Promise.allSettled(messages.map(item => deliverWatchNotice(c, gameId, item, deadlineAt, async () => await current() &&
    (await paidOwner(c, gameId))?.authority === bound.authority && trial === env().QA_IMAGE26_TRIAL &&
    await qaWorkerOutageSince(c.db, Date.now()) === since && alertRecipients({ alertEmails: c.alertEmails }).includes(item.mail.to))));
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
      if (!await current()) return;
      if (!issue) {
        const capacity = await providerWaitNotice(c, gameId, options.deadlineAt, current);
        const outage = env().QA_WORKER_SETTLEMENT === 'v1' ? await workerOutageNotice(c, gameId, options.deadlineAt, current) : [];
        for (const outcome of [...capacity, ...outage]) {
          if (outcome.status === 'rejected' || outcome.value === 'failed') failed++;
          else if (outcome.value === 'sent') sent++;
        }
        return;
      }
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

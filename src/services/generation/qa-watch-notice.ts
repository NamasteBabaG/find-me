import { retryDatabaseWrite } from '@/infra/db/retry-write-conflict';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { EmailMessage } from '@/infra/email/types';
import type { Container } from '../container';

const PENDING = 'generation:qa-watch-pending/v1';
const SENT = 'generation:qa-watch-sent/v1';
const RECONCILE = 'generation:qa-watch-reconcile/v1';
const LEASE_MS = 60_000;
// Same conservative transport replay window as the ready-mail outbox.
const RETRY_WINDOW_MS = 23 * 60 * 60_000;
const MAX_ATTEMPTS = 5;
const schema = z.strictObject({
  payloadSha256: z.string().regex(/^[a-f0-9]{64}$/),
  attempts: z.number().int().min(0).max(MAX_ATTEMPTS),
  firstAttemptAt: z.number().int().positive().nullable(),
  retryAt: z.number().int().nonnegative(),
});
export const watchDigest = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');

export type QaWatchMessage = {
  /** Owner key is per order. Operator key is per incident and recipient. */
  key: string;
  mail: EmailMessage;
};

type Delivery = 'sent' | 'skipped' | 'failed';

/** One durable intent per logical recipient, shared by the web clock and the
 * worker. The immutable payload is reconstructed locally. No address or text
 * is stored. A missing receipt cannot establish that a send did not happen. */
export async function deliverWatchNotice(c: Container, gameId: string, message: QaWatchMessage, deadlineAt: number,
    stillAuthorized: () => Promise<boolean>): Promise<Delivery> {
  if (deadlineAt - Date.now() < 4_000) return 'failed';
  const saveNotice = (args: Prisma.AuditLogUpdateManyArgs, until?: number) =>
    retryDatabaseWrite(() => c.db.auditLog.updateMany(args), { deadlineAt: until });
  const id = 'aud_qawatch_' + message.key;
  const identity = { id, actorType: 'SYSTEM', actorId: null, entityType: 'Game', entityId: gameId };
  const mail = { ...message.mail, idempotencyKey: id };
  const payloadSha256 = watchDigest(mail);
  const init = JSON.stringify({ payloadSha256, attempts: 0, firstAttemptAt: null, retryAt: 0 });
  let row = await c.db.auditLog.findUnique({ where: { id } });
  if (!row) {
    try {
      row = await retryDatabaseWrite(() => c.db.auditLog.create({ data: { ...identity, action: PENDING, metaJson: init } }), { deadlineAt });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      row = await c.db.auditLog.findUniqueOrThrow({ where: { id } });
    }
  }
  if (row.actorType !== identity.actorType || row.actorId !== null || row.entityType !== identity.entityType ||
      row.entityId !== gameId) return 'failed';
  if (row.action === SENT) return 'skipped';
  if (row.action !== PENDING) return 'failed';
  const prior = schema.parse(JSON.parse(row.metaJson ?? 'null'));
  const now = Date.now(), pending = { ...identity, action: PENDING, metaJson: row.metaJson };
  if (prior.retryAt > now) return 'skipped';
  if (prior.payloadSha256 !== payloadSha256 || prior.attempts >= MAX_ATTEMPTS ||
      (prior.firstAttemptAt !== null && (prior.firstAttemptAt > now || now - prior.firstAttemptAt >= RETRY_WINDOW_MS)) ||
      (prior.attempts > 0) !== (prior.firstAttemptAt !== null)) {
    await saveNotice({ where: pending, data: { action: RECONCILE } });
    return 'failed';
  }
  const lease = { payloadSha256, attempts: prior.attempts + 1, firstAttemptAt: prior.firstAttemptAt ?? now, retryAt: now + LEASE_MS };
  const metaJson = JSON.stringify(lease);
  if ((await saveNotice({ where: pending, data: { metaJson } }, deadlineAt)).count !== 1) return 'skipped';
  // The adopter of a dead worker's lease must independently pass the same
  // checks. Only this lease may acknowledge a send, including a late reply.
  const dispatchUntil = Math.min(deadlineAt, lease.retryAt, lease.firstAttemptAt + RETRY_WINDOW_MS);
  const authorized = await stillAuthorized().catch(() => false);
  if (!authorized || dispatchUntil - Date.now() < 4_000) {
    // This code path cannot have reached send. Return only our own claim.
    // Keep the cooldown so a stale claimant cannot recreate the same lease,
    // and retain all earlier, potentially ambiguous transport attempts.
    await saveNotice({ where: { ...pending, metaJson }, data: {
      metaJson: JSON.stringify({ ...prior, retryAt: lease.retryAt }),
    } });
    return 'failed';
  }
  try {
    const receipt = await c.email.send(mail, { deadlineAt: dispatchUntil - 3_000 });
    if (!receipt?.id?.trim()) return 'failed';
    const result = await saveNotice({ where: { ...pending, metaJson }, data: {
      action: SENT, metaJson: JSON.stringify({ ...lease, retryAt: 0, receiptSha256: watchDigest(receipt.id) }),
    } });
    return result.count === 1 ? 'sent' : 'failed';
  } catch {
    // Leave the lease in place. Retry the same envelope and provider key
    // only after expiry. Ambiguous responses never mint a second key.
    return 'failed';
  }
}

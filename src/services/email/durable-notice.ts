import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { retryDatabaseWrite } from "@/infra/db/retry-write-conflict";
import type { EmailMessage } from "@/infra/email/types";
import type { Container } from "../container";

const LEASE_MS = 60_000;
// Allow reconciliation before the email provider's 24-hour idempotency window ends.
const RETRY_WINDOW_MS = 23 * 60 * 60_000;
// Only buyer receipts get the long retry schedule. Urgent notices keep their existing timing.
const RECEIPT_DELAYS_MIN = [1, 5, 15, 60, 180, 360, 720] as const;
const NOTICE_MAX_ATTEMPTS = 5;
const schema = z.strictObject({
  payloadSha256: z.string().regex(/^[a-f0-9]{64}$/),
  attempts: z.number().int().min(0).max(RECEIPT_DELAYS_MIN.length + 1),
  firstAttemptAt: z.number().int().positive().nullable(),
  retryAt: z.number().int().nonnegative(),
});
export const noticeDigest = (...values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");

type NoticeAddress = { id: string; entityType: "Game" | "Order"; entityId: string };
type Actions = { pending: string; sent: string; reconcile: string };
type Delivery = "sent" | "already-sent" | "deferred" | "retry" | "reconcile";

/** Claim a single logical send. An adopter uses the same provider key and body. Store hashes of the payload and receipt. */
export async function deliverDurableNotice(c: Container, address: NoticeAddress, actions: Actions, input: EmailMessage,
    deadlineAt: number, stillAuthorized: () => Promise<boolean>): Promise<Delivery> {
  if (deadlineAt - Date.now() < 4_000) return "retry";
  const saveNotice = (args: Prisma.AuditLogUpdateManyArgs, until?: number) =>
    retryDatabaseWrite(() => c.db.auditLog.updateMany(args), { deadlineAt: until });
  const identity = { ...address, actorType: "SYSTEM", actorId: null };
  const mail = { ...input, idempotencyKey: address.id };
  const payloadSha256 = noticeDigest(mail);
  const init = JSON.stringify({ payloadSha256, attempts: 0, firstAttemptAt: null, retryAt: 0 });
  let row = await c.db.auditLog.findUnique({ where: { id: address.id } });
  if (!row) {
    try {
      row = await retryDatabaseWrite(() => c.db.auditLog.create({ data: { ...identity, action: actions.pending, metaJson: init } }), { deadlineAt });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      row = await c.db.auditLog.findUniqueOrThrow({ where: { id: address.id } });
    }
  }
  if (row.actorType !== identity.actorType || row.actorId !== null || row.entityType !== identity.entityType ||
      row.entityId !== identity.entityId) return "reconcile";
  if (row.action === actions.sent) return "already-sent";
  if (row.action !== actions.pending) return "reconcile";
  const prior = schema.parse(JSON.parse(row.metaJson ?? "null"));
  const now = Date.now(), pending = { ...identity, action: actions.pending, metaJson: row.metaJson };
  const receipt = input.tag === "payment-receipt";
  const maxAttempts = receipt ? RECEIPT_DELAYS_MIN.length + 1 : NOTICE_MAX_ATTEMPTS;
  if (prior.retryAt > now) return "deferred";
  if (prior.payloadSha256 !== payloadSha256 || prior.attempts >= maxAttempts ||
      (prior.firstAttemptAt !== null && (prior.firstAttemptAt > now || now - prior.firstAttemptAt >= RETRY_WINDOW_MS)) ||
      (prior.attempts > 0) !== (prior.firstAttemptAt !== null)) {
    await saveNotice({ where: pending, data: { action: actions.reconcile } });
    return "reconcile";
  }
  const firstAttemptAt = prior.firstAttemptAt ?? now;
  const delay = receipt ? (RECEIPT_DELAYS_MIN[prior.attempts] ?? 1) * 60_000 : LEASE_MS;
  const lease = { payloadSha256, attempts: prior.attempts + 1, firstAttemptAt,
    retryAt: Math.min(now + delay, firstAttemptAt + RETRY_WINDOW_MS) };
  const metaJson = JSON.stringify(lease);
  if ((await saveNotice({ where: pending, data: { metaJson } }, deadlineAt)).count !== 1) return "deferred";
  const dispatchUntil = Math.min(deadlineAt, now + LEASE_MS, lease.retryAt, lease.firstAttemptAt + RETRY_WINDOW_MS);
  const authorized = await stillAuthorized().catch(() => false);
  if (!authorized || dispatchUntil - Date.now() < 4_000) {
    // This lease could not dispatch. Keep any earlier, potentially ambiguous transport attempts.
    await saveNotice({ where: { ...pending, metaJson }, data: {
      metaJson: JSON.stringify({ ...prior, retryAt: now + LEASE_MS }),
    } });
    return "retry";
  }
  try {
    const receipt = await c.email.send(mail, { deadlineAt: dispatchUntil - 3_000 });
    if (!receipt?.id?.trim()) return "retry";
    const result = await saveNotice({ where: { ...pending, metaJson }, data: {
      action: actions.sent, metaJson: JSON.stringify({ ...lease, retryAt: 0, receiptSha256: noticeDigest(receipt.id) }),
    } });
    return result.count === 1 ? "sent" : "retry";
  } catch {
    // Another worker can retry this envelope when the lease expires. An ambiguous result never mints another key.
    return "retry";
  }
}

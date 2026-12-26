import type { AuditLog, Prisma } from "@prisma/client";
import { z } from "zod";
import { isCurrency, isPackageTier, PACKAGES } from "@/domain/package";
import { allNoticeRecipients } from "@/domain/team-notices";
import { isLocale, pick } from "@/i18n/config";
import { retryDatabaseWrite } from "@/infra/db/retry-write-conflict";
import { receiptOrderId, receiptPath } from "@/lib/receipt-url";
import type { Container } from "./container";
import { deliverDurableNotice, noticeDigest } from "./email/durable-notice";
import { escapeHtml } from "./email/html";
import { paymentReceiptEmail } from "./email/payment-receipt";
import { OWNER_ART_STEP } from "./generation/owner-art-choice-record";
import { findSettledReceiptOrder, lookupSettledReceipt, paymentReceiptsEnabled, receiptChargeDigest,
  type SettledReceiptOrder } from "./payment-receipt-order";
import { worldsOwned } from "./world-catalog.service";

const QUEUED = "payment:receipt-queued/v1";
const CLOSED = "payment:receipt-closed/v1";
const LOOKUP_RETRY_MS = 5 * 60_000;
const DOCUMENT_ALERT_AFTER_MS = 60 * 60_000;
const LOOKUP_WINDOW_MS = 24 * 60 * 60_000;
const PAGE = 40;
const ACTIVE_DRAWING = ["AVATAR_GENERATING", "TARGETS_GENERATING", "SCENES_COMPOSING", "QA_PENDING"];
const mailActions = { pending: "payment:receipt-mail-pending/v1", sent: "payment:receipt-mail-sent/v1",
  reconcile: "payment:receipt-mail-reconcile/v1" };
const alertActions = { pending: "payment:receipt-alert-pending/v1", sent: "payment:receipt-alert-sent/v1",
  reconcile: "payment:receipt-alert-reconcile/v1" };

const base = { chargeSha256: z.string().regex(/^[a-f0-9]{64}$/) };
const lookup = z.strictObject({ ...base, phase: z.literal("lookup"), nextAt: z.int().nonnegative(),
  lastLookup: z.enum(["pending", "failed"]).nullable() });
const sending = z.strictObject({ ...base, phase: z.literal("sending"),
  locale: z.enum(["he", "en"]), worldTitle: z.string().min(1), gameReady: z.boolean() });
const alerting = z.strictObject({ ...base, phase: z.literal("alerting"),
  reason: z.enum(["document-not-issued", "lookup-failed", "order-details-unavailable", "delivery-unconfirmed"]) });
const state = z.discriminatedUnion("phase", [lookup, sending, alerting]);
type ReceiptState = z.infer<typeof state>;
type ReceiptAlertReason = z.infer<typeof alerting>["reason"];
type ReceiptLookupStatus = z.infer<typeof lookup>["lastLookup"];
const documentReason = (lastLookup: ReceiptLookupStatus) =>
  lastLookup === "pending" ? "document-not-issued" : "lookup-failed";

/** The first verified paid transition and its notification intent commit together. No provider call here. */
export async function queuePaymentReceipt(c: Pick<Container, "payment" | "email">,
    tx: Pick<Prisma.TransactionClient, "auditLog">, order: { id: string; userId: string; provider: string }, transactionId: string) {
  if (!paymentReceiptsEnabled() || !receiptOrderId(order.id) || order.provider !== "payplus" || c.payment.id !== "payplus" || !c.payment.lookupReceipt || c.email.id !== "resend") return;
  const id = "aud_payment_receipt_" + noticeDigest(order.id);
  const initial: ReceiptState = { phase: "lookup", chargeSha256: receiptChargeDigest(order.userId, transactionId), nextAt: 0, lastLookup: null };
  await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    id, actorType: "SYSTEM", actorId: null, entityType: "Order", entityId: order.id, action: QUEUED, metaJson: JSON.stringify(initial),
  } });
}

async function change(c: Container, row: AuditLog, next: ReceiptState | { result: string }, action = QUEUED) {
  const metaJson = JSON.stringify(next);
  const saved = await retryDatabaseWrite(() => c.db.auditLog.updateMany({ where: { id: row.id,
    actorType: "SYSTEM", actorId: null, entityType: "Order", entityId: row.entityId, action: QUEUED, metaJson: row.metaJson },
    data: { action, metaJson } }));
  return saved.count === 1 ? { ...row, metaJson, action } : null;
}

async function receiptPresentation(c: Container, order: SettledReceiptOrder) {
  const game = await c.db.game.findUnique({ where: { id: order.gameId }, select: { locale: true, status: true,
    readyAt: true, deliveredAt: true, deletedAt: true, scenes: { select: { sceneSlug: true } },
    jobs: { where: { id: "job_" + order.gameId }, select: { status: true, currentStep: true } },
  } });
  if (!game) return null;
  const locale = isLocale(game.locale) ? game.locale : "en";
  const names = worldsOwned(game.scenes.map(scene => scene.sceneSlug)).map(world => pick(world.name, locale));
  const worldTitle = names.length ? names.join(", ") : isPackageTier(order.packageTier) ? pick(PACKAGES[order.packageTier].name, locale) : null;
  if (!worldTitle) return null;
  const job = game.jobs[0];
  const drawing = ACTIVE_DRAWING.includes(game.status) && job && ["QUEUED", "RUNNING"].includes(job.status) &&
    job.currentStep !== OWNER_ART_STEP && !game.readyAt && !game.deliveredAt && !game.deletedAt;
  return { locale, worldTitle, gameReady: !drawing };
}

async function buyerAddress(c: Container, userId: string) {
  const user = await c.db.user.findUnique({ where: { id: userId }, select: { email: true } });
  const email = z.email().safeParse(user?.email.trim().toLowerCase());
  return email.success ? email.data : null;
}

const sameCharge = async (c: Container, order: SettledReceiptOrder) =>
  (await findSettledReceiptOrder(c, order.id, order.userId))?.chargeSha256 === order.chargeSha256;

async function deliverReceiptAlert(c: Container, order: SettledReceiptOrder, reason: ReceiptAlertReason, deadlineAt: number) {
  const recipients = allNoticeRecipients(c);
  // Pending documents and provider failures can alternate. A one-hour document alert keeps the same body on every retry.
  const detail = reason === "document-not-issued" || reason === "lookup-failed" ? "document-unavailable-after-one-hour" : reason;
  const summary = `PayPlus receipt requires attention. Order ${order.id} (${detail}).`;
  let allSettled = true;
  for (const to of recipients) {
    const id = "aud_receipt_alert_" + noticeDigest(order.id, to, detail);
    const result = await deliverDurableNotice(c, { id, entityType: "Order", entityId: order.id }, alertActions,
      { to, subject: "Payment receipt requires attention", text: summary, html: `<p>${escapeHtml(summary)}</p>`, tag: "admin-alert" },
      deadlineAt, async () => allNoticeRecipients(c).includes(to) && await sameCharge(c, order));
    if (result === "retry" || result === "deferred") allSettled = false;
    if (result === "reconcile") console.warn("[payment-receipt] team alert could not be confirmed");
  }
  return allSettled;
}

async function closeAfterAlert(c: Container, row: AuditLog, order: SettledReceiptOrder, reason: ReceiptAlertReason, deadlineAt: number) {
  if (!await deliverReceiptAlert(c, order, reason, deadlineAt)) return;
  if (await change(c, row, { result: reason }, CLOSED) && !allNoticeRecipients(c).length) {
    console.warn("[payment-receipt] team recipient missing");
  }
}

async function advanceReceipt(c: Container, row: AuditLog, deadlineAt: number) {
  const read = state.safeParse(JSON.parse(row.metaJson ?? "null"));
  if (!read.success || row.id !== "aud_payment_receipt_" + noticeDigest(row.entityId)) throw Error("Invalid receipt intent");
  let current = read.data;
  const order = await findSettledReceiptOrder(c, row.entityId);
  if (!order || order.chargeSha256 !== current.chargeSha256) {
    await change(c, row, { result: "ineligible" }, CLOSED);
    return;
  }
  const requireReview = async (reason: ReceiptAlertReason) => {
    const next = { phase: "alerting" as const, chargeSha256: order.chargeSha256, reason };
    const saved = await change(c, row, next);
    if (saved) await closeAfterAlert(c, saved, order, reason, deadlineAt);
  };
  if (current.phase === "lookup") {
    const expires = +order.paidAt + LOOKUP_WINDOW_MS;
    const warnIfLate = async (lastLookup: ReceiptLookupStatus) => {
      if (Date.now() >= +order.paidAt + DOCUMENT_ALERT_AFTER_MS) {
        await deliverReceiptAlert(c, order, documentReason(lastLookup), deadlineAt);
      }
    };
    if (Date.now() >= expires) return requireReview(documentReason(current.lastLookup));
    if (Date.now() < current.nextAt) return warnIfLate(current.lastLookup);
    const lease = { ...current, nextAt: Math.min(expires, Date.now() + LOOKUP_RETRY_MS) };
    const claimed = await change(c, row, lease);
    if (!claimed) return;
    row = claimed;
    const result = await lookupSettledReceipt(c, order, deadlineAt - 4_000);
    if (result.state !== "available") {
      if (await change(c, row, { ...lease, lastLookup: result.state })) await warnIfLate(result.state);
      return;
    }
    const view = await receiptPresentation(c, order);
    if (!view) return requireReview("order-details-unavailable");
    current = { phase: "sending", chargeSha256: order.chargeSha256, ...view };
    const saved = await change(c, row, current);
    if (!saved) return;
    row = saved;
  }
  if (current.phase === "alerting") return closeAfterAlert(c, row, order, current.reason, deadlineAt);
  const to = await buyerAddress(c, order.userId);
  if (!to || !isCurrency(order.currency) || !Number.isSafeInteger(order.amountAgorot) || order.amountAgorot <= 0)
    return requireReview("order-details-unavailable");
  const id = "aud_receipt_mail_" + noticeDigest(order.id);
  const message = paymentReceiptEmail({ to, locale: current.locale, worldTitle: current.worldTitle, gameReady: current.gameReady,
    orderId: order.id, paidAt: order.paidAt, amountMinor: order.amountAgorot, currency: order.currency,
    receiptLink: new URL(receiptPath(order.id), c.appUrl).href, idempotencyKey: id });
  const result = await deliverDurableNotice(c, { id, entityType: "Order", entityId: order.id }, mailActions,
    message, deadlineAt, async () => await sameCharge(c, order) && (await buyerAddress(c, order.userId)) === to);
  if (result === "sent" || result === "already-sent") await change(c, row, { result: "sent" }, CLOSED);
  if (result === "reconcile") await requireReview("delivery-unconfirmed");
}

export async function sweepPaymentReceipts(c: Container, options: { deadlineAt: number }) {
  if (!paymentReceiptsEnabled() || c.payment.id !== "payplus" || !c.payment.lookupReceipt || c.email.id !== "resend") return;
  let after: string | undefined, failed = false;
  while (options.deadlineAt - Date.now() >= 8_000) {
    const rows: AuditLog[] = await c.db.auditLog.findMany({ where: { actorType: "SYSTEM", actorId: null, entityType: "Order", action: QUEUED,
      ...(after ? { id: { gt: after } } : {}) }, orderBy: { id: "asc" }, take: PAGE });
    for (const row of rows) {
      if (options.deadlineAt - Date.now() < 8_000) break;
      try { await advanceReceipt(c, row, options.deadlineAt); }
      catch { failed = true; }
    }
    if (rows.length < PAGE) break;
    after = rows.at(-1)!.id;
  }
  if (failed) throw Error("Incomplete payment receipt sweep");
}

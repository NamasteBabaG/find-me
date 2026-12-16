import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import { PayPlusProvider } from "../../infra/payment/payplus";
import { boardsFor } from "../../domain/package";
import * as catalog from "../../../content/scenes";
import { boardsOfWorlds } from "../world-catalog.service";
import { handlePaymentWebhook, startCheckout } from "../order.service";
import { checkPayPlusCharge, holdForPayPlusDashboardRefund, payPlusDashboardRefundHeld, recordPayPlusDashboardRefund } from "../payment-charge-reconciliation.service";
import { closeUnissuedPayPlusCheckout } from "../checkout-close.service";
import { runManualRefund } from "../payment-refund.service";
import type { Container } from "../container";

/**
 * The whole PayPlus money path through the real order and refund services, with PayPlus's HTTP answers mocked (Codex
 * review, 2026-12-02): checkout, one signed charge delivered twice, one queued game, the admin refund, and PayPlus's
 * refund callback after it. Synthetic keys and data only; no network.
 */
vi.mock("../../lib/env", () => ({ env: () => ({ APP_ENV: "development" }), spendGuard: () => ({ appEnv: "development", realGeneration: false, testers: [] }) }));

const SECRET = "synthetic-payplus-secret";
const sign = (text: string) => createHmac("sha256", SECRET).update(text).digest("base64");
let db: PrismaClient, scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "findme-payplus-path-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  await db.user.create({ data: { id: "parent", email: "buyer@example.invalid" } });
}, 30_000);
afterAll(async () => {
  await db?.$disconnect();
  if (scratch && path.dirname(scratch) === tmpdir() && path.basename(scratch).startsWith("findme-payplus-path-")) await rm(scratch, { recursive: true, force: true });
});

async function draft(id: string, selection?: { world: string; locale: "he" | "en" }) {
  const photoId = `${id}-photo`, childId = `${id}-profile`;
  // Store the selected boards out of route order. The cover follows the catalog.
  const slugs = selection ? boardsOfWorlds([selection.world]).reverse()
    : Array.from({ length: boardsFor("ONE_WORLD") }, (_, i) => `synthetic-${i}`);
  await db.asset.create({ data: { id: photoId, ownerId: "parent", type: "ORIGINAL_PHOTO", visibility: "PRIVATE", mimeType: "image/png", storagePath: `private/${photoId}.png`, bytes: 1, width: 1, height: 1 } });
  await db.childProfile.create({ data: { id: childId, ownerId: "parent", displayName: "Synthetic", ageYears: 7, originalPhotoAssetId: photoId } });
  return db.game.create({ data: { id, ownerId: "parent", childProfileId: childId, packageTier: "ONE_WORLD", status: "PACKAGE_SELECTED", draftToken: `cookie-${id}`,
    locale: selection?.locale, scenes: { create: slugs.map((sceneSlug, orderIndex) => ({ id: `${id}-scene-${orderIndex}`, sceneSlug, sceneVersion: 1, orderIndex })) } } });
}

function payplus(refundAnswer: (body: Record<string, unknown>) => { status: number; json: unknown }) {
  const calls: { endpoint: string; body: Record<string, unknown> }[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const endpoint = String(url).split("/api/v1.0/").at(-1)!, body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ endpoint, body });
    if (endpoint === "PaymentPages/generateLink") return new Response(JSON.stringify({ results: { status: "success", code: 0 },
      data: { page_request_uid: "page-req-path", payment_page_link: "https://payments.payplus.co.il/page-req-path" } }), { status: 200 });
    const answer = refundAnswer(body);
    return new Response(JSON.stringify(answer.json), { status: answer.status });
  });
  const provider = new PayPlusProvider({ apiKey: "synthetic-api-key", secretKey: SECRET, paymentPageUid: "synthetic-page", environment: "live",
    callbackUrl: "https://shop.example/api/webhooks/payment", fetch: fetcher as unknown as typeof fetch });
  const c = { db, payment: provider, appUrl: "https://shop.example", analytics: { track: vi.fn() } } as unknown as Container;
  return { c, calls };
}
const callback = (orderId: string, type: "Charge" | "Refund", uid: string, amount = 39.9, session: string | null = "page-req-path") => JSON.stringify({ transaction_type: type,
  transaction: { uid, ...(session === null ? {} : { payment_request_uid: session }), status_code: "000", amount, currency: "ILS", more_info: orderId },
  data: { card_information: { four_digits: "9844", card_holder_name: "Synthetic Parent" } } });

describe("the PayPlus money path, end to end through the services", () => {
  it.each([
    { locale: "he", world: "journey", currency: "ILS", amount: 39.9, name: "איפה אני? — מסביב לעולם", thumb: "/scenes/newyork/refresh-20260907/thumb.webp" },
    { locale: "en", world: "kingdom", currency: "USD", amount: 14.9, name: "Find Me Worlds — The Enchanted Kingdom", thumb: "/scenes/castlegate/refresh-20260907/thumb.webp" },
    { locale: "he", world: "kingdom", currency: "USD", amount: 14.9, name: "איפה אני? — ממלכת הקסם", thumb: null },
    { locale: "en", world: "journey", currency: "ILS", amount: 39.9, name: "Find Me Worlds — Around the World", thumb: null },
  ] as const)("sends the exact generateLink body for $world in $locale", async ({ locale, world, currency, amount, name, thumb }) => {
    const game = await draft(`page-${world}-${locale}`, { world, locale });
    const buyer = await db.user.findUniqueOrThrow({ where: { id: game.ownerId! } });
    const { c, calls } = payplus(() => { throw Error("Unexpected payment call"); });
    const findScene = catalog.findScene;
    const missing = !thumb && vi.spyOn(catalog, "findScene").mockImplementation((slug, version) => {
      const scene = findScene(slug, version);
      return scene && { ...scene, art: { ...scene.art, thumbnail: "" } };
    });
    try {
      expect(await startCheckout(c, { gameId: game.id, email: buyer.email, currency,
        access: { userId: buyer.id, draftToken: game.draftToken } })).toMatchObject({ ok: true });
    } finally {
      if (missing) missing.mockRestore();
    }
    const order = await db.order.findFirstOrThrow({ where: { gameId: game.id } });
    if (thumb) expect(existsSync(path.join("public", thumb))).toBe(true);
    const redirect = (target: string) => `https://shop.example/api/payments/return/${Buffer.from(target).toString("base64url")}`;
    // Only the item name, optional image and hide flag differ from b3a6c504.
    expect(calls).toStrictEqual([{ endpoint: "PaymentPages/generateLink", body: {
      payment_page_uid: "synthetic-page", amount, currency_code: currency, charge_method: 1,
      sendEmailApproval: false, sendEmailFailure: false, more_info: order.id,
      customer: { customer_name: buyer.email, email: buyer.email },
      items: [{ name, ...(thumb ? { image_url: `https://shop.example${thumb}` } : {}), quantity: 1, price: amount, vat_type: 2 }],
      hide_payments_field: true,
      refURL_success: redirect(`/creating/${game.id}`),
      refURL_failure: redirect(`/checkout?draft=${game.id}&declined=1`),
      refURL_cancel: redirect(`/checkout?draft=${game.id}&cancelled=1`),
      refURL_callback: "https://shop.example/api/webhooks/payment", send_failure_callback: false, language_code: locale,
    } }]);
  });

  it("charges once, queues one game, survives a replay, and refunds once from the refund answer", async () => {
    const game = await draft("path-full");
    const { c, calls } = payplus(body => ({ status: 200, json: { results: { status: "success", code: 0 },
      data: { transaction: { uid: "trx-refund-path", status_code: "000", amount: body.amount } } } }));

    // Checkout: one hosted page, VAT-exempt, for the list price, against our order id.
    const started = await startCheckout(c, { gameId: game.id, email: "buyer@example.invalid", currency: "ILS", access: { userId: "parent", draftToken: game.draftToken } });
    expect(started).toMatchObject({ ok: true, checkoutUrl: "https://payments.payplus.co.il/page-req-path" });
    const order = await db.order.findFirstOrThrow({ where: { gameId: game.id } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toMatchObject({ amount: 39.9, currency_code: "ILS", more_info: order.id, items: [{ price: 39.9, vat_type: 2 }] });

    // The signed charge, delivered twice: one PAID, one queued game, one analytics event.
    const paid = callback(order.id, "Charge", "trx-charge-path");
    expect(await handlePaymentWebhook(c, paid, { hash: sign(paid) })).toMatchObject({ status: 200 });
    expect(await handlePaymentWebhook(c, paid, { hash: sign(paid) })).toMatchObject({ status: 200 });
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ paymentStatus: "PAID", providerPaymentId: "trx-charge-path" });
    expect((await db.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("PAID");
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    expect(vi.mocked(c.analytics.track).mock.calls.filter(([name]) => name === "payment_completed")).toHaveLength(1);
    // An unsigned copy changes nothing.
    expect(await handlePaymentWebhook(c, paid, {})).toMatchObject({ status: 400 });

    // The admin refund: one call, by the charge's transaction, for the full amount; the order closes from the answer.
    expect(await runManualRefund(c, order.id, { type: "ADMIN", id: "parent" } as never)).toMatchObject({ ok: true });
    const refundCalls = calls.filter(call => call.endpoint === "Transactions/RefundByTransactionUID");
    expect(refundCalls).toEqual([{ endpoint: "Transactions/RefundByTransactionUID", body: { transaction_uid: "trx-charge-path", amount: 39.9 } }]);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("REFUNDED");

    // PayPlus's refund callback names the refund's own transaction: recorded, acknowledged, no second change.
    const refunded = callback(order.id, "Refund", "trx-refund-path");
    expect(await handlePaymentWebhook(c, refunded, { hash: sign(refunded) })).toMatchObject({ status: 200 });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("REFUNDED");
    // A second refund request sends nothing.
    expect(await runManualRefund(c, order.id, { type: "ADMIN", id: "parent" } as never)).toMatchObject({ ok: false });
    expect(calls.filter(call => call.endpoint === "Transactions/RefundByTransactionUID")).toHaveLength(1);
  });

  it("finds a missing charge read-only and queues only on the signed callback for the saved session", async () => {
    const game = await draft("path-missing-charge");
    const { c, calls } = payplus(body => ({ status: 200, json: { results: { status: "success", code: 0 }, data: [{ transaction: {
      transaction_uid: "trx-missing", transaction_type: "Charge", transaction_is_cancelled: false,
      status_code: "000", more_info: body.more_info, amount: 39.9, currency: "ILS",
    } }] } }));
    expect(await startCheckout(c, { gameId: game.id, email: "buyer@example.invalid", currency: "ILS", access: { userId: "parent", draftToken: game.draftToken } })).toMatchObject({ ok: true });
    const order = await db.order.findFirstOrThrow({ where: { gameId: game.id } });
    expect(await checkPayPlusCharge(c, { gameId: "another-game", orderId: order.id })).toBe("not-pending");
    expect(await checkPayPlusCharge(c, { gameId: game.id, orderId: order.id })).toBe("matching-charge");
    expect(calls.slice(1)).toEqual([{ endpoint: "Transactions/View", body: { more_info: order.id } }]);
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toEqual(order);
    expect((await db.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("CHECKOUT_PENDING");
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);

    // Another session's charge that PayPlus's own view does not show as this order's one charge settles nothing.
    for (const session of ["", "another-checkout"]) {
      const unrelated = callback(order.id, "Charge", "trx-unrelated", order.amountAgorot / 100, session);
      expect(await handlePaymentWebhook(c, unrelated, { hash: sign(unrelated) })).toEqual({ status: 400, body: "checkout session mismatch" });
    }
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
    expect(await db.auditLog.findFirst({ where: { entityId: order.id, action: "payment:checkout-session-mismatch" }, orderBy: { createdAt: "desc" } }))
      .toMatchObject({ metaJson: expect.stringContaining('"confirmedByProvider":false') });
    const signedRecovery = callback(order.id, "Charge", "trx-missing");
    expect(await handlePaymentWebhook(c, signedRecovery, { hash: sign(signedRecovery) })).toEqual({ status: 200, body: "ok" });
    expect(await handlePaymentWebhook(c, signedRecovery, { hash: sign(signedRecovery) })).toEqual({ status: 200, body: "duplicate event ignored" });
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ paymentStatus: "PAID", providerPaymentId: "trx-missing" });
    expect((await db.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("PAID");
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    expect(await checkPayPlusCharge(c, { gameId: game.id, orderId: order.id })).toBe("not-pending");
    expect(await holdForPayPlusDashboardRefund(c, { gameId: game.id, orderId: order.id }, "synthetic-admin")).toBe(false);
    // One checkout, the admin's lookup, and one confirming lookup per mismatched callback; the matching one asks nothing.
    expect(calls.map(call => call.endpoint)).toEqual(["PaymentPages/generateLink", "Transactions/View", "Transactions/View", "Transactions/View"]);
  });

  it.each([
    { label: "different", session: "payment-request-not-the-page-request" },
    { label: "missing", session: null },
  ])("settles a signed charge with a $label session reference only when PayPlus confirms the exact charge", async ({ label, session }) => {
    let viewAvailable = false;
    const game = await draft(`path-session-confirmed-${label}`);
    const chargeUid = `trx-confirmed-${label}`;
    const { c, calls } = payplus(body => viewAvailable
      ? { status: 200, json: { results: { status: "success", code: 0 }, data: [{ transaction: { transaction_uid: chargeUid, transaction_type: "Charge",
        transaction_is_cancelled: false, status_code: "000", more_info: body.more_info, amount: 39.9, currency: "ILS" } }] } }
      : { status: 503, json: { results: { status: "error" } } });
    expect(await startCheckout(c, { gameId: game.id, email: "buyer@example.invalid", currency: "ILS", access: { userId: "parent", draftToken: game.draftToken } })).toMatchObject({ ok: true });
    const order = await db.order.findFirstOrThrow({ where: { gameId: game.id } });
    const real = callback(order.id, "Charge", chargeUid, 39.9, session);

    expect(await handlePaymentWebhook(c, real, { hash: sign(real) })).toEqual({ status: 503, body: "checkout charge verification pending" });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("PENDING");
    expect((await db.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("CHECKOUT_PENDING");
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
    const pending = await db.auditLog.findFirstOrThrow({ where: { entityId: order.id, action: "payment:checkout-session-verification-pending" } });
    expect(JSON.parse(pending.metaJson!)).toMatchObject({ providerEvidence: "unavailable" });
    expect(pending.metaJson).not.toMatch(/payment-request-not-the-page-request|page-req-path/);

    viewAvailable = true;
    expect(await handlePaymentWebhook(c, real, { hash: sign(real) })).toEqual({ status: 200, body: "ok" });
    expect(await handlePaymentWebhook(c, real, { hash: sign(real) })).toEqual({ status: 200, body: "duplicate event ignored" });
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ paymentStatus: "PAID", providerPaymentId: chargeUid });
    expect((await db.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("PAID");
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    const confirmed = await db.auditLog.findFirstOrThrow({ where: { entityId: order.id, action: "payment:checkout-session-confirmed-by-provider" } });
    expect(JSON.parse(confirmed.metaJson!)).toMatchObject({ providerEvidence: "matching-charge",
      callbackSessionFingerprint: session ? expect.stringMatching(/^[a-f0-9]{16}$/) : null,
      storedSessionFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
      transactionKeys: ["amount", "currency", "more_info", ...(session ? ["payment_request_uid"] : []), "status_code", "uid"] });
    // Buyer, card and checkout page data stay out of the audit and event log.
    expect(confirmed.metaJson).not.toMatch(/9844|Synthetic Parent|payment-request-not-the-page-request|page-req-path/);
    expect((await db.paymentEvent.findFirstOrThrow({ where: { orderId: order.id } })).payloadJson)
      .not.toMatch(/9844|Synthetic Parent|payment-request-not-the-page-request|page-req-path/);
    expect(calls.map(call => call.endpoint)).toEqual(["PaymentPages/generateLink", "Transactions/View", "Transactions/View"]);
  });

  it("holds an unresolved checkout for a dashboard refund, preserving a late callback without granting generation", async () => {
    const game = await draft("path-dashboard-refund");
    const { c, calls } = payplus(() => { throw new Error("Only the initial checkout should call PayPlus"); });
    const input = { gameId: game.id, email: "buyer@example.invalid", currency: "ILS" as const, access: { userId: "parent", draftToken: game.draftToken } };
    expect(await startCheckout(c, input)).toMatchObject({ ok: true });
    const order = await db.order.findFirstOrThrow({ where: { gameId: game.id } });
    const reference = { gameId: game.id, orderId: order.id };
    expect(await holdForPayPlusDashboardRefund(c, { ...reference, gameId: "another-game" }, "synthetic-admin")).toBe(false);
    expect(await holdForPayPlusDashboardRefund(c, reference, "synthetic-admin")).toBe(true);
    expect(await holdForPayPlusDashboardRefund(c, reference, "synthetic-admin")).toBe(true);
    expect(await payPlusDashboardRefundHeld(db, order.id)).toBe(true);
    expect(await startCheckout(c, input)).toMatchObject({ ok: false, code: "CHECKOUT_IN_PROGRESS" });
    const paid = callback(order.id, "Charge", "trx-held-dashboard-refund");
    expect(await handlePaymentWebhook(c, paid, { hash: sign(paid) })).toEqual({ status: 200, body: "payment held for dashboard refund" });
    expect(await handlePaymentWebhook(c, paid, { hash: sign(paid) })).toEqual({ status: 200, body: "duplicate event ignored" });
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toEqual(order);
    expect((await db.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe("CHECKOUT_PENDING");
    expect(await db.paymentEvent.count({ where: { orderId: order.id, kind: "PAID" } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: order.id, action: "payment:charge-held-for-refund" } })).toBe(1);
    expect(vi.mocked(c.analytics.track).mock.calls.filter(([name]) => name === "payment_completed")).toHaveLength(0);
    expect(calls.map(call => call.endpoint)).toEqual(["PaymentPages/generateLink"]);
  });

  it("closes only an unissued checkout as unpaid and allows a fresh checkout", async () => {
    const game = await draft("path-unissued");
    const { c, calls } = payplus(() => { throw new Error("Unexpected money operation"); });
    const actor = { type: "ADMIN", id: "synthetic-admin" } as const;
    const order = await db.order.create({ data: { id: "synthetic-unissued-order", gameId: game.id, userId: "parent", provider: "payplus",
      packageTier: "ONE_WORLD", currency: "ILS", amountAgorot: 3990, checkoutClaimUntil: new Date(Date.now() + 120_000) } });
    const reference = { gameId: game.id, orderId: order.id };
    expect(await closeUnissuedPayPlusCheckout(c, reference, actor)).toBe(false);
    await db.order.update({ where: { id: order.id }, data: { checkoutClaimUntil: null } });
    expect(await closeUnissuedPayPlusCheckout(c, { ...reference, gameId: "other-game" }, actor)).toBe(false);
    expect(await closeUnissuedPayPlusCheckout(c, reference, actor)).toBe(true);
    expect(await closeUnissuedPayPlusCheckout(c, reference, actor)).toBe(true);
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ paymentStatus: "CANCELLED", paidAt: null, refundedAt: null });
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
    expect(calls).toHaveLength(0);
    expect(await startCheckout(c, { gameId: game.id, email: "buyer@example.invalid", currency: "ILS",
      access: { userId: "parent", draftToken: game.draftToken } })).toMatchObject({ ok: true });
  });

  it("records a full held PayPlus void once without sending a refund or starting paint", async () => {
    const game = await draft("path-record-full-void");
    const actor = { type: "ADMIN", id: "synthetic-admin" } as const;
    let amount = 1;
    const { c, calls } = payplus(body => ({ status: 200, json: { results: { status: "success", code: 0 }, data: [{ transaction: {
      transaction_uid: "trx-cancelled", transaction_type: "Charge", transaction_is_cancelled: true, status_code: "000",
      more_info: body.more_info, amount, currency: "ILS",
    } }] } }));
    expect(await startCheckout(c, { gameId: game.id, email: "buyer@example.invalid", currency: "ILS",
      access: { userId: "parent", draftToken: game.draftToken } })).toMatchObject({ ok: true });
    const order = await db.order.findFirstOrThrow({ where: { gameId: game.id } });
    const reference = { gameId: game.id, orderId: order.id };
    expect(await closeUnissuedPayPlusCheckout(c, reference, actor)).toBe(false);
    expect(await recordPayPlusDashboardRefund(c, reference, actor)).toBe(false);
    expect(await holdForPayPlusDashboardRefund(c, reference, actor.id)).toBe(true);
    expect(await recordPayPlusDashboardRefund(c, reference, actor)).toBe(false);
    amount = 39.9;
    expect(await recordPayPlusDashboardRefund(c, reference, actor)).toBe(true);
    expect(await recordPayPlusDashboardRefund(c, reference, actor)).toBe(true);
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ paymentStatus: "REFUNDED", refundedAt: expect.any(Date) });
    expect(await db.game.findUniqueOrThrow({ where: { id: game.id } })).toMatchObject({ status: "REFUNDED" });
    expect(await db.auditLog.count({ where: { entityId: order.id, action: "payment:dashboard-refund-recorded" } })).toBe(1);
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
    expect(calls.map(call => call.endpoint)).toEqual(["PaymentPages/generateLink", "Transactions/View", "Transactions/View"]);
  });

  it("keeps the order paid and in review when the refund answer is approved but not clean (a 502, or less than asked)", async () => {
    for (const [index, answer] of ([
      { status: 502, json: { results: { status: "success" }, data: { transaction: { uid: "trx-r", status_code: "000", amount: 39.9 } } } },
      { status: 200, json: { results: { status: "success" }, data: { transaction: { uid: "trx-r", status_code: "000", amount: 1 } } } },
    ] as const).entries()) {
      const game = await draft(`path-unclean-${index}`);
      const { c, calls } = payplus(() => answer);
      expect(await startCheckout(c, { gameId: game.id, email: "buyer@example.invalid", currency: "ILS", access: { userId: "parent", draftToken: game.draftToken } })).toMatchObject({ ok: true });
      const order = await db.order.findFirstOrThrow({ where: { gameId: game.id } });
      const paid = callback(order.id, "Charge", `trx-charge-unclean-${index}`);
      expect(await handlePaymentWebhook(c, paid, { hash: sign(paid) })).toMatchObject({ status: 200 });
      expect(await runManualRefund(c, order.id, { type: "ADMIN", id: "parent" } as never)).toMatchObject({ ok: false });
      expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("PAID");
      // And nothing is sent again: the attempt waits for a person.
      await runManualRefund(c, order.id, { type: "ADMIN", id: "parent" } as never);
      expect(calls.filter(call => call.endpoint === "Transactions/RefundByTransactionUID")).toHaveLength(1);
    }
  });
});

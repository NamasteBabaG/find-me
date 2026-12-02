import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import { PayPlusProvider } from "../../infra/payment/payplus";
import { boardsFor } from "../../domain/package";
import { handlePaymentWebhook, startCheckout } from "../order.service";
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

async function draft(id: string) {
  const photoId = `${id}-photo`, childId = `${id}-profile`;
  await db.asset.create({ data: { id: photoId, ownerId: "parent", type: "ORIGINAL_PHOTO", visibility: "PRIVATE", mimeType: "image/png", storagePath: `private/${photoId}.png`, bytes: 1, width: 1, height: 1 } });
  await db.childProfile.create({ data: { id: childId, ownerId: "parent", displayName: "Synthetic", ageYears: 7, originalPhotoAssetId: photoId } });
  return db.game.create({ data: { id, ownerId: "parent", childProfileId: childId, packageTier: "ONE_WORLD", status: "PACKAGE_SELECTED", draftToken: `cookie-${id}`,
    scenes: { create: Array.from({ length: boardsFor("ONE_WORLD") }, (_, orderIndex) => ({ id: `${id}-scene-${orderIndex}`, sceneSlug: `synthetic-${orderIndex}`, sceneVersion: 1, orderIndex })) } } });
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
const callback = (orderId: string, type: "Charge" | "Refund", uid: string, amount = 39.9) => JSON.stringify({ transaction_type: type,
  transaction: { uid, payment_request_uid: "page-req-path", status_code: "000", amount, currency: "ILS", more_info: orderId },
  data: { card_information: { four_digits: "9844", card_holder_name: "Synthetic Parent" } } });

describe("the PayPlus money path, end to end through the services", () => {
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

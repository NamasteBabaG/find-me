import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import { PayPlusProvider } from "../../infra/payment/payplus";
import type { EmailMessage } from "../../infra/email/types";
import { handlePaymentWebhook } from "../order.service";
import { holdForPayPlusDashboardRefund } from "../payment-charge-reconciliation.service";
import { RETURN_CHECKS, RETURN_MIN_GAP_MS, RETURN_WINDOW_MS, checkReturnedPayment, returnCheckMarkerId } from "../payment-return-check.service";
import type { Container } from "../container";

/**
 * payment-return/v1 (Guy, 2026-12-08): in the first real purchase the parent waited on "still waiting for the payment"
 * while PayPlus's callback took its time. The waiting page now asks PayPlus's transaction view, and a single approved
 * charge of the order's amount is settled at once, as the event the callback will later repeat. Real SQLite, real
 * PayPlus adapter with its HTTP answers mocked, real admin alerts with a recording mailer. Synthetic data.
 */
vi.mock("../../lib/env", () => ({ env: () => ({ APP_ENV: "development" }), spendGuard: () => ({ appEnv: "development", realGeneration: false, testers: [] }) }));
vi.mock("../local-patch-notifications", () => ({ deliverLocalPatchNotifications: vi.fn(async () => undefined) }));
vi.mock("../admin.service", () => ({ failedSpotsForAdmin: vi.fn(async () => []), generationCostForDisplay: vi.fn(async () => null) }));

const SECRET = "synthetic-payplus-secret";
const sign = (text: string) => createHmac("sha256", SECRET).update(text).digest("base64");
let db: PrismaClient, scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "findme-payment-return-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  await db.user.create({ data: { id: "parent", email: "buyer@example.invalid" } });
}, 30_000);
afterAll(async () => {
  await db?.$disconnect();
  if (scratch && path.dirname(scratch) === tmpdir() && path.basename(scratch).startsWith("findme-payment-return-")) await rm(scratch, { recursive: true, force: true });
});
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await db.auditLog.deleteMany(); await db.fileBlob.deleteMany(); await db.paymentEvent.deleteMany(); await db.order.deleteMany();
  await db.game.deleteMany(); await db.childProfile.deleteMany();
});

type View = "charge" | "none" | "down" | "two" | "other-amount";
function world(view: () => View) {
  const views: string[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const endpoint = String(url).split("/api/v1.0/").at(-1)!, body = JSON.parse(String(init?.body ?? "{}")) as { more_info?: string };
    if (endpoint !== "Transactions/View") throw Error(`unexpected ${endpoint}`);
    views.push(body.more_info!);
    const charge = (uid: string, amount = 39.9) => ({ transaction: { transaction_uid: uid, transaction_type: "Charge", transaction_is_cancelled: false,
      status_code: "000", more_info: body.more_info, amount, currency: "ILS" } });
    const answer = view();
    if (answer === "down") return new Response(JSON.stringify({ results: { status: "error" } }), { status: 503 });
    const data = answer === "charge" ? [charge("trx-real")] : answer === "two" ? [charge("trx-a"), charge("trx-b")]
      : answer === "other-amount" ? [charge("trx-real", 1)] : [];
    return new Response(JSON.stringify({ results: { status: "success", code: 0 }, data }), { status: 200 });
  });
  const provider = new PayPlusProvider({ apiKey: "synthetic-api-key", secretKey: SECRET, paymentPageUid: "synthetic-page", environment: "live",
    callbackUrl: "https://shop.example/api/webhooks/payment", fetch: fetcher as unknown as typeof fetch });
  const mails: EmailMessage[] = [];
  const email = { id: "console", send: vi.fn(async (message: EmailMessage) => { mails.push(structuredClone(message)); return { id: `mail-${mails.length}` }; }) };
  const c = { db, payment: provider, appUrl: "https://shop.example", analytics: { track: vi.fn() }, email,
    alertEmails: ["alerts@example.invalid"], financeEmails: ["money@example.invalid"] } as unknown as Container;
  return { c, views, mails };
}

async function pendingOrder(id: string, createdAt = new Date(), status = "CHECKOUT_PENDING") {
  await db.childProfile.create({ data: { id: `${id}-child`, ownerId: "parent", displayName: "Synthname", ageYears: 7 } });
  await db.game.create({ data: { id: `${id}-game`, ownerId: "parent", childProfileId: `${id}-child`, packageTier: "ONE_WORLD", status } });
  return db.order.create({ data: { id, userId: "parent", gameId: `${id}-game`, amountAgorot: 3990, currency: "ILS", packageTier: "ONE_WORLD",
    provider: "payplus", paymentStatus: "PENDING", providerPaymentId: "page-req-stored", checkoutUrl: "https://payments.payplus.co.il/page-req-stored", createdAt } });
}
const callback = (orderId: string, session: string) => JSON.stringify({ transaction_type: "Charge",
  transaction: { uid: "trx-real", payment_request_uid: session, status_code: "000", amount: 39.9, currency: "ILS", more_info: orderId } });

describe("payment-return/v1: a parent back from the payment page is not left waiting for the callback", () => {
  it("settles the single approved charge at once, and the callback that follows is a duplicate", async () => {
    const { c, views, mails } = world(() => "charge");
    await pendingOrder("ord-ret");
    expect(await checkReturnedPayment(c, "ord-ret-game")).toBe("paid");
    const order = await db.order.findUniqueOrThrow({ where: { id: "ord-ret" } });
    expect(order).toMatchObject({ paymentStatus: "PAID", providerPaymentId: "trx-real" });
    expect(order.paidAt).not.toBeNull();
    expect((await db.game.findUniqueOrThrow({ where: { id: "ord-ret-game" } })).status).toBe("PAID");
    expect(await db.paymentEvent.findMany({ select: { providerEventId: true, kind: true } })).toEqual([{ providerEventId: "payplus:charge:trx-real", kind: "PAID" }]);
    const confirmed = await db.auditLog.findFirstOrThrow({ where: { entityId: "ord-ret", action: "payment:checkout-session-confirmed-by-provider" } });
    expect(JSON.parse(confirmed.metaJson!)).toMatchObject({ providerEvidence: "matching-charge", via: "return-view" });
    expect(views).toEqual(["ord-ret"]);
    expect(mails.filter(m => m.tag === "admin-alert")).not.toHaveLength(0);

    // PayPlus's own callback arrives later, with its usual mismatched session: acknowledged, nothing asked or moved again.
    const body = callback("ord-ret", "page-req-other");
    expect(await handlePaymentWebhook(c, body, { hash: sign(body) })).toEqual({ status: 200, body: "duplicate event ignored" });
    expect(views).toHaveLength(1);
    expect(await db.paymentEvent.count()).toBe(1);
    expect(await checkReturnedPayment(c, "ord-ret-game")).toBe("paid");
    expect(views).toHaveLength(1);
  });

  it("asks again only after a short gap, and stops after its bounded number of reads", async () => {
    const { c, views } = world(() => "none");
    await pendingOrder("ord-wait");
    const t0 = Date.now();
    expect(await checkReturnedPayment(c, "ord-wait-game", { now: t0 })).toBe("pending");
    expect(await checkReturnedPayment(c, "ord-wait-game", { now: t0 + RETURN_MIN_GAP_MS - 1 })).toBe("pending");
    expect(views).toHaveLength(1);
    for (let i = 1; i <= RETURN_CHECKS + 3; i++) await checkReturnedPayment(c, "ord-wait-game", { now: t0 + i * RETURN_MIN_GAP_MS });
    expect(views).toHaveLength(RETURN_CHECKS);
    const marker = await db.auditLog.findUniqueOrThrow({ where: { id: returnCheckMarkerId("ord-wait") } });
    expect(JSON.parse(marker.metaJson!)).toMatchObject({ version: "payment-return/v1", checks: RETURN_CHECKS, lastEvidence: "unconfirmed" });
    expect((await db.order.findUniqueOrThrow({ where: { id: "ord-wait" } })).paymentStatus).toBe("PENDING");
  });

  it("settles nothing on two charges, another amount or a provider that is down", async () => {
    let answer: View = "two";
    const { c, views } = world(() => answer);
    await pendingOrder("ord-odd");
    const t0 = Date.now();
    expect(await checkReturnedPayment(c, "ord-odd-game", { now: t0 })).toBe("pending");
    answer = "other-amount";
    expect(await checkReturnedPayment(c, "ord-odd-game", { now: t0 + RETURN_MIN_GAP_MS })).toBe("pending");
    answer = "down";
    expect(await checkReturnedPayment(c, "ord-odd-game", { now: t0 + 2 * RETURN_MIN_GAP_MS })).toBe("unavailable");
    expect(views).toHaveLength(3);
    expect((await db.order.findUniqueOrThrow({ where: { id: "ord-odd" } })).paymentStatus).toBe("PENDING");
    expect(await db.paymentEvent.count()).toBe(0);
    expect((await db.game.findUniqueOrThrow({ where: { id: "ord-odd-game" } })).status).toBe("CHECKOUT_PENDING");
  });

  it("never asks for an old checkout, a checkout held for a dashboard refund, or a world not waiting to pay", async () => {
    const { c, views } = world(() => "charge");
    await pendingOrder("ord-old", new Date(Date.now() - RETURN_WINDOW_MS - 60_000));
    expect(await checkReturnedPayment(c, "ord-old-game")).toBe("not-pending");
    await pendingOrder("ord-held");
    expect(await holdForPayPlusDashboardRefund(c, { gameId: "ord-held-game", orderId: "ord-held" }, "admin")).toBe(true);
    expect(await checkReturnedPayment(c, "ord-held-game")).toBe("not-pending");
    await pendingOrder("ord-draft", new Date(), "PACKAGE_SELECTED");
    expect(await checkReturnedPayment(c, "ord-draft-game")).toBe("not-pending");
    expect(await checkReturnedPayment(c, "no-such-game")).toBe("not-pending");
    expect(views).toEqual([]);
    expect(await db.order.count({ where: { paymentStatus: "PAID" } })).toBe(0);
  });

  it("two tabs asking at the same moment read PayPlus once", async () => {
    const { c, views } = world(() => "none");
    await pendingOrder("ord-tabs");
    const now = Date.now();
    await Promise.all([checkReturnedPayment(c, "ord-tabs-game", { now }), checkReturnedPayment(c, "ord-tabs-game", { now })]);
    expect(views).toHaveLength(1);
  });

  it("does nothing with a provider that cannot look charges up", async () => {
    const { c } = world(() => "charge");
    await pendingOrder("ord-mock");
    const mock = { ...c, payment: { id: "mock" } } as unknown as Container;
    expect(await checkReturnedPayment(mock, "ord-mock-game")).toBe("unavailable");
    expect((await db.order.findUniqueOrThrow({ where: { id: "ord-mock" } })).paymentStatus).toBe("PENDING");
  });
});

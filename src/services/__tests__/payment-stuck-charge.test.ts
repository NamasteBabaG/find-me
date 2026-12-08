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
import { CHECKS, SCAN_WINDOW_MS, alertStuckPayPlusCharges, nextCheckAgeMs } from "../payment-stuck-charge.service";
import type { Container } from "../container";

/**
 * payment-stuck/v1 (Keren, 2026-12-08): after 2026-12-07, when a parent's charge stayed unrecorded and nobody knew, the
 * team is told about a refused signed callback, and the cron asks PayPlus about orders still unpaid here. Real SQLite,
 * real PayPlus adapter with its HTTP answers mocked, real admin-alert service with a recording mailer. Synthetic data.
 */
vi.mock("../../lib/env", () => ({ env: () => ({ APP_ENV: "development" }), spendGuard: () => ({ appEnv: "development", realGeneration: false, testers: [] }) }));
vi.mock("../local-patch-notifications", () => ({ deliverLocalPatchNotifications: vi.fn(async () => undefined) }));
vi.mock("../admin.service", () => ({ failedSpotsForAdmin: vi.fn(async () => []), generationCostForDisplay: vi.fn(async () => null) }));

const SECRET = "synthetic-payplus-secret";
const sign = (text: string) => createHmac("sha256", SECRET).update(text).digest("base64");
const MIN = 60_000;
let db: PrismaClient, scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "findme-payment-stuck-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  await db.user.create({ data: { id: "parent", email: "buyer@example.invalid" } });
}, 30_000);
afterAll(async () => {
  await db?.$disconnect();
  if (scratch && path.dirname(scratch) === tmpdir() && path.basename(scratch).startsWith("findme-payment-stuck-")) await rm(scratch, { recursive: true, force: true });
});
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await db.auditLog.deleteMany(); await db.fileBlob.deleteMany(); await db.paymentEvent.deleteMany(); await db.order.deleteMany();
  await db.game.deleteMany(); await db.childProfile.deleteMany();
});

type View = "charge" | "none" | "down" | "two";
function world(view: () => View, lists: { alertEmails?: string[]; financeEmails?: string[] } = { alertEmails: ["alerts@example.invalid"], financeEmails: ["money@example.invalid"] }) {
  const views: string[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const endpoint = String(url).split("/api/v1.0/").at(-1)!, body = JSON.parse(String(init?.body ?? "{}")) as { more_info?: string };
    if (endpoint !== "Transactions/View") throw Error(`unexpected ${endpoint}`);
    views.push(body.more_info!);
    const charge = (uid: string) => ({ transaction: { transaction_uid: uid, transaction_type: "Charge", transaction_is_cancelled: false,
      status_code: "000", more_info: body.more_info, amount: 39.9, currency: "ILS" } });
    const answer = view();
    if (answer === "down") return new Response(JSON.stringify({ results: { status: "error" } }), { status: 503 });
    const data = answer === "charge" ? [charge("trx-real")] : answer === "two" ? [charge("trx-a"), charge("trx-b")] : [];
    return new Response(JSON.stringify({ results: { status: "success", code: 0 }, data }), { status: 200 });
  });
  const provider = new PayPlusProvider({ apiKey: "synthetic-api-key", secretKey: SECRET, paymentPageUid: "synthetic-page", environment: "live",
    callbackUrl: "https://shop.example/api/webhooks/payment", fetch: fetcher as unknown as typeof fetch });
  const mails: EmailMessage[] = [];
  const email = { id: "console", send: vi.fn(async (message: EmailMessage) => { mails.push(structuredClone(message)); return { id: `mail-${mails.length}` }; }) };
  const c = { db, payment: provider, appUrl: "https://shop.example", analytics: { track: vi.fn() }, email, ...lists } as unknown as Container;
  return { c, views, mails };
}

async function stuckOrder(id: string, createdAt: Date, extra: { provider?: string; paymentStatus?: string } = {}) {
  await db.childProfile.create({ data: { id: `${id}-child`, ownerId: "parent", displayName: "Synthname", ageYears: 7 } });
  await db.game.create({ data: { id: `${id}-game`, ownerId: "parent", childProfileId: `${id}-child`, packageTier: "ONE_WORLD", status: "CHECKOUT_PENDING" } });
  return db.order.create({ data: { id, userId: "parent", gameId: `${id}-game`, amountAgorot: 3990, currency: "ILS", packageTier: "ONE_WORLD",
    provider: extra.provider ?? "payplus", paymentStatus: extra.paymentStatus ?? "PENDING", providerPaymentId: "page-req-stored",
    checkoutUrl: "https://payments.payplus.co.il/page-req-stored", createdAt } });
}
const scan = (c: Container, now: number) => alertStuckPayPlusCharges(c, { deadlineAt: Date.now() + 120_000, now });
const callback = (orderId: string, session: string) => JSON.stringify({ transaction_type: "Charge",
  transaction: { uid: "trx-real", payment_request_uid: session, status_code: "000", amount: 39.9, currency: "ILS", more_info: orderId },
  data: { card_information: { four_digits: "9844", card_holder_name: "Synthetic Parent" } } });
const PRIVATE = /Synthname|buyer@example\.invalid|9844|Synthetic Parent|39\.9|page-req-stored/;

describe("payment-stuck/v1: an order unpaid here while PayPlus shows a charge", () => {
  it("asks PayPlus at 15 minutes and then doubling, and tells alerts and finance once, without personal details", async () => {
    let view: View = "none";
    const created = Date.now() - 10 * MIN, order = await stuckOrder("ord_stuck", new Date(created));
    const { c, views, mails } = world(() => view);
    expect(await scan(c, created + 14 * MIN)).toEqual({ checked: 0, alerted: 0 });
    expect(await scan(c, created + 15 * MIN)).toEqual({ checked: 1, alerted: 0 });
    expect(await scan(c, created + 29 * MIN)).toEqual({ checked: 0, alerted: 0 });
    expect(views).toEqual([order.id]);
    view = "charge";
    expect(await scan(c, created + 30 * MIN)).toEqual({ checked: 1, alerted: 1 });
    expect(mails.map(m => m.to).sort()).toEqual(["alerts@example.invalid", "money@example.invalid"]);
    for (const mail of mails) {
      expect(mail.subject).toContain(order.id);
      expect(mail.text).toContain(order.id);
      expect(mail.text).toContain("https://shop.example/admin/orders/ord_stuck-game");
      expect(`${mail.subject}\n${mail.text}\n${mail.html}`).not.toMatch(PRIVATE);
    }
    // Told once: no further question to PayPlus, no second mail.
    expect(await scan(c, created + 4 * 60 * MIN)).toEqual({ checked: 0, alerted: 0 });
    expect(views).toHaveLength(2); expect(mails).toHaveLength(2);
    // It only tells: the order, the game and the event log are untouched.
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ paymentStatus: "PENDING", paidAt: null });
    expect((await db.game.findUniqueOrThrow({ where: { id: order.gameId } })).status).toBe("CHECKOUT_PENDING");
    expect(await db.paymentEvent.count()).toBe(0);
  });

  it("asks an abandoned checkout at most eight times, all within two days, and never about an older one", async () => {
    const created = Date.now() - 3 * 24 * 60 * MIN;
    await stuckOrder("ord_abandoned", new Date(created));
    const { c, views, mails } = world(() => "none");
    for (let minute = 0; minute <= SCAN_WINDOW_MS / MIN; minute += 5) await scan(c, created + minute * MIN);
    expect(views).toHaveLength(CHECKS);
    expect(nextCheckAgeMs(CHECKS - 1)).toBeLessThanOrEqual(SCAN_WINDOW_MS);
    expect(mails).toHaveLength(0);
    await stuckOrder("ord_old", new Date(Date.now() - SCAN_WINDOW_MS - MIN));
    const late = world(() => "charge");
    expect(await scan(late.c, Date.now())).toEqual({ checked: 0, alerted: 0 });
  });

  it("tells about an answer a person must read, stays silent while PayPlus is down, and skips a checkout held for refund", async () => {
    const created = Date.now() - 20 * MIN;
    await stuckOrder("ord_two", new Date(created));
    const two = world(() => "two");
    expect(await scan(two.c, created + 15 * MIN)).toEqual({ checked: 1, alerted: 1 });
    expect(two.mails[0]?.text).toContain("דורש עין");

    await stuckOrder("ord_down", new Date(created));
    const down = world(() => "down");
    expect(await scan(down.c, created + 15 * MIN)).toMatchObject({ alerted: 0 });
    expect(down.mails).toHaveLength(0);

    const held = await stuckOrder("ord_held", new Date(created));
    const charge = world(() => "charge");
    expect(await holdForPayPlusDashboardRefund(charge.c, { gameId: held.gameId, orderId: held.id }, "synthetic-admin")).toBe(true);
    await scan(charge.c, created + 15 * MIN);
    expect(charge.views).not.toContain(held.id);
  });

  it("asks nothing for a paid order, a mock checkout, or when nobody would be told", async () => {
    const created = Date.now() - 20 * MIN;
    await stuckOrder("ord_paid", new Date(created), { paymentStatus: "PAID" });
    await stuckOrder("ord_mock", new Date(created), { provider: "mock" });
    const paid = world(() => "charge");
    await scan(paid.c, created + 15 * MIN);
    expect(paid.views).toEqual([]);
    await stuckOrder("ord_nobody", new Date(created));
    const nobody = world(() => "charge", {});
    expect(await scan(nobody.c, created + 15 * MIN)).toEqual({ checked: 0, alerted: 0 });
    expect(nobody.views).toEqual([]);
  });

  it("asks PayPlus once when two ticks overlap", async () => {
    const created = Date.now() - 20 * MIN;
    await stuckOrder("ord_race", new Date(created));
    const { c, views } = world(() => "none");
    await Promise.all([scan(c, created + 15 * MIN), scan(c, created + 15 * MIN)]);
    expect(views).toEqual(["ord_race"]);
  });
});

describe("payment-stuck/v1: a signed PayPlus charge the site refuses", () => {
  it("tells the team at once about a refusal, once per world", async () => {
    const order = await stuckOrder("ord_refused", new Date());
    const { c, mails } = world(() => "two");
    const body = callback(order.id, "another-session");
    expect(await handlePaymentWebhook(c, body, { hash: sign(body) })).toEqual({ status: 400, body: "checkout session mismatch" });
    expect(mails.map(m => m.to).sort()).toEqual(["alerts@example.invalid", "money@example.invalid"]);
    expect(mails[0]?.subject).toContain(order.id);
    expect(mails[0]?.text).toContain("400");
    for (const mail of mails) expect(`${mail.subject}\n${mail.text}\n${mail.html}`).not.toMatch(PRIVATE);
    expect(await handlePaymentWebhook(c, body, { hash: sign(body) })).toMatchObject({ status: 400 });
    expect(mails).toHaveLength(2);
  });

  it("tells about 'verification pending' only when it repeats, and nothing once the charge settles", async () => {
    const order = await stuckOrder("ord_pending", new Date());
    let view: View = "down";
    const { c, mails } = world(() => view);
    const body = callback(order.id, "another-session");
    expect(await handlePaymentWebhook(c, body, { hash: sign(body) })).toEqual({ status: 503, body: "checkout charge verification pending" });
    expect(mails).toHaveLength(0);
    expect(await handlePaymentWebhook(c, body, { hash: sign(body) })).toMatchObject({ status: 503 });
    expect(mails).toHaveLength(2);
    view = "charge";
    expect(await handlePaymentWebhook(c, body, { hash: sign(body) })).toEqual({ status: 200, body: "ok" });
    expect(mails.filter(m => m.subject.includes("נדחה"))).toHaveLength(2);
  });

  it("tells nothing about a refused unsigned callback", async () => {
    const order = await stuckOrder("ord_unsigned", new Date());
    const { c, mails } = world(() => "charge");
    const body = callback(order.id, "another-session");
    expect(await handlePaymentWebhook(c, body, { hash: sign("something else") })).toMatchObject({ status: 400 });
    expect(mails).toHaveLength(0);
  });
});

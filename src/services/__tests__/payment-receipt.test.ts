// @vitest-environment jsdom
import { createHmac } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import React, { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as openReceipt } from "@/app/api/orders/[orderId]/receipt/route";
import { GET as openMagicLink, POST as confirmMagicLink } from "@/app/auth/magic-link/route";
import { MAGIC_CONFIRM_COOKIE } from "@/app/auth/magic-link/challenge";
import MagicLinkConfirmation from "@/app/auth/magic-link/confirm/page";
import FamilyPage from "@/app/family/page";
import { requestMagicLinkAction } from "@/app/library/actions";
import ReceiptNoticePage from "@/app/receipt/page";
import type { EmailMessage } from "@/infra/email/types";
import { PayPlusProvider } from "@/infra/payment/payplus";
import type { PaymentReceiptQuery, PaymentReceiptLookup } from "@/infra/payment/types";
import { applyTestSchema } from "@/lib/test-schema";
import { SESSION_COOKIE } from "@/lib/server/session";
import { I18nProvider } from "@/i18n/client";
import { LOCALE_COOKIE } from "@/i18n/config";
import { en } from "@/i18n/dictionaries/en";
import { he } from "@/i18n/dictionaries/he";
import type { Container } from "../container";
import { createSession, destroySession } from "../auth.service";
import { handlePaymentWebhook } from "../order.service";
import { queuePaymentReceipt, sweepPaymentReceipts } from "../payment-receipt.service";
import { boardsOfWorlds } from "../world-catalog.service";

const runtime = vi.hoisted(() => ({ flag: "on", app: "production", jar: new Map<string, string>(), container: vi.fn() }));
vi.mock("@/lib/env", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/env")>(),
  env: () => ({ APP_ENV: runtime.app, PAYMENT_PROVIDER: "payplus", PAYPLUS_ENVIRONMENT: "live", PAYMENT_RECEIPT_EMAIL: runtime.flag }),
  adminEmails: () => ["other@example.invalid"],
}));
vi.mock("@/services/container", () => ({ getContainer: runtime.container }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => runtime.jar.has(name) ? { value: runtime.jar.get(name) } : undefined,
    set: (name: string, value: string) => runtime.jar.set(name, value), delete: (name: string) => runtime.jar.delete(name) }),
  headers: async () => new Headers({ "x-real-ip": "192.0.2.40" }),
}));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null, requireQaAccess: async () => {} }));
vi.mock("@/ui/Shell", () => ({ SiteHeader: () => null, SiteFooter: () => null, Notice: () => null }));
vi.mock("../admin-alert.service", () => ({ sendAdminAlert: vi.fn() }));

const startedAt = Date.parse("2026-12-24T22:00:00Z");
const minute = 60_000;
const ownerId = "receipt-test-owner";
const contact = "buyer@example.invalid";
const appUrl = "https://findme.example.invalid";
const providerUrl = "https://documents.payplus.co.il/synthetic/receipt.pdf?reference=receipt-fixture";
const secret = "synthetic-receipt-webhook-secret";
const queued = "payment:receipt-queued/v1";
const closed = "payment:receipt-closed/v1";
const tempBase = realpathSync(tmpdir());
let scratch: string, testUrl: string, db: PrismaClient, ctx: Container;
const read = vi.fn(async (_q: PaymentReceiptQuery): Promise<PaymentReceiptLookup> => ({ state: "available", url: providerUrl }));
const mail = vi.fn(async (_message: EmailMessage) => ({ id: "synthetic-mail-receipt" }));

beforeAll(async () => {
  scratch = mkdtempSync(path.join(tempBase, "findme-receipt-"));
  testUrl = "file:" + path.join(scratch, "test.db").replaceAll("\\", "/");
  db = new PrismaClient({ datasources: { db: { url: testUrl } } });
  await applyTestSchema(db);
});
afterAll(async () => {
  await db?.$disconnect();
  if (scratch && path.dirname(scratch) === tempBase && path.basename(scratch).startsWith("findme-receipt-")) {
    rmSync(scratch, { recursive: true, force: true });
  }
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(startedAt);
  vi.stubGlobal("React", React);
  runtime.flag = "on";
  runtime.app = "production";
  runtime.jar.clear();
  runtime.jar.set(LOCALE_COOKIE, "en");
  mail.mockReset().mockResolvedValue({ id: "synthetic-mail-receipt" });
  read.mockReset().mockResolvedValue({ state: "available", url: providerUrl });
  await db.paymentEvent.deleteMany();
  await db.auditLog.deleteMany();
  await db.order.deleteMany();
  await db.game.deleteMany();
  await db.user.deleteMany();
  await db.user.create({ data: { id: ownerId, email: contact } });
  const payment = new PayPlusProvider({ apiKey: "synthetic-receipt-api-key", secretKey: secret, paymentPageUid: "synthetic-page",
    environment: "live", callbackUrl: appUrl + "/api/webhooks/payment", fetch: async () => { throw Error("Unexpected transport"); } });
  vi.spyOn(payment, "lookupReceipt").mockImplementation(read);
  ctx = { db, payment, email: { id: "resend", send: mail }, appUrl, secret, analytics: { track: vi.fn() },
    alertEmails: ["ops@example.invalid"], adminEmails: [], financeEmails: [] } as unknown as Container;
  runtime.container.mockClear().mockReturnValue(ctx);
  runtime.jar.set(SESSION_COOKIE, (await createSession(ctx, ownerId)).sessionToken);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function seed(status = "PAID", withEvent = true) {
  const game = await db.game.create({ data: { id: "game_receipt", ownerId, locale: "en", title: "Synthetic private game title",
    status: status === "PAID" ? "TARGETS_GENERATING" : "CHECKOUT_PENDING", paidAt: status === "PAID" ? new Date() : null,
    scenes: { create: boardsOfWorlds(["kingdom"]).map((sceneSlug, index) => ({ id: `board-${index}`,
      sceneSlug, sceneVersion: 13, orderIndex: index })) },
    jobs: { create: { id: "job_game_receipt", status: "RUNNING" } },
  } });
  const order = await db.order.create({ data: { id: "ord_receipt", gameId: game.id, userId: ownerId, provider: "payplus",
    packageTier: "ONE_WORLD", currency: "ILS", amountAgorot: 2900, paymentStatus: status,
    providerPaymentId: status === "PENDING" ? "synthetic-page" : "synthetic-charge",
    paidAt: status === "PENDING" ? null : new Date(), refundedAt: status === "REFUNDED" ? new Date() : null,
    ...(withEvent && { events: { create: { id: "evt-receipt-paid", provider: "payplus", providerEventId: "payplus:charge:synthetic-charge",
      kind: "PAID", payloadJson: "{}" } } }),
  } });
  return { order, game };
}

const requests = (orderId = "ord_receipt", headers?: HeadersInit) => openReceipt(new Request(`${appUrl}/api/orders/${orderId}/receipt`, { headers }),
  { params: Promise.resolve({ orderId }) });
const browser = { Accept: "text/html,application/xhtml+xml" };

function elements(node: ReactNode) {
  const markup = document.createElement("div");
  markup.innerHTML = renderToStaticMarkup(node);
  return markup;
}

function pageUrl(location: string | null) {
  if (!location) throw Error("Expected a navigation destination");
  return new URL(location, appUrl);
}

async function noticeFor(location: string | null) {
  const url = pageUrl(location);
  expect(url.pathname).toBe("/receipt");
  return elements(await ReceiptNoticePage({ searchParams: Promise.resolve(Object.fromEntries(url.searchParams)) }));
}
const sweep = (c = ctx) => sweepPaymentReceipts(c, { deadlineAt: Date.now() + 20_000 });
const record = (order: Awaited<ReturnType<typeof seed>>["order"]) => db.$transaction(tx =>
  queuePaymentReceipt(ctx, tx, order, order.providerPaymentId!));
const signedCharge = (orderId: string) => {
  const body = JSON.stringify({ transaction_type: "Charge", transaction: { uid: "synthetic-charge", payment_request_uid: "synthetic-page",
    status_code: "000", more_info: orderId, amount: 29, currency: "ILS" } });
  return { body, hash: createHmac("sha256", secret).update(body).digest("base64") };
};

describe("owner-only receipt route", () => {
  it("returns the same not-found for another account and for an unknown order, without a receipt lookup", async () => {
    await seed();
    await db.user.create({ data: { id: "other-admin", email: "other@example.invalid" } });
    runtime.jar.set(SESSION_COOKIE, (await createSession(ctx, "other-admin")).sessionToken);
    const another = await requests();
    const unknown = await requests("ord_unknown");
    expect(another.status).toBe(404);
    expect(await another.json()).toEqual(await unknown.json());
    expect(read).not.toHaveBeenCalled();
  });

  it("uses the family sign-in return and resolves a fresh protected URL at every authorized visit", async () => {
    await seed();
    const session = runtime.jar.get(SESSION_COOKIE)!;
    runtime.jar.delete(SESSION_COOKIE);
    const signIn = await requests();
    expect(signIn.status).toBe(303);
    expect(signIn.headers.get("location")).toBe("/family?next=%2Freceipt%3Fstate%3Dopen%26order%3Dord_receipt");
    expect(read).not.toHaveBeenCalled();
    runtime.jar.set(SESSION_COOKIE, session);
    const first = await requests();
    expect(first.status).toBe(303);
    expect(first.headers.get("location")).toBe(providerUrl);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    expect(first.headers.get("referrer-policy")).toBe("no-referrer");
    read.mockResolvedValueOnce({ state: "available", url: providerUrl + "-fresh" });
    expect((await requests()).headers.get("location")).toBe(providerUrl + "-fresh");
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0]?.[0]).toMatchObject({ transactionId: "synthetic-charge", paidAt: new Date(startedAt) });
  });

  it.each([["en", en], ["he", he]] as const)("shows the localized pending, temporary and generic not-found pages in %s", async (locale, dict) => {
    await seed();
    runtime.jar.set(LOCALE_COOKIE, locale);
    read.mockResolvedValueOnce({ state: "pending" }).mockResolvedValueOnce({ state: "failed" });
    const pending = await requests("ord_receipt", browser);
    expect(pending.status).toBe(303);
    const waiting = await noticeFor(pending.headers.get("location"));
    expect(waiting.querySelector("h1")?.textContent).toBe(dict.receiptStatus["not-ready"].title);
    expect(waiting.querySelector('a.fm-btn[href="/api/orders/ord_receipt/receipt"]')?.textContent).toBe(dict.receiptStatus.retry);

    const failed = await requests("ord_receipt", browser);
    const retry = await noticeFor(failed.headers.get("location"));
    expect(retry.querySelector("h1")?.textContent).toBe(dict.receiptStatus.unavailable.title);
    expect(retry.querySelector('a.fm-btn[href="/api/orders/ord_receipt/receipt"]')).toBeTruthy();
    expect(retry.querySelector('a.fm-btn[href="/support"]')?.textContent).toBe(dict.receiptStatus.support);

    const unknown = await requests("ord_unknown", browser);
    expect(unknown.headers.get("location")).toBe("/receipt?state=not-found");
    const missing = await noticeFor(unknown.headers.get("location"));
    expect(missing.querySelector("h1")?.textContent).toBe(dict.receiptStatus["not-found"].title);
    expect(missing.querySelector('a.fm-btn[href="/support"]')).toBeTruthy();
    expect(missing.querySelector('a[href^="/api/orders/"]')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([["en", en], ["he", he]] as const)("shows refunded wording and support without a retry only to the signed-in owner in %s", async (locale, dict) => {
    const { order } = await seed("REFUNDED");
    runtime.jar.set(LOCALE_COOKIE, locale);
    const opened = await requests(order.id, browser);
    expect(opened.status).toBe(303);
    const feedback = opened.headers.get("location");
    expect(feedback).toBe("/receipt?state=unavailable&order=ord_receipt");
    const refund = await noticeFor(feedback);
    expect(refund.querySelector("h1")?.textContent).toBe(dict.receiptStatus.refunded.title);
    expect(refund.querySelector("main p")?.textContent).toBe(dict.receiptStatus.refunded.body);
    expect(refund.querySelector('a.fm-btn[href="/support"]')).toBeTruthy();
    expect(refund.querySelector('a[href^="/api/orders/"]')).toBeNull();

    await db.user.create({ data: { id: "other-admin", email: "other@example.invalid" } });
    runtime.jar.set(SESSION_COOKIE, (await createSession(ctx, "other-admin")).sessionToken);
    expect((await requests(order.id, browser)).headers.get("location")).toBe("/receipt?state=not-found");
    const forwarded = await noticeFor(feedback);
    expect(forwarded.querySelector("h1")?.textContent).toBe(dict.receiptStatus["not-found"].title);
    expect(forwarded.querySelector("main p")?.textContent).not.toBe(dict.receiptStatus.refunded.body);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([contact, "other@example.invalid"])("returns from the emailed receipt through real magic-link sign-in for %s", async loginEmail => {
    const { order } = await seed();
    await record(order);
    await sweep();
    const urlFromReceipt = mail.mock.calls[0]?.[0].text.split("\n").find(line => line.startsWith(`${appUrl}/api/orders/`));
    if (!urlFromReceipt) throw Error("Receipt email is missing its own download route");
    read.mockClear();
    runtime.jar.delete(SESSION_COOKIE);

    const initial = await openReceipt(new Request(urlFromReceipt, { headers: browser }), { params: Promise.resolve({ orderId: order.id }) });
    expect(initial.status).toBe(303);
    const login = pageUrl(initial.headers.get("location"));
    expect(login.pathname).toBe("/family");
    const next = login.searchParams.get("next")!;
    const family = await FamilyPage({ searchParams: Promise.resolve({ next }) });
    const loginForm = elements(React.createElement(I18nProvider, { locale: "en", dict: en, children: family })).querySelector("form");
    if (!loginForm) throw Error("Missing the family sign-in form");
    const form = new FormData(loginForm);
    expect(form.get("next")).toBe("/receipt?state=open&order=ord_receipt");
    form.set("email", loginEmail);
    await expect(requestMagicLinkAction(null, form)).resolves.toMatchObject({ ok: true });

    const signInMail = mail.mock.calls.find(([message]) => message.tag === "magic-link")?.[0];
    const emailBody = new DOMParser().parseFromString(signInMail?.html ?? "", "text/html");
    const link = emailBody.querySelector(`a[href^="${appUrl}/auth/magic-link?"]`)?.getAttribute("href");
    if (!link) throw Error("Missing the synthetic sign-in link");
    const opened = await openMagicLink(new Request(link));
    const confirmation = pageUrl(opened.headers.get("location"));
    expect(confirmation.pathname).toBe("/auth/magic-link/confirm");
    const challenge = opened.headers.get("set-cookie")?.match(new RegExp(`^${MAGIC_CONFIRM_COOKIE}=([^;]+)`))?.[1];
    if (!challenge) throw Error("Missing the browser-bound sign-in challenge");
    runtime.jar.set(MAGIC_CONFIRM_COOKIE, decodeURIComponent(challenge));
    expect(runtime.jar.has(SESSION_COOKIE)).toBe(false);
    const confirm = elements(await MagicLinkConfirmation({ searchParams: Promise.resolve(Object.fromEntries(confirmation.searchParams)) }));
    const confirmForm = confirm.querySelector("form");
    if (!confirmForm) throw Error("Missing the confirmation form");
    const values = new URLSearchParams();
    new FormData(confirmForm).forEach((value, key) => values.set(key, String(value)));
    const confirmed = await confirmMagicLink(new Request(new URL("/auth/magic-link", appUrl), {
      method: "POST", headers: { origin: appUrl, "content-type": "application/x-www-form-urlencoded" }, body: values.toString(),
    }));
    expect(confirmed.status).toBe(303);
    expect(confirmed.headers.get("location")).toBe(new URL(next, appUrl).href);
    expect(runtime.jar.has(SESSION_COOKIE)).toBe(true);
    expect(read).not.toHaveBeenCalled();
    // The POST terminates on our own origin. Only a fresh buyer navigation can open PayPlus.
    const landing = await noticeFor(confirmed.headers.get("location"));
    expect(read).not.toHaveBeenCalled();
    const action = landing.querySelector("main a[href^='/api/orders/']");
    if (loginEmail === contact) {
      expect(action?.textContent).toBe(en.receiptStatus.openButton);
      expect(action?.getAttribute("href")).toBe(new URL(urlFromReceipt).pathname);
      expect(action?.getAttribute("referrerpolicy")).toBe("no-referrer");
      expect((await requests(order.id, browser)).headers.get("location")).toBe(providerUrl);
      expect(read).toHaveBeenCalledOnce();
    } else {
      expect(action).toBeNull();
      expect(landing.querySelector("h1")?.textContent).toBe(en.receiptStatus["not-found"].title);
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("distinguishes pending from a failed lookup and sends no redirect when a URL violates the host policy", async () => {
    await seed();
    read.mockResolvedValueOnce({ state: "pending" }).mockRejectedValueOnce(Error("synthetic error"))
      .mockResolvedValueOnce({ state: "available", url: "https://sandbox.d.greeninvoice.co.il/synthetic/receipt" });
    const pending = await requests();
    expect(pending.status).toBe(409);
    expect(await pending.json()).toEqual({ error: "receipt-not-ready" });
    for (let attempt = 0; attempt < 2; attempt++) {
      const failed = await requests();
      expect(failed.status).toBe(503);
      expect(await failed.json()).toEqual({ error: "receipt-lookup-failed" });
      expect(failed.headers.get("location")).toBeNull();
    }
  });

  it.each(["refund", "session revocation"])("does not redirect after %s during lookup", async reason => {
    const { order } = await seed();
    read.mockImplementationOnce(async () => {
      if (reason === "refund") await db.order.update({ where: { id: order.id }, data: { paymentStatus: "REFUNDED", refundedAt: new Date() } });
      else await destroySession(ctx, runtime.jar.get(SESSION_COOKIE));
      return { state: "available", url: providerUrl };
    });
    const response = await requests();
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
  });
});

describe("receipt journal through verified payment and maintenance", () => {
  it.each(["on", "off", "qa"])("queues one intent on the signed first paid callback, mode %s", async mode => {
    const { order } = await seed("PENDING", false);
    if (mode === "qa") runtime.app = "qa";
    if (mode === "off") runtime.flag = "off";
    const { body, hash } = signedCharge(order.id);
    expect((await handlePaymentWebhook(ctx, body, {})).status).toBe(400);
    expect(await db.auditLog.count({ where: { action: queued } })).toBe(0);
    expect((await handlePaymentWebhook(ctx, body, { hash })).status).toBe(200);
    expect((await handlePaymentWebhook(ctx, body, { hash })).status).toBe(200);
    expect(await db.order.findUnique({ where: { id: order.id } })).toMatchObject({ paymentStatus: "PAID", providerPaymentId: "synthetic-charge" });
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: queued } })).toBe(mode === "on" ? 1 : 0);
    expect(read).not.toHaveBeenCalled();
    expect(mail).not.toHaveBeenCalled();
    if (mode !== "on") {
      expect((await requests()).status).toBe(404);
      expect(runtime.container).not.toHaveBeenCalled();
      await sweep();
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("recovers from an interrupted intent write by replaying the webhook without losing the order or its receipt", async () => {
    const { order } = await seed("PENDING", false);
    const { body, hash } = signedCharge(order.id);
    const brokenDb = db.$extends({ query: { auditLog: { async upsert({ args, query }) {
      if (args.create.action === queued) throw Error("synthetic receipt intent write failed");
      return query(args);
    } } } });
    await expect(handlePaymentWebhook({ ...ctx, db: brokenDb as unknown as Container["db"] }, body, { hash }))
      .rejects.toThrow("synthetic receipt intent write failed");
    expect(await db.order.findUnique({ where: { id: order.id } })).toMatchObject({ paymentStatus: "PENDING" });
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: queued } })).toBe(0);
    expect((await handlePaymentWebhook(ctx, body, { hash })).status).toBe(200);
    await sweep();
    expect(read).toHaveBeenCalledOnce();
    expect(mail.mock.calls.map(([message]) => message.tag)).toEqual(["payment-receipt"]);
  });

  it.each(["FAILED", "CANCELLED", "REFUNDED", "WRONG_TRANSACTION", "UNVERIFIED"])("suppresses both lookup and email for %s", async mode => {
    const { order } = await seed(["WRONG_TRANSACTION", "UNVERIFIED"].includes(mode) ? "PAID" : mode, mode !== "UNVERIFIED");
    await record(order);
    if (mode === "WRONG_TRANSACTION") await db.order.update({ where: { id: order.id }, data: { providerPaymentId: "different-transaction" } });
    expect((await requests()).status).toBe(404);
    await sweep();
    expect(read).not.toHaveBeenCalled();
    expect(mail).not.toHaveBeenCalled();
  });

  it("waits for the document, then sends one receipt across concurrent sweeps after delivery of the game", async () => {
    const { order, game } = await seed();
    await record(order);
    read.mockResolvedValueOnce({ state: "pending" });
    await sweep(); await sweep();
    expect(read).toHaveBeenCalledTimes(1);
    expect(mail).not.toHaveBeenCalled();
    vi.setSystemTime(startedAt + 5 * minute);
    await db.game.update({ where: { id: game.id }, data: { status: "DELIVERED", deliveredAt: new Date() } });
    await Promise.all([sweep(), sweep()]); await sweep();
    expect(read).toHaveBeenCalledTimes(2);
    const [message] = mail.mock.calls[0] ?? [];
    expect(mail).toHaveBeenCalledTimes(1);
    expect(message).toMatchObject({ to: contact, tag: "payment-receipt", idempotencyKey: expect.stringMatching(/^aud_receipt_mail_/) });
    expect(message!.text).toContain(`${appUrl}/api/orders/${order.id}/receipt`);
    expect(message!.text).not.toContain(en.email.receipt.next);
    expect(message!.text).not.toContain(game.title);
    expect(message!.html).not.toContain(providerUrl);
    const journals = await db.auditLog.findMany({ where: { entityType: "Order", entityId: order.id } });
    expect(journals.map(row => row.action)).toContain(closed);
    expect(JSON.stringify(journals)).not.toContain(providerUrl);
    expect(JSON.stringify(journals)).not.toContain(contact);
  });

  it("replays exactly the same payload and key after losing an accepted reply and opening a new database client", async () => {
    const { order, game } = await seed();
    await record(order);
    const accepted = new Map<string, EmailMessage>();
    mail.mockImplementation(async message => {
      const key = message.idempotencyKey!;
      if (!accepted.has(key)) {
        accepted.set(key, message);
        throw Error("synthetic receipt lost after acceptance");
      }
      expect(message).toEqual(accepted.get(key));
      return { id: "synthetic-mail-receipt" };
    });
    await sweep(); await sweep();
    expect(mail.mock.calls[0]?.[0].text).toContain(en.email.receipt.next);
    expect(mail).toHaveBeenCalledTimes(1);
    await db.game.update({ where: { id: game.id }, data: { status: "DELIVERED", deliveredAt: new Date() } });
    const restarted = new PrismaClient({ datasources: { db: { url: testUrl } } });
    try {
      vi.setSystemTime(startedAt + minute + 1);
      await sweep({ ...ctx, db: restarted });
      await sweep({ ...ctx, db: restarted });
    } finally { await restarted.$disconnect(); }
    expect(read).toHaveBeenCalledTimes(1);
    expect(mail).toHaveBeenCalledTimes(2);
    expect(accepted.size).toBe(1);
    expect(await db.auditLog.count({ where: { action: "payment:receipt-mail-sent/v1" } })).toBe(1);
  });

  it.each([["pending", "document-not-issued"], ["failed", "lookup-failed"]] as const)(
    "alerts at one hour even during %s backoff and keeps the 24-hour lookup window", async (lookupStatus, reason) => {
      const { order } = await seed();
      await record(order);
      read.mockResolvedValue({ state: lookupStatus });
      await sweep();
      vi.setSystemTime(startedAt + 59 * minute);
      await sweep();
      vi.setSystemTime(startedAt + 60 * minute - 1);
      await sweep();
      expect(read).toHaveBeenCalledTimes(2);
      expect(mail).not.toHaveBeenCalled();
      vi.setSystemTime(startedAt + 60 * minute);
      await Promise.all([sweep(), sweep()]); await sweep();
      expect(read).toHaveBeenCalledTimes(2);
      expect(mail).toHaveBeenCalledTimes(1);
      expect(mail.mock.calls[0]?.[0]).toMatchObject({ tag: "admin-alert", to: "ops@example.invalid",
        text: expect.stringContaining("document-unavailable-after-one-hour") });
      expect(mail.mock.calls[0]?.[0].text).not.toContain(contact);
      expect(await db.auditLog.count({ where: { action: queued } })).toBe(1);
      vi.setSystemTime(startedAt + 65 * minute);
      await sweep();
      expect(read).toHaveBeenCalledTimes(3);
      vi.setSystemTime(startedAt + 24 * 60 * minute);
      await sweep(); await sweep();
      expect(read).toHaveBeenCalledTimes(3);
      expect(mail).toHaveBeenCalledTimes(1);
      expect(await db.auditLog.findFirst({ where: { action: closed } })).toMatchObject({ metaJson: JSON.stringify({ result: reason }) });
    });

  it("keeps the first alert key across a lost reply and delivers the late receipt when it arrives", async () => {
    const { order } = await seed();
    await record(order);
    read.mockResolvedValueOnce({ state: "pending" }).mockResolvedValueOnce({ state: "failed" });
    mail.mockRejectedValueOnce(Error("synthetic team alert receipt lost"));
    vi.setSystemTime(startedAt + 60 * minute);
    await sweep();
    vi.setSystemTime(startedAt + 65 * minute);
    await sweep();
    expect(mail.mock.calls.map(([message]) => message.tag)).toEqual(["admin-alert", "admin-alert"]);
    expect(mail.mock.calls[0]![0]).toEqual(mail.mock.calls[1]![0]);
    vi.setSystemTime(startedAt + 70 * minute);
    await Promise.all([sweep(), sweep()]); await sweep();
    expect(mail.mock.calls.map(([message]) => message.tag)).toEqual(["admin-alert", "admin-alert", "payment-receipt"]);
    expect(await db.auditLog.findFirst({ where: { action: closed } })).toMatchObject({ metaJson: JSON.stringify({ result: "sent" }) });
  });

  it("rechecks payment after claiming the email, without dispatch after a refund", async () => {
    const { order } = await seed();
    await record(order);
    let refunded = false;
    const racingDb = db.$extends({ query: { auditLog: { async updateMany({ args, query }) {
      const result = await query(args);
      if (!refunded && result.count === 1 && args.where?.action === "payment:receipt-mail-pending/v1") {
        refunded = true;
        await db.order.update({ where: { id: order.id }, data: { paymentStatus: "REFUNDED", refundedAt: new Date() } });
      }
      return result;
    } } } });
    await sweep({ ...ctx, db: racingDb as unknown as Container["db"] });
    expect(refunded).toBe(true);
    expect(mail).not.toHaveBeenCalled();
    await sweep();
    expect(await db.auditLog.count({ where: { action: closed } })).toBe(1);
  });

  it("survives two hours of email outage with one envelope and one delivery", async () => {
    const { order } = await seed();
    await record(order);
    const accepted: string[] = [];
    mail.mockImplementation(async message => {
      if (Date.now() < startedAt + 120 * minute) throw Error("synthetic outage");
      accepted.push(message.idempotencyKey!);
      return { id: "ok" };
    });
    for (const minutes of [0, 1, 2, 5, 6, 15, 21, 80, 81, 120, 260]) {
      vi.setSystemTime(startedAt + minutes * minute);
      await sweep();
    }
    expect(mail).toHaveBeenCalledTimes(5);
    expect(accepted).toEqual([]);
    vi.setSystemTime(startedAt + 261 * minute);
    await Promise.all([sweep(), sweep()]);
    await sweep();
    expect(accepted).toHaveLength(1);
    expect(new Set(mail.mock.calls.map(([msg]) => msg.idempotencyKey)).size).toBe(1);
    expect(await db.auditLog.count({ where: { action: "payment:receipt-mail-sent/v1" } })).toBe(1);
  });

  it("distinguishes delayed document and unconfirmed delivery for the same order and operator", async () => {
    const { order } = await seed();
    await record(order);
    read.mockResolvedValueOnce({ state: "pending" }).mockResolvedValueOnce({ state: "pending" });
    await sweep();
    vi.setSystemTime(startedAt + 60 * minute);
    await sweep();
    mail.mockRejectedValueOnce(Error("synthetic receipt acceptance ambiguous"));
    vi.setSystemTime(startedAt + 70 * minute);
    await sweep();
    vi.setSystemTime(startedAt + 25 * 60 * minute);
    await sweep();
    await sweep();
    const alerts = mail.mock.calls.map(([msg]) => msg).filter(msg => msg.tag === "admin-alert");
    expect(alerts).toHaveLength(2);
    expect(alerts[0]!.text).toContain("document-unavailable-after-one-hour");
    expect(alerts[1]!.text).toContain("delivery-unconfirmed");
    expect(alerts[0]!.idempotencyKey).not.toEqual(alerts[1]!.idempotencyKey);
  });

  it("requests reconciliation after an ambiguous send outlives the provider's retry window", async () => {
    const { order } = await seed();
    await record(order);
    mail.mockRejectedValueOnce(Error("synthetic receipt lost after acceptance"));
    await sweep();
    vi.setSystemTime(startedAt + 24 * 60 * minute);
    await sweep(); await sweep();
    expect(mail.mock.calls.map(([message]) => message.tag)).toEqual(["payment-receipt", "admin-alert"]);
    expect(mail.mock.calls[1]?.[0].text).toContain("delivery-unconfirmed");
  });
});

import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as paymentCheck } from "@/app/api/games/[gameId]/payment-check/route";
import { POST as checkoutReturn } from "@/app/api/payments/return/[target]/route";
import { POST as webhook } from "@/app/api/webhooks/payment/route";
import { boardsFor } from "@/domain/package";
import { PayPlusProvider } from "@/infra/payment/payplus";
import { applyTestSchema } from "@/lib/test-schema";
import { SYSTEM } from "../audit.service";
import { transitionGame } from "../game-status";
import { advanceCeilingRefund, recordCeilingRefund } from "../generation/kingdom-ceiling-refund";
import { scheduledGenerationGames } from "../generation/queue";
import { startCheckout } from "../order.service";
import { holdForPayPlusDashboardRefund, recordPayPlusDashboardRefund } from "../payment-charge-reconciliation.service";
import { runManualRefund } from "../payment-refund.service";
import type { Container } from "../container";

const baseline = process.env.FINDME_FM17A_BASELINE === "1";
const fixture = vi.hoisted(() => ({
  c: null as Container | null,
  userId: "parent",
  mode: "observe",
  afterResponse: [] as Array<() => void | Promise<void>>,
  notify: vi.fn(async () => undefined),
}));
vi.mock("next/server", async importOriginal => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (work: () => void | Promise<void>) => fixture.afterResponse.push(work),
}));
vi.mock("@/services/container", () => ({ getContainer: () => fixture.c }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/server/session", () => ({
  currentUser: async () => ({ id: fixture.userId }), draftTokenFromCookie: async () => null, isAdminEmail: () => false,
}));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "development", PAYMENT_RETURN_CONFIRM: fixture.mode }),
  spendGuard: () => ({ appEnv: "development", realGeneration: false, testers: [] }) }));
vi.mock("../admin-alert.service", () => ({ sendAdminAlert: fixture.notify }));

const secret = "synthetic-payplus-observation";
const adult = { type: "ADMIN", id: "synthetic-operator" } as const;
const ok = (data: unknown) => Response.json({ results: { status: "success", code: 0 }, data });
let db: PrismaClient, scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "findme-fm17a-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replaceAll("\\", "/")}` } } });
  await applyTestSchema(db);
  await db.user.create({ data: { id: "parent", email: "parent@example.invalid" } });
}, 30_000);
beforeEach(() => {
  fixture.mode = "observe";
  fixture.userId = "parent";
  fixture.afterResponse.length = 0;
  fixture.notify.mockClear();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
afterAll(async () => {
  await db?.$disconnect();
  if (scratch && path.dirname(scratch) === tmpdir() && path.basename(scratch).startsWith("findme-fm17a-")) await rm(scratch, { recursive: true, force: true });
});

type Observation = "charge" | "refund" | "cancel" | "missing-list";
type Probe = (orderId: string) => Response | Promise<Response>;
async function checkout(name: string, observation: Observation = "charge", probe?: Probe, refundAnswer = "approved") {
  const gameId = `fm17a-${name}`, childId = `${gameId}-child`, photoId = `${gameId}-photo`;
  const page = `${gameId}-page`, charge = `${gameId}-transaction`;
  const chargeRow = (orderId: string) => ({ transaction_uid: charge, transaction_type: "Charge", type: "Charge",
    more_info: orderId, currency: "ILS", amount: 39.9, status_code: "000", transaction_is_cancelled: false });
  let orderId: string, returnUrl: URL;
  const requests: string[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const endpoint = String(url).split("/api/v1.0/").at(-1)!;
    requests.push(endpoint);
    if (endpoint === "PaymentPages/generateLink") {
      returnUrl = new URL(JSON.parse(String(init?.body)).refURL_success);
      return ok({ page_request_uid: page, payment_page_link: `https://payment.invalid/${page}` });
    }
    if (endpoint === "PaymentPages/ipn") {
      expect(JSON.parse(String(init?.body))).toEqual({ payment_request_uid: page, related_transaction: true });
      if (probe) return probe(orderId);
      return ok({ ...chargeRow(orderId), card_information: "private-synthetic-card",
        transaction_is_cancelled: observation === "cancel",
        ...(observation !== "missing-list" ? { related_transactions: observation === "refund"
          ? [{ type: "Refund", status_code: "000", original_transaction_uid: charge, customer: "private-synthetic-name" }] : [] } : {}) });
    }
    if (endpoint === "Transactions/View") {
      expect(JSON.parse(String(init?.body))).toEqual({ more_info: orderId });
      return ok([{ transaction: { ...chargeRow(orderId), transaction_is_cancelled: observation === "cancel" } }]);
    }
    if (endpoint === "Transactions/RefundByTransactionUID") {
      expect(JSON.parse(String(init?.body))).toEqual({ transaction_uid: charge, amount: 39.9 });
      if (refundAnswer === "unavailable") return new Response("{}", { status: 502 });
      if (refundAnswer === "refused") return Response.json({ results: { status: "error" } }, { status: 400 });
      return ok({ transaction: { uid: "manual-refund", status_code: "000", amount: 39.9 } });
    }
    throw new Error("Unexpected provider call");
  };
  const payment = new PayPlusProvider({ apiKey: "synthetic", secretKey: secret, paymentPageUid: "synthetic-page",
    callbackUrl: "https://shop.invalid/api/webhooks/payment", environment: "sandbox", fetch: fetcher });
  const c = { db, payment, appUrl: "https://shop.invalid", analytics: { track: vi.fn() },
    email: { send: vi.fn(async () => ({ id: "synthetic-message" })) } } as unknown as Container;
  fixture.c = c;
  await db.asset.create({ data: { id: photoId, ownerId: "parent", type: "ORIGINAL_PHOTO", visibility: "PRIVATE", mimeType: "image/png",
    storagePath: `private/${photoId}.png`, bytes: 1, width: 1, height: 1 } });
  await db.childProfile.create({ data: { id: childId, ownerId: "parent", displayName: "Synthetic", ageYears: 7, originalPhotoAssetId: photoId } });
  const game = await db.game.create({ data: { id: gameId, ownerId: "parent", childProfileId: childId, status: "PACKAGE_SELECTED",
    packageTier: "ONE_WORLD", draftToken: `draft-${gameId}`, scenes: { create: Array.from({ length: boardsFor("ONE_WORLD") },
      (_, orderIndex) => ({ id: `${gameId}-scene-${orderIndex}`, orderIndex, sceneSlug: `synthetic-${orderIndex}`, sceneVersion: 1 })) } } });
  expect(await startCheckout(c, { gameId, email: "parent@example.invalid", currency: "ILS",
    access: { userId: "parent", draftToken: game.draftToken } })).toMatchObject({ ok: true });
  const returned = await checkoutReturn(new Request(returnUrl!, { method: "POST", body: "private-synthetic-return" }),
    { params: Promise.resolve({ target: returnUrl!.pathname.split("/").at(-1)! }) });
  expect(returned.status).toBe(303);
  expect(returned.headers.get("Location")).toBe(`/creating/${gameId}`);
  orderId = (await db.order.findFirstOrThrow({ where: { gameId } })).id;
  const ref = { orderId, gameId };
  const deliver = async (type: "Charge" | "Refund", uid = charge, amount = 39.9, matchedOrder = true) => {
    const body = JSON.stringify({ transaction_type: type, transaction: { uid, status_code: "000", more_info: matchedOrder ? orderId : undefined,
      payment_request_uid: page, amount, currency: "ILS" } });
    const response = await webhook(new Request("https://shop.invalid/api/webhooks/payment", { method: "POST",
      body, headers: { hash: createHmac("sha256", secret).update(body).digest("base64") } }));
    return { status: response.status, body: await response.text() };
  };
  const check = () => paymentCheck(new Request(`https://shop.invalid/api/games/${gameId}/payment-check`, { method: "POST" }),
    { params: Promise.resolve({ gameId }) });
  const rows = () => Promise.all([db.game.findUniqueOrThrow({ where: { id: gameId } }), db.order.findUniqueOrThrow({ where: { id: orderId } }),
    db.paymentEvent.findMany({ where: { orderId }, orderBy: { providerEventId: "asc" } }),
    db.generationJob.findMany({ where: { gameId } }),
    db.auditLog.findMany({ where: { entityId: { in: [gameId, orderId] } }, orderBy: { id: "asc" } })]);
  return { c, ref, gameId, orderId, requests, deliver, check, rows };
}

async function drainObservation() {
  await Promise.all(fixture.afterResponse.splice(0).map(work => work()));
}

describe("database parity with 0fdaafb2", () => {
  it.each([
    { path: "charge-only", observation: "charge" },
    { path: "standalone-refund-callback", observation: "refund" },
    { path: "refund-callback-without-order", observation: "refund" },
    { path: "partial-refund-callback", observation: "refund" },
    { path: "matching-refund-callback", observation: "refund" },
    { path: "manual-refund", observation: "charge" },
    { path: "manual-unknown", observation: "charge" },
    { path: "manual-refused", observation: "charge" },
    { path: "record-dashboard-void", observation: "cancel" },
    { path: "generation-ceiling-refund", observation: "charge" },
  ] as const)("$path", async ({ path: refundPath, observation }) => {
    const refundAnswer = refundPath === "manual-unknown" ? "unavailable" : refundPath === "manual-refused" ? "refused" : "approved";
    const f = await checkout(refundPath, observation, undefined, refundAnswer);
    if (!baseline) {
      const before = await f.rows();
      expect((await f.check()).status).toBe(204);
      await drainObservation();
      expect(f.requests).toEqual(["PaymentPages/generateLink", "PaymentPages/ipn"]);
      expect(await f.rows()).toEqual(before);
      expect(fixture.notify).not.toHaveBeenCalled();
    }
    if (refundPath === "record-dashboard-void") {
      expect(await holdForPayPlusDashboardRefund(f.c, f.ref, adult.id)).toBe(true);
      expect(await recordPayPlusDashboardRefund(f.c, f.ref, adult)).toBe(true);
    } else {
      expect((await f.deliver("Charge")).status).toBe(200);
      expect(await f.deliver("Charge")).toEqual({ status: 200, body: "duplicate event ignored" });
      expect(await scheduledGenerationGames(f.c)).toContain(f.gameId);
      if (refundPath === "standalone-refund-callback") expect((await f.deliver("Refund", "standalone-refund")).status).toBe(200);
      if (refundPath === "refund-callback-without-order") expect((await f.deliver("Refund", "without-order", 39.9, false)).status).toBe(200);
      if (refundPath === "partial-refund-callback") expect((await f.deliver("Refund", "partial-refund", 5)).status).toBe(200);
      if (refundPath === "matching-refund-callback") expect((await f.deliver("Refund")).status).toBe(200);
      if (refundPath === "manual-refund" || refundPath === "manual-unknown" || refundPath === "manual-refused") {
        expect((await runManualRefund(f.c, f.orderId, adult)).ok).toBe(refundPath === "manual-refund");
      }
      if (refundPath === "generation-ceiling-refund") {
        await db.$transaction(async tx => {
          await transitionGame(f.c, f.gameId, "AVATAR_GENERATING", SYSTEM, undefined, tx);
          await transitionGame(f.c, f.gameId, "GENERATION_FAILED", SYSTEM, undefined, tx);
          expect(await recordCeilingRefund(tx, f.gameId)).toBe(true);
        });
        expect(await advanceCeilingRefund(f.c, f.gameId)).toBe("confirmed");
      }
    }
    const [game, order, events, jobs, audits] = await f.rows();
    expect({
      game: game.status, gamePaid: game.paidAt !== null, order: order.paymentStatus,
      paid: order.paidAt !== null, refunded: order.refundedAt !== null, amountAgorot: order.amountAgorot, currency: order.currency,
      providerReference: order.providerPaymentId?.replace(f.gameId, "game"), eventKinds: events.map(event => event.kind),
      jobCount: jobs.length, queued: (await scheduledGenerationGames(f.c)).includes(f.gameId),
      auditActions: audits.map(row => {
        const state = JSON.parse(row.metaJson ?? "{}")?.state;
        return state ? `${row.action}: ${state}` : row.action;
      }).sort(),
    }).toMatchSnapshot();
  });
});

describe.skipIf(baseline)("the observation endpoint", () => {
  it.each([[undefined, "off"], ["", "off"], ["off", "off"], ["observe", "observe"], ["on", "off"], ["invalid", "off"]])(
    "parses PAYMENT_RETURN_CONFIRM=%s as %s", async (configured, expected) => {
      vi.resetModules();
      vi.stubEnv("APP_ENV", "development");
      vi.stubEnv("PAYMENT_PROVIDER", "mock");
      vi.stubEnv("GENERATION_PROVIDER", "mock");
      vi.stubEnv("PAYMENT_RETURN_CONFIRM", configured);
      const { env } = await vi.importActual<typeof import("@/lib/env")>("@/lib/env");
      expect(env().PAYMENT_RETURN_CONFIRM).toBe(expected);
    },
  );

  it.each([
    { kind: "charge", present: true, relatedCount: 0, refunds: 0, cancellations: 0, decision: "matching-charge" },
    { kind: "refund", present: true, relatedCount: 1, refunds: 1, cancellations: 0, decision: "reversed-charge" },
    { kind: "cancel", present: true, relatedCount: 0, refunds: 0, cancellations: 1, decision: "reversed-charge" },
    { kind: "missing-list", present: false, relatedCount: null, refunds: 0, cancellations: 0, decision: "review" },
  ] as const)("logs only safe counts and a $kind decision, with one call", async row => {
    const f = await checkout(`observe-${row.kind}`, row.kind);
    expect((await f.check()).status).toBe(204);
    expect((await f.check()).status).toBe(204);
    await drainObservation();
    expect(f.requests).toEqual(["PaymentPages/generateLink", "PaymentPages/ipn"]);
    expect(vi.mocked(console.info).mock.calls).toEqual([["[payment:return-observe]", {
      orderId: f.orderId, gameId: f.gameId, source: "ipn",
      shape: { transactionCount: 1, relatedTransactionsPresent: row.present, relatedTransactionsCount: row.relatedCount,
        refundRows: row.refunds, cancellationRows: row.cancellations, originalReferencePresent: row.kind === "refund" },
      decision: row.decision,
    }]]);
  });

  it("leaves the webhook free to settle while the provider observation is in flight and times out", async () => {
    let rejectProbe!: (error: Error) => void, startProbe!: () => void;
    const answer = new Promise<Response>((_, reject) => { rejectProbe = reject; });
    const started = new Promise<void>(resolve => { startProbe = resolve; });
    const f = await checkout("slow-probe", "charge", () => { startProbe(); return answer; });
    const response = await f.check();
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    const observation = drainObservation();
    await started;
    let settled: Awaited<ReturnType<typeof f.rows>>;
    try {
      expect(await f.deliver("Charge")).toEqual({ status: 200, body: "ok" });
      settled = await f.rows();
      expect(settled[1].paymentStatus).toBe("PAID");
    } finally {
      rejectProbe(new DOMException("sensitive synthetic diagnostic", "TimeoutError"));
    }
    await observation;
    expect(await f.rows()).toEqual(settled);
    expect(f.requests).toEqual(["PaymentPages/generateLink", "PaymentPages/ipn"]);
    expect(vi.mocked(console.info).mock.calls.filter(([label]) => label === "[payment:return-observe]")).toEqual([["[payment:return-observe]", {
      orderId: f.orderId, gameId: f.gameId, source: "ipn", shape: null, decision: "unavailable",
    }]]);
  });

  it("uses View once if the webhook already replaced the hosted page reference", async () => {
    const f = await checkout("settled-probe");
    expect(await f.deliver("Charge")).toEqual({ status: 200, body: "ok" });
    expect((await f.check()).status).toBe(204);
    await drainObservation();
    expect(f.requests).toEqual(["PaymentPages/generateLink", "Transactions/View"]);
    expect(console.info).toHaveBeenCalledWith("[payment:return-observe]", expect.objectContaining({ source: "view", decision: "matching-charge" }));
  });

  it("does no lookup in off or for a viewer outside the family", async () => {
    const f = await checkout("no-probe");
    fixture.mode = "off";
    expect((await f.check()).status).toBe(204);
    fixture.mode = "observe";
    fixture.userId = "unrelated-user";
    expect((await f.check()).status).toBe(403);
    await drainObservation();
    expect(f.requests).toEqual(["PaymentPages/generateLink"]);
    expect(console.info).not.toHaveBeenCalled();
  });
});

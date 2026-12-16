import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac } from "node:crypto";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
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
import { returnCheckMarkerId } from "../payment-return-check.service";
import type { Container } from "../container";

// Record snapshots with this flag on 0fdaafb2's source, including a real invocation of its return-check route.
const baseline = process.env.FINDME_FM17A_BASELINE === "1";
const requestContainer = new AsyncLocalStorage<Container>();
const fixture = vi.hoisted(() => ({
  c: null as Container | null,
  userId: "parent",
  mode: "observe",
  ids: new Map<string, number>(),
  afterResponse: [] as Array<() => void | Promise<void>>,
  notify: vi.fn(async () => undefined),
}));
vi.mock("next/server", async importOriginal => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (work: () => void | Promise<void>) => fixture.afterResponse.push(work),
}));
vi.mock("@/services/container", () => ({ getContainer: () => requestContainer.getStore() ?? fixture.c }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/server/session", () => ({
  currentUser: async () => ({ id: fixture.userId }), draftTokenFromCookie: async () => null, isAdminEmail: () => false,
}));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "development", PAYMENT_RETURN_CONFIRM: fixture.mode }),
  spendGuard: () => ({ appEnv: "development", realGeneration: false, testers: [] }) }));
vi.mock("@/lib/ids", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/ids")>(),
  // Fix all application-generated primary keys so their foreign keys and uses in JSON are compared too.
  newId: (prefix: string) => {
    const sequence = (fixture.ids.get(prefix) ?? 0) + 1;
    fixture.ids.set(prefix, sequence);
    return `${prefix}_synthetic_${sequence}`;
  },
}));
vi.mock("../admin-alert.service", () => ({ sendAdminAlert: fixture.notify }));

const secret = "synthetic-payplus-observation";
const adult = { type: "ADMIN", id: "synthetic-operator" } as const;
const ok = (data: unknown) => Response.json({ results: { status: "success", code: 0 }, data });
let db: PrismaClient, scratch: string, databaseUrl: string, databaseNumber = 0;
const sqliteUrl = (file: string) => `file:${file.replaceAll("\\", "/")}`;
beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "findme-fm17a-"));
  const template = new PrismaClient({ datasources: { db: { url: sqliteUrl(path.join(scratch, "template.db")) } } });
  try {
    await applyTestSchema(template);
    await template.user.create({ data: { id: "parent", email: "parent@example.invalid" } });
  } finally { await template.$disconnect(); }
}, 30_000);

async function useFreshDatabase() {
  await db?.$disconnect();
  const file = path.join(scratch, `case-${++databaseNumber}.db`);
  await copyFile(path.join(scratch, "template.db"), file);
  databaseUrl = sqliteUrl(file);
  db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  fixture.ids.clear();
}

beforeEach(async () => {
  await useFreshDatabase();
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
  const check = (post = paymentCheck, instance = c) => requestContainer.run(instance, () =>
    post(new Request(`https://shop.invalid/api/games/${gameId}/payment-check`, { method: "POST" }),
      { params: Promise.resolve({ gameId }) }));
  return { c, ref, gameId, orderId, requests, deliver, check };
}

async function drainObservation() {
  await Promise.all(fixture.afterResponse.splice(0).map(work => work()));
}

type DbRow = Record<string, unknown>;
type DatabaseState = Record<string, DbRow[]> & { AuditLog: DbRow[]; Order: DbRow[] };

const encodeRow = (row: DbRow) => JSON.stringify(row, (_key, value: unknown) =>
  typeof value === "bigint" ? { bigint: value.toString() } : value);

async function readDatabase(): Promise<DatabaseState> {
  const tables = await db.$queryRaw<{ name: string }[]>`
    SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name
  `;
  const entries = await Promise.all(tables.map(async ({ name }) => {
    const identifier = `"${name.replaceAll('"', '""')}"`;
    const rows = await db.$queryRawUnsafe<DbRow[]>(`SELECT * FROM main.${identifier}`);
    return [name, rows.sort((a, b) => encodeRow(a).localeCompare(encodeRow(b)))] as const;
  }));
  const tablesByName = Object.fromEntries(entries);
  const { AuditLog, Order } = tablesByName;
  if (!AuditLog || !Order) throw new Error("The parity database is missing its payment tables");
  return { ...tablesByName, AuditLog, Order };
}

/** The clocks differ between independent runs. Keep every column, preserving whether a timestamp is absent. */
const varyingDates: Partial<Record<string, readonly string[]>> = {
  User: ["createdAt"],
  Asset: ["createdAt"],
  ChildProfile: ["createdAt"],
  FamilyChild: ["createdAt"],
  Game: ["createdAt", "updatedAt", "paidAt"],
  Order: ["createdAt", "paidAt", "refundedAt"],
  PaymentEvent: ["receivedAt"],
  AuditLog: ["createdAt"],
};

function normalizeAuditClock(row: DbRow) {
  const { metaJson } = row;
  if (typeof metaJson !== "string") return;
  if (row.action === "payment:manual-refund") {
    const receipt = JSON.parse(metaJson);
    if (typeof receipt.attemptAt === "string") receipt.attemptAt = "<timestamp>";
    if (typeof receipt.attempt?.attemptAt === "string") receipt.attempt.attemptAt = "<timestamp>";
    if (typeof receipt.priorReceipt === "string") {
      const prior = JSON.parse(receipt.priorReceipt);
      if (typeof prior.attemptAt === "string") prior.attemptAt = "<timestamp>";
      receipt.priorReceipt = JSON.stringify(prior);
    }
    row.metaJson = JSON.stringify(receipt);
  }
  if (row.action === "local-patch:ceiling-refund") {
    const receipt = JSON.parse(metaJson);
    if (typeof receipt.attemptStartedAt === "number" && receipt.attemptStartedAt > 0) receipt.attemptStartedAt = "<timestamp>";
    if (typeof receipt.decidedAt === "number") receipt.decidedAt = "<timestamp>";
    row.metaJson = JSON.stringify(receipt);
  }
}

function canonicalDatabase(state: DatabaseState) {
  return Object.fromEntries(Object.entries(state).map(([table, rows]) => [table, rows.map(row => {
    const normalized = { ...row };
    for (const column of varyingDates[table] ?? []) {
      if (normalized[column] instanceof Date) normalized[column] = "<timestamp>";
    }
    if (table === "AuditLog") normalizeAuditClock(normalized);
    // Compact, one line per row. Every cell is still in the snapshot, including JSON and nulls.
    return encodeRow(normalized);
  }).sort()]));
}

const paths = [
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
] as const;

function withoutMarker(state: DatabaseState, marker: DbRow | undefined): DatabaseState {
  if (!marker) return state;
  expect(state.AuditLog.find(row => row.id === marker.id)).toEqual(marker);
  return { ...state, AuditLog: state.AuditLog.filter(row => row.id !== marker.id) };
}

async function checkPath({ path: refundPath, observation }: typeof paths[number], mode: "base" | "off" | "observe") {
  fixture.mode = mode;
  fixture.notify.mockClear();
  const refundAnswer = refundPath === "manual-unknown" ? "unavailable" : refundPath === "manual-refused" ? "refused" : "approved";
  const f = await checkout(refundPath, observation, undefined, refundAnswer);
  const order = await db.order.findUniqueOrThrow({ where: { id: f.orderId } });
  // An earlier attempt on the same game is present in the full snapshot, including its complete quote and reference.
  await db.order.create({ data: { id: `${f.gameId}-previous`, gameId: f.gameId, userId: "parent", provider: "payplus",
    paymentStatus: "CANCELLED", amountAgorot: 1250, currency: "USD", packageTier: "ONE_WORLD", createdAt: new Date(order.createdAt.getTime() - 60_000),
    providerPaymentId: `${f.gameId}-retired-page`, checkoutUrl: "https://payment.invalid/retired" } });
  const before = await readDatabase();
  const requestedAt = Date.now();
  const response = await f.check();
  await drainObservation();
  let marker: DbRow | undefined;
  if (mode === "base") {
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, result: observation === "cancel" ? "pending" : "charge-seen" });
  } else {
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
  }
  expect(f.requests).toEqual(mode === "base" ? ["PaymentPages/generateLink", "Transactions/View"]
    : mode === "observe" ? ["PaymentPages/generateLink", "PaymentPages/ipn"] : ["PaymentPages/generateLink"]);
  const after = await readDatabase();
  if (mode !== "off") {
    marker = after.AuditLog.find(row => row.id === returnCheckMarkerId(f.orderId));
    expect(marker).toBeDefined();
    const lastAt = mode === "base" ? JSON.parse(String(marker?.metaJson)).lastAt as number : null;
    if (lastAt !== null) {
      expect(lastAt).toBeGreaterThanOrEqual(requestedAt);
      expect(lastAt).toBeLessThanOrEqual(Date.now());
    }
    expect(marker).toEqual({
      id: returnCheckMarkerId(f.orderId), actorType: "SYSTEM", actorId: null,
      action: mode === "base" ? "payment:return-view" : "payment:return-observe", entityType: "Order",
      entityId: f.orderId, createdAt: expect.any(Date),
      metaJson: mode === "base" ? JSON.stringify({
        version: "payment-return/v1", checks: 1, lastAt, lastEvidence: observation === "cancel" ? "review" : "matching-charge",
      }) : null,
    });
  }
  // Within the same database, compare timestamps and all other cells exactly before and after the return request.
  expect(withoutMarker(after, marker)).toEqual(before);
  expect(fixture.notify).not.toHaveBeenCalled();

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
  return { database: canonicalDatabase(withoutMarker(await readDatabase(), marker)),
    queued: (await scheduledGenerationGames(f.c)).includes(f.gameId) };
}

describe("database parity with 0fdaafb2", () => {
  it.each(paths)("$path", async scenario => {
    const reference = await checkPath(scenario, baseline ? "base" : "off");
    if (!baseline) {
      await useFreshDatabase();
      expect(await checkPath(scenario, "observe")).toEqual(reference);
    }
    expect(reference).toMatchSnapshot();
  });
});

describe.skipIf(baseline)("the observation endpoint", () => {
  it("makes one provider call for two concurrent requests on separate instances and after a restart", async () => {
    const f = await checkout("two-instances");
    vi.resetModules();
    const { POST: otherPost } = await import("@/app/api/games/[gameId]/payment-check/route");
    const secondDb = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    try {
      const second = { ...f.c, db: secondDb };
      const answers = await Promise.all([f.check(), f.check(otherPost, second)]);
      expect(answers.map(answer => answer.status)).toEqual([204, 204]);
      await drainObservation();
      expect(f.requests).toEqual(["PaymentPages/generateLink", "PaymentPages/ipn"]);
      await db.auditLog.update({ where: { id: returnCheckMarkerId(f.orderId) }, data: { createdAt: new Date(Date.now() - 61_000) } });
      vi.resetModules();
      const { POST: restartedPost } = await import("@/app/api/games/[gameId]/payment-check/route");
      expect((await f.check(restartedPost, second)).status).toBe(204);
      await drainObservation();
      expect(f.requests).toEqual(["PaymentPages/generateLink", "PaymentPages/ipn"]);
    } finally { await secondDb.$disconnect(); }
  });

  it("enforces a shared ceiling of three calls in the last minute across different orders", async () => {
    const attempts = [];
    for (let i = 0; i < 4; i++) attempts.push(await checkout(`budget-${i}`));
    for (const f of attempts.slice(0, 2)) {
      expect((await f.check()).status).toBe(204);
      await drainObservation();
    }
    await Promise.all(attempts.slice(2).map(f => f.check()));
    await drainObservation();
    expect(attempts.flatMap(f => f.requests).filter(endpoint => endpoint === "PaymentPages/ipn")).toHaveLength(3);
    const waiting = attempts.find(f => !f.requests.includes("PaymentPages/ipn"))!;
    expect(await db.auditLog.findUnique({ where: { id: returnCheckMarkerId(waiting.orderId) } })).toBeNull();
    await db.auditLog.update({ where: { id: returnCheckMarkerId(attempts[0]!.orderId) }, data: { createdAt: new Date(Date.now() - 61_000) } });
    expect((await waiting.check()).status).toBe(204);
    await drainObservation();
    expect(waiting.requests).toEqual(["PaymentPages/generateLink", "PaymentPages/ipn"]);
  });

  it("skips an order with a legacy View marker", async () => {
    const f = await checkout("existing-view-marker");
    await db.auditLog.create({ data: { id: returnCheckMarkerId(f.orderId), actorType: "SYSTEM",
      action: "payment:return-view", entityType: "Order", entityId: f.orderId, metaJson: '{"version":"payment-return/v1","checks":1}' } });
    expect((await f.check()).status).toBe(204);
    await drainObservation();
    expect(f.requests).toEqual(["PaymentPages/generateLink"]);
  });

  it("skips PayPlus when the database cannot claim its observation marker", async () => {
    const f = await checkout("marker-unavailable");
    const failClaim = vi.spyOn(db, "$transaction").mockRejectedValueOnce(new Error("Synthetic database failure"));
    try {
      expect((await f.check()).status).toBe(204);
      await drainObservation();
      expect(f.requests).toEqual(["PaymentPages/generateLink"]);
      expect(console.info).not.toHaveBeenCalled();
    } finally { failClaim.mockRestore(); }
  });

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
    let settled: DatabaseState;
    try {
      expect(await f.deliver("Charge")).toEqual({ status: 200, body: "ok" });
      settled = await readDatabase();
      expect(settled.Order.find(order => order.id === f.orderId)?.paymentStatus).toBe("PAID");
    } finally {
      rejectProbe(new DOMException("sensitive synthetic diagnostic", "TimeoutError"));
    }
    await observation;
    expect(await readDatabase()).toEqual(settled);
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

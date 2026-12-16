import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as paymentCheck } from "@/app/api/games/[gameId]/payment-check/route";
import { POST as paymentWebhook } from "@/app/api/webhooks/payment/route";
import { PayPlusProvider } from "@/infra/payment/payplus";
import type { Container } from "../container";
import { scheduledGenerationGames } from "../generation/queue";
import { canonicalDatabase, readDatabaseRows } from "./payment-return-db-state";

// The disposable loopback PostgreSQL lane used by quality-batch.postgres.test.ts.
const database = process.env.FINDME_PG_LOCK_URL;
const baseline = process.env.FINDME_FM17A_BASELINE === "1";
const requestContainer = new AsyncLocalStorage<Container>();
const fixture = vi.hoisted(() => ({
  afterResponse: [] as Array<() => void | Promise<void>>,
  ids: new Map<string, number>(),
  notify: vi.fn(async () => undefined),
}));
vi.mock("next/server", async importOriginal => ({
  ...await importOriginal<typeof import("next/server")>(),
  after: (work: () => void | Promise<void>) => fixture.afterResponse.push(work),
}));
vi.mock("@/services/container", () => ({ getContainer: () => requestContainer.getStore() }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/server/session", () => ({
  currentUser: async () => ({ id: "pg-parent" }), draftTokenFromCookie: async () => null, isAdminEmail: () => false,
}));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: "development", PAYMENT_RETURN_CONFIRM: "observe" }),
  spendGuard: () => ({ appEnv: "development", realGeneration: false, testers: [] }) }));
vi.mock("@/lib/ids", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/ids")>(),
  newId: (prefix: string) => {
    const sequence = (fixture.ids.get(prefix) ?? 0) + 1;
    fixture.ids.set(prefix, sequence);
    return `${prefix}_synthetic_${sequence}`;
  },
}));
vi.mock("../admin-alert.service", () => ({ sendAdminAlert: fixture.notify }));

function deferred() {
  let resolve!: () => void;
  return { promise: new Promise<void>(done => { resolve = done; }), resolve };
}

const checkout = (key: string) => ({
  gameId: `pg-game-${key}`, orderId: `pg-order-${key}`, pageId: `pg-page-${key}`, chargeId: `pg-charge-${key}`,
});
const orders = ["first", "second", "third", "fourth"].map(checkout);

describe.skipIf(!database)("payment return and a signed PayPlus webhook on PostgreSQL", () => {
  const schema = `findme_fm17a_${randomBytes(6).toString("hex")}`;
  const insertAppPrefix = `${schema}_insert_`;
  const appName = (name: string) => `${schema}_${name}`;
  const clients: PrismaClient[] = [];
  let PgClient: typeof PrismaClient, setup: PrismaClient;

  function urlFor(name: string) {
    const url = new URL(database!);
    url.searchParams.set("schema", schema);
    url.searchParams.set("connection_limit", "1");
    url.searchParams.set("application_name", appName(name));
    return url.toString();
  }

  function connect(name: string): PrismaClient {
    const client = new PgClient({ datasources: { db: { url: urlFor(name) } } });
    clients.push(client);
    return client;
  }

  beforeAll(() => {
    const url = new URL(database!);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      throw new Error("FINDME_PG_LOCK_URL must name a disposable PostgreSQL server on loopback");
    }
    const dir = path.resolve("node_modules", ".prisma-fm17a-observe-postgres");
    const schemaFile = path.join(dir, "schema.prisma"), index = path.join(dir, "client", "index.js");
    mkdirSync(dir, { recursive: true });
    writeFileSync(schemaFile, readFileSync("prisma/schema.prisma", "utf8")
      .replace(/generator client \{[^}]*\}/, 'generator client {\n  provider = "prisma-client-js"\n  output = "./client"\n}')
      .replace(/provider\s*=\s*"sqlite"/, 'provider = "postgresql"')
      .replace('env("DATABASE_URL")', 'env("FINDME_FM17A_SCHEMA_URL")'));
    const prisma = (...args: string[]) => execFileSync(process.execPath, [path.resolve("node_modules/prisma/build/index.js"), ...args, "--schema", schemaFile], {
      stdio: "pipe", env: { ...process.env, FINDME_FM17A_SCHEMA_URL: urlFor("setup"), CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1" },
    });
    prisma("generate");
    // Judge the real PostgreSQL errors using the same Prisma classes as the service.
    writeFileSync(index, readFileSync(index, "utf8").replaceAll("require('./runtime/library.js')", "require('@prisma/client/runtime/library.js')"));
    prisma("db", "push", "--skip-generate");
    PgClient = (createRequire(index)(index) as { PrismaClient: typeof PrismaClient }).PrismaClient;
    setup = connect("setup");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Live fetch is forbidden in this PostgreSQL test"); }));
    vi.spyOn(console, "info").mockImplementation(() => undefined);
  }, 90_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    try { if (setup) await setup.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
    finally { await Promise.all(clients.map(client => client.$disconnect())); }
  });

  async function awaitBlockedInserts(count: number) {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const [row] = await setup.$queryRaw<{ blocked: number }[]>`
        SELECT pg_catalog.count(*)::int AS blocked
        FROM pg_catalog.pg_stat_activity
        WHERE pg_catalog.strpos(application_name, ${insertAppPrefix}) = 1
          AND wait_event = 'advisory'
          AND pg_catalog.cardinality(pg_catalog.pg_blocking_pids(pid)) > 0`;
      if (row?.blocked === count) return;
      await delay(20);
    }
    throw new Error("The observation INSERTs did not all reach PostgreSQL concurrently");
  }

  it("returns the base webhook result and state while same- and different-order marker INSERTs contend", async () => {
    await setup.user.create({ data: { id: "pg-parent", email: "pg-parent@example.invalid" } });
    for (const order of orders) {
      await setup.game.create({ data: { id: order.gameId, ownerId: "pg-parent", status: "CHECKOUT_PENDING", packageTier: "ONE_WORLD" } });
      await setup.order.create({ data: { id: order.orderId, gameId: order.gameId, userId: "pg-parent", provider: "payplus",
        amountAgorot: 3990, currency: "ILS", packageTier: "ONE_WORLD", paymentStatus: "PENDING",
        providerPaymentId: order.pageId, checkoutUrl: `https://payment.invalid/${order.pageId}` } });
    }
    const reads: Array<{ endpoint: "ipn" | "view"; orderId: string }> = [];
    const signingKey = "synthetic-pg-payment-observation";
    const payment = new PayPlusProvider({ apiKey: "synthetic", secretKey: signingKey, paymentPageUid: "synthetic-page",
      callbackUrl: "https://shop.invalid/api/webhooks/payment", environment: "sandbox", fetch: async (url, init) => {
        const payload = JSON.parse(String(init?.body));
        const endpoint = String(url);
        const source = endpoint.endsWith("/PaymentPages/ipn") ? "ipn" : endpoint.endsWith("/Transactions/View") ? "view" : null;
        const order = orders.find(row => source === "ipn" ? row.pageId === payload.payment_request_uid : row.orderId === payload.more_info);
        if (!source || !order) throw new Error("Unexpected synthetic provider request");
        reads.push({ endpoint: source, orderId: order.orderId });
        const transaction = { transaction_uid: order.chargeId, transaction_type: "Charge", more_info: order.orderId,
          currency: "ILS", amount: 39.9, status_code: "000", transaction_is_cancelled: false };
        const data = source === "view" ? [{ transaction }] : { ...transaction, related_transactions: [] };
        return Response.json({ results: { status: "success", code: 0 }, data });
      } });
    const container = (db: PrismaClient) => ({ db, payment, analytics: { track: vi.fn() } }) as unknown as Container;
    const primary = orders[0]!;
    const hook = container(connect("webhook"));
    const signedCharge = async () => {
      // The terminal sometimes sends a different session reference. The signed webhook must also be able to use View.
      const body = JSON.stringify({ transaction_type: "Charge", transaction: { uid: primary.chargeId, more_info: primary.orderId,
        payment_request_uid: "synthetic-terminal-session", amount: 39.9, currency: "ILS", status_code: "000" } });
      const response = await requestContainer.run(hook, () => paymentWebhook(new Request("https://shop.invalid/api/webhooks/payment", {
        method: "POST", body, headers: { hash: createHmac("sha256", signingKey).update(body).digest("base64") },
      })));
      return { status: response.status, body: await response.text() };
    };
    let outcome: Awaited<ReturnType<typeof signedCharge>>;
    if (baseline) {
      outcome = await signedCharge();
      expect(reads).toEqual([{ endpoint: "view", orderId: primary.orderId }]);
    } else {
      const lock = randomInt(1, 1_000_000_000);
      await setup.$executeRawUnsafe(`
        CREATE FUNCTION "${schema}".pause_observation() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          PERFORM pg_catalog.pg_advisory_xact_lock_shared(${lock}::bigint);
          RETURN NEW;
        END $$`);
      await setup.$executeRawUnsafe(`
        CREATE TRIGGER pause_observation BEFORE INSERT ON "${schema}"."AuditLog" FOR EACH ROW
        WHEN (NEW.action = 'payment:return-observe') EXECUTE FUNCTION "${schema}".pause_observation()`);
      const locked = deferred(), release = deferred();
      const gate = connect("gate").$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_catalog.pg_advisory_xact_lock(${lock}::bigint)`;
        locked.resolve();
        await release.promise;
      }, { timeout: 22_000 });
      let observe: Promise<(void | undefined)[]> | undefined;
      const insertErrors: unknown[] = [];
      try {
        await Promise.race([locked.promise, gate.then(() => { throw new Error("The database gate ended early"); })]);
        vi.resetModules();
        const { POST: otherInstance } = await import("@/app/api/games/[gameId]/payment-check/route");
        const replies = await Promise.all([...orders, primary].map(async (order, i) => {
          const client = connect(`insert_${i}`).$extends({ query: { auditLog: { create: async ({ args, query }) => {
            try { return await query(args); }
            catch (error) {
              insertErrors.push(error && typeof error === "object" && "code" in error ? error.code : error);
              throw error;
            }
          } } } }) as unknown as PrismaClient;
          const post = i === orders.length ? otherInstance : paymentCheck;
          const reply = await requestContainer.run(container(client), () => post(new Request(
            `https://shop.invalid/api/games/${order.gameId}/payment-check`, { method: "POST" }),
          { params: Promise.resolve({ gameId: order.gameId }) }));
          return { status: reply.status, body: await reply.text() };
        }));
        expect(replies).toEqual(Array.from({ length: 5 }, () => ({ status: 204, body: "" })));
        observe = Promise.all(fixture.afterResponse.splice(0).map(work => Promise.resolve().then(work)));
        await awaitBlockedInserts(5);
        expect(reads).toEqual([]);
        outcome = await signedCharge();
        // The callback must finish while all five INSERT statements are still waiting in PostgreSQL.
        await awaitBlockedInserts(5);
      } finally {
        release.resolve();
        await Promise.all([gate, observe]);
      }
      expect(insertErrors).toEqual(["P2002"]);
      expect(reads.filter(read => read.endpoint === "view")).toEqual([{ endpoint: "view", orderId: primary.orderId }]);
      expect(reads.filter(read => read.endpoint === "ipn").map(read => read.orderId).sort()).toEqual(orders.map(order => order.orderId).sort());
    }

    expect(outcome).toEqual({ status: 200, body: "ok" });
    expect(fixture.notify).toHaveBeenCalledTimes(1);
    const tables = await setup.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = ${schema} ORDER BY tablename`;
    const state = await readDatabaseRows(setup, schema, tables.map(table => table.tablename));
    const markers = state.AuditLog.filter(row => row.action === "payment:return-observe");
    expect(markers).toEqual(baseline ? [] : orders.map(order => ({
      id: `aud_payplus_return_observe_${order.orderId}`, action: "payment:return-observe", actorType: "SYSTEM", actorId: null,
      entityType: "Order", entityId: order.orderId, metaJson: null, createdAt: expect.any(Date),
    })).sort((a, b) => a.id.localeCompare(b.id)));
    const settledState = { ...state, AuditLog: state.AuditLog.filter(row => !markers.includes(row)) };
    const queued = await scheduledGenerationGames(hook);
    expect(queued).toEqual([primary.gameId]);
    expect({ outcome, database: canonicalDatabase(settledState), queued }).toMatchSnapshot();
  }, 40_000);
});

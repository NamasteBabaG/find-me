import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../../infra/db/world-budget-repository";
import { boardWizardBudget } from "../board-wizard-budget";
import { dailyGenerationSpend } from "../daily-generation-spend";
import { purchaseOnce } from "../paid-operation";
import { parallelHidePurchaseLedger } from "../parallel-hide-purchase-budget";

const settings = vi.hoisted(() => ({ dailyCents: 0 }));
vi.mock("../../../lib/env", async importOriginal => ({ ...await importOriginal<typeof import("../../../lib/env")>(),
  env: () => ({ GENERATION_DAILY_CENTS: settings.dailyCents }),
}));

// The isolated PostgreSQL Prisma client from the R5 load suite can be reused.
// Create a disposable synthetic_parallel_budget database and owner role with
// that name, and apply the scratch schema before running this opt-in suite.
const database = process.env.FINDME_PG_PARALLEL_BUDGET_URL;

function postgres() {
  const url = new URL(database!);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || url.hostname !== "127.0.0.1"
    || url.username !== "synthetic_parallel_budget" || url.pathname !== "/synthetic_parallel_budget" || url.search || url.hash)
    throw Error("FINDME_PG_PARALLEL_BUDGET_URL must name the dedicated loopback budget fixture");
  const clientPath = process.env.FINDME_PG_ASSET_LOAD_CLIENT;
  if (!clientPath || !isAbsolute(clientPath)) throw Error("Set FINDME_PG_ASSET_LOAD_CLIENT to the isolated PostgreSQL client");
  const { PrismaClient: Pg } = createRequire(import.meta.url)(clientPath) as { PrismaClient: typeof PrismaClient };
  const databaseUrl = url.toString();
  url.searchParams.set("connection_limit", "1");
  url.searchParams.set("pool_timeout", "10");
  const connect = () => new Pg({ datasources: { db: { url: url.toString() } } });
  const clients = [connect(), connect(), connect()];
  return { clients, setup: clients[0]!, container: (db: PrismaClient) => ({ db, databaseUrl }),
    close: () => Promise.all(clients.map(db => db.$disconnect())) };
}

function budget(db: PrismaClient) {
  return boardWizardBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(db)));
}

async function world(db: PrismaClient, count: number) {
  const gameId = `game_synthetic_parallel_${randomUUID()}`, ownerId = `${gameId}-owner`, sceneId = `${gameId}-scene`;
  await db.user.create({ data: { id: ownerId, email: `${ownerId}@example.invalid` } });
  await db.game.create({ data: { id: gameId, ownerId, status: "TARGETS_GENERATING" } });
  await db.gameScene.create({ data: { id: sceneId, gameId, sceneSlug: "synthetic", sceneVersion: 13, orderIndex: 0 } });
  const bindings = [];
  for (let index = 0; index < count; index++) {
    const targetId = `synthetic-${index}`, instanceId = `${gameId}-${targetId}`, hideId = `${targetId}-hide`, variantId = `${instanceId}-variant`;
    await db.targetInstance.create({ data: { id: instanceId, gameSceneId: sceneId, targetId, targetType: "synthetic", slotAId: "a", slotBId: "b" } });
    const binding = { gameId, variantId, hideId, targetId, pose: "standing", attempt: 1,
      requestKey: `${hideId}:standing:render:1`, identitySha256: "a".repeat(64) };
    await db.targetVariantAsset.create({ data: { id: variantId, targetInstanceId: instanceId, variant: "A", slotId: "a", status: "PENDING", attempts: 1,
      judgeJson: JSON.stringify({ parallelPaint: { ...binding, wave: 1 } }) } });
    bindings.push(binding);
  }
  return { gameId, worldId: `${gameId}:board-wizard`, bindings,
    end: () => db.game.update({ where: { id: gameId }, data: { status: "READY" } }) };
}

type Binding = Awaited<ReturnType<typeof world>>["bindings"][number];
function paintTerms(binding: Binding) {
  return { requestKey: binding.requestKey, scope: "image" as const, operationFingerprint: "b".repeat(64), reserveMicroUsd: 150_000 };
}

it.skipIf(!database).each([{ count: 3, prior: 2_800_000, expected: 3 }, { count: 3, prior: 2_800_001, expected: 2 },
  { count: 6, prior: 1_600_001, expected: 5 }])(
  "admits $expected of $count concurrent paints while reserving assessment room on PostgreSQL", async ({ count, prior, expected }) => {
    settings.dailyCents = 0;
    const pg = postgres();
    const fixture = await world(pg.setup, count);
    try {
      await budget(pg.setup).reserve(fixture.worldId, { requestKey: "synthetic-prior", operationFingerprint: "synthetic-prior", scope: "image", reserveMicroUsd: prior });
      const results = await Promise.allSettled(fixture.bindings.map((binding, index) => {
        const db = pg.clients[index % pg.clients.length]!;
        return parallelHidePurchaseLedger(pg.container(db), budget(db), binding).reserve(fixture.worldId, paintTerms(binding));
      }));
      expect(results.filter(result => result.status === "fulfilled" && result.value.acquired)).toHaveLength(expected);
      for (const result of results) if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "cap_exceeded" });
      expect((await budget(pg.setup).audit(fixture.worldId)).reservedMicroUsd).toBe(prior + expected * 150_000);
    } finally { await fixture.end(); await pg.close(); }
  }, 25_000,
);

it.skipIf(!database)("counts global daily admission on concurrent worlds before granting each paint", async () => {
  const pg = postgres();
  const fixtures = [];
  try {
    const daily = await dailyGenerationSpend(pg.setup);
    settings.dailyCents = Math.ceil(daily.totalCents) + 80;
    for (let index = 0; index < 3; index++) fixtures.push(await world(pg.setup, 1));
    const results = await Promise.allSettled(fixtures.map((fixture, index) => {
      const db = pg.clients[index]!, binding = fixture.bindings[0]!;
      return parallelHidePurchaseLedger(pg.container(db), budget(db), binding).reserve(fixture.worldId, paintTerms(binding));
    }));
    expect(results.filter(result => result.status === "fulfilled" && result.value.acquired)).toHaveLength(2);
    for (const result of results) if (result.status === "rejected") expect(result.reason).toMatchObject({ why: "daily-ceiling" });
    expect((await dailyGenerationSpend(pg.setup)).ledgerMicroUsd - daily.ledgerMicroUsd).toBe(300_000);
  } finally {
    settings.dailyCents = 0;
    for (const fixture of fixtures) await fixture.end();
    await pg.close();
  }
}, 25_000);

it.skipIf(!database).each([{ prior: 3_200_000, admit: true }, { prior: 3_200_001, admit: false }])(
  "carries assessment room exactly once when the retained image becomes GENERATED ($prior)", async ({ prior, admit }) => {
    const pg = postgres(), fixture = await world(pg.setup, 2);
    try {
      const ledger = budget(pg.setup), [first, second] = fixture.bindings;
      await ledger.reserve(fixture.worldId, { requestKey: "synthetic-prior", operationFingerprint: "synthetic-prior", scope: "image", reserveMicroUsd: prior });
      const initial = parallelHidePurchaseLedger(pg.container(pg.setup), ledger, first!);
      await expect(initial.reserve(fixture.worldId, paintTerms(first!))).resolves.toMatchObject({ acquired: true });
      await initial.settle(fixture.worldId, first!.requestKey, { providerNamespace: "synthetic", providerRequestId: fixture.gameId,
        usageId: "synthetic-image-reply", model: "synthetic", amountMicroUsd: 150_000, costBasis: "provider-billed", rawUsage: { synthetic: true } });
      await pg.setup.targetVariantAsset.update({ where: { id: first!.variantId }, data: { status: "GENERATED" } });
      const next = parallelHidePurchaseLedger(pg.container(pg.setup), ledger, second!).reserve(fixture.worldId, paintTerms(second!));
      if (admit) await expect(next).resolves.toMatchObject({ acquired: true });
      else await expect(next).rejects.toMatchObject({ code: "cap_exceeded" });
    } finally { await fixture.end(); await pg.close(); }
  }, 25_000,
);

it.skipIf(!database)("pins one durable purchase to its exact hide, attempt and identity", async () => {
  const pg = postgres();
  const fixture = await world(pg.setup, 1);
  try {
    const binding = fixture.bindings[0]!, terms = paintTerms(binding);
    const live = parallelHidePurchaseLedger(pg.container(pg.setup), budget(pg.setup), binding);
    const invalid = parallelHidePurchaseLedger(pg.container(pg.setup), budget(pg.setup), { ...binding, beforeReserve: async () => { throw Error("Lost lease"); } });
    await expect(invalid.reserve(fixture.worldId, terms)).rejects.toThrow("Lost lease");
    await expect(live.readRequest(fixture.worldId, terms.requestKey)).resolves.toBeNull();
    await expect(live.reserve(fixture.worldId, { ...terms, reserveMicroUsd: 150_001 })).rejects.toThrow("charge bound");
    await expect(live.reserve(fixture.worldId, { ...terms, requestKey: "wrong:standing:render:1" })).rejects.toThrow("binding");
    const raced = await Promise.all(pg.clients.map(db => parallelHidePurchaseLedger(pg.container(db), budget(db), binding).reserve(fixture.worldId, terms)));
    expect(raced.filter(result => result.acquired)).toHaveLength(1);
    const changed = parallelHidePurchaseLedger(pg.container(pg.setup), budget(pg.setup), { ...binding, identitySha256: "c".repeat(64) });
    await expect(changed.readRequest(fixture.worldId, terms.requestKey)).rejects.toThrow("binding");
  } finally { await fixture.end(); await pg.close(); }
}, 25_000);

it.skipIf(!database)("rejects a coherent sibling key on a different hide before the first reservation", async () => {
  const pg = postgres(), fixture = await world(pg.setup, 2);
  try {
    const [original, other] = fixture.bindings;
    const forged = { ...original!, hideId: other!.hideId, requestKey: other!.requestKey };
    const ledger = budget(pg.setup);
    await expect(parallelHidePurchaseLedger(pg.container(pg.setup), ledger, forged).reserve(fixture.worldId, paintTerms(forged)))
      .rejects.toMatchObject({ code: "key_conflict" });
    expect((await ledger.audit(fixture.worldId)).committedMicroUsd).toBe(0);
  } finally { await fixture.end(); await pg.close(); }
}, 25_000);

it.skipIf(!database).each(["before retaining", "after retaining"] as const)(
  "never buys a paint again if a worker stops after the charge (%s)", async stop => {
    const pg = postgres(), fixture = await world(pg.setup, 1);
    try {
      const binding = fixture.bindings[0]!, store = new PrismaRetainedPurchaseStore(pg.setup);
      const makeLedger = (db: PrismaClient) => parallelHidePurchaseLedger(pg.container(db), budget(db), binding);
      const buy = vi.fn(async () => ({ bytes: Buffer.from("synthetic paint"), evidence: {
        providerNamespace: "synthetic", providerRequestId: fixture.gameId, usageId: "synthetic-first-dispatch",
        model: "synthetic", amountMicroUsd: 140_000, costBasis: "provider-billed" as const, rawUsage: { synthetic: true },
      } }));
      const input = { worldId: fixture.worldId, ...paintTerms(binding), buy };
      await expect(purchaseOnce({ ledger: makeLedger(pg.setup), store: { get: store.get.bind(store), put: async (...args) => {
        if (stop === "after retaining") await store.put(...args);
        throw Error("Synthetic worker stopped");
      } } }, input)).rejects.toThrow("Synthetic worker stopped");
      const other = pg.clients[1]!;
      const resumed = await purchaseOnce({ ledger: makeLedger(other), store: new PrismaRetainedPurchaseStore(other) }, input);
      expect(buy).toHaveBeenCalledTimes(1);
      if (stop === "after retaining") expect(resumed).toMatchObject({ kind: "bought", replayed: true, settledFromRetained: true });
      else expect(resumed).toMatchObject({ kind: "in-progress" });
    } finally { await fixture.end(); await pg.close(); }
  }, 25_000,
);

it.skipIf(!database)("keeps a provider overrun bill and bytes, and withholds the paint on dispatch and replay", async () => {
  const pg = postgres(), fixture = await world(pg.setup, 1);
  try {
    const binding = fixture.bindings[0]!, ledger = budget(pg.setup);
    const store = new PrismaRetainedPurchaseStore(pg.setup), guarded = parallelHidePurchaseLedger(pg.container(pg.setup), ledger, binding);
    const bytes = Buffer.from("synthetic paint billed over the maximum");
    const buy = vi.fn(async () => ({ bytes, evidence: { providerNamespace: "synthetic", providerRequestId: fixture.gameId,
      usageId: "synthetic-overrun", model: "synthetic", amountMicroUsd: 150_001, costBasis: "provider-billed" as const,
      rawUsage: { synthetic: true } } }));
    const input = { worldId: fixture.worldId, ...paintTerms(binding), buy };
    await expect(purchaseOnce({ ledger: guarded, store }, input)).rejects.toMatchObject({ code: "world_held" });
    expect(await ledger.audit(fixture.worldId)).toMatchObject({ settledMicroUsd: 150_001, overrunRequestKeys: [binding.requestKey] });
    expect(await store.get(fixture.worldId, binding.requestKey)).toMatchObject({ bytes, evidence: { amountMicroUsd: 150_001 } });
    const other = pg.clients[1]!;
    await expect(purchaseOnce({ ledger: parallelHidePurchaseLedger(pg.container(other), budget(other), binding),
      store: new PrismaRetainedPurchaseStore(other) }, input)).rejects.toMatchObject({ code: "world_held" });
    expect(buy).toHaveBeenCalledTimes(1);
  } finally { await fixture.end(); await pg.close(); }
}, 25_000);

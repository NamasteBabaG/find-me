import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../../infra/db/world-budget-repository";
import { boardWizardBudget } from "../board-wizard-budget";
import { boardWizardBudgetOf } from "../board-conditioned-wizard";
import { dailyGenerationSpend } from "../daily-generation-spend";
import { purchaseOnce } from "../paid-operation";
import { parallelHidePurchaseLedger, claimParallelPaintDispatch, reconcileParallelPaintPurchases,
  recordParallelPaintIncident } from "../parallel-hide-purchase-budget";
import { ParallelHideSourceChanged } from "../parallel-hide-inputs";
import { pinParallelHides } from "../parallel-hide-release";
import type { Container } from "../../container";

const settings = vi.hoisted(() => ({ dailyCents: 0, gate: "on" }));
vi.mock("../../../lib/env", async importOriginal => ({ ...await importOriginal<typeof import("../../../lib/env")>(),
  env: () => ({ APP_ENV: "qa", LOCAL_PATCH_PARALLEL_HIDES: settings.gate, GENERATION_DAILY_CENTS: settings.dailyCents }),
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
  url.searchParams.set("pgbouncer", "true");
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
const submitted = (binding: Binding) => ({ worldId: `${binding.gameId}:board-wizard`, requestKey: binding.requestKey,
  operationFingerprint: paintTerms(binding).operationFingerprint, wireFingerprint: "f".repeat(64) });
const editBytes = (binding: Binding, contents: string) => Buffer.from(JSON.stringify({ submission: submitted(binding), contents }));
const permit = (c: Pick<Container, "db">, binding: Binding) =>
  (canSend: boolean) => claimParallelPaintDispatch(c, binding, submitted(binding), async () => {}, canSend);

it.skipIf(!database)("requires the retained exact submission before settling and reconciles it with admissions off", async () => {
  const pg = postgres(), fixture = await world(pg.setup, 1);
  const binding = fixture.bindings[0]!, terms = paintTerms(binding), c = pg.container(pg.setup);
  const ledger = parallelHidePurchaseLedger(c, budget(pg.setup), binding);
  const evidence = { providerNamespace: "synthetic", providerRequestId: fixture.gameId, usageId: "synthetic-bound-reply",
    model: "synthetic", amountMicroUsd: 62_000, costBasis: "provider-billed" as const, rawUsage: { synthetic: true } };
  const store = new PrismaRetainedPurchaseStore(pg.setup);
  try {
    await ledger.reserve(fixture.worldId, terms);
    await permit(c, binding)(true);
    await expect(ledger.settle(fixture.worldId, terms.requestKey, evidence)).rejects.toMatchObject({ code: "invalid_input" });
    expect(await budget(pg.setup).readRequest(fixture.worldId, terms.requestKey)).toMatchObject({ state: "pending" });
    const bytes = editBytes(binding, "bound response");
    const { retainedPayloadDigest, RETAINED_PURCHASE_VERSION } = await import("../paid-operation");
    await store.put(fixture.worldId, terms.requestKey, { version: RETAINED_PURCHASE_VERSION, worldId: fixture.worldId, ...terms,
      bytes, evidence, unknownReason: null, payloadSha256: retainedPayloadDigest(bytes) });
    settings.gate = "off";
    expect(await reconcileParallelPaintPurchases(pg.container(pg.clients[1]!), fixture.gameId)).toBe(true);
    expect(await budget(pg.setup).readRequest(fixture.worldId, terms.requestKey)).toMatchObject({ state: "settled", evidence });
  } finally { settings.gate = "on"; await fixture.end(); await pg.close(); }
});

it.skipIf(!database)("records a proven pre-send cancellation across worker lifetimes and releases only its money", async () => {
  const pg = postgres(), fixture = await world(pg.setup, 1);
  const db = pg.clients[1]!, binding = fixture.bindings[0]!, terms = paintTerms(binding);
  const ledger = parallelHidePurchaseLedger(pg.container(db), budget(db), binding);
  const buy = vi.fn(async () => { throw Error("This edit must never be sent"); });
  const store = new PrismaRetainedPurchaseStore(db);
  const submission = { worldId: fixture.worldId, requestKey: terms.requestKey,
    operationFingerprint: terms.operationFingerprint, wireFingerprint: "f".repeat(64) };
  try {
    const input = { ...terms, worldId: fixture.worldId, buy, authorizeDispatch: () =>
      claimParallelPaintDispatch(pg.container(db), binding, submission, async () => { throw new ParallelHideSourceChanged(); }) };
    expect(await purchaseOnce({ ledger, store }, input)).toMatchObject({ kind: "cancelled" });
    expect(await budget(pg.setup).readRequest(fixture.worldId, terms.requestKey)).toMatchObject({
      state: "settled", evidence: { amountMicroUsd: 0, costBasis: "verified-not-dispatched" },
    });
    expect(await purchaseOnce({ ledger, store: new PrismaRetainedPurchaseStore(pg.clients[2]!) }, input))
      .toMatchObject({ kind: "cancelled" });
    expect(buy).not.toHaveBeenCalled();
  } finally { await fixture.end(); await pg.close(); }
});

it.skipIf(!database)("a takeover releases only the booking that never obtained permission to send", async () => {
  const pg = postgres(), fixture = await world(pg.setup, 2);
  const [unsent, ambiguous] = fixture.bindings, c = pg.container(pg.setup);
  try {
    for (const binding of [unsent!, ambiguous!])
      await parallelHidePurchaseLedger(c, budget(pg.setup), binding).reserve(fixture.worldId, paintTerms(binding));
    await permit(c, ambiguous!)(true);
    await pg.setup.auditLog.updateMany({ where: { action: "local-patch:parallel-paint-dispatch/v1", entityId: fixture.gameId },
      data: { createdAt: new Date(Date.now() - 7 * 60_000) } });
    await expect(reconcileParallelPaintPurchases(pg.container(pg.clients[1]!), fixture.gameId, { claim: 2,
      fence: async () => {} })).resolves.toBe(true);
    expect(await budget(pg.setup).readRequest(fixture.worldId, unsent!.requestKey)).toMatchObject({
      state: "settled", evidence: { amountMicroUsd: 0, costBasis: "verified-not-dispatched" },
    });
    expect(await budget(pg.setup).readRequest(fixture.worldId, ambiguous!.requestKey)).toMatchObject({
      state: "unknown", reserveMicroUsd: 150_000,
    });
    await expect(permit(c, unsent!)(true)).rejects.toBeDefined();
  } finally { await fixture.end(); await pg.close(); }
});

it.skipIf(!database)("keeps Retry-After and systemic failures in the world lock across waves and workers", async () => {
  const pg = postgres(), fixture = await world(pg.setup, 4);
  const [limited, firstFailure, secondFailure, next] = fixture.bindings;
  const holdUntil = Date.now() + 45_000;
  const nextLedger = parallelHidePurchaseLedger(pg.container(pg.clients[2]!), budget(pg.clients[2]!), next!);
  try {
    await recordParallelPaintIncident(pg.container(pg.clients[1]!), limited!, { retryAt: holdUntil });
    await expect(nextLedger.reserve(fixture.worldId, paintTerms(next!))).rejects.toMatchObject({ retryAt: holdUntil });
    await recordParallelPaintIncident(pg.container(pg.clients[1]!), firstFailure!, { failure: "provider" });
    await recordParallelPaintIncident(pg.container(pg.clients[2]!), firstFailure!, { failure: "provider" });
    await expect(nextLedger.reserve(fixture.worldId, paintTerms(next!))).rejects.toMatchObject({ retryAt: holdUntil });
    await recordParallelPaintIncident(pg.container(pg.clients[2]!), secondFailure!, { failure: "provider" });
    await expect(nextLedger.reserve(fixture.worldId, paintTerms(next!))).rejects.toMatchObject({ code: "world_held" });
    expect(await budget(pg.setup).readRequest(fixture.worldId, paintTerms(next!).requestKey)).toBeNull();
  } finally { await fixture.end(); await pg.close(); }
});

it.skipIf(!database)("serializes six paints, review cover conversions, identity and repair at the world and daily boundaries", async () => {
  const pg = postgres(), pilot = await world(pg.setup, 6), competing = await world(pg.setup, 0);
  try {
    for (const fixture of [pilot, competing]) await pinParallelHides(pg.setup, fixture.gameId);
    await budget(pg.setup).reserve(pilot.worldId, { requestKey: "synthetic-initial-identity", scope: "identity",
      operationFingerprint: "synthetic-initial-identity", reserveMicroUsd: 1_600_000 });
    const daily = await dailyGenerationSpend(pg.setup);
    settings.dailyCents = Math.ceil(daily.totalCents) + 240;

    const six = await Promise.all(pilot.bindings.map((binding, index) => {
      const client = pg.clients[1 + index % 2]!;
      return parallelHidePurchaseLedger(pg.container(client), budget(client), binding).reserve(pilot.worldId, paintTerms(binding));
    }));
    expect(six.filter(result => result.acquired)).toHaveLength(6);
    const [first] = pilot.bindings;
    const imageSha256 = "3".repeat(64);
    const variant = await pg.setup.targetVariantAsset.findUniqueOrThrow({ where: { id: first!.variantId } });
    await pg.setup.targetVariantAsset.update({ where: { id: first!.variantId }, data: { status: "GENERATED",
      judgeJson: JSON.stringify({ ...JSON.parse(variant.judgeJson!), judgedSha256: imageSha256 }) } });

    const spend = (index: number, assessment?: { variantId: string; imageSha256: string }) => {
      const db = pg.clients[index]!;
      return boardWizardBudgetOf({ ...pg.container(db), storage: { id: "db" } } as Container, 1, {}, undefined, assessment);
    };
    const cover = { variantId: first!.variantId, imageSha256 };
    const reserve = (worker: ReturnType<typeof spend>, worldId: string, requestKey: string, scope: "judge" | "identity" | "repair", reserveMicroUsd: number) =>
      worker.reserve(worldId, { requestKey, scope, reserveMicroUsd, operationFingerprint: requestKey });
    const results = await Promise.allSettled([
      reserve(spend(1, cover), pilot.worldId, "synthetic-quality", "judge", 120_000),
      reserve(spend(2, cover), pilot.worldId, "synthetic-continuity", "judge", 130_000),
      reserve(spend(1), pilot.worldId, "synthetic-repair", "repair", 1),
      reserve(spend(2), pilot.worldId, "synthetic-revision", "identity", 1),
      reserve(spend(1), competing.worldId, "synthetic-uncovered-review", "judge", 10_000),
    ]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "fulfilled", "rejected", "rejected", "rejected"]);
    const next = await dailyGenerationSpend(pg.setup);
    expect(next.ledgerMicroUsd - daily.ledgerMicroUsd).toBe(1_150_000);
    expect((await spend(0).audit(pilot.worldId)).committedMicroUsd).toBe(2_750_000);
    expect((await spend(0).audit(competing.worldId)).committedMicroUsd).toBe(0);
  } finally { settings.dailyCents = 0; await pilot.end(); await competing.end(); await pg.close(); }
}, 45_000);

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
      await expect(purchaseOnce({ ledger: initial, store: new PrismaRetainedPurchaseStore(pg.setup) }, {
        worldId: fixture.worldId, ...paintTerms(first!), authorizeDispatch: permit(pg.container(pg.setup), first!),
        buy: async () => ({ bytes: editBytes(first!, "synthetic paint"), evidence: { providerNamespace: "synthetic", providerRequestId: fixture.gameId,
          usageId: "synthetic-image-reply", model: "synthetic", amountMicroUsd: 150_000, costBasis: "provider-billed", rawUsage: { synthetic: true } } }),
      })).resolves.toMatchObject({ kind: "bought" });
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
    await expect(live.reserve(fixture.worldId, { ...terms, reserveMicroUsd: 0 })).rejects.toThrow("charge bound");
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
      const buy = vi.fn(async () => ({ bytes: editBytes(binding, "synthetic paint"), evidence: {
        providerNamespace: "synthetic", providerRequestId: fixture.gameId, usageId: "synthetic-first-dispatch",
        model: "synthetic", amountMicroUsd: 140_000, costBasis: "provider-billed" as const, rawUsage: { synthetic: true },
      } }));
      const input = { worldId: fixture.worldId, ...paintTerms(binding), buy, authorizeDispatch: permit(pg.container(pg.setup), binding) };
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
    const bytes = editBytes(binding, "synthetic paint billed over the maximum");
    const buy = vi.fn(async () => ({ bytes, evidence: { providerNamespace: "synthetic", providerRequestId: fixture.gameId,
      usageId: "synthetic-overrun", model: "synthetic", amountMicroUsd: 150_001, costBasis: "provider-billed" as const,
      rawUsage: { synthetic: true } } }));
    const input = { worldId: fixture.worldId, ...paintTerms(binding), buy, authorizeDispatch: permit(pg.container(pg.setup), binding) };
    await expect(purchaseOnce({ ledger: guarded, store }, input)).rejects.toMatchObject({ code: "world_held" });
    expect(await ledger.audit(fixture.worldId)).toMatchObject({ settledMicroUsd: 150_001, overrunRequestKeys: [binding.requestKey] });
    expect(await store.get(fixture.worldId, binding.requestKey)).toMatchObject({ bytes, evidence: { amountMicroUsd: 150_001 } });
    const other = pg.clients[1]!;
    await expect(purchaseOnce({ ledger: parallelHidePurchaseLedger(pg.container(other), budget(other), binding),
      store: new PrismaRetainedPurchaseStore(other) }, input)).rejects.toMatchObject({ code: "world_held" });
    expect(buy).toHaveBeenCalledTimes(1);
  } finally { await fixture.end(); await pg.close(); }
}, 25_000);

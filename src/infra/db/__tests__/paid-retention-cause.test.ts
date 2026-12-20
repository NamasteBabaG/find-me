import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../../lib/test-schema";
import type { Container } from "../../../services/container";
import { LocalPatchDeleted, LocalPatchRetainedPurchaseStore } from "../../../services/generation/local-patch-lifecycle";
import { purchaseOnce } from "../../../services/generation/paid-operation";
import { WorldBudget } from "../../../domain/generation/world-budget";
import { CasWorldBudgetRepository } from "../world-budget-repository";
import { PrismaWorldBudgetStore } from "../prisma-world-budget-store";
import { PrismaRetainedPurchaseStore, retainedPurchaseKey } from "../prisma-retained-purchase-store";

let directory: string, db: PrismaClient, reopened: PrismaClient, sequence = 0;
beforeAll(async () => {
  directory = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-paid-retention-")));
  const url = "file:" + path.join(directory, "fixture.db").replaceAll("\\", "/");
  db = new PrismaClient({ datasources: { db: { url } } });
  reopened = new PrismaClient({ datasources: { db: { url } } });
  await applyTestSchema(db);
}, 60_000);
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await Promise.all([db.$disconnect(), reopened.$disconnect()]);
  if (path.dirname(directory) === realpathSync(tmpdir()) && path.basename(directory).startsWith("findme-paid-retention-"))
    rmSync(directory, { recursive: true });
});

const dbError = (code: string) => new Prisma.PrismaClientKnownRequestError("synthetic-driver-details", {
  code, clientVersion: "test", meta: { detail: "synthetic-driver-details" },
});
const wallet = (client: PrismaClient) => new WorldBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(client)));
const bytes = Buffer.from("synthetic-render");
const requestKey = "hide-3:render:1";

async function fixture(unpriced = false) {
  const gameId = "fixture-" + ++sequence, worldId = gameId + ":board-wizard";
  await db.user.create({ data: { id: gameId, email: gameId + "@example.invalid" } });
  await db.game.create({ data: { id: gameId, ownerId: gameId, packageTier: "ONE_WORLD", status: "TARGETS_GENERATING", sceneCount: 9 } });
  const evidence = { providerNamespace: "synthetic", providerRequestId: "req-" + gameId, usageId: "usage-" + gameId,
    rawUsage: { image_tokens: 1 }, model: "synthetic", amountMicroUsd: 1_000, costBasis: "provider-billed" as const };
  const buy = vi.fn(async () => unpriced ? { bytes, unknownReason: "no usage" } : { bytes, evidence });
  const input = { worldId, requestKey, scope: "image" as const, operationFingerprint: "a".repeat(64), reserveMicroUsd: 5_000, buy };

  // Fail *inside* the real store, after SQLite staged a write, or after
  // actual commit. Only retention transactions see these fault hooks.
  const onRead = vi.fn(async () => {}), onWrite = vi.fn(async () => {});
  const onRollback = vi.fn(async () => {}), onCommit = vi.fn(async () => {});
  const scoped = db.$extends({ query: { fileBlob: {
    async findUnique({ args, query }) { await onRead(); return query(args); },
    async create({ args, query }) { const created = await query(args); await onWrite(); return created; },
  } } }) as unknown as PrismaClient;
  const transact = vi.fn(async (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: Parameters<PrismaClient["$transaction"]>[1]) => {
    const result = await scoped.$transaction(work, options).catch(async error => { await onRollback(); throw error; });
    await onCommit();
    return result;
  });
  const injected = new Proxy(db, { get: (target, key) => key === "$transaction" ? transact : Reflect.get(target, key) });
  const run = (client = injected) => {
    const ledger = wallet(client);
    return purchaseOnce({ ledger, store: new LocalPatchRetainedPurchaseStore({ db: client } as Container, gameId, ledger) }, input);
  };
  return { gameId, worldId, buy, evidence, run, onRead, onWrite, onRollback, onCommit,
    autocommit: () => purchaseOnce({ ledger: wallet(db), store: new PrismaRetainedPurchaseStore(db) }, input),
    restart: () => run(reopened), request: () => wallet(reopened).readRequest(worldId, requestKey),
    read: () => new PrismaRetainedPurchaseStore(reopened).get(worldId, requestKey) };
}

describe("retaining paid replies through the deletion fence", () => {
  it("retries the entire autocommit put after a confirmed abort without rebuying the answer", async () => {
    const f = await fixture();
    const reads = vi.spyOn(db.fileBlob, "findUnique");
    const writes = vi.spyOn(db.fileBlob, "create").mockRejectedValueOnce(dbError("P2034"));
    expect(await f.autocommit()).toMatchObject({ kind: "bought", bytes, evidence: f.evidence });
    expect(reads).toHaveBeenCalledTimes(3); // Before dispatch and before each insert.
    expect(writes).toHaveBeenCalledTimes(2);
    expect(await f.restart()).toMatchObject({ kind: "bought", replayed: true, bytes });
    expect(f.buy).toHaveBeenCalledTimes(1);
  });

  it("never queries the aborted transaction for a duplicate key winner", async () => {
    const f = await fixture();
    f.onWrite.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("fixture duplicate", {
      code: "P2002", clientVersion: "test", meta: { modelName: "FileBlob", target: ["key"] },
    }));
    await expect(f.run()).rejects.toMatchObject({ code: "storage-unavailable" });
    expect(f.onWrite).toHaveBeenCalledTimes(1);
    expect(f.onRead).toHaveBeenCalledTimes(2);
    expect(f.onRead.mock.invocationCallOrder[1]).toBeGreaterThan(f.onRollback.mock.invocationCallOrder[0]!);
    expect(await f.restart()).toMatchObject({ kind: "in-progress" });
    expect(f.buy).toHaveBeenCalledTimes(1);
  });

  it.each(["onRead", "onWrite"] as const)("recovers a wrapped P2034 in %s without another purchase", async stage => {
    const f = await fixture();
    f[stage].mockRejectedValueOnce(dbError("P2034"));
    expect(await f.run()).toMatchObject({ kind: "bought", bytes, evidence: f.evidence });
    expect(f.onRollback).toHaveBeenCalledTimes(1);
    expect(f.onWrite).toHaveBeenCalledTimes(stage === "onWrite" ? 2 : 1);
    expect(await f.request()).toMatchObject({ state: "settled", evidence: f.evidence });
    expect(await f.restart()).toMatchObject({ kind: "bought", replayed: true, bytes, evidence: f.evidence });
    expect(f.buy).toHaveBeenCalledTimes(1);
  });

  it.each(["driver", "Prisma"])("bounds repeated %s serialization aborts at three writes and preserves the reservation", async source => {
    const f = await fixture();
    const cause = source === "driver" ? Object.assign(new Error("synthetic-driver-details"), { code: "40001" })
      : new Prisma.PrismaClientKnownRequestError("synthetic-driver-details", { code: "P2010", clientVersion: "test", meta: { code: "40001" } });
    f.onWrite.mockRejectedValue(cause);
    await expect(f.run()).rejects.toMatchObject({ code: "storage-unavailable", cause });
    expect(f.onWrite).toHaveBeenCalledTimes(3);
    expect(await f.request()).toMatchObject({ state: "pending", reserveMicroUsd: 5_000 });
    expect(await f.read()).toBeNull();
    expect(await f.restart()).toMatchObject({ kind: "in-progress" });
    expect(f.buy).toHaveBeenCalledTimes(1);
  });

  it.each(["P2028", "P2024", "P1017"])("never retries an ambiguous %s during FileBlob.create or rebuys a missing answer", async code => {
    const f = await fixture(), cause = dbError(code);
    f.onWrite.mockRejectedValueOnce(cause);
    const error = await f.run().catch((e: Error) => e);
    expect(error).toMatchObject({ code: "storage-unavailable", permanent: false });
    expect(error instanceof Error && error.cause).toBe(cause);
    expect(Object.keys(error)).not.toContain("cause");
    expect([String(error), JSON.stringify(error), inspect(error), inspect(structuredClone(error))].join()).not.toContain("synthetic-driver-details");
    expect(f.onWrite).toHaveBeenCalledTimes(1);
    expect(await f.read()).toBeNull();
    expect(await f.request()).toMatchObject({ state: "pending", reserveMicroUsd: 5_000 });
    expect(await f.restart()).toMatchObject({ kind: "in-progress" });
    expect(f.buy).toHaveBeenCalledTimes(1);
  });

  it("fails a pre-purchase read without treating it as an empty slot", async () => {
    const f = await fixture(), cause = dbError("P2028");
    vi.spyOn(db.fileBlob, "findUnique").mockRejectedValueOnce(cause);
    await expect(f.run()).rejects.toMatchObject({ code: "storage-unavailable", cause });
    expect(f.buy).not.toHaveBeenCalled();
    expect(await f.request()).toBeNull();
  });

  it.each([false, true])("confirms a lost commit acknowledgement by reading once, with unpriced=%s", async unpriced => {
    const f = await fixture(unpriced);
    const put = vi.spyOn(PrismaRetainedPurchaseStore.prototype, "put");
    f.onCommit.mockRejectedValueOnce(dbError("P2028"));
    const expected = unpriced ? { kind: "unresolved", bytes } : { kind: "bought", bytes, evidence: f.evidence };
    expect(await f.run()).toMatchObject(expected);
    expect(put).toHaveBeenCalledTimes(1);
    expect(f.onRead).toHaveBeenCalledTimes(2);
    expect(f.onWrite).toHaveBeenCalledTimes(1);
    expect(await f.request()).toMatchObject({ state: unpriced ? "unknown" : "settled" });
    expect(await f.restart()).toMatchObject(expected);
    expect(f.buy).toHaveBeenCalledTimes(1);
  });

  it("retries the read-only confirmation after a rollback without replaying the uncertain write", async () => {
    const f = await fixture();
    f.onCommit.mockRejectedValueOnce(dbError("P2028"));
    f.onRead.mockResolvedValueOnce(undefined).mockRejectedValueOnce(dbError("P2034"));
    expect(await f.run()).toMatchObject({ kind: "bought", bytes, evidence: f.evidence });
    expect(f.onRead).toHaveBeenCalledTimes(3);
    expect(f.onWrite).toHaveBeenCalledOnce();
    expect(f.buy).toHaveBeenCalledOnce();
    expect(await f.request()).toMatchObject({ state: "settled", evidence: f.evidence });
  });

  it("leaves an unreadable confirmation pending, then settles the durable answer from another client", async () => {
    const f = await fixture(), lost = dbError("P2028");
    f.onCommit.mockRejectedValueOnce(lost);
    f.onRead.mockResolvedValueOnce(undefined).mockRejectedValue(dbError("P2034"));
    await expect(f.run()).rejects.toBe(lost);
    expect(f.onWrite).toHaveBeenCalledTimes(1);
    expect(await f.request()).toMatchObject({ state: "pending" });
    expect(await f.restart()).toMatchObject({ kind: "bought", replayed: true, settledFromRetained: true, bytes, evidence: f.evidence });
    expect(await f.request()).toMatchObject({ state: "settled", evidence: f.evidence });
    expect(f.buy).toHaveBeenCalledTimes(1);
  });

  it("never accepts a changed receipt behind identical bytes after a lost acknowledgement", async () => {
    const f = await fixture();
    f.onCommit.mockImplementationOnce(async () => {
      const where = { key: retainedPurchaseKey(f.worldId, requestKey) };
      const row = await db.fileBlob.findUniqueOrThrow({ where });
      const wire = JSON.parse(Buffer.from(row.data).toString("utf8"));
      wire.evidence.amountMicroUsd++;
      await db.fileBlob.update({ where, data: { data: Buffer.from(JSON.stringify(wire)) } });
      throw dbError("P2028");
    });
    await expect(f.run()).rejects.toMatchObject({ code: "P2028" });
    expect(f.onWrite).toHaveBeenCalledTimes(1);
    expect(await f.request()).toMatchObject({ state: "pending" });
    expect(f.buy).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("rechecks deletion after rollback, keeps only the financial outcome with unpriced=%s", async unpriced => {
    const f = await fixture(unpriced);
    f.onWrite.mockRejectedValueOnce(dbError("P2034"));
    f.onRollback.mockImplementationOnce(async () => {
      await db.game.update({ where: { id: f.gameId }, data: { status: "DELETED", deletedAt: new Date() } });
    });
    await expect(f.run()).rejects.toBeInstanceOf(LocalPatchDeleted);
    expect(f.onWrite).toHaveBeenCalledTimes(1);
    expect(await f.request()).toMatchObject(unpriced ? { state: "unknown" } : { state: "settled", evidence: f.evidence });
    expect(await f.read()).toBeNull();
    expect(await f.restart()).toMatchObject({ kind: "unresolved" });
    expect(f.buy).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("honors deletion between a lost acknowledgement and confirmation with unpriced=%s", async unpriced => {
    const f = await fixture(unpriced);
    f.onCommit.mockImplementationOnce(async () => {
      await db.$transaction([
        db.game.update({ where: { id: f.gameId }, data: { status: "DELETED", deletedAt: new Date() } }),
        db.fileBlob.delete({ where: { key: retainedPurchaseKey(f.worldId, requestKey) } }),
      ]);
      throw dbError("P2028");
    });
    await expect(f.run()).rejects.toBeInstanceOf(LocalPatchDeleted);
    expect(await f.request()).toMatchObject(unpriced ? { state: "unknown" } : { state: "settled", evidence: f.evidence });
    expect(await f.read()).toBeNull();
    expect(await f.restart()).toMatchObject({ kind: "unresolved" });
    expect(f.onWrite).toHaveBeenCalledTimes(1);
    expect(f.buy).toHaveBeenCalledTimes(1);
  });
});

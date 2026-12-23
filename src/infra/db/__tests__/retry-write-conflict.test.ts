import { Prisma, type PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  confirmedWriteConflict, createWriteLane, propagateWriteConflict, retryDatabaseWrite, withTransactionRetry,
} from "../retry-write-conflict";
import { PrismaWorldBudgetStore } from "../prisma-world-budget-store";

const dbError = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError("synthetic", { code, meta, clientVersion: "test" });
const sql = () => Object.assign(new Error("synthetic"), { code: "40001" });

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("whole database unit replay", () => {
  it.each([dbError("P2034"), dbError("P2010", { code: "40001" }), sql(),
    new Error("retention", { cause: new Error("read", { cause: dbError("P2034") }) })])(
    "repeats the fence, read and write from a fresh snapshot after a rollback", async reason => {
      const committed: number[] = [], checked: number[] = [];
      const transaction = vi.fn(async (work: (tx: { id: number }) => Promise<number>, options: { isolationLevel: string }) => {
        expect(options.isolationLevel).toBe("Serializable");
        const id = checked.length + 1;
        const result = await work({ id });
        if (id === 1) throw reason;
        committed.push(result);
        return result;
      });
      const db = { $transaction: transaction } as unknown as PrismaClient;
      expect(await withTransactionRetry(db, async tx => {
        const id = (tx as unknown as { id: number }).id;
        checked.push(id);
        return id;
      }, { isolationLevel: "Serializable" })).toBe(2);
      expect(checked).toEqual([1, 2]);
      expect(committed).toEqual([2]);
    });

  it("propagates a cancelled evidence read inside a transaction only", async () => {
    const read = vi.fn().mockRejectedValueOnce(sql()).mockResolvedValueOnce("evidence");
    const checked = async () => {
      try { return await read(); }
      catch (error) { propagateWriteConflict(error); return null; }
    };
    expect(await retryDatabaseWrite(checked)).toEqual("evidence");
    expect(() => propagateWriteConflict(sql())).not.toThrow();
    read.mockRejectedValueOnce(new Error("invalid evidence"));
    expect(await retryDatabaseWrite(checked)).toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
  });

  it.each(["P1008", "P1001", "P2002", "P2024", "P2028", "P1017", "P2010"])(
    "does not retry a transaction after its callback ran and the outcome is %s", async code => {
      const work = vi.fn(async () => true);
      const problem = dbError(code, { code: "08007" });
      const db = { $transaction: async (run: () => Promise<void>) => { await run(); throw problem; } };
      await expect(withTransactionRetry(db as unknown as PrismaClient, work)).rejects.toBe(problem);
      expect(work).toHaveBeenCalledOnce();
    });

  it("does not classify error text, domain codes, unrelated metadata or a circular chain as a rollback", () => {
    const circular = new Error("P2034: 40001");
    circular.cause = circular;
    for (const problem of [circular, { code: "P2034" }, "40001", dbError("P2028", { code: "40001" })]) {
      expect(confirmedWriteConflict(problem)).toBe(false);
    }
  });

  it("does not multiply nested limits and leaves unrelated games independent", async () => {
    const failed = vi.fn(async () => { throw sql(); });
    const done = vi.fn().mockRejectedValueOnce(sql()).mockResolvedValueOnce(true);
    const both = await Promise.allSettled([
      retryDatabaseWrite(() => retryDatabaseWrite(failed, { attempts: 5 })),
      retryDatabaseWrite(done),
    ]);
    expect(both.map(r => r.status)).toEqual(["rejected", "fulfilled"]);
    expect(failed).toHaveBeenCalledTimes(3);
    expect(done).toHaveBeenCalledTimes(2);
  });

  it("coordinates competing retries even when the default three attempts are used", async () => {
    let concurrent = 0, peak = 0;
    const pass = async () => {
      peak = Math.max(peak, ++concurrent);
      await new Promise(resolve => setTimeout(resolve, 4));
      concurrent--;
    };
    vi.spyOn(Math, "random").mockReturnValue(0);
    const writes = Array.from({ length: 10 }, () => vi.fn(pass).mockRejectedValueOnce(sql()));
    await Promise.all(writes.map(work => retryDatabaseWrite(work)));
    expect(peak).toBe(1);
    writes.forEach(work => expect(work).toHaveBeenCalledTimes(2));
  });

  it("drains first attempts before a recovery and admits later work only after the recovery", async () => {
    const gate = createWriteLane();
    const events: string[] = [];
    let release!: () => void, finish!: () => void;
    const held = gate(async () => { events.push("live"); await new Promise<void>(r => { release = r; }); }, false);
    await gate(async () => { events.push("parallel"); }, false);
    const retry = gate(async () => { events.push("retry"); await new Promise<void>(r => { finish = r; }); });
    const third = gate(async () => { events.push("new"); }, false);
    await Promise.resolve();
    expect(events).toEqual(["live", "parallel"]);
    release();
    await held;
    expect(events).toEqual(["live", "parallel", "retry"]);
    finish();
    await Promise.all([retry, third]);
    expect(events).toEqual(["live", "parallel", "retry", "new"]);
  });

  it("does not run expired work later or let it release a slot it never owned", async () => {
    vi.useFakeTimers();
    const gate = createWriteLane();
    let release!: () => void;
    const held = gate(() => new Promise<void>(r => { release = r; }));
    const expired = vi.fn(), next = vi.fn(async () => true);
    const timed = expect(gate(expired, true, Date.now() + 9_000)).rejects.toThrow("deadline");
    const queued = gate(next);
    await vi.advanceTimersByTimeAsync(10_000);
    await timed;
    expect(next).not.toHaveBeenCalled();
    release();
    await held;
    await expect(queued).resolves.toBe(true);
    expect(expired).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
  });

  it("includes private reservation turns in the global drain without nesting the same queue", async () => {
    vi.useFakeTimers();
    const lane = createWriteLane();
    let release!: () => void;
    const held = retryDatabaseWrite(() => retryDatabaseWrite(() => new Promise<void>(r => { release = r; }), { lane }), { lane });
    const save = vi.fn().mockRejectedValueOnce(sql()).mockResolvedValueOnce("stored");
    const answer = retryDatabaseWrite(save);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(save).toHaveBeenCalledOnce();
    release();
    await held;
    await expect(answer).resolves.toBe("stored");
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("respects the deadline before jitter and after a pending writer releases a local lane", async () => {
    const problem = sql(), immediate = vi.fn().mockRejectedValue(problem);
    await expect(retryDatabaseWrite(immediate, { deadlineAt: Date.now() + 10 })).rejects.toBe(problem);
    expect(immediate).toHaveBeenCalledOnce();
    vi.useFakeTimers();
    const lane = createWriteLane();
    let unlock!: () => void;
    const first = lane(() => new Promise<void>(resolve => { unlock = resolve; }));
    const waiting = vi.fn();
    const blocked = retryDatabaseWrite(waiting, { lane, deadlineAt: Date.now() + 500 });
    vi.advanceTimersByTime(1_000);
    unlock();
    await first;
    await expect(blocked).rejects.toThrow("deadline");
    expect(waiting).not.toHaveBeenCalled();
  });

  it("bounds and randomizes backoff outside the transaction without cutting off a running commit", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.25);
    const write = vi.fn().mockRejectedValueOnce(sql()).mockRejectedValueOnce(sql())
      .mockImplementationOnce(() => new Promise<boolean>(r => setTimeout(() => r(true), 1000)));
    const pending = retryDatabaseWrite(write, { deadlineAt: Date.now() + 200 });
    await vi.advanceTimersByTimeAsync(44);
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(90);
    expect(write).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1001);
    expect(await pending).toBe(true);
    expect(write).toHaveBeenCalledTimes(3);
  });
});

describe("opt-in replay of a transaction that expired inside its own callback", () => {
  const expired = () => dbError("P2028", { error: "Transaction already closed: A query cannot be executed on an expired transaction." });
  // The first query runs past the interactive timeout and the engine refuses it.
  const expiringDb = (failures: unknown[]) => {
    const transaction = vi.fn(async (run: (tx: object) => Promise<unknown>) => run({}));
    const query = vi.fn(async () => { const next = failures.shift(); if (next) throw next; return { count: 1 }; });
    return { db: { $transaction: transaction } as unknown as PrismaClient, query, transaction };
  };

  it("replays once when the callback itself was refused with P2028", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { db, query, transaction } = expiringDb([expired()]);
    await expect(withTransactionRetry(db, async () => { await query(); return "fenced"; }, undefined,
      { retryExpiredInCallback: true })).resolves.toBe("fenced");
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("keeps P2028 terminal for every caller that did not opt in", async () => {
    const problem = expired();
    const { db, query } = expiringDb([problem]);
    await expect(withTransactionRetry(db, async () => { await query(); })).rejects.toBe(problem);
    expect(query).toHaveBeenCalledOnce();
  });

  it("does not replay a P2028 that the callback did not throw", async () => {
    const work = vi.fn(async () => true);
    const atCommit = expired();
    const committing = { $transaction: async (run: () => Promise<void>) => { await run(); throw atCommit; } };
    await expect(withTransactionRetry(committing as unknown as PrismaClient, work, undefined,
      { retryExpiredInCallback: true })).rejects.toBe(atCommit);
    expect(work).toHaveBeenCalledOnce();
    // A different P2028 instance than the one rejected inside is not the same proof.
    const inside = expired(), outside = expired();
    const swapped = { $transaction: async (run: () => Promise<void>) => { try { await run(); } catch { throw outside; } } };
    const refused = vi.fn(async () => { throw inside; });
    await expect(withTransactionRetry(swapped as unknown as PrismaClient, refused, undefined,
      { retryExpiredInCallback: true })).rejects.toBe(outside);
    expect(refused).toHaveBeenCalledOnce();
  });

  it("fails on a second expiry after its single replay", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const second = expired();
    const { db, query } = expiringDb([expired(), second, expired()]);
    await expect(withTransactionRetry(db, async () => { await query(); }, undefined,
      { attempts: 5, retryExpiredInCallback: true })).rejects.toBe(second);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("is enabled only at audited pre-purchase boundaries", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = join(__dirname, "..", "..", "..");
    const users: string[] = [];
    const walk = (dir: string) => readdirSync(dir).forEach(name => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) { if (name !== "__tests__") walk(path); return; }
      if (!/\.tsx?$/.test(name)) return;
      const text = readFileSync(path, "utf8");
      for (const line of text.split("\n")) if (line.includes("retryExpiredInCallback")) users.push(`${path.slice(root.length + 1).replace(/\\/g, "/")}: ${line.trim()}`);
    });
    walk(root);
    const callers = users.filter(line => !line.startsWith("infra/db/retry-write-conflict.ts"));
    expect(callers.sort()).toEqual([
      expect.stringMatching(/^services\/generation\/local-patch-board-review\.ts: await withTransactionRetry\(c\.db, async tx => \{ await fenceLocalPatchImages\(tx, game\.id\); await deps\.fence\(tx\); \}, undefined, \{ retryExpiredInCallback: true \}\);$/),
      'services/generation/local-patch-world.ts: { isolationLevel: "Serializable" }, { retryExpiredInCallback: true, deadlineAt: options.hardDeadlineAt })',
    ]);
  });
});

describe("autocommit settlement", () => {
  it("reuses the exact revision, including when guarded reservations are enabled", async () => {
    const updateMany = vi.fn().mockRejectedValueOnce(sql()).mockResolvedValueOnce({ count: 0 });
    const guard = vi.fn();
    const db = { worldBudgetLedger: { updateMany } } as unknown as PrismaClient;
    const store = PrismaWorldBudgetStore.withPendingGuard(db, guard);
    const worldId = "demo:board-wizard";
    expect(await store.compareAndSwap(worldId, 4, { worldId, requests: [] })).toBe(false);
    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(updateMany.mock.calls[0]).toEqual(updateMany.mock.calls[1]);
    expect(guard).not.toHaveBeenCalled();
  });
});

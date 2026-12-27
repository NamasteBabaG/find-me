import { describe, expect, it, vi } from "vitest";
import { ImageCapacityRefusal, UnsentPaint } from "@/domain/generation/image-capacity";
import {
  RETAINED_PURCHASE_VERSION, abandonReservation, purchaseOnce, retainedPayloadDigest,
  RetainedPurchaseRefused,
  type ImageCapacityPermit, type PurchaseInput, type PurchaseLedger, type RetainedPurchase, type RetainedPurchaseStore,
} from "../paid-operation";
import { WorldBudgetError } from "../world-budget";
import type { WorldBudgetRequest, WorldChargeEvidence } from "../world-budget";

/**
 * Two things are being proved here, and the second is the dangerous one.
 *
 *   reserve ──► call ──► [A] ──► retain ──► [B] ──► settle
 *
 * Interrupt at A and a restart must refuse; interrupt at B and it must settle
 * from what was retained. AND: a replay must prove it is replaying the same
 * operation, or a request whose inputs changed gets the previous child's
 * picture handed back as if it were its own.
 */

/** A complete receipt. No cast: a fixture missing a required field tests nothing. */
const evidence = (id: string, over: Partial<WorldChargeEvidence> = {}): WorldChargeEvidence => ({
  providerNamespace: "openai:test", providerRequestId: id, usageId: `usage-${id}`,
  rawUsage: { total: 1 }, model: "gpt-image-2", amountMicroUsd: 48_800,
  costBasis: "provider-billed", ...over,
});

const FINGERPRINT_A = "a".repeat(64), FINGERPRINT_B = "b".repeat(64);

/**
 * Durable state that outlives a "process": the maps are the disk, and each run
 * gets FRESH adapters over them, so nothing is carried across in a closure.
 */
function world() {
  const rows = new Map<string, WorldBudgetRequest>();
  const retained = new Map<string, RetainedPurchase>();
  const at = (worldId: string, key: string) => `${worldId}\0${key}`;

  const process = (fail?: { at: "buy" | "retain" | "settle" | "markUnknown" }) => {
    const dispatched: string[] = [];
    const ledger: PurchaseLedger = {
      readRequest: async (w, k) => rows.get(at(w, k)) ?? null,
      reserve: async (w, input) => {
        if (rows.has(at(w, input.requestKey))) return { acquired: false };
        rows.set(at(w, input.requestKey), { ...input, origin: "reserved", state: "pending", unknownReasons: [], conflicts: [] } as unknown as WorldBudgetRequest);
        return { acquired: true };
      },
      settle: async (w, k, ev) => {
        if (fail?.at === "settle") throw new Error("process died before the ledger was written");
        // Like the real ledger: a receipt it cannot record is refused, and that
        // refusal is permanent rather than something to try again.
        if (typeof ev.costBasis !== "string") throw new WorldBudgetError("invalid_input", "Charge evidence requires a cost basis");
        rows.set(at(w, k), { ...rows.get(at(w, k))!, state: "settled", evidence: ev } as WorldBudgetRequest);
      },
      markUnknown: async (w, k, reason) => {
        if (fail?.at === "markUnknown") throw new Error("process died before the hold was written");
        const row = rows.get(at(w, k));
        if (row) rows.set(at(w, k), { ...row, state: "unknown", unknownReasons: [reason] } as WorldBudgetRequest);
      },
    };
    const store: RetainedPurchaseStore = {
      put: async (w, k, value) => {
        if (fail?.at === "retain") throw new Error("process died before the bytes were kept");
        retained.set(at(w, k), value);
      },
      get: async (w, k) => retained.get(at(w, k)) ?? null,
    };
    const buy = (id: string, bytes: string) => async () => {
      if (fail?.at === "buy") { dispatched.push(id); throw new Error("socket closed mid-call"); }
      dispatched.push(id);
      return { bytes: Buffer.from(bytes), evidence: evidence(id) };
    };
    return { deps: { ledger, store }, buy, dispatched };
  };

  return { process, rows, retained, at };
}

const request = (over: Partial<PurchaseInput> = {}): Omit<PurchaseInput, "buy"> => ({
  worldId: "world-A", requestKey: "sydney-2:render:1", scope: "image",
  operationFingerprint: FINGERPRINT_A, reserveMicroUsd: 120_000, ...over,
});

describe("a verified image capacity refusal", () => {
  function permits() {
    let retryAt: number | null = null;
    let now = 100;
    const imageCapacity: ImageCapacityPermit = {
      async claim() {
        if (retryAt === null) return null;
        if (now < retryAt) return { retryAt };
        retryAt = null;
        return "claimed";
      },
      async defer(_binding, retryAfterMs) {
        retryAt = now + retryAfterMs;
        return retryAt;
      },
    };
    return { imageCapacity, clock: (time: number) => { now = time; } };
  }

  it("rechecks a proved unsent paint once after restart under the same funded reservation", async () => {
    const w = world(), first = w.process();
    const { imageCapacity } = permits();
    const input = request({ imageCapacity });
    const reserve = vi.spyOn(first.deps.ledger, "reserve");
    const before = new UnsentPaint(input.worldId, input.requestKey, input.operationFingerprint, "db-contention");
    expect(await purchaseOnce(first.deps, { ...input, buy: async () => { throw before; } })).toMatchObject({
      kind: "deferred", reserved: true,
    });
    const cold = w.process();
    const attempts = await Promise.all(["a","b"].map(id => purchaseOnce(cold.deps, { ...input, buy: cold.buy(id,"paint") })));
    expect(attempts.filter(r => r.kind === "bought")).toHaveLength(1);
    expect(reserve).toHaveBeenCalledOnce();
    expect(cold.dispatched).toHaveLength(1);
    expect(w.rows.size).toBe(1);
  });

  it.each([
    new Error("Paint blocked before send: timeout"),
    new UnsentPaint("world-B", "sydney-2:render:1", FINGERPRINT_A, "timeout"),
    new UnsentPaint("world-A", "sydney-2:render:2", FINGERPRINT_A, "timeout"),
    new UnsentPaint("world-A", "sydney-2:render:1", "f".repeat(64), "timeout"),
  ])("keeps an unproved or mismatched exception fully reserved", async error => {
    const w = world(), first = w.process();
    const { imageCapacity } = permits();
    const input = request({ imageCapacity });
    expect(await purchaseOnce(first.deps, { ...input, buy: async () => { throw error; } })).toMatchObject({ kind: "unresolved" });
    const cold = w.process();
    await purchaseOnce(cold.deps, { ...input, buy: cold.buy("second", "paint") });
    expect(cold.dispatched).toEqual([]);
    expect(w.rows.values().next().value).toMatchObject({ state: "unknown", reserveMicroUsd: 120_000 });
  });

  it("cannot buy again if both the guard and saving its deferral fail", async () => {
    const w = world(), first = w.process();
    const { imageCapacity } = permits();
    const input = request({ imageCapacity });
    vi.spyOn(imageCapacity, "defer").mockRejectedValueOnce(Error("database offline"));
    await expect(purchaseOnce(first.deps, { ...input, buy: async () => {
      throw new UnsentPaint(input.worldId, input.requestKey, input.operationFingerprint, "db-unavailable");
    } })).rejects.toThrow("database offline");
    const cold = w.process();
    expect(await purchaseOnce(cold.deps, { ...input, buy: cold.buy("duplicate","paint") })).toMatchObject({ kind: "in-progress" });
    expect(w.rows.values().next().value).toMatchObject({ state: "pending", reserveMicroUsd: 120_000 });
    expect(cold.dispatched).toEqual([]);
  });

  it("retains one reservation over waits and only one request is accepted", async () => {
    const w = world();
    const p = w.process();
    const { imageCapacity, clock } = permits();
    const reserve = vi.spyOn(p.deps.ledger, "reserve");
    const input = request({ imageCapacity });
    const refuse = async () => { throw new ImageCapacityRefusal(50); };
    expect(await purchaseOnce(p.deps, { ...input, buy: refuse })).toMatchObject({
      kind: "deferred", reserved: true, retryAt: 150,
    });
    expect(w.rows.values().next().value).toMatchObject({ state: "pending", unknownReasons: [] });
    expect(await purchaseOnce(p.deps, { ...input, buy: p.buy("early", "early") })).toMatchObject({ retryAt: 150 });
    expect(p.dispatched).toEqual([]);
    clock(150);
    expect(await purchaseOnce(p.deps, { ...input, buy: refuse })).toMatchObject({ retryAt: 200 });

    clock(200);
    const restart = w.process();
    const race = await Promise.all(["first", "second"].map(id =>
      purchaseOnce(restart.deps, { ...input, buy: restart.buy(id, "paid image") })));
    expect(race.some(result => result.kind === "bought")).toBe(true);
    expect(restart.dispatched).toHaveLength(1);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(w.rows.size).toBe(1);
    expect(w.retained.size).toBe(1);
  });

  it("keeps an uncertain retry charged to the reservation with no second send", async () => {
    const w = world();
    const p = w.process();
    const { imageCapacity, clock } = permits();
    const input = request({ imageCapacity });
    await purchaseOnce(p.deps, { ...input, buy: async () => { throw new ImageCapacityRefusal(50); } });
    clock(150);
    const lost = w.process({ at: "buy" });
    expect(await purchaseOnce(lost.deps, { ...input, buy: lost.buy("lost", "") })).toMatchObject({ kind: "unresolved" });
    expect(w.rows.values().next().value?.state).toBe("unknown");
    clock(10_000);
    const restart = w.process();
    await purchaseOnce(restart.deps, { ...input, buy: restart.buy("duplicate", "") });
    expect(restart.dispatched).toEqual([]);
  });
});

describe("one purchase that survives being interrupted", () => {
  it("checks a new storage address before reserving or dispatching", async () => {
    const w = world();
    const p = w.process();
    const reserve = vi.spyOn(p.deps.ledger, "reserve");
    const get = vi.fn(async () => { throw new RetainedPurchaseRefused("invalid request address", true); });
    await expect(purchaseOnce({ ...p.deps, store: { ...p.deps.store, get } },
      { ...request({ requestKey: "body-check/v1" }), buy: p.buy("req-1", "paid answer") }))
      .rejects.toThrow(/invalid request address/);
    expect(get).toHaveBeenCalledWith("world-A", "body-check/v1");
    expect(reserve).not.toHaveBeenCalled();
    expect(p.dispatched).toEqual([]);
    expect(w.rows.size).toBe(0);
  });

  it("does not mistake an unavailable new-key read for an empty slot", async () => {
    const w = world();
    const p = w.process();
    const get = async () => { throw new RetainedPurchaseRefused("storage did not answer", false); };
    await expect(purchaseOnce({ ...p.deps, store: { ...p.deps.store, get } },
      { ...request(), buy: p.buy("req-1", "paid answer") })).rejects.toThrow(/storage did not answer/);
    expect(p.dispatched).toEqual([]);
    expect(w.rows.size).toBe(0);
  });

  it("does not rebuy an orphaned retained purchase", async () => {
    const w = world();
    const first = w.process();
    await purchaseOnce(first.deps, { ...request(), buy: first.buy("req-1", "already paid for") });
    w.rows.delete(w.at("world-A", "sydney-2:render:1"));
    const restarted = w.process();
    const result = await purchaseOnce(restarted.deps, { ...request(), buy: restarted.buy("req-2", "again") });
    expect(result.kind).toBe("unresolved");
    expect((result as { reason: string }).reason).toMatch(/without its ledger reservation/);
    expect((result as { bytes: Buffer }).bytes.toString()).toBe("already paid for");
    expect(restarted.dispatched).toEqual([]);
    expect(w.rows.size).toBe(0);
  });

  it("marks an answered purchase unknown if every retained envelope is permanently refused", async () => {
    const w = world();
    const p = w.process();
    const put = vi.fn(async () => { throw new RetainedPurchaseRefused("payload exceeds storage limit", true); });
    const deps = { ...p.deps, store: { ...p.deps.store, put } };
    const result = await purchaseOnce(deps, { ...request(), buy: p.buy("req-1", "paid but unretained") });
    expect(result.kind).toBe("unresolved");
    expect((result as { reason: string }).reason).toMatch(/could not be durably retained/);
    expect((result as { bytes: Buffer }).bytes.toString()).toBe("paid but unretained");
    expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({ state: "unknown" });
    expect(w.retained.size).toBe(0);
    expect(put).toHaveBeenCalledTimes(2);
    const restarted = w.process();
    expect((await purchaseOnce(restarted.deps, { ...request(), buy: restarted.buy("req-2", "duplicate") })).kind).toBe("unresolved");
    expect(restarted.dispatched).toEqual([]);
  });

  it("reserves, buys, retains and only then settles", async () => {
    const w = world();
    const p = w.process();
    const result = await purchaseOnce(p.deps, { ...request(), buy: p.buy("req-1", "png") });
    expect(result).toMatchObject({ kind: "bought", replayed: false, settledFromRetained: false });
    expect(w.retained.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({
      version: RETAINED_PURCHASE_VERSION, worldId: "world-A", operationFingerprint: FINGERPRINT_A,
      payloadSha256: retainedPayloadDigest(Buffer.from("png")),
    });
  });

  it("buys once when the process dies after retaining but before settling", async () => {
    // Interrupted at B, for real: `settle` throws, the run is abandoned, and a
    // NEW process reads the durable state back through fresh adapters.
    const w = world();
    const crashed = w.process({ at: "settle" });
    await expect(purchaseOnce(crashed.deps, { ...request(), buy: crashed.buy("req-1", "the picture") })).rejects.toThrow(/before the ledger/);
    expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({ state: "pending" });

    const restarted = w.process();
    const result = await purchaseOnce(restarted.deps, { ...request(), buy: restarted.buy("req-2", "bought again") });
    expect(restarted.dispatched).toEqual([]);
    expect(result).toMatchObject({ kind: "bought", replayed: true, settledFromRetained: true });
    expect((result as { bytes: Buffer }).bytes.toString()).toBe("the picture");
    expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({ state: "settled" });
  });

  it("does not dispatch again when the process dies after buying but before retaining", async () => {
    // Interrupted at A: the provider answered and nothing was written down. From
    // a later process this is indistinguishable from a call still in flight, so
    // it says so and dispatches nothing.
    const w = world();
    const crashed = w.process({ at: "retain" });
    await expect(purchaseOnce(crashed.deps, { ...request(), buy: crashed.buy("req-1", "paid for") })).rejects.toThrow(/before the bytes/);
    expect(crashed.dispatched).toEqual(["req-1"]);

    const restarted = w.process();
    const result = await purchaseOnce(restarted.deps, { ...request(), buy: restarted.buy("req-2", "second") });
    expect(restarted.dispatched).toEqual([]);
    expect(result).toMatchObject({ kind: "in-progress" });
    expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({ state: "pending" });
  });

  it("leaves a reservation alone until its owner declares it abandoned", async () => {
    // A healthy worker waiting on a provider looks exactly like a lost dispatch
    // from outside, and marking it unknown on that guess can hold a whole world.
    const w = world();
    const p = w.process();
    await purchaseOnce(p.deps, { ...request(), buy: async () => { throw new Error("never returns"); } }).catch(() => undefined);
    w.rows.set(w.at("world-A", "sydney-2:render:1"), { ...w.rows.get(w.at("world-A", "sydney-2:render:1"))!, state: "pending" } as WorldBudgetRequest);

    const other = w.process();
    expect(await purchaseOnce(other.deps, { ...request(), buy: other.buy("req-2", "x") })).toMatchObject({ kind: "in-progress" });
    expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({ state: "pending" });

    // Only the owner of the lease may make that call.
    await abandonReservation(other.deps.ledger, "world-A", "sydney-2:render:1", "lease expired");
    expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({ state: "unknown" });
  });

  it("keeps the reservation when its own call fails, and does not call it free", async () => {
    const w = world();
    const p = w.process({ at: "buy" });
    const result = await purchaseOnce(p.deps, { ...request(), buy: p.buy("req-1", "x") });
    expect(result).toMatchObject({ kind: "unresolved" });
    expect((result as { reason: string }).reason).toMatch(/socket closed/);
    expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({ state: "unknown" });
  });

  it("never answers a changed request with the previous result", async () => {
    // The dangerous one. A different photograph, prompt or crop is a different
    // operation, and the first version returned whatever sat under the key.
    const w = world();
    const first = w.process();
    await purchaseOnce(first.deps, { ...request(), buy: first.buy("req-1", "child A") });

    const second = w.process();
    const changed = await purchaseOnce(second.deps, { ...request({ operationFingerprint: FINGERPRINT_B }), buy: second.buy("req-2", "child B") });
    expect(second.dispatched).toEqual([]);
    expect(changed).toMatchObject({ kind: "unresolved" });
    expect((changed as { reason: string }).reason).toMatch(/different operation/);

    // A judgement is not a render, even under the same name.
    const scoped = w.process();
    const wrongScope = await purchaseOnce(scoped.deps, { ...request({ scope: "judge" }), buy: scoped.buy("req-3", "verdict") });
    expect(scoped.dispatched).toEqual([]);
    expect(wrongScope).toMatchObject({ kind: "unresolved" });
  });

  it("does not let two worlds sharing a hide id share a picture", async () => {
    // The store used to be keyed on the request alone while the ledger was keyed
    // on the world and the request, so the second world overwrote the first.
    const w = world();
    const a = w.process();
    await purchaseOnce(a.deps, { ...request({ worldId: "world-A" }), buy: a.buy("req-a", "child A") });
    const b = w.process();
    await purchaseOnce(b.deps, { ...request({ worldId: "world-B" }), buy: b.buy("req-b", "child B") });

    const back = w.process();
    const replayed = await purchaseOnce(back.deps, { ...request({ worldId: "world-A" }), buy: back.buy("req-c", "x") });
    expect((replayed as { bytes: Buffer }).bytes.toString()).toBe("child A");
  });

  it("refuses a retained result whose receipt is not the one that was settled", async () => {
    const w = world();
    const p = w.process();
    await purchaseOnce(p.deps, { ...request(), buy: p.buy("req-1", "bought") });
    const key = w.at("world-A", "sydney-2:render:1");
    w.retained.set(key, { ...w.retained.get(key)!, evidence: evidence("req-unrelated") });

    const back = w.process();
    const result = await purchaseOnce(back.deps, { ...request(), buy: back.buy("req-2", "x") });
    expect(back.dispatched).toEqual([]);
    expect(result).toMatchObject({ kind: "unresolved" });
    expect((result as { reason: string }).reason).toMatch(/different bill/);
  });

  it("refuses retained bytes that were swapped under a matching receipt", async () => {
    const w = world();
    const p = w.process();
    await purchaseOnce(p.deps, { ...request(), buy: p.buy("req-1", "bought") });
    const key = w.at("world-A", "sydney-2:render:1");
    w.retained.set(key, { ...w.retained.get(key)!, bytes: Buffer.from("somebody else") });

    const back = w.process();
    const result = await purchaseOnce(back.deps, { ...request(), buy: back.buy("req-2", "x") });
    expect(result).toMatchObject({ kind: "unresolved" });
    expect((result as { reason: string }).reason).toMatch(/do not match their own digest/);
  });

  it("will not silently re-buy a settled purchase whose result was thrown away", async () => {
    const w = world();
    const p = w.process();
    await purchaseOnce(p.deps, { ...request(), buy: p.buy("req-1", "bought") });
    w.retained.delete(w.at("world-A", "sydney-2:render:1"));

    const back = w.process();
    const result = await purchaseOnce(back.deps, { ...request(), buy: back.buy("req-2", "x") });
    expect(back.dispatched).toEqual([]);
    expect((result as { reason: string }).reason).toMatch(/charge twice/);
  });

  it("refuses a retained bill that matches only by its receipt ids", async () => {
    // The ids lined up and everything that costs money did not. Comparing only
    // `providerRequestId`, `usageId` and the namespace made replay the looser of
    // two definitions of "the same charge", and accepted a bill the ledger
    // itself would refuse at settle.
    const w = world();
    const p = w.process();
    await purchaseOnce(p.deps, { ...request(), buy: p.buy("req-1", "bought") });
    const key = w.at("world-A", "sydney-2:render:1");

    for (const altered of [
      { amountMicroUsd: 1 },
      { model: "some-other-model" },
      { rawUsage: { total: 999 } },
      { costBasis: "conservative-upper-estimate" as const },
    ]) {
      w.retained.set(key, { ...w.retained.get(key)!, evidence: evidence("req-1", altered) });
      const back = w.process();
      const result = await purchaseOnce(back.deps, { ...request(), buy: back.buy("req-2", "x") });
      expect(back.dispatched, JSON.stringify(altered)).toEqual([]);
      expect(result.kind, JSON.stringify(altered)).toBe("unresolved");
      expect((result as { reason: string }).reason).toMatch(/different bill/);
    }

    // The same bill written with its keys in another order is still the same bill.
    const settled = w.rows.get(key) as Extract<WorldBudgetRequest, { state: "settled" }>;
    const reordered = Object.fromEntries(Object.entries(settled.evidence).reverse()) as unknown as WorldChargeEvidence;
    w.retained.set(key, { ...w.retained.get(key)!, evidence: reordered });
    const same = w.process();
    expect((await purchaseOnce(same.deps, { ...request(), buy: same.buy("req-3", "x") })).kind).toBe("bought");
  });

  it("does not report work somebody already gave up on as still in flight", async () => {
    // After `abandonReservation` the row is `unknown` and the world is held. A
    // caller that only watches for `in-progress` would wait for it forever.
    const w = world();
    const p = w.process();
    await purchaseOnce(p.deps, { ...request(), buy: p.buy("req-1", "x") }).catch(() => undefined);
    w.rows.set(w.at("world-A", "sydney-2:render:1"), { ...w.rows.get(w.at("world-A", "sydney-2:render:1"))!, state: "pending" } as WorldBudgetRequest);
    w.retained.delete(w.at("world-A", "sydney-2:render:1"));
    await abandonReservation(p.deps.ledger, "world-A", "sydney-2:render:1", "lease expired");

    const after = w.process();
    const result = await purchaseOnce(after.deps, { ...request(), buy: after.buy("req-2", "x") });
    expect(after.dispatched).toEqual([]);
    expect(result.kind).toBe("unresolved");
    expect((result as { reason: string }).reason).toMatch(/given up on/);
    expect((result as { reason: string }).reason).toMatch(/lease expired/);
  });

  it("still reconciles an abandoned reservation from a retained bill", async () => {
    // Giving up is not the same as losing the result: if the bytes and the bill
    // are on disk, they settle it rather than costing another purchase.
    const w = world();
    const crashed = w.process({ at: "settle" });
    await expect(purchaseOnce(crashed.deps, { ...request(), buy: crashed.buy("req-1", "kept") })).rejects.toThrow();
    await abandonReservation(crashed.deps.ledger, "world-A", "sydney-2:render:1", "lease expired");

    const back = w.process();
    const result = await purchaseOnce(back.deps, { ...request(), buy: back.buy("req-2", "x") });
    expect(back.dispatched).toEqual([]);
    expect(result).toMatchObject({ kind: "bought", settledFromRetained: true });
    expect((result as { bytes: Buffer }).bytes.toString()).toBe("kept");
  });

  it("does not leave an unrecordable bill sitting in an open reservation", async () => {
    // Evidence the ledger calls invalid will never settle, however often it is
    // tried. Left pending it holds the reservation open forever while the result
    // sits on disk unusable, so it becomes the unknown charge that it is.
    const w = world();
    const p = w.process();
    const result = await purchaseOnce(p.deps, {
      ...request(),
      buy: async () => ({ bytes: Buffer.from("bought"), evidence: { ...evidence("req-1"), costBasis: undefined as unknown as WorldChargeEvidence["costBasis"] } }),
    });
    expect(result.kind).toBe("unresolved");
    expect((result as { reason: string }).reason).toMatch(/cannot be recorded/);
    expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({ state: "unknown" });
    // The bytes are kept: they were paid for.
    expect(w.retained.get(w.at("world-A", "sydney-2:render:1"))?.bytes.toString()).toBe("bought");
  });

  it("refuses a replay whose reservation amount changed", async () => {
    // `WorldBudget.reserve` rejects a changed reservation, so replay must too or
    // it is the looser of the two paths.
    const w = world();
    const p = w.process();
    await purchaseOnce(p.deps, { ...request(), buy: p.buy("req-1", "bought") });
    const back = w.process();
    const result = await purchaseOnce(back.deps, { ...request({ reserveMicroUsd: 999_000 }), buy: back.buy("req-2", "x") });
    expect(back.dispatched).toEqual([]);
    expect((result as { reason: string }).reason).toMatch(/reservation of/);
  });

  it("finishes the hold on restart when it died between keeping the answer and marking the charge", async () => {
    // Retaining an unpriceable answer and marking the charge unknown are two
    // writes. Dying between them left the row `pending` with an envelope that
    // already proved the charge could not be stated - and a restart said so and
    // returned, leaving the world free to authorise more purchases on a hold
    // nobody had finished putting on.
    const w = world();
    const crashed = w.process({ at: "markUnknown" });
    await expect(purchaseOnce(crashed.deps, {
      ...request(),
      buy: async () => { crashed.dispatched.push("req-1"); return { bytes: Buffer.from("answered"), unknownReason: "no usage to price it with" }; },
    })).rejects.toThrow(/before the hold/);

    const key = w.at("world-A", "sydney-2:render:1");
    expect(w.rows.get(key)).toMatchObject({ state: "pending" });
    expect(w.retained.get(key)?.evidence).toBeNull();

    const restarted = w.process();
    const result = await purchaseOnce(restarted.deps, { ...request(), buy: restarted.buy("req-2", "again") });
    expect(restarted.dispatched).toEqual([]);
    expect(result.kind).toBe("unresolved");
    expect((result as { bytes?: Buffer }).bytes?.toString()).toBe("answered");
    // The hold is on the ledger now, not merely described in a return value.
    expect(w.rows.get(key)).toMatchObject({ state: "unknown" });
    expect(w.rows.get(key)!.unknownReasons).toEqual([
      "sydney-2:render:1: the provider answered and its charge cannot be stated (no usage to price it with); the result is kept and the charge is unknown",
    ]);

    // And doing it again changes nothing: the repair is idempotent.
    const third = w.process();
    expect((await purchaseOnce(third.deps, { ...request(), buy: third.buy("req-3", "x") })).kind).toBe("unresolved");
    expect(third.dispatched).toEqual([]);
    expect(w.rows.get(key)!.unknownReasons).toHaveLength(1);
  });

  it("keeps the answer when the store refuses the bill for a reason of its own", async () => {
    // The boundary canonicalises the receipt so the two sides agree, and this
    // is the belt underneath that: a store with a restriction the boundary does
    // not know about must not be the reason a paid render disappears. A refusal
    // that would never succeed becomes an unpriceable purchase; a transient one
    // is raised, because retrying IS the answer and holding a world over a
    // database blip is not.
    const w = world();
    const strict = w.process();
    const store: RetainedPurchaseStore = {
      ...strict.deps.store,
      put: async (worldId, key, value) => {
        if (value.evidence) throw new RetainedPurchaseRefused("this store will not hold that bill", true);
        return strict.deps.store.put(worldId, key, value);
      },
    };
    const result = await purchaseOnce({ ledger: strict.deps.ledger, store }, { ...request(), buy: strict.buy("req-1", "the render") });
    expect(strict.dispatched).toEqual(["req-1"]);
    expect(result.kind).toBe("unresolved");
    expect((result as { bytes?: Buffer }).bytes?.toString()).toBe("the render");
    expect((result as { reason: string }).reason).toMatch(/refused by the store that has to keep it/);
    expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({ state: "unknown" });

    // A store that merely did not answer is a different thing entirely.
    const flaky = w.process();
    const unavailable: RetainedPurchaseStore = {
      ...flaky.deps.store,
      put: async () => { throw new RetainedPurchaseRefused("the database did not answer", false); },
    };
    await expect(purchaseOnce({ ledger: flaky.deps.ledger, store: unavailable },
      { ...request(), requestKey: "sydney-3:render:1", buy: flaky.buy("req-2", "another render") }))
      .rejects.toThrow(/did not answer/);
  });

  it("does not dispatch when the window closed while the ledger was being read", async () => {
    // The check that matters is not the one the CALLER made before asking. By
    // the time a provider is actually called there have been ledger reads and a
    // reservation, and a window checked before all of that can be true when it
    // is asked and false when it matters.
    const w = world();
    const p = w.process();
    const clock = { now: 1_000_000 };
    const spy = vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    try {
      // Plenty of room when the caller decided; none by the time the reads are done.
      const slow = { ...p.deps, ledger: { ...p.deps.ledger,
        readRequest: async (worldId: string, key: string) => { clock.now += 200_000; return p.deps.ledger.readRequest(worldId, key); } } };
      const result = await purchaseOnce(slow, {
        ...request(),
        dispatchWindow: { deadlineAt: clock.now + 265_000, needMs: 265_000, retainMs: 25_000 },
        buy: p.buy("req-1", "a render nobody asked for"),
      });
      expect(result.kind).toBe("deferred");
      expect((result as { reserved: boolean }).reserved, "nothing may be reserved for a dispatch that will not happen").toBe(false);
      expect(p.dispatched, "zero provider calls").toEqual([]);
      // Nothing is reserved, nothing is marked, nothing is held: the next tick
      // starts exactly where this one did.
      expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toBeUndefined();
      expect(w.retained.size).toBe(0);
    } finally { spy.mockRestore(); }
  });

  it("hands the dispatch only the time that is actually left", async () => {
    // The reservation is a durable write and it can be slow. What the provider
    // gets is what REMAINS, so the answer and the writing down of it are both
    // inside the request that paid for it.
    const w = world();
    const p = w.process();
    const clock = { now: 2_000_000 };
    const spy = vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    let given: number | null = -1;
    try {
      const slow = { ...p.deps, ledger: { ...p.deps.ledger,
        reserve: async (worldId: string, input: Parameters<typeof p.deps.ledger.reserve>[1]) => { clock.now += 30_000; return p.deps.ledger.reserve(worldId, input); } } };
      const result = await purchaseOnce(slow, {
        ...request(),
        dispatchWindow: { deadlineAt: clock.now + 265_000, needMs: 265_000, retainMs: 25_000 },
        buy: async ({ timeoutMs }) => { given = timeoutMs; p.dispatched.push("req-1"); return { bytes: Buffer.from("the render"), evidence: evidence("req-1") }; },
      });
      expect(result.kind).toBe("bought");
      // 265s of window, 30s eaten by the reservation, 25s kept back for retaining.
      expect(given).toBe(210_000);
    } finally { spy.mockRestore(); }
  });

  it("says so plainly when the ledger itself outlasted the window", async () => {
    // The pathological case: reserved, and then there is no time to dispatch.
    // No charge happened, and calling it an unknown one would hold a world over
    // a database that was slow.
    const w = world();
    const p = w.process();
    const clock = { now: 3_000_000 };
    const spy = vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    try {
      const slow = { ...p.deps, ledger: { ...p.deps.ledger,
        reserve: async (worldId: string, input: Parameters<typeof p.deps.ledger.reserve>[1]) => { clock.now += 300_000; return p.deps.ledger.reserve(worldId, input); } } };
      const result = await purchaseOnce(slow, {
        ...request(),
        dispatchWindow: { deadlineAt: clock.now + 265_000, needMs: 265_000, retainMs: 25_000 },
        buy: p.buy("req-1", "x"),
      });
      expect(result.kind).toBe("deferred");
      expect((result as { reserved: boolean }).reserved).toBe(true);
      expect(p.dispatched, "zero provider calls").toEqual([]);
      expect((result as { reason: string }).reason).toMatch(/no charge happened/);
      // Reserved and pending - a thing for a person, and never a charge.
      expect(w.rows.get(w.at("world-A", "sydney-2:render:1"))).toMatchObject({ state: "pending" });
      expect(w.retained.size).toBe(0);
    } finally { spy.mockRestore(); }
  });

  it("treats a render and a judgement as the same kind of purchase", async () => {
    // The scripts budgeted the first and forgot the second, and a ledger that
    // reads 29.60c for a round that cost 38.85c is not a ceiling.
    const w = world();
    const p = w.process();
    const judged = await purchaseOnce(p.deps, {
      ...request({ requestKey: "sydney-2:judge:1", scope: "judge" }),
      buy: p.buy("req-judge", JSON.stringify({ verdict: "pass" })),
    });
    expect(judged).toMatchObject({ kind: "bought" });
    expect(w.rows.get(w.at("world-A", "sydney-2:judge:1"))).toMatchObject({ scope: "judge", state: "settled" });
  });
});

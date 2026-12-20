import { Prisma, type PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { chooseDraftChild } from "../family.service";

const abort = (code: string) => new Prisma.PrismaClientKnownRequestError("synthetic rollback", { code, clientVersion: "test" });

/** Each attempt has its own write set. An injected serialization failure at
 * commit discards even an already staged profile and its game attachment. */
function draft(id: string, failures: Error[] = []) {
  const game = { id, ownerId: "synthetic-owner", draftToken: "token-" + id, status: "DRAFT", locale: "he",
    styleVersion: "local-patch-world-v1", searchLevel: "explorers", updatedAt: new Date(100), deletedAt: null as Date | null,
    childProfileId: null as string | null, familyChildId: null as string | null };
  const input = { gameId: id, actorId: game.ownerId, draftToken: game.draftToken, familyChildId: null,
    name: "Synthetic", ageYears: 7, searchLevel: "explorers" as const };
  const race = { onAbort: () => {}, checkout: false, lostClaim: false };
  const committed: string[] = [];
  const findUnique = vi.fn(async () => ({ ...game }));
  const findFirst = vi.fn(async () => race.checkout ? { id: "synthetic-checkout" } : null);
  const claim = vi.fn(async ({ where }: { where: Partial<typeof game> }) => {
    const same = Object.entries(where).every(([key, value]) => game[key as keyof typeof game] === value);
    return { count: !race.lostClaim && same ? 1 : 0 };
  });
  const transaction = vi.fn(async (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: unknown) => {
    expect(options).toMatchObject({ isolationLevel: "Serializable" });
    let staged: string | undefined;
    const tx = {
      game: { findUnique, updateMany: claim, count: async () => 0,
        update: async ({ data }: { data: { childProfileId: string } }) => { expect(data.childProfileId).toBe(staged); } },
      childProfile: { create: async ({ data }: { data: { id: string } }) => { staged = data.id; },
        updateMany: async () => ({ count: 1 }) },
      childWorldPurchase: { findUnique: async () => null }, order: { findFirst },
      auditLog: { findUnique: async () => null },
    };
    const result = await work(tx as unknown as Prisma.TransactionClient);
    const failure = failures.shift();
    if (failure) { race.onAbort(); throw failure; }
    if (staged) committed.push(staged);
    return result;
  });
  const db = { $transaction: transaction } as unknown as PrismaClient;
  return { save: () => chooseDraftChild(db, input), game, race, committed, findUnique, claim, findFirst, transaction };
}

it("lets three unrelated drafts save once each when one transaction is rolled back twice", async () => {
  const cases = [draft("first"), draft("second", [abort("P2034"), abort("P2034")]), draft("third")];
  expect(await Promise.all(cases.map(c => c.save()))).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
  expect(cases.map(c => c.transaction.mock.calls.length)).toEqual([1, 3, 1]);
  expect(cases.map(c => c.committed.length)).toEqual([1, 1, 1]);
  expect(new Set(cases.flatMap(c => c.committed)).size).toBe(3);
  expect(cases[1]!.findUnique).toHaveBeenCalledTimes(3);
  expect(cases[1]!.findFirst).toHaveBeenCalledTimes(3);
});

it("spaces out ten aborted first-profile transactions without replaying the initial writes", async () => {
  const cases = Array.from({ length: 10 }, (_, i) => draft("batch-" + i, [abort("P2034")]));
  let active = 0, peak = 0;
  for (const f of cases) {
    const original = f.transaction.getMockImplementation()!;
    let calls = 0;
    f.transaction.mockImplementation(async (work, options) => {
      if (!calls++) return original(work, options);
      peak = Math.max(peak, ++active);
      try {
        await new Promise(resolve => setTimeout(resolve, 12));
        return await original(work, options);
      } finally { active--; }
    });
  }
  expect(await Promise.all(cases.map(f => f.save()))).toEqual(cases.map(() => ({ ok: true })));
  expect(peak).toBe(1);
  for (const f of cases) {
    expect(f.transaction).toHaveBeenCalledTimes(2);
    expect(f.committed).toHaveLength(1);
  }
});

it("preserves a concurrent checkout and rolls back the tentative game update", async () => {
  const f = draft("checkout", [abort("P2034")]);
  f.race.onAbort = () => { f.race.checkout = true; };
  await expect(f.save()).resolves.toMatchObject({ ok: false, code: "CHECKOUT_IN_PROGRESS" });
  expect(f.transaction).toHaveBeenCalledTimes(2);
  expect(f.committed).toEqual([]);
});

it.each(["owner", "token", "profile", "revision", "deleted", "paid"])("does not take over a draft after a concurrent %s change", async field => {
  const f = draft("conflict", [abort("P2034")]);
  f.race.onAbort = () => {
    if (field === "owner") f.game.ownerId = "new-owner"; // same draft token
    if (field === "token") f.game.draftToken = "rotated"; // same session
    if (field === "profile") f.game.childProfileId = "another-profile";
    if (field === "revision") f.game.updatedAt = new Date(200);
    if (field === "deleted") f.game.deletedAt = new Date(200);
    if (field === "paid") f.game.status = "PAID";
  };
  await expect(f.save()).resolves.toMatchObject({ ok: false,
    code: field === "deleted" || field === "paid" ? "DRAFT_NOT_FOUND" : "DRAFT_LOCKED" });
  expect(f.transaction).toHaveBeenCalledTimes(2);
  expect(f.committed).toEqual([]);
});

it("stops at five confirmed rollbacks and never retries a real lost claim", async () => {
  const f = draft("busy", Array.from({ length: 5 }, () => abort("P2034")));
  await expect(f.save()).resolves.toMatchObject({ ok: false, code: "DRAFT_SAVE_BUSY" });
  expect(f.transaction).toHaveBeenCalledTimes(5);
  expect(f.committed).toEqual([]);
  const stale = draft("stale");
  stale.race.lostClaim = true;
  await expect(stale.save()).resolves.toMatchObject({ ok: false, code: "DRAFT_LOCKED" });
  expect(stale.transaction).toHaveBeenCalledOnce();
});

it("does not replay edits to an existing profile", async () => {
  const f = draft("existing", [abort("P2034")]);
  f.game.childProfileId = "prior-profile";
  await expect(f.save()).resolves.toMatchObject({ ok: false, code: "DRAFT_LOCKED" });
  expect(f.transaction).toHaveBeenCalledOnce();
});

it.each(["P2024", "P2028", "P1008", "P2002"])("leaves %s to the existing database error handler", async code => {
  const error = abort(code), f = draft("ambiguous", [error]);
  await expect(f.save()).rejects.toBe(error);
  expect(f.transaction).toHaveBeenCalledOnce();
});

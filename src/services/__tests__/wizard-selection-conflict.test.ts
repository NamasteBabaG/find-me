import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { getDict } from "../../i18n";
import { errorText } from "../../i18n/errors";
import { applyTestSchema } from "../../lib/test-schema";
import type { Container } from "../container";
import { selectWorlds } from "../create-flow.service";
import { boardsOfWorlds } from "../world-catalog.service";

vi.mock("../../lib/env", () => ({ env: () => ({ APP_ENV: "development" }) }));
const dir = mkdtempSync(path.join(tmpdir(), "findme-selection-"));
const db = new PrismaClient({ datasources: { db: { url: "file:" + path.join(dir, "test.db").replaceAll("\\", "/") } } });
const ownerId = "synthetic-parent";
beforeAll(async () => {
  await applyTestSchema(db);
  await db.user.create({ data: { id: ownerId, email: "selection@example.invalid" } });
});
afterAll(async () => {
  await db.$disconnect();
  if (path.dirname(dir) === tmpdir() && path.basename(dir).startsWith("findme-selection-"))
    rmSync(dir, { recursive: true, force: true });
});

// Throw inside SQLite after the real scene and status writes, then allow
// a competing writer to commit after the whole selection has rolled back.
async function select(id: string, failures: number, onLastAbort?: () => Promise<unknown>) {
  // Race cases edit an existing world. A checkout can start on that selection.
  const prior = onLastAbort ? boardsOfWorlds(["journey"]) : [];
  const game = await db.game.create({ data: { id, ownerId, styleVersion: "local-patch-world-v1",
    status: prior.length ? "PACKAGE_SELECTED" : "PHOTO_APPROVED", packageTier: prior.length ? "ONE_WORLD" : null,
    sceneCount: prior.length, scenes: { create: prior.map((sceneSlug, orderIndex) => ({
      id: id + "-" + orderIndex, orderIndex, sceneSlug, sceneVersion: 12,
    })) } } });
  const track = vi.fn();
  const transaction = vi.fn(async (work: (tx: Prisma.TransactionClient) => Promise<unknown>,
      options: { isolationLevel: Prisma.TransactionIsolationLevel }) => {
    expect(options.isolationLevel).toBe("Serializable");
    const abort = new Prisma.PrismaClientKnownRequestError("Synthetic write conflict", { code: "P2034", clientVersion: "test" });
    try {
      return await db.$transaction(async tx => {
        const result = await work(tx);
        if (failures > 0) {
          expect(await tx.gameScene.count({ where: { gameId: id } })).toBe(9);
          throw abort;
        }
        return result;
      }, options);
    } catch (error) {
      if (error === abort && --failures === 0) await onLastAbort?.();
      throw error;
    }
  });
  const client = new Proxy(db, { get: (target, p) => p === "$transaction" ? transaction : Reflect.get(target, p) });
  const submit = () => selectWorlds({ db: client, analytics: { track } } as unknown as Container, id, ["kingdom"]);
  const result = await submit();
  const current = await db.game.findUniqueOrThrow({ where: { id } });
  const scenes = await db.gameScene.findMany({ where: { gameId: id }, orderBy: { orderIndex: "asc" } });
  const audits = await db.auditLog.count({ where: { entityId: id, action: "status:PHOTO_APPROVED->PACKAGE_SELECTED" } });
  if (!result.ok) {
    expect(scenes.map(s => s.sceneSlug)).toEqual(prior);
    expect(audits).toBe(0);
    expect(track).not.toHaveBeenCalled();
  }
  return { game, current, result, submit, scenes, audits, track, attempts: transaction.mock.calls.length };
}

it("commits one package, one status transition and exactly the chosen nine boards after a rollback", async () => {
  const edit = await select("retry", 1);
  expect(edit.result).toEqual({ ok: true });
  expect(edit.attempts).toBe(2);
  expect(edit.current).toMatchObject({ packageTier: "ONE_WORLD", sceneCount: 9, status: "PACKAGE_SELECTED" });
  expect(edit.scenes.map(s => s.sceneSlug)).toEqual(boardsOfWorlds(["kingdom"]));
  expect(edit.scenes.every((s, i) => s.sceneVersion === 12 && s.orderIndex === i)).toBe(true);
  expect(edit.audits).toBe(1);
  expect(edit.track.mock.calls.map(([event]) => event)).toEqual(["package_selected", "scenes_selected"]);
  expect(await edit.submit()).toEqual({ ok: true });
  const gameId = edit.game.id;
  expect(await db.gameScene.findMany({ where: { gameId }, orderBy: { orderIndex: "asc" } })).toEqual(edit.scenes);
  expect(await db.auditLog.count({ where: { entityId: gameId, action: { startsWith: "status:" } } })).toBe(1);
});

it("stops at five aborts with localized save feedback and no partial package", async () => {
  const { attempts, result, game, current } = await select("busy", 5);
  expect(attempts).toBe(5);
  expect(current).toEqual(game);
  expect(result).toMatchObject({ ok: false, code: "DRAFT_SAVE_BUSY" });
  if (result.ok) throw Error("Expected a draft error");
  for (const locale of ["he", "en"] as const) {
    const t = getDict(locale);
    expect(errorText(t, result)).toBe(t.errors.DRAFT_SAVE_BUSY);
    expect(errorText(t, result)).not.toMatch(/תשלום|payment|checkout/i);
  }
});

it("keeps the original version fence if another edit arrives between attempts", async () => {
  const { attempts, result, current } = await select("newer", 1, () =>
    db.game.update({ where: { id: "newer" }, data: { title: "Later draft", updatedAt: new Date(Date.now() + 1000) } }));
  expect(attempts).toBe(2);
  expect(result).toMatchObject({ ok: false, code: "DRAFT_LOCKED" });
  expect(current).toMatchObject({ status: "PACKAGE_SELECTED", sceneCount: 9, title: "Later draft" });
});

it.each([1, 5])("detects a checkout opened after abort %i, including on exhaustion", async count => {
  const id = "payment-" + count;
  const edit = await select(id, count, () => db.game.update({ where: { id }, data: {
    status: "CHECKOUT_PENDING", orders: { create: { id, userId: ownerId, provider: "mock", packageTier: "ONE_WORLD",
      amountAgorot: 1, paymentStatus: "PENDING", providerPaymentId: "synthetic-" + id } },
  } }));
  expect(edit.result).toMatchObject({ ok: false, code: "CHECKOUT_IN_PROGRESS" });
  expect(edit.attempts).toBe(Math.min(count + 1, 5));
  expect(edit.current).toMatchObject({ status: "CHECKOUT_PENDING", sceneCount: 9, packageTier: "ONE_WORLD" });
  expect(await db.order.findUnique({ where: { id } })).toMatchObject({ paymentStatus: "PENDING" });
});

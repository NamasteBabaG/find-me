import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import { recordCheckoutStep } from "../checkout-steps.service";
import { measurementReport } from "../measurement.service";

const NOW = new Date("2026-12-28T19:37:12.345Z"), DAY = 24 * 3_600_000;
let scratch: string, db: PrismaClient;
beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "checkout-steps-")));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db")}` } } });
  await applyTestSchema(db);
});
afterAll(async () => { await db.$disconnect(); rmSync(scratch, { recursive: true, force: true }); });

it("says nothing was recorded before the first row, then counts each period without naming anyone or any moment", async () => {
  expect((await measurementReport({ db }, { internalEmails: [], now: NOW })).checkoutScreen)
    .toMatchObject({ recordedSince: null, periods: { last7Days: { opened: 0, presses: 0 } } });

  await recordCheckoutStep({ db }, { kind: "opened" }, new Date(NOW.getTime() - 20 * DAY));
  await recordCheckoutStep({ db }, { kind: "opened" }, NOW);
  await recordCheckoutStep({ db }, { kind: "pressed", first: true, refused: "INVALID_EMAIL" }, NOW);
  await recordCheckoutStep({ db }, { kind: "pressed", first: false, refused: null }, NOW);
  await recordCheckoutStep({ db }, { kind: "returned", outcome: "declined" }, NOW);

  const rows = await db.auditLog.findMany();
  expect(new Set(rows.map(r => `${r.actorType}|${r.actorId}|${r.entityType}|${r.entityId}`))).toEqual(new Set(["SYSTEM|null|Checkout|anonymous"]));
  // Midnight in Israel, not the minute of the press.
  expect(new Set(rows.map(r => r.createdAt.toISOString()))).toEqual(new Set(["2026-12-07T22:00:00.000Z", "2026-12-27T22:00:00.000Z"]));
  expect(rows.map(r => r.metaJson).sort()).toEqual(['{"first":false,"refused":null}', '{"first":true,"refused":"INVALID_EMAIL"}', '{"outcome":"declined"}', "{}", "{}"].sort());

  const { checkoutScreen } = await measurementReport({ db }, { internalEmails: [], now: NOW });
  expect(checkoutScreen.recordedSince).toBe("2026-12-07T22:00:00.000Z");
  expect(checkoutScreen.periods.last7Days).toEqual({ opened: 1, pressedAtLeastOnce: 1, presses: 2, paymentPageOpened: 1, refused: 1,
    refusedByReason: { INVALID_EMAIL: 1 }, returnedDeclined: 1, returnedCancelled: 0 });
  expect(checkoutScreen.periods.last30Days.opened).toBe(2);
});

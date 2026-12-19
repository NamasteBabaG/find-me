import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { expect, it } from "vitest";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { fullSourceReviewBound26 } from "../board-wizard-identity-gate";
import { trialSpendConfirmed } from "../image26-financial";
import { dailyGenerationSpend } from "../daily-generation-spend";
import { bill } from "./local-patch-fixtures";

it("prices the actual HIGH identity comparison cap and rejects unpriceable image evidence", async () => {
  const png = (size: number) => sharp({ create: { width: size, height: size, channels: 4, background: "#786554" } }).png().toBuffer();
  const sheet = await png(1024);
  const images = [await png(512), sheet, sheet, sheet, sheet];
  const prompt = "synthetic identity comparison";
  const bytes = Buffer.byteLength(prompt + JSON.stringify({ response_format: { type: "json_object" } }));
  // 32px patches × 1.2 (per image rounded up), full UTF-8, reserved frame and 6500 output tokens.
  const tokens = 308 + 4 * 1229 + bytes + 256 + 11 * 8;
  expect(fullSourceReviewBound26(prompt, images)).toBe(Math.ceil(tokens * 2.5 + 6500 * 10));
  expect(fullSourceReviewBound26("x".repeat(140_000), images)).toBeGreaterThan(400_000);
  expect(fullSourceReviewBound26(prompt, [Buffer.from("invalid")])).toBeNull();
});

it("never sends an identity against a newly exhausted day or an unrelated overrun, even with its exact pending hold", async () => {
  const f = await prepare(), wallet = boardWizardWorldId(f.gameId);
  await db.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, wallet));
  const base = (await dailyGenerationSpend(db)).totalCents;
  state.dailyLimit = Math.ceil(base) + 51;
  const ledger = boardWizardBudgetOf(c);
  const charge = { requestKey: "prior", scope: "judge", operationFingerprint: "a".repeat(64), reserveMicroUsd: 10_000 } as const;
  await ledger.reserve(wallet, charge);
  await f.reserve();
  await expect(f.dispatch.input.beforeImageSend!()).resolves.toBeUndefined();
  state.dailyLimit -= 1;
  await expect(f.dispatch.input.beforeImageSend!()).rejects.toThrow(/unauthorised/);
  state.dailyLimit += 2;
  await ledger.settle(wallet, charge.requestKey, bill("prior-overrun", 10_001));
  await expect(f.dispatch.input.beforeImageSend!()).rejects.toThrow(/unauthorised/);
  expect(await ledger.readRequest(wallet, "wizard:identity:1")).toMatchObject({ state: "pending", reserveMicroUsd: 500_000 });
});

it("rechecks the exact live review authorization and keeps pending funds after revoked payment", async () => {
  const f = await prepare(), wallet = boardWizardWorldId(f.gameId);
  const request = { scope: "judge", requestKey: "wizard:identity-style:1:synthetic", operationFingerprint: "c".repeat(64),
    reserveMicroUsd: 400_000 } as const;
  const ledger = boardWizardBudgetOf(c);
  await ledger.reserve(wallet, request);
  const confirmed = (args: Parameters<typeof trialSpendConfirmed>[3] = request) =>
    db.$transaction(tx => trialSpendConfirmed(tx, f.gameId, "AVATAR_GENERATING", args));
  expect(await confirmed()).toBe(true);
  expect(await confirmed({ ...request, reserveMicroUsd: 399_999 })).toBe(false);
  expect(await confirmed({ ...request, operationFingerprint: "d".repeat(64) })).toBe(false);
  await db.order.update({ where: { id: f.gameId }, data: { refundedAt: new Date() } });
  expect(await confirmed()).toBe(false);
  expect((await ledger.audit(wallet)).reservedMicroUsd).toBe(400_000);
});

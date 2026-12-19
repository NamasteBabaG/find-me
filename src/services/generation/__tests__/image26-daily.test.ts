import { c, db, state, prepare } from "./image26-fixture";
import { expect, it } from "vitest";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { dailyGenerationSpend } from "../daily-generation-spend";
import { assertGenerationSpendAllowed, boardWizardBudgetOf, boardWizardWorldId, GenerationPaused } from "../board-conditioned-wizard";

it("allows the last reserved 15 cents exactly once and never bypasses an exhausted day for another request", async () => {
  state.dailyLimit = 15;
  const f = await prepare();
  const wallet = boardWizardWorldId(f.gameId);
  await db.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, wallet));
  const ledger = boardWizardBudgetOf(c);
  const held = { requestKey: "image-test-1", operationFingerprint: "a".repeat(64) };
  const request = { ...held, scope: "image", reserveMicroUsd: 150_000 } as const;
  await expect(ledger.reserve(wallet, { ...request, reserveMicroUsd: 150_001 })).rejects.toBeInstanceOf(GenerationPaused);
  expect((await dailyGenerationSpend(db)).reservationsMicroUsd).toBe(0);
  expect((await ledger.reserve(wallet, request)).acquired).toBe(true);
  expect((await dailyGenerationSpend(db)).totalCents).toBe(15);
  await expect(assertGenerationSpendAllowed(c, f.userId, f.gameId)).rejects.toBeInstanceOf(GenerationPaused);
  await expect(assertGenerationSpendAllowed(c, f.userId, f.gameId, { ...held, operationFingerprint: "b".repeat(64) }))
    .rejects.toBeInstanceOf(GenerationPaused);
  await expect(assertGenerationSpendAllowed(c, f.userId, f.gameId, { ...held, scope: "judge" })).rejects.toBeInstanceOf(GenerationPaused);
  await expect(assertGenerationSpendAllowed(c, f.userId, f.gameId, held)).resolves.toBeUndefined();
  expect((await ledger.reserve(wallet, request)).acquired).toBe(false);
  await expect(ledger.reserve(wallet, { ...request, requestKey: "image-test-2" })).rejects.toBeInstanceOf(GenerationPaused);
  await ledger.markUnknown(wallet, request.requestKey, "synthetic lost response");
  await expect(assertGenerationSpendAllowed(c, f.userId, f.gameId, held)).rejects.toBeInstanceOf(GenerationPaused);
  expect((await dailyGenerationSpend(db)).reservationsMicroUsd).toBe(150_000);
});

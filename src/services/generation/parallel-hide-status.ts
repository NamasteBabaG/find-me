import type { Container } from "../container";
import { dailyGenerationSpend } from "./daily-generation-spend";
import { boardWizardBudget } from "./board-wizard-budget";
import { hasParallelHides } from "./parallel-hide-release";
import { parallelPilotControl } from "./parallel-hide-purchase-budget";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../infra/db/world-budget-repository";

/** The CLI and rehearsal use the same accounting-only status projection. */
export async function readParallelPilotStatus(c: Pick<Container, "db">, gameId: string) {
  const budget = boardWizardBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(c.db)));
  const [game, job, audit, daily, control, pinned] = await Promise.all([
    c.db.game.findUniqueOrThrow({ where: { id: gameId }, select: { status: true } }),
    c.db.generationJob.findUnique({ where: { id: `job_${gameId}` }, select: { status: true, attempts: true, currentStep: true, nextEligibleAt: true } }),
    budget.audit(`${gameId}:board-wizard`), dailyGenerationSpend(c.db), parallelPilotControl(c, gameId), hasParallelHides(c.db, gameId),
  ]);
  return { gameId, game: game.status, job, pinned, stopped: control.stopped || !!control.overrun,
    holdReason: control.overrun ? "provider-overrun" : control.holdReason ?? null, overrun: control.overrun ?? null,
    worldCapMicroUsd: audit.capMicroUsd, committedMicroUsd: audit.committedMicroUsd, worldRemainingMicroUsd: audit.remainingMicroUsd,
    dailyLedgerMicroUsd: daily.ledgerMicroUsd, dailyRecordedMicroUsd: Math.round(daily.totalCents * 10_000),
    pending: audit.pendingRequestKeys.length, unknown: audit.unknownRequestKeys.length, overruns: audit.overrunRequestKeys.length };
}

import { isPaintingKey } from "../../domain/generation/owner-image-interruption";
import { auditWorldBudget, getMatchingUnknownContinuationApproval, WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT } from "../../domain/generation/world-budget";
import { isStructuredMediumPolicy } from "../../domain/generation/visual-review-policy";
import { productionPaidOrder, verifiedRetryOrder } from "../../domain/spend-policy";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { env } from "../../lib/env";
import type { Container } from "../container";
import { image26Selection } from "./image26-enrollment";
import { backgroundPolicyOfIntent, backgroundRoundOfKey } from "./continuity-background";
import { continuationRecorded } from "./local-patch-review-interruption-recovery";
import { structuredReviewRecoveryPin, structuredServerFailure26 } from "./structured-server-recovery";

/** The historical hold did not include a request key. Reconstruct every open
 * key from independently proved interruptions, including any that settled
 * into an unknown charge while this turn polled the original responses.
 * A completed continuation can be observed again after a crash before release. */
export async function structuredHoldKeys26(c: Pick<Container, "db">, gameId: string): Promise<string[] | null> {
  const settings = env();
  if (settings.GENERATION_ENABLED !== "on" || settings.GENERATION_PROVIDER !== "openai") return null;
  const pin = await structuredReviewRecoveryPin(c.db, gameId);
  if (!pin || !(pin.version === 13 && pin.level === "detectives" || pin.version === 12 && pin.level === "explorers") ||
      pin.model !== settings.GENERATION_MODEL) return null;
  const production = pin.authority.kind === "production";
  const game = await c.db.game.findUnique({ where: { id: gameId }, select: {
    status: true, deletedAt: true, paidAt: true, readyAt: true, deliveredAt: true, styleVersion: true, searchLevel: true,
    ownerId: true, orders: { select: { userId: true, provider: true, providerPaymentId: true, paymentStatus: true, paidAt: true,
      refundedAt: true, events: { select: { kind: true, provider: true, providerEventId: true } } } },
    scenes: { select: { sceneSlug: true, sceneVersion: true } },
  } });
  if (!game?.ownerId || !game.paidAt || game.deletedAt || game.readyAt || game.deliveredAt ||
      game.status !== "TARGETS_GENERATING" || game.styleVersion !== "local-patch-world-v1" ||
      !(production ? productionPaidOrder(game.orders, game.ownerId) : verifiedRetryOrder(game.orders, game.ownerId, "mock"))) return null;
  const selection = image26Selection(game.scenes, game.searchLevel);
  if (selection.world !== pin.world || selection.level !== pin.level) return null;
  const worldId = gameId + ":board-wizard";
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(c.db).read(worldId);
  if (!ledger) return null;
  const audit = auditWorldBudget(ledger.snapshot, 6_000_000);
  if (audit.worldId !== worldId || audit.conflictRequestKeys.length || audit.overrunRequestKeys.length || audit.overCapMicroUsd) return null;
  // In production, poll acknowledged questions first. Waiting for a response
  // never spends one of the finite wake attempts.
  if (production) for (const request of ledger.snapshot.requests) {
    if (request.state !== "pending" || request.scope !== "judge" || !request.requestKey.startsWith("self-repair:board:")) continue;
    const round = await backgroundRoundOfKey(c.db, gameId, worldId, request.requestKey);
    if (round?.submitted && isStructuredMediumPolicy(backgroundPolicyOfIntent(round.intent)) &&
        (!round.terminal || round.terminal.kind === "outcome")) return null;
  }
  if (audit.unknownRequestKeys.length > WORLD_AUTOMATIC_REVIEW_RECOVERY_V5_LIMIT) return null;
  const keys: string[] = [], recorded: string[] = [];
  for (const key of audit.unknownRequestKeys) {
    const approval = getMatchingUnknownContinuationApproval(ledger.snapshot, key);
    if (isPaintingKey(key)) {
      const { confirmedImageReservation } = await import("./image-interruption-reservation");
      if (!await confirmedImageReservation(c.db, gameId, ledger.snapshot, key)) return null;
      continue; // Coexist with a genuine review wake, never trigger one.
    }
    if (!approval) keys.push(key);
    else if (approval.version === "world-automatic-review-recovery/v5" &&
        approval.policyId === "single-sol-medium-transport-recovery/v1" && await continuationRecorded(c, gameId, approval))
      recorded.push(key);
    else return null;
  }
  for (const key of keys) if (!await structuredServerFailure26(c, gameId, worldId, key)) return null;
  if (keys.length) return keys;
  // After a crash between approval and job release, require a still-active
  // authenticated marker. Never wake from old charges alone.
  for (const key of recorded.reverse()) if (await structuredServerFailure26(c, gameId, worldId, key)) return [key];
  return null;
}

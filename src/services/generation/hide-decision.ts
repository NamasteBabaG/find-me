import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { sqlTable } from "../../infra/db/sql-table";
import { createHash } from "node:crypto";
import type { LocalPatchHide } from "../../domain/scene/local-patch-hides";
import { INTEGRATED_REQUIRED_CHECKS } from "./local-patch-judge";
import { isKingdomAlternate, selectedSpare, type TrustedSourcePlacementContext } from "./source-placement-release";

export const HIDE_DECISION = "local-patch:hide-decision/v1";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const codes = new Set<string>([...INTEGRATED_REQUIRED_CHECKS, "seam", "wire", "unresolved", "render",
  "diagnosis", "composition", "provider", "unreadable", "unknown-charge", "visual"]);
type Charge = { requestKey: string; costMicroUsd: number };
type Decision = {
  gameId: string; hideId: string; sceneVersion: number; geometry: unknown; placementId: string;
  attempt: number; imageId: string | null; requestKey: string; cycle?: number;
  phase: "paint" | "review" | "diagnosis" | "repair";
  kind: "new-paint" | "composite-repair" | "re-review" | "technical-fault";
  decision: "acceptable" | "retry" | "unresolved" | "pending-review" | "applying" | "rejected";
  reasons?: readonly string[]; charges: readonly Charge[] | null;
};

export function decisionSpot(context: TrustedSourcePlacementContext, hide: LocalPatchHide) {
  return { gameId: context.gameId, hideId: hide.id, sceneVersion: context.sceneVersion, geometry: hide,
    placementId: selectedSpare(context, hide.id)?.release.profile.placementId ??
      (isKingdomAlternate(context, hide.id) ? "kingdom-fallback-v1" : "primary") };
}

export function reviewKind(prior: Record<string, unknown>, technical: boolean): Decision["kind"] {
  if (technical) return "technical-fault";
  if (prior.boardReview) return "re-review";
  if (prior.sourceBodyGapFill || prior.crownTab || prior.retainedNormalHead || prior.sourceFigureReturn
    || prior.retainedWindow || prior.propJoinCorrection || prior.headPixelCorrection || prior.crownReturn) return "composite-repair";
  const repair = (prior.selfRepair as {decision?: {action?:unknown}} | undefined)?.decision?.action;
  if (repair === "redraw-with-new-placement" || repair === "restyle-retained") return "new-paint";
  if (prior.recoveryComposition || prior.paidRepair || prior.recomposition) return "composite-repair";
  return "new-paint";
}

// Only generated identifiers and enumerated codes cross the audit boundary. A
// single MEDIUM purchase can supply all three roles. Sum historical costs by
// distinct (world, requestKey), never by event: a reread can cite that same bill.
export function hideDecision(input: Decision) {
  const charges = input.charges === null ? null : Array.from(new Map(input.charges.map(
    ({ requestKey, costMicroUsd }) => [requestKey, { requestKey, costMicroUsd }])).values());
  return { version: HIDE_DECISION, hideId: input.hideId, placementId: input.placementId,
    sceneVersion: input.sceneVersion, geometryVersion: digest([input.sceneVersion, input.geometry]),
    attempt: input.attempt, cycle: input.cycle ?? null, requestKey: input.requestKey, imageId: input.imageId,
    phase: input.phase, kind: input.kind, decision: input.decision,
    reasons: [...new Set((input.reasons ?? []).filter(code => codes.has(code)))],
    charges, settledMicroUsd: charges?.reduce((total, charge) => total + charge.costMicroUsd, 0) ?? null };
}

// Statistics only. Call after commit, including construction of the receipt:
// a failed statement would poison the original PostgreSQL transaction even if
// caught. Serializable pairs the live-game read with deletion's audit scrub.
// A conflict can drop a statistic, never the committed picture or judgment.
export async function recordHideDecision(c: Pick<Container, "db" | "databaseUrl">, build: () => Decision) {
  try {
    const input = build(), receipt = hideDecision(input), id = "aud_hide_" + digest([input.gameId, receipt]);
    await c.db.$transaction(async tx => {
      // Once deletion has fenced Game, skip this optional sample instead of
      // committing against a stale live row. Do not touch Game.updatedAt.
      const live = /^postgres(?:ql)?:/.test(c.databaseUrl ?? "")
        ? (await tx.$queryRaw<{id:string}[]>(Prisma.sql`SELECT "id" FROM ${sqlTable("Game", c.databaseUrl)}
            WHERE "id" = ${input.gameId} AND "deletedAt" IS NULL AND "status" <> 'DELETED'
            FOR SHARE SKIP LOCKED`))[0]
        : await tx.game.findFirst({ where: { id: input.gameId, deletedAt: null, NOT: { status: "DELETED" } },
            select: { id: true } });
      if (!live) return;
      await tx.auditLog.upsert({ where: { id }, update: {}, create: { id, actorType: "SYSTEM", action: HIDE_DECISION,
        entityType: "Game", entityId: input.gameId, metaJson: JSON.stringify(receipt) } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 500, timeout: 1500 });
  } catch {
    // Never log an exception carrying a query, metadata or judge response.
    console.warn("[local-patch] hide decision statistic unavailable");
  }
}

import { auditWorldBudget, type WorldBudgetSnapshot } from "./world-budget";

/** One opportunity to recover a missing FIRST identity, before review or
 * publishing any art. An uncertain charge is never permission to buy again. */
export function missingIdentityPlan(snapshot: WorldBudgetSnapshot | null, responses: readonly {
  providerRequestId: string | null; amountMicroUsd: number; usageId: string;
}[], expectedModel: "gpt-image-2" | "gpt-image-2.6-sunburst" = "gpt-image-2") {
  if (!snapshot) return responses.length === 0 ? { attempt: 1, spent: 0 } as const : null;
  const request = snapshot.requests[0];
  if (snapshot.requests.length !== 1 || !request || request.origin !== "reserved" ||
    request.requestKey !== "wizard:identity:1" || request.scope !== "identity" || request.reserveMicroUsd !== 500_000 ||
    request.state !== "settled" || request.conflicts.length || request.unknownReasons.length ||
    snapshot.unknownContinuationApprovals?.length || auditWorldBudget(snapshot).held) return null;
  const evidence = request.evidence, receipt = responses[0];
  if (responses.length !== 1 || !receipt?.providerRequestId || evidence.providerNamespace !== "openai:find-me-existing" ||
    evidence.model !== expectedModel || evidence.providerRequestId !== receipt.providerRequestId ||
    evidence.amountMicroUsd !== receipt.amountMicroUsd || evidence.usageId !== receipt.usageId ||
    evidence.amountMicroUsd <= 0 || evidence.amountMicroUsd > request.reserveMicroUsd) return null;
  return { attempt: 2, spent: evidence.amountMicroUsd } as const;
}

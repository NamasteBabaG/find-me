import type { GenerationJob } from "@prisma/client";

/** Keep existing recovery proofs bound to the pre-scheduling job fields. */
export function jobRecoveryEvidence({ lastServedAt: _served, nextEligibleAt: _eligible,
  noProgressSince: _since, noProgressClaims: _claims, ...evidence }: GenerationJob) {
  return evidence;
}

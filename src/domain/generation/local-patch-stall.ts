import { SELF_REPAIR_VERSION } from "../scene/local-patch-self-repair";

const MINUTE = 60_000;
export const LOCAL_PATCH_STALL_MIN_MS = 20 * MINUTE;
export const LOCAL_PATCH_STALL_MIN_CLAIMS = 5;
export const LOCAL_PATCH_WORKER_ERRORS = "Repeated worker errors stopped automatic generation. Inspect the recorded operation before retrying.";

export type LocalPatchStall = { noProgressSince: Date | null; noProgressClaims: number };
type LocalPatchCheckpoint = LocalPatchStall & { nextEligibleAt: Date | null; exhausted: boolean };
export const NO_LOCAL_PATCH_STALL: LocalPatchStall = { noProgressSince: null, noProgressClaims: 0 };

/** Only completed claims without durable progress count. A verified provider
 * wait has its own bounded retry policy and starts a new observation window. */
export function localPatchStallAfterClaim(previous: LocalPatchStall, now: number, advancedOrWaiting: boolean, failed = false): LocalPatchCheckpoint {
  if (advancedOrWaiting) return { ...NO_LOCAL_PATCH_STALL, nextEligibleAt: null, exhausted: false };
  const noProgressSince = previous.noProgressSince ?? new Date(now);
  const noProgressClaims = previous.noProgressClaims + 1;
  const exhausted = noProgressClaims >= LOCAL_PATCH_STALL_MIN_CLAIMS
    && now - noProgressSince.getTime() >= LOCAL_PATCH_STALL_MIN_MS;
  // A normal yield can be the handoff between phases. Count it, and allow
  // two such turns before imposing a delay. An exception always backs off.
  const retryDelay = Math.min(5, Math.max(failed ? 1 : 0, noProgressClaims - 2)) * MINUTE;
  return { noProgressSince, noProgressClaims, exhausted,
    nextEligibleAt: exhausted || !retryDelay ? null : new Date(now + retryDelay) };
}

/** Poll a genuine outstanding purchase on the next scheduler turn, without
 * clearing the no-progress evidence that will apply once its window closes. */
export function keepLocalPatchPolling(checkpoint: LocalPatchCheckpoint, now: number): LocalPatchCheckpoint {
  const nextEligibleAt = new Date(Math.min(checkpoint.nextEligibleAt?.getTime() ?? Infinity, now + MINUTE));
  return { ...checkpoint, nextEligibleAt, exhausted: false };
}

type Appearance = { id: string; status: string; assetId: string | null; judgeJson: string | null };

/** Committed current pixels and decisions, without timestamps, attempts or
 * ledger activity. A failed or pending row heartbeat is never progress. */
export function localPatchMilestones(rows: readonly Appearance[]): Map<string, string> {
  const milestones = new Map<string, string>();
  for (const row of rows) {
    if (!row.assetId || !["GENERATED", "APPROVED", "FAILED"].includes(row.status)) continue;
    let reviewKey: string | null = null, subjectKey: string | null = null, qualityKey: string | null = null;
    let repairCheckpoint: [number, string, string] | null = null;
    try {
      const receipt = JSON.parse(row.judgeJson ?? "null"), review = receipt?.boardReview;
      if (receipt?.reviewState === "board-review-complete" && typeof receipt.judgedSha256 === "string"
        && typeof review?.requestKey === "string")
        reviewKey = review.requestKey;
      const dual = review?.dual;
      if (typeof dual?.subject?.requestKey === "string" && typeof receipt?.judgedSha256 === "string"
        && dual.imageSha256 === receipt.judgedSha256) subjectKey = dual.subject.requestKey;
      // A batch can settle the quality answer one turn before continuity.
      // Only count the persisted answer bound to the current pixels and geometry.
      const partial = receipt?.dualQualityCheckpoint;
      if (typeof partial?.quality?.requestKey === "string" && typeof receipt?.hide === "string"
        && typeof receipt.judgedSha256 === "string" && typeof receipt.geometrySha256 === "string"
        && partial.hideId === receipt.hide && partial.imageSha256 === receipt.judgedSha256
        && partial.geometrySha256 === receipt.geometrySha256) qualityKey = partial.quality.requestKey;
      // The repair service freezes its context before diagnosis. Advancing a
      // bounded cycle on the same pixels can finish work without repainting.
      const repair = receipt?.selfRepair;
      if (repair?.version === SELF_REPAIR_VERSION && Number.isSafeInteger(repair.cycle) && repair.cycle > 0
        && typeof repair.contextSha256 === "string" && /^[a-f0-9]{64}$/.test(repair.contextSha256)
        && ["diagnosing", "applying", "awaiting-review", "rejected"].includes(repair.phase))
        repairCheckpoint = [repair.cycle, repair.phase, repair.contextSha256];
    } catch { /* No committed decision. */ }
    if (row.status === "FAILED" && !reviewKey && !subjectKey && !qualityKey && !repairCheckpoint) continue;
    milestones.set(row.id, JSON.stringify([row.assetId, row.status === "APPROVED", reviewKey, subjectKey, qualityKey, repairCheckpoint]));
  }
  return milestones;
}

import { z } from "zod";
import { paintSendNumber } from "./parallel-paint-key";
import { locatedWindowFailure, windowFailureChargeSettled, windowFailureFactSchema } from "./repeat-window-stop";

export const spareFailureSchema = windowFailureFactSchema.omit({
  version: true, authorizationSha256: true, previousReceiptSha256: true,
}).extend({ identitySha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export type SpareFailure = z.infer<typeof spareFailureSchema>;
type Bill = NonNullable<Parameters<typeof windowFailureChargeSettled>[0]>;
const placementChecks = new Set(["pictureWhole", "severeSeam", "childComplete", "neighborsIntact", "groundContact"]);

// Reuse the existing high-confidence boundary reader. A free seam check,
// review of repaired pixels, systemic fault or uncertain reading never qualifies.
export function spareFailure(row: { id: string; status: string; attempts: number; judgeJson: string | null },
  gameId: string, hideId: string, pose: string): SpareFailure | null {
  if (row.status !== "FAILED" || ![1,2].includes(row.attempts)) return null;
  const fact = locatedWindowFailure(row.judgeJson);
  const base = [hideId, pose, "render", row.attempts].join(":");
  if (!fact || !paintSendNumber(base, fact.renderRequestKey)) return null;
  const j = JSON.parse(row.judgeJson!), proof = j.boardReview.dual;
  if (fact.renderRequestKey !== base && (j.parallelPaint?.requestKey !== fact.renderRequestKey
    || j.parallelPaint.hideId !== hideId || j.parallelPaint.variantId !== row.id || j.parallelPaint.attempt !== row.attempts)) return null;
  const head = proof.quality.headEvidence;
  // A re-read appends the prior judgment of these pixels. The only history
  // allowed is the parallel worker carrying render 1 across to render 2.
  if (j.reviewHistory !== undefined) {
    if (!Array.isArray(j.reviewHistory) || j.reviewHistory.length > 1) return null;
    if (j.reviewHistory.length) {
      const prior = j.reviewHistory[0], older = prior?.boardReview?.dual;
      const firstKey = prior?.paint?.requestKey;
      if (row.attempts !== 2 || prior?.supersededBy !== base
        || !paintSendNumber([hideId, pose, "render", 1].join(":"), firstKey)
        || older?.quality?.headEvidence?.sourceRequestKey !== firstKey
        || !/^[a-f0-9]{64}$/.test(older.imageSha256) || older.imageSha256 === fact.imageSha256
        || older.quality.headEvidence.shippingSha256 !== older.imageSha256) return null;
    }
  }
  if (head.gameId !== gameId || head.hideId !== hideId || head.identitySha256 !== proof.identitySha256
    || head.geometrySha256 !== proof.geometrySha256 || j.hide !== hideId || proof.hideId !== hideId
    || proof.sceneVersion !== 13 || j.authoredReturn.hideId !== hideId
    || j.selfRepair || j.recoveryComposition || j.propJoinCorrection || j.sourceBodyGapFill || j.crownReturn
    || j.headPixelCorrection || j.retainedWindow || j.recomposition || j.evidenceAttempts?.length
    || j.crownTab || j.retainedNormalHead || j.sourceFigureReturn || j.authoredRecovery || j.paidRepair
    || !Array.isArray(j.qualityDisposition.faults) || !j.qualityDisposition.faults.length
    || j.qualityDisposition.faults.some((key: string) => !placementChecks.has(key))
    || Object.entries(j.verdict).some(([key, value]) => value === "fail" &&
      !["verdict","claimedVerdict"].includes(key) && !placementChecks.has(key))) return null;
  const parsed = spareFailureSchema.safeParse({ ...fact, rowId: row.id, hideId, attempt: row.attempts,
    identitySha256: proof.identitySha256 });
  return parsed.success ? parsed.data : null;
}

export function canChooseSpare(a: SpareFailure, b: SpareFailure, bills: readonly Bill[]) {
  if (a.attempt !== 1 || b.attempt !== 2 || a.hideId !== b.hideId || a.rowId !== b.rowId
    || a.identitySha256 !== b.identitySha256 || a.contractSha256 !== b.contractSha256
    || a.imageSha256 === b.imageSha256 || a.receiptSha256 === b.receiptSha256
    || a.renderRequestKey === b.renderRequestKey || a.reviewRequestKey === b.reviewRequestKey
    || bills.some(r => r.requestKey.startsWith(a.hideId + ":") && /:(render:([3-9]|\d{2,})(:send:\d+)?|self-repair:\d+)$/.test(r.requestKey))) return false;
  const paid = (key: string, fingerprint: string, scope: "image" | "judge") => {
    const bill = bills.find(x => x.requestKey === key);
    const evidence = bill?.evidence as { costBasis?: unknown; amountMicroUsd?: number } | undefined;
    return windowFailureChargeSettled(bill, key, fingerprint, scope) && evidence?.costBasis !== "verified-not-dispatched"
      && Number.isSafeInteger(evidence?.amountMicroUsd) && (evidence?.amountMicroUsd ?? 0) > 0;
  };
  return [a,b].every(f => paid(f.renderRequestKey, f.renderFingerprint, "image")
    && paid(f.reviewRequestKey, f.reviewFingerprint, "judge"));
}

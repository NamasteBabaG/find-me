import { z } from "zod";
import { sourcePlacementSha256 } from "../scene/source-placement-release";
import { PLAYER_ART_FAULT_SEVERITY } from "./player-art-faults";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, readSingleVisualReview } from "./single-visual-review";
import { targetHeadEvidenceSchema } from "./target-head-return";
import { locatedSpareFailure, windowFailureChargeSettled, windowFailureFactSchema } from "./repeat-window-stop";
import { SUNBURST_MIN_CAPACITY_MICRO_USD } from "./sunburst-painter";

const EDGE_ORDER = windowFailureFactSchema.shape.edge.options;
export const spareFailureSchema = windowFailureFactSchema.omit({
  version: true, authorizationSha256: true, previousReceiptSha256: true,
}).extend({ identitySha256: z.string().regex(/^[a-f0-9]{64}$/),
  edge:windowFailureFactSchema.shape.edge.or(z.literal("placement")),
  kind:windowFailureFactSchema.shape.kind.or(z.enum(["neighbor","ground","neighbor-ground","placement-defect","exhausted-review"])),
  // Only a severe seam named on several edges, in canonical order; edge is the first.
  edges:z.array(windowFailureFactSchema.shape.edge).min(2).max(4).optional(),
}).strict().refine(f => (f.edge === "placement") === !["seam","crown"].includes(f.kind))
  .refine(f => !f.edges || f.kind === "seam" && f.edge === f.edges[0] &&
    f.edges.every((e, i) => i === 0 || EDGE_ORDER.indexOf(f.edges![i - 1]!) < EDGE_ORDER.indexOf(e)));
export type SpareFailure = z.infer<typeof spareFailureSchema>;
type Bill = NonNullable<Parameters<typeof windowFailureChargeSettled>[0]> & { unknownReasons?: readonly string[] };
const placementChecks = new Set(["pictureWhole", "severeSeam", "childComplete", "neighborsIntact", "groundContact"]);

// Reuse the existing high-confidence boundary reader. A free seam check,
// review of repaired pixels, systemic fault or uncertain reading never qualifies.
export function spareFailure(row: { id: string; status: string; attempts: number; judgeJson: string | null },
  gameId: string, hideId: string, pose: string): SpareFailure | null {
  if (row.status !== "FAILED" || ![1,2].includes(row.attempts)) return null;
  const fact = locatedSpareFailure(row.judgeJson);
  const base = [hideId, pose, "render", row.attempts].join(":");
  if (!fact || fact.renderRequestKey !== base) return null;
  const j = JSON.parse(row.judgeJson!), proof = j.boardReview.dual;
  const head = proof.quality.headEvidence;
  // This release has one dispatch per render. Re-reading old evidence is not a refusal.
  if (j.reviewHistory !== undefined && (!Array.isArray(j.reviewHistory) || j.reviewHistory.length)) return null;
  if (head.gameId !== gameId || head.hideId !== hideId || head.identitySha256 !== proof.identitySha256
    || head.geometrySha256 !== proof.geometrySha256 || j.hide !== hideId || proof.hideId !== hideId
    || proof.sceneVersion !== 13 || j.authoredReturn.hideId !== hideId
    || proof.quality.structuredFault || proof.subject?.readFault || proof.continuity?.readFault
    || proof.subject?.failedChecks?.length || proof.subject?.collectionRefusal
    || j.selfRepair || j.recoveryComposition || j.propJoinCorrection || j.sourceBodyGapFill || j.crownReturn
    || j.headPixelCorrection || j.retainedWindow || j.recomposition || j.evidenceAttempts?.length
    || j.crownTab || j.retainedNormalHead || j.sourceFigureReturn || j.authoredRecovery || j.paidRepair
    || !Array.isArray(j.qualityDisposition.faults) || !j.qualityDisposition.faults.length
    || j.qualityDisposition.faults.some((key: string) => !placementChecks.has(key))
    || Object.entries(j.verdict).some(([key, value]) => value === "unsure" || value === "uncertain" || value === "fail" &&
      !["verdict","claimedVerdict"].includes(key) && !placementChecks.has(key))) return null;
  const parsed = spareFailureSchema.safeParse({ ...fact, rowId: row.id, hideId, attempt: row.attempts,
    identitySha256: proof.identitySha256 });
  return parsed.success ? parsed.data : null;
}

/** New catalog facts can bind ordinary v12 paints by the retained return
 * evidence, even if the primary did not have an explicit authored window. */
export function boardSpareFailure(row: { id: string; status: string; attempts: number; judgeJson: string | null },
  gameId: string, hideId: string, pose: string, version: 12 | 13): SpareFailure | null {
  if (row.status !== "FAILED" || ![1, 2].includes(row.attempts)) return null;
  try {
    const j = JSON.parse(row.judgeJson ?? "null"), proof = j?.boardReview?.dual, q = proof?.quality;
    const head = targetHeadEvidenceSchema.safeParse(q?.headEvidence);
    const key = [hideId, pose, "render", row.attempts].join(":");
    const fault = q?.structuredFault?.code;
    const paidReviewExhausted = j?.wireFault === "schema" && j.verdict === null &&
      j.qualityDisposition?.state === "unresolved" && typeof q?.raw === "string" &&
      (["syntax", "shape", "ids", "contradiction", "unresolved"].includes(fault) ||
        fault === "no-verdict" && j.boardReview.evidenceReviewAttempt === 2 && q.attempt === 2);
    const decided = j?.wireFault === null && j.qualityDisposition?.state === "retry" &&
      ["fail", "unsure"].includes(j.verdict?.verdict) && Array.isArray(j.qualityDisposition.faults) &&
      j.qualityDisposition.faults.length && !fault && !proof.subject?.readFault && !proof.continuity?.readFault &&
      !!readSingleVisualReview(q.raw);
    if (!head.success || head.data.gameId !== gameId || head.data.hideId !== hideId || head.data.sourceRequestKey !== key ||
      head.data.identitySha256 !== proof.identitySha256 || head.data.geometrySha256 !== proof.geometrySha256 ||
      head.data.shippingSha256 !== proof.imageSha256 || j.judgedSha256 !== proof.imageSha256 || j.geometrySha256 !== proof.geometrySha256 ||
      j.hide !== hideId || j.pose !== pose || proof.hideId !== hideId || proof.sceneVersion !== (version === 13 ? 13 : undefined) ||
      j.reviewState !== "board-review-complete" || j.renderFault || (!decided && !paidReviewExhausted) ||
      proof.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || q.faultSeverity !== PLAYER_ART_FAULT_SEVERITY ||
      q.wireFault !== null || q.finishReason !== "stop" || j.selfRepair || j.spareChoiceSha256) return null;
    const parsed = spareFailureSchema.safeParse({ rowId: row.id, hideId, attempt: row.attempts, identitySha256: proof.identitySha256,
      edge: "placement", kind: paidReviewExhausted ? "exhausted-review" : "placement-defect",
      imageSha256: proof.imageSha256, receiptSha256: sourcePlacementSha256(row.judgeJson),
      contractSha256: sourcePlacementSha256({ gameId, hideId, pose, version, placement: j.authoredReturn ?? head.data.returned }),
      reviewRequestKey: q.requestKey, reviewFingerprint: q.fingerprint, renderRequestKey: key, renderFingerprint: head.data.sourceFingerprint });
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

// Two single-edge boundary refusals keep their original rule. A refusal that
// named several edges counts only as a seam, and only if one edge recurs.
const repeatedBoundary = (a: SpareFailure, b: SpareFailure) => !a.edges && !b.edges ||
  a.kind === "seam" && b.kind === "seam" && (a.edges ?? [a.edge]).some(edge => (b.edges ?? [b.edge]).includes(edge));

/** A fresh player-art game can change position for two distinct, bound glaring defects. */
export const DISTINCT_SPARE_PAIR = "distinct-material-spare-pair/v1" as const;
export function sameSparePair(a: SpareFailure, b: SpareFailure, policy?: typeof DISTINCT_SPARE_PAIR) {
  return a.attempt === 1 && b.attempt === 2 && a.hideId === b.hideId && a.rowId === b.rowId
    && a.identitySha256 === b.identitySha256 && a.contractSha256 === b.contractSha256
    && (policy === DISTINCT_SPARE_PAIR || (a.edge !== "placement" && b.edge !== "placement" ? repeatedBoundary(a, b) : a.kind === b.kind))
    && a.imageSha256 !== b.imageSha256 && a.receiptSha256 !== b.receiptSha256
    && new Set([a.renderRequestKey,b.renderRequestKey,a.reviewRequestKey,b.reviewRequestKey]).size === 4;
}

export function spareCapacity(room: { held:boolean; capMicroUsd:number; remainingMicroUsd:number }) {
  return !room.held && room.capMicroUsd === 6_000_000 && Number.isSafeInteger(room.remainingMicroUsd)
    && room.remainingMicroUsd >= SUNBURST_MIN_CAPACITY_MICRO_USD;
}

export function canChooseSpare(a: SpareFailure, b: SpareFailure, bills: readonly Bill[], policy?: typeof DISTINCT_SPARE_PAIR) {
  if (!sameSparePair(a,b,policy) || bills.some(r => r.requestKey.startsWith(a.hideId + ":")
    && /:(render:([3-9]|\d{2,})(:send:\d+)?|self-repair:\d+)$/.test(r.requestKey))) return false;
  return paidSpareRefusal(a, bills) && paidSpareRefusal(b, bills);
}

export function paidSpareRefusal(f: SpareFailure, bills: readonly Bill[]) {
  const paid = (key: string, fingerprint: string, scope: "image" | "judge") => {
    const bill = bills.find(x => x.requestKey === key);
    const evidence = bill?.evidence as { costBasis?: unknown; amountMicroUsd?: number } | undefined;
    return bill?.state === "settled" && !bill.unknownReasons?.length &&
      windowFailureChargeSettled(bill, key, fingerprint, scope) && evidence?.costBasis !== "verified-not-dispatched"
      && Number.isSafeInteger(evidence?.amountMicroUsd) && (evidence?.amountMicroUsd ?? 0) > 0;
  };
  return paid(f.renderRequestKey, f.renderFingerprint, "image") && paid(f.reviewRequestKey, f.reviewFingerprint, "judge");
}

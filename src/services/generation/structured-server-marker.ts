import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../domain/generation/single-visual-review";

export const STRUCTURED_SERVER_RETRY = "structured-unanswered-transport/v1";
export const STRUCTURED_SERVER_DIRECTION = "\nThe earlier request ended without an assessment. Inspect these unchanged pixels once under every requirement above.";

/** Scheduling only. An actual send also requires the original failed round,
 * retained receipt, reserved bill, SYSTEM authorization and rebuilt question. */
export function structuredServerRetry26(row: { status: string; assetId?: string | null; lastError?: string | null; judgeJson?: string | null }) {
  if (row.status !== "FAILED" || !row.lastError?.startsWith("quality-unresolved:")) return false;
  try {
    const j = JSON.parse(row.judgeJson ?? "null"), m = j?.reviewInterruption, b = j?.boardReview;
    if (m?.structuredServer !== STRUCTURED_SERVER_RETRY || m.policyId !== "single-sol-medium-transport-recovery/v1" ||
        m.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || m.evidenceReviewAttempt !== 1 ||
        j.verdict !== null || j.reviewState !== "board-review-complete" || m.hideId !== j.hide ||
        m.imageSha256 !== j.judgedSha256 || m.geometrySha256 !== j.geometrySha256 ||
        row.assetId !== undefined && m.assetId !== row.assetId ||
        b?.raw !== null || b.dual !== undefined || b.costUnknown !== true || b.evidenceReviewAttempt !== 1 ||
        b.requestKey !== m.requestKey || b.fingerprint !== m.operationFingerprint || j.wireFault !== m.wireFault ||
        !(m.providerFailed === "background-provider-failed/v1" && m.wireFault === "http" && !m.expiredResponse ||
          m.expiredResponse === true && m.wireFault === "timeout" && !m.providerFailed)) return false;
    const history = j.evidenceAttempts.filter((a: { imageSha256?: string }) => a.imageSha256 === j.judgedSha256);
    return history.length === 1 && history[0].attempt === 1 && history[0].role === "quality" &&
      history[0].kind === "transport" && history[0].code === m.wireFault && history[0].single === m.single;
  } catch { return false; }
}

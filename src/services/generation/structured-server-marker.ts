import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../domain/generation/single-visual-review";
import { QA_PLANNER_FAULT } from "../../domain/generation/qa-generation-watch";

export const STRUCTURED_SERVER_RETRY = "structured-unanswered-transport/v1";
export const STRUCTURED_SERVER_DIRECTION = "\nThe earlier request ended without an assessment. Inspect these unchanged pixels once under every requirement above.";
export const LOCAL_PATCH_NEEDS_RELEASE = "local-patch:needs-release";
export const LOCAL_PATCH_CONTINUE_IN_SLICE = "local-patch-continue-in-slice/v1";
export const STRUCTURED_REVIEW_HOLD_26 = LOCAL_PATCH_CONTINUE_IN_SLICE +
  ": A structured review needs its original settled receipt. Unknown charges remain reserved.";
export const UNBOUND_REVIEW_LEDGER = "FAULT UNBOUND_REVIEW_LEDGER";
type Hold = { status: string; currentStep: string | null; lastError: string | null };
export function isUnboundReviewLedgerHold(job?: Hold | null) {
  return job?.status === "FAILED" && job.currentStep === QA_PLANNER_FAULT && job.lastError === UNBOUND_REVIEW_LEDGER;
}
export const UNSENT_PAINT_STOP = "FAULT UNSENT_PAINT_BLOCKED ";
export function isStructuredReviewCollectionHold(job?: Hold | null) {
  return isUnboundReviewLedgerHold(job) ||
    job?.status === "FAILED" && job.currentStep === QA_PLANNER_FAULT && !!job.lastError?.startsWith(UNSENT_PAINT_STOP) ||
    job?.status === "FAILED" && job.currentStep === LOCAL_PATCH_NEEDS_RELEASE &&
    job.lastError === STRUCTURED_REVIEW_HOLD_26;
}

/** Scheduling only. An actual send also requires the original failed round,
 * retained receipt, reserved bill, SYSTEM authorization and rebuilt question. */
export function structuredServerRetry26(row: { status: string; assetId?: string | null; lastError?: string | null; judgeJson?: string | null }) {
  if (row.status !== "FAILED") return false;
  try {
    const j = JSON.parse(row.judgeJson ?? "null"), m = j?.reviewInterruption, b = j?.boardReview;
    if (m?.structuredServer !== STRUCTURED_SERVER_RETRY || m.policyId !== "single-sol-medium-transport-recovery/v1" ||
        m.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || m.evidenceReviewAttempt !== 1 ||
        j.verdict !== null || j.reviewState !== "board-review-complete" || m.hideId !== j.hide ||
        m.imageSha256 !== j.judgedSha256 || m.geometrySha256 !== j.geometrySha256 ||
        row.assetId !== undefined && m.assetId !== row.assetId ||
        b?.raw !== null || b.dual !== undefined || b.costUnknown !== true || b.evidenceReviewAttempt !== 1 ||
        b.requestKey !== m.requestKey || b.fingerprint !== m.operationFingerprint || j.wireFault !== m.wireFault ||
        !(m.providerFailed === "background-provider-failed/v1" && m.wireFault === "http" && !m.expiredResponse && !m.lostCreate ||
          m.expiredResponse === true && m.wireFault === "timeout" && !m.providerFailed && !m.lostCreate ||
          m.lostCreate === true && m.responseId === null && m.wireFault === "timeout" && !m.providerFailed && !m.expiredResponse)) return false;
    const history = j.evidenceAttempts.filter((a: { imageSha256?: string }) => a.imageSha256 === j.judgedSha256);
    return history.length === 1 && history[0].attempt === 1 && history[0].role === "quality" &&
      history[0].kind === "transport" && history[0].code === m.wireFault && history[0].single === m.single;
  } catch { return false; }
}

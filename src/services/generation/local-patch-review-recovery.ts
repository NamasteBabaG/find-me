import { DEFAULT_OVERLOAD_AFTER_FLEX } from "../../domain/generation/review-overload";
import { isSingleVisualReviewVersion } from "../../domain/generation/single-visual-review";
import { singleTransportContinuation } from "../../domain/generation/single-transport-continuation";
import { STRUCTURED_SERVER_RETRY, structuredServerRetry26 } from "./structured-server-marker";
import { isStructuredMediumPolicy } from "../../domain/generation/visual-review-policy";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../domain/generation/single-visual-review";
import { KINGDOM_UNREADABLE_QUESTIONS_PER_IMAGE, KINGDOM_UNREADABLE_RECOVERY } from "../../domain/generation/kingdom-unreadable-recovery";
import {
  LOCAL_PATCH_EVIDENCE_ROUND_CAP, LOCAL_PATCH_EVIDENCE_TRANSPORT_BACKOFF_MS, nextLocalPatchEvidenceStep,
  type EvidenceAttempt, type EvidenceFaultKind, type EvidenceRole, type EvidenceStep, type EvidenceStrategy,
} from "../../domain/scene/local-patch-evidence-policy";

/** A malformed judge answer is missing evidence, not evidence of a bad image. */
export const LOCAL_PATCH_EVIDENCE_RETRY_BACKOFF_MS = LOCAL_PATCH_EVIDENCE_TRANSPORT_BACKOFF_MS;

const ROLES = new Set(["quality", "continuity"]);
const STRATEGIES = new Set(["standard/v1", "strict-json/v1", "compact/v1", "decide/v1"]);
const KINDS = new Set(["transport", "wrong-model", "truncated", "empty", "syntax", "shape", "ids", "length", "count", "oversize", "unsure", "conflict", "unknown"]);
const safeAttempt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n < Number.MAX_SAFE_INTEGER;

/** The kind of a stored wire fault, for receipts written before the log existed. */
export function evidenceKindOfWireFault(wireFault: unknown): EvidenceFaultKind {
  if (wireFault === "timeout" || wireFault === "http" || wireFault === "no-content") return "transport";
  if (wireFault === "wrong-model") return "wrong-model";
  if (wireFault === "truncated") return "truncated";
  if (wireFault === "not-json") return "syntax";
  return "unknown";
}

/**
 * This candidate's failed review rounds, oldest first. The log is per image: a
 * new picture starts its own history, and a record of another image's pixels is
 * never counted against this one. A receipt written before the log carries only
 * its round counter and its latest failure; earlier rounds count as unknown.
 */
export function localPatchEvidenceHistory(receipt: Record<string, unknown> & { boardReview?: Record<string, unknown> | null },
  updatedAt?: Date): EvidenceAttempt[] {
  const image = typeof receipt.judgedSha256 === "string" ? receipt.judgedSha256 : "";
  const logged = Array.isArray(receipt.evidenceAttempts) ? receipt.evidenceAttempts.filter((a: Record<string, unknown>) =>
    a && safeAttempt(a.attempt) && ROLES.has(String(a.role)) && KINDS.has(String(a.kind)) && STRATEGIES.has(String(a.strategy))
    && typeof a.at === "string" && a.imageSha256 === image) as EvidenceAttempt[] : [];
  if (logged.length) return logged;
  // Only an undecided review is a failed round; a decided one starts no history.
  const review = receipt.boardReview;
  if (!review || !(receipt.wireFault || receipt.verdict === null)) return [];
  const rounds = review.evidenceReviewAttempt ?? 1;
  if (!safeAttempt(rounds)) return [];
  const at = typeof review.evidenceReviewedAt === "string" ? review.evidenceReviewedAt : (updatedAt ?? new Date(0)).toISOString();
  const dual = review.dual as { continuity?: { wireFault?: unknown } | null } | undefined;
  const role: EvidenceRole = dual?.continuity ? "continuity" : "quality";
  const latest = evidenceKindOfWireFault(dual?.continuity ? dual.continuity.wireFault : receipt.wireFault);
  return Array.from({ length: rounds }, (_, index) => ({ attempt: index + 1, role, kind: index === rounds - 1 ? latest : "unknown",
    code: null, path: null, strategy: "standard/v1" as const, at, imageSha256: image }));
}

export type LocalPatchEvidenceRecovery = {
  attempt: number; nextAttempt: number; retry: boolean; waiting: boolean; exhausted: boolean; retryAt: number;
  role: EvidenceRole | null; strategy: EvidenceStrategy | null; step: EvidenceStep | null;
};

/**
 * Evidence recovery for one FAILED appearance whose review could not be used.
 * `retry`: a new question may be asked now, with `strategy`. `waiting`: a
 * transport outage is being waited out. `exhausted`: no automatic question is
 * left for this image; it is never repainted for that reason alone.
 */
export function localPatchEvidenceRecovery(row: { status: string; lastError?: string | null; judgeJson?: string | null; updatedAt?: Date }, now = Date.now()): LocalPatchEvidenceRecovery | null {
  try {
    const receipt = JSON.parse(row.judgeJson ?? "null");
    if (row.status !== "FAILED"
      || receipt?.reviewState !== "board-review-complete" || !receipt.boardReview
      || !(receipt.wireFault || receipt.verdict === null)) return null;
    const review = receipt.boardReview, proof = review.dual, q = proof?.quality;
    if (receipt.reviewInterruption?.structuredServer === STRUCTURED_SERVER_RETRY) {
      const retry = structuredServerRetry26(row);
      const attempt = retry ? 1 : 2;
      return { attempt, nextAttempt: attempt + 1, retry, waiting: false, exhausted: !retry,
        retryAt: retry ? now : Infinity, role: retry ? "quality" : null, strategy: retry ? "standard/v1" : null, step: null };
    }
    if (q?.policy && isStructuredMediumPolicy(q.policy)) {
      // Scheduling only. A fresh paid request still replays and proves the
      // settled original purchase, its exact body, authorization and budget.
      const retry = proof.single === SINGLE_MEDIUM_VISUAL_REVIEW_VERSION && review.evidenceReviewAttempt === 1 &&
        q.attempt === 1 && q.structuredFault?.code === 'no-verdict' && q.wireFault === null && review.raw === q.raw &&
        review.requestKey === q.requestKey && review.fingerprint === q.fingerprint && proof.imageSha256 === receipt.judgedSha256 &&
        proof.geometrySha256 === receipt.geometrySha256 && proof.hideId === receipt.hide && !receipt.reviewInterruption &&
        receipt.wireFault === 'schema' && receipt.verdict === null;
      const asked = review.evidenceReviewAttempt === 1 ? 1 : 2;
      return { attempt: asked, nextAttempt: asked + 1, retry, waiting: false, exhausted: !retry,
        retryAt: retry ? now : Infinity, role: retry ? 'quality' : null, strategy: retry ? 'standard/v1' : null, step: null };
    }
    // Only historical protocols used the human-readable label as a discriminator.
    if (!row.lastError?.startsWith("quality-unresolved:")) return null;
    // A single-answer experiment never turns an unusable reply into a routine second paid review, with one exception
    // (single-transport-continuation/v1): a round that ended in transit, logged, is asked once more on its pixels.
    if (isSingleVisualReviewVersion(receipt.boardReview.dual?.single)
      && receipt.reviewInterruption?.policyId !== DEFAULT_OVERLOAD_AFTER_FLEX) {
      const continuation = singleTransportContinuation(receipt);
      if (continuation) return { attempt: continuation.asked, nextAttempt: continuation.asked + 1, retry: true, waiting: false,
        exhausted: false, retryAt: now, role: "quality", strategy: "standard/v1", step: null };
      // kingdom-unreadable-recovery/v1: a v6 world asks the same pixels once more before treating them as refused.
      const asked = receipt.boardReview.evidenceReviewAttempt ?? 1;
      if (receipt.unreadableRecovery === KINGDOM_UNREADABLE_RECOVERY && safeAttempt(asked) && asked < KINGDOM_UNREADABLE_QUESTIONS_PER_IMAGE)
        return { attempt: asked, nextAttempt: asked + 1, retry: true, waiting: false, exhausted: false, retryAt: now,
          role: "quality", strategy: "standard/v1", step: null };
      return { attempt: 1, nextAttempt: 2, retry: false, waiting: false, exhausted: true, retryAt: Infinity, role: null, strategy: null, step: null };
    }
    const stored = receipt.boardReview.evidenceReviewAttempt ?? 1;
    const history = safeAttempt(stored) ? localPatchEvidenceHistory(receipt, row.updatedAt) : [];
    // A corrupt counter never authorizes a dispatch; it is not a fresh start either.
    if (!history.length) return { attempt: LOCAL_PATCH_EVIDENCE_ROUND_CAP, nextAttempt: LOCAL_PATCH_EVIDENCE_ROUND_CAP + 1,
      retry: false, waiting: false, exhausted: true, retryAt: Infinity, role: null, strategy: null, step: null };
    const step = nextLocalPatchEvidenceStep(history, now, receipt.reviewInterruption?.policyId);
    const attempt = Math.max(...history.map(h => h.attempt));
    if (!step || step.action === "exhausted" || step.action === "repair") return { attempt, nextAttempt: attempt + 1, retry: false, waiting: false,
      exhausted: true, retryAt: Infinity, role: history.at(-1)!.role, strategy: null, step };
    return { attempt, nextAttempt: step.attempt, retry: step.action === "ask", waiting: step.action === "wait", exhausted: false,
      retryAt: step.action === "wait" ? step.retryAt : now, role: step.role, strategy: step.strategy, step };
  } catch { return null; }
}

import type { Prisma } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../domain/generation/single-visual-review";
import { isStructuredMediumPolicy } from "../../domain/generation/visual-review-policy";
import { retainedPayloadDigest } from "../../domain/generation/retained-purchase";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { env } from "../../lib/env";
import { backgroundRoundOfKey } from "./continuity-background";
import { image26EnrollmentOf } from "./image26-enrollment";
import { structuredReceiptMatches, type DualReviewProof } from "./local-patch-dual-evidence";
import { PLAYER_REVIEW_MODE } from "./local-patch-player-review";

export const STRUCTURED_WIRE_REPLAY = "structured-empty-reasoning-replay/v1";

/** Scheduling only. This is the original failed extraction, never an
 * unreadable grade, an adverse opinion or a second question on the pixels. */
export function structuredWireHide(row: { status: string; assetId?: string | null; lastError?: string | null; judgeJson?: string | null }) {
  if (row.status !== "FAILED" || !row.assetId || !row.lastError?.startsWith("quality-unresolved:")) return null;
  try {
    const j = JSON.parse(row.judgeJson ?? "null"), b = j?.boardReview, p = b?.dual as DualReviewProof | undefined;
    if (!p?.quality || !p.subject || !p.continuity || !p.hideId || p.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION ||
        j.reviewState !== "board-review-complete" || j.verdict !== null || j.wireFault !== "schema" || j.reviewInterruption ||
        j.hide !== p.hideId || j.judgedSha256 !== p.imageSha256 || j.geometrySha256 !== p.geometrySha256 ||
        b.version !== p.version || b.evidenceReviewAttempt !== 1 || b.assessmentMode !== PLAYER_REVIEW_MODE ||
        b.reviewScope !== "ready-only/v1" || !isDeepStrictEqual(b.reviewedHideIds, [p.hideId]) || b.raw !== null ||
        !isStructuredMediumPolicy(p.quality.policy) || !isDeepStrictEqual(p.quality.structuredFault, { code: "wire", path: "response" }))
      return null;
    return [p.quality, p.subject, p.continuity].every(s => s.requestKey === b.requestKey && s.fingerprint === b.fingerprint &&
      s.raw === null && s.wireFault === "schema" && s.finishReason === "stop" && s.attempt === 1 &&
      s.model === b.model && s.costMicroUsd === b.costMicroUsd && isDeepStrictEqual(s.policy, p.quality.policy))
      ? p.hideId : null;
  } catch { return null; }
}

/** Only the store can authenticate a correction of the original receipt.
 * The original round stays terminal and unusable. Its exact question and all
 * three roles must still be independently verified before deciding anything. */
export async function correctedStructuredWire(db: Prisma.TransactionClient, gameId: string, worldId: string, p: DualReviewProof) {
  const pin = await image26EnrollmentOf(db, gameId);
  if (!pin?.structuredReview || env().APP_ENV !== "qa" || pin.trial !== env().QA_IMAGE26_TRIAL ||
      pin.version !== (p.sceneVersion ?? 12) || worldId !== gameId + ":board-wizard") return null;
  const { requestKey, fingerprint, policy } = p.quality;
  const saved = await new PrismaRetainedPurchaseStore(db).get(worldId, requestKey);
  if (!saved?.evidence || !saved.recoveredFromPayloadSha256 || !/^[a-f0-9]{64}$/.test(saved.recoveredFromPayloadSha256) ||
      saved.recoveredFromPayloadSha256 === saved.payloadSha256 || saved.payloadSha256 !== retainedPayloadDigest(saved.bytes) ||
      saved.scope !== "judge" || saved.unknownReason !== null || saved.operationFingerprint !== fingerprint ||
      !structuredReceiptMatches(saved.bytes, policy, fingerprint, saved.evidence.providerRequestId)) return null;
  const round = await backgroundRoundOfKey(db, gameId, worldId, requestKey);
  if (!round || round.claimAt === null || round.cancelAt !== null || round.submitted?.responseId !== saved.evidence.providerRequestId ||
      round.terminal?.kind !== "outcome" || round.terminal.state !== "unusable" || round.terminal.providerStatus !== "completed" ||
      round.terminal.responseId !== round.submitted.responseId || round.terminal.errorCode !== undefined ||
      round.intent.gameId !== gameId || round.intent.worldId !== worldId || round.intent.requestKey !== requestKey ||
      round.intent.fingerprint !== fingerprint || round.intent.policyVersion !== policy.version) return null;
  return { raw: JSON.parse(saved.bytes.toString()).raw as string, bytes: saved.bytes, intent: round.intent };
}

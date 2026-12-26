import { boardReviewKey } from "../../domain/scene/board-review-key";
import { BACKGROUND_REVIEW_TRANSPORT } from "../../domain/generation/background-review-round";
import { duplicates } from "../../domain/generation/planner/evidence";
import { RETAINED_PURCHASE_VERSION, retainedPayloadDigest, type RetainedPurchase } from "../../domain/generation/retained-purchase";
import { STRUCTURED_MEDIUM_POLICIES } from "../../domain/generation/visual-review-policy";
import { canonicalChargeEvidence, sameChargeEvidence, type BudgetJson } from "../../domain/generation/world-budget";
import { readCompletedStructuredReview } from "./openai-background-review";
import { visualReviewCharge } from "./visual-review-pricing";

const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function requireMatch(condition: unknown): asserts condition {
  if (!condition) throw Error("EMPTY_REASONING_RECOVERY_REJECTED");
}

/** Derive a new view of one retained structured answer from an authenticated
 * re-read of that very response. The caller still verifies world, ledger,
 * intent and authored binding, then runs all the original verdict readers.
 * No charge or verdict is created here. */
export function recoverEmptyReasoning(original: RetainedPurchase, responseText: string): RetainedPurchase {
  try {
    const { bytes, evidence, operationFingerprint: fingerprint, requestKey, worldId } = original;
    requireMatch(original.version === RETAINED_PURCHASE_VERSION && original.scope === "judge" && original.recoveredFromPayloadSha256 === undefined &&
      typeof worldId === "string" && worldId.length <= 240 && /^[A-Za-z0-9_.-]+:board-wizard$/.test(worldId) &&
      typeof requestKey === "string" && requestKey.length <= 240 && boardReviewKey(requestKey) !== null &&
      digest(fingerprint) && requestKey.endsWith(":" + fingerprint) && original.unknownReason === null && evidence &&
      Buffer.isBuffer(bytes) && retainedPayloadDigest(bytes) === original.payloadSha256 && typeof responseText === "string");

    const text = bytes.toString("utf8");
    requireMatch(!duplicates(text));
    const wire: unknown = JSON.parse(text);
    requireMatch(record(wire));
    const { responseId, usage, servedServiceTier: tier, authoredReviewBinding } = wire;
    const policy = STRUCTURED_MEDIUM_POLICIES.find(p => JSON.stringify(wire.policy) === JSON.stringify(p));
    requireMatch(policy && typeof responseId === "string" && responseId === evidence.providerRequestId &&
      (tier === "default" || tier === "flex") && (authoredReviewBinding === undefined || digest(authoredReviewBinding)) &&
      record(usage));

    // Mirror the original background writer's field order, including the
    // provider's own usage order. No providerError or other extra keys, even null.
    const historical = {
      verdict: null, raw: null, usage, requestId: responseId, model: policy.model,
      finishReason: "stop", wireFault: "schema", costUnknown: false,
      policy, fingerprint, transport: BACKGROUND_REVIEW_TRANSPORT,
      ...(authoredReviewBinding ? { authoredReviewBinding } : {}),
      responseId, providerStatus: "completed", servedServiceTier: tier,
    };
    requireMatch(bytes.equals(Buffer.from(JSON.stringify({ ...historical, structuredIssue: "ambiguous" }))));

    const { input_tokens: input, output_tokens: output, total_tokens: total,
      input_tokens_details: inDetails, output_tokens_details: outDetails } = usage;
    requireMatch(count(input) && input > 0 && count(output) && output > 0 && output <= policy.maxOutputTokens &&
      (total === undefined || total === input + output) &&
      (inDetails === undefined || record(inDetails) && (inDetails.cached_tokens === undefined || count(inDetails.cached_tokens))) &&
      (outDetails === undefined || record(outDetails) && (outDetails.reasoning_tokens === undefined ||
        count(outDetails.reasoning_tokens) && outDetails.reasoning_tokens <= output)));
    // A Flex request can be served at the default tier. Bind both reads and
    // pricing to the actual tier. usageId hashes the original, unsorted JSON.
    const charge = visualReviewCharge(policy, policy.model, usage, tier);
    requireMatch(!charge.costUnknown && charge.costCents > 0 && sameChargeEvidence(evidence, canonicalChargeEvidence({
      providerNamespace: policy.provider + ":find-me-existing", providerRequestId: responseId,
      usageId: retainedPayloadDigest(Buffer.from(JSON.stringify(usage))), rawUsage: usage as BudgetJson,
      model: policy.model, amountMicroUsd: Math.ceil(charge.costCents * 10_000), costBasis: "conservative-upper-estimate",
    })));
    const { raw } = readCompletedStructuredReview(responseText, { responseId, model: policy.model, usage, serviceTier: tier });
    const corrected = Buffer.from(JSON.stringify({ ...historical, raw, wireFault: null }));
    return { ...original, bytes: corrected, payloadSha256: retainedPayloadDigest(corrected) };
  } catch {
    // Includes malformed JSON, invalid evidence and transport failures. Never
    // leak provider payloads, identifiers or usage details into a retry log.
    throw Error("EMPTY_REASONING_RECOVERY_REJECTED");
  }
}

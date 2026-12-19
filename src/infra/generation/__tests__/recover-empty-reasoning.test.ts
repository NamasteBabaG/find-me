import { describe, expect, it } from "vitest";
import { BACKGROUND_REVIEW_TRANSPORT } from "../../../domain/generation/background-review-round";
import { RETAINED_PURCHASE_VERSION, retainedPayloadDigest, type RetainedPurchase } from "../../../domain/generation/retained-purchase";
import { singleMediumReviewPolicy, structuredMediumPolicy, type VisualReviewTier } from "../../../domain/generation/visual-review-policy";
import { canonicalChargeEvidence } from "../../../domain/generation/world-budget";
import { recoverEmptyReasoning } from "../recover-empty-reasoning";

const fingerprint = "a".repeat(64);
const responseId = "resp_synthetic_only";
const raw = '{ "result": "fail", "detail": "synthetic defect" }';
const prefix = { type: "reasoning", id: "rs_synthetic", summary: [], content: [] };
const message = { type: "message", role: "assistant", status: "completed",
  content: [{ type: "output_text", text: raw, annotations: [] }] };
const tokens = {
  output_tokens: 500, input_tokens: 2000, input_tokens_details: { cached_tokens: 100 },
  output_tokens_details: { reasoning_tokens: 75 }, total_tokens: 2500,
};

function sample(asked: VisualReviewTier = "flex", bounded = false, served = asked, usage = tokens) {
  const policy = structuredMediumPolicy(asked, bounded);
  const wire = {
    verdict: null, raw: null, usage, requestId: responseId, model: policy.model,
    finishReason: "stop", wireFault: "schema", costUnknown: false,
    policy, fingerprint, transport: BACKGROUND_REVIEW_TRANSPORT,
    ...(bounded ? { authoredReviewBinding: "b".repeat(64) } : {}),
    responseId, providerStatus: "completed", servedServiceTier: served, structuredIssue: "ambiguous",
  };
  const bytes = Buffer.from(JSON.stringify(wire));
  const original: RetainedPurchase = {
    version: RETAINED_PURCHASE_VERSION, worldId: "synthetic:board-wizard", scope: "judge",
    requestKey: "self-repair:board:paris:" + fingerprint, operationFingerprint: fingerprint,
    payloadSha256: retainedPayloadDigest(bytes), bytes, unknownReason: null,
    evidence: canonicalChargeEvidence({
      providerNamespace: "openai:find-me-existing", providerRequestId: responseId,
      usageId: retainedPayloadDigest(Buffer.from(JSON.stringify(usage))),
      rawUsage: usage, model: policy.model, amountMicroUsd: served === "flex" ? 4880 : 9760,
      costBasis: "conservative-upper-estimate",
    }),
  };
  // A GET can return the same usage keys in a different order.
  const body = {
    id: responseId, model: policy.model, status: "completed", service_tier: served,
    usage: Object.fromEntries(Object.entries(usage).reverse()), error: null, incomplete_details: null,
    output: [prefix, message],
  };
  return { original, wire, body, text: JSON.stringify(body) };
}

function rewritten(original: RetainedPurchase, text: string): RetainedPurchase {
  const bytes = Buffer.from(text);
  return { ...original, bytes, payloadSha256: retainedPayloadDigest(bytes) };
}

function reject(original: RetainedPurchase, responseText: string) {
  expect(() => recoverEmptyReasoning(original, responseText)).toThrow(/^EMPTY_REASONING_RECOVERY_REJECTED$/);
}

describe("retained empty-reasoning recovery with no provider or storage calls", () => {
  it.each([
    ["flex", false, "flex"], ["flex", true, "flex"], ["default", false, "default"],
    ["default", true, "default"], ["flex", true, "default"],
  ] as const)("keeps the exact historical receipt, asked %s bounded %s served %s", (asked, bounded, served) => {
    const { original, text, wire } = sample(asked, bounded, served);
    const before = JSON.stringify(original);
    const recovered = recoverEmptyReasoning(original, text);
    const { structuredIssue, ...rest } = wire;
    expect(structuredIssue).toBe("ambiguous");
    const expected = rewritten(original, JSON.stringify({ ...rest, raw, wireFault: null }));
    expect(recovered).toEqual(expected);
    expect(recovered.evidence).toBe(original.evidence);
    expect(recovered.payloadSha256).not.toBe(original.payloadSha256);
    expect(recoverEmptyReasoning(original, text)).toEqual(expected);
    expect(JSON.stringify(original)).toBe(before);
    reject(recovered, text);
  });

  it("rejects a wrong address, operation, scope, digest or unresolved bill", () => {
    const { original, text } = sample();
    const changes: Partial<RetainedPurchase>[] = [
      { scope: "image" }, { worldId: "synthetic:other" }, { requestKey: "other:" + fingerprint },
      { operationFingerprint: "d".repeat(64) }, { requestKey: "self-repair:board:paris:" + "c".repeat(64) },
      { payloadSha256: "0".repeat(64) }, { bytes: Buffer.from("truncated") },
      { evidence: null }, { unknownReason: "unknown" }, { recoveredFromPayloadSha256: original.payloadSha256 },
    ];
    for (const change of changes) reject({ ...original, ...change }, text);
  });

  it("rebuilds the exact charge, including the hash of usage in the originally retained order", () => {
    const { original, text } = sample();
    const evidence = original.evidence!;
    const changes = [
      { providerNamespace: "openai:other" }, { providerRequestId: "resp_other" }, { model: "another" },
      { amountMicroUsd: 0 }, { amountMicroUsd: 4881 }, { amountMicroUsd: 9760 },
      { costBasis: "provider-billed" as const }, { usageId: retainedPayloadDigest(Buffer.from(JSON.stringify(evidence.rawUsage))) },
      { rawUsage: { ...tokens, output_tokens_details: { reasoning_tokens: 76 } } }, { unexpected: true },
    ];
    for (const change of changes) reject({ ...original, evidence: { ...evidence, ...change } }, text);
  });

  it("rejects rehashed changes to the policy, result, binding or transport", () => {
    const { original, wire, text } = sample();
    for (const change of [
      { verdict: true }, { raw }, { requestId: "resp_other" }, { responseId: "resp_other" },
      { model: "other" }, { finishReason: "length" }, { wireFault: null }, { wireFault: "http" },
      { costUnknown: true }, { policy: singleMediumReviewPolicy("flex") },
      { policy: { ...wire.policy, maxOutputTokens: 5000 } }, { policy: { ...wire.policy, extra: true } },
      { fingerprint: "c".repeat(64) }, { transport: "other" }, { authoredReviewBinding: "x" },
      { providerStatus: "failed" }, { providerError: null }, { servedServiceTier: "default" },
      { structuredIssue: "refusal" }, { structuredIssue: undefined }, { unrecognized: true },
    ]) reject(rewritten(original, JSON.stringify({ ...wire, ...change })), text);
  });

  it("rejects noncanonical or duplicate fields, even when the digest was recomputed", () => {
    const { original, text } = sample();
    const stored = original.bytes.toString();
    for (const changed of [
      " " + stored, stored.slice(0, -1), stored.replace('{"verdict":null,"raw":null', '{"raw":null,"verdict":null'),
      stored.replace('"raw":null', '"raw":"secret-invalid","raw":null'),
      stored.replace('"input_tokens":', '"input_tokens":4,"input_tokens":'),
      stored.replace('"policy":{', '"policy":{"version":"other",'),
    ]) reject(rewritten(original, changed), text);
  });

  it("rejects inconsistent usage even if identical on both reads and in the receipt", () => {
    for (const change of [{ total_tokens: 1 }, { output_tokens_details: { reasoning_tokens: 501 } }]) {
      const { original, text } = sample("flex", false, "flex", { ...tokens, ...change });
      reject(original, text);
    }
  });

  it("respects the historical output cap even with a matching bill", () => {
    const usage = { ...tokens, output_tokens: 6001, total_tokens: 8001 };
    const bill = (original: RetainedPurchase) => ({ ...original, evidence: { ...original.evidence!, amountMicroUsd: 32385 } });
    const normal = sample("flex", false, "flex", usage), bounded = sample("flex", true, "flex", usage);
    expect(recoverEmptyReasoning(bill(normal.original), normal.text).evidence?.amountMicroUsd).toBe(32385);
    reject(bill(bounded.original), bounded.text);
  });

  it("requires the same successful response, model, tier, usage and exact empty reasoning case", () => {
    const { original, body, text } = sample();
    for (const change of [
      { id: "resp_other" }, { model: "other" }, { service_tier: "default" }, { status: "incomplete" },
      { usage: { ...tokens, output_tokens_details: { reasoning_tokens: 76 } } },
      { error: { message: "secret-invalid" } }, { incomplete_details: { reason: "max_output_tokens" } },
      { output: [message] }, { output: [message, prefix] }, { output: [{ ...prefix, content: null }, message] },
      { output: [{ ...prefix, summary: ["other"] }, message] }, { output: [prefix, message, message] },
      { output: [prefix, { ...message, content: [{ type: "refusal", refusal: "secret-invalid" }] }] },
    ]) reject(original, JSON.stringify({ ...body, ...change }));
    reject(original, text.replace('{"id"', '{"id":"resp_other","id"'));
    reject(original, text.replace(JSON.stringify(raw), JSON.stringify('{"x":1,"x":2}')));
    reject(original, "secret-invalid");
  });
});

import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import {
  LOCAL_PATCH_PHOTO_REFERENCE_MODE, LOCAL_PATCH_SUNBURST_IMAGE_POLICY, prepareLocalPatchEdit, sendPreparedLocalPatch,
  type LocalPatchPurchase, type LocalPatchRenderInput, type LocalPatchSubmission,
} from "./openai-local-patch";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from "../../domain/generation/sunburst-painter";

type Edit = Awaited<ReturnType<typeof prepareLocalPatchEdit>>["prepared"];
type Raster = { readonly sha256: string; readonly width: number; readonly height: number; readonly byteLength: number };
type EditSpecification = {
  readonly wireFingerprint: string;
  readonly prompt: string;
  readonly images: readonly Raster[];
  readonly mask: Raster;
  readonly output: Edit["capture"]["settings"];
};
type CertifiedLimits = {
  readonly wireFingerprint: string;
  readonly textInputTokens: number;
  readonly imageInputTokens: readonly number[];
  readonly maskTokens: number;
  readonly outputTokens: number;
};

/**
 * A transport must provide contractual limits and independently identify the reply's
 * submission. OpenAI's public edit endpoint does not implement this capability.
 */
export type CertifiedEditTransport = {
  readonly certify: (spec: EditSpecification) => CertifiedLimits | null;
  readonly send: (input: { readonly submission: LocalPatchSubmission; readonly edit: Edit;
    readonly timeoutMs: number | null }) => Promise<LocalPatchPurchase & { readonly submission: LocalPatchSubmission }>;
};

async function raster(bytes: Buffer): Promise<Raster> {
  const { width, height } = await sharp(bytes).metadata();
  return Object.freeze({ sha256: createHash("sha256").update(bytes).digest("hex"), width, height, byteLength: bytes.length });
}

export function sameLocalPatchSubmission(expected: LocalPatchSubmission, received: LocalPatchSubmission | undefined) {
  return received?.worldId === expected.worldId && received.requestKey === expected.requestKey
    && received.operationFingerprint === expected.operationFingerprint && received.wireFingerprint === expected.wireFingerprint;
}

const tokens = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const meteredUsage = z.object({ input_tokens: tokens, output_tokens: tokens,
  input_tokens_details: z.object({ text_tokens: tokens, image_tokens: tokens }) });

export function createBoundedSunburstEditAdapter(transport: CertifiedEditTransport) {
  return async (input: Omit<LocalPatchRenderInput, "timeoutMs"> & { readonly operationFingerprint: string }) => {
    if (input.referenceMode !== LOCAL_PATCH_PHOTO_REFERENCE_MODE || input.subjectQuality !== "high" || input.wholeSourceContext)
      return null;
    const scope = { worldId: input.worldId, requestKey: input.requestKey, operationFingerprint: input.operationFingerprint };
    const { prepared: edit, policy } = await prepareLocalPatchEdit(input,
      { ...LOCAL_PATCH_SUNBURST_IMAGE_POLICY, captureRetryAfter: true });
    const images = await Promise.all([edit.stylePng, edit.identityPng, ...edit.referencePngs].map(raster));
    const mask = await raster(edit.maskPng!);
    if (mask.width !== images[0]!.width || mask.height !== images[0]!.height) return null;
    const output = Object.freeze(edit.capture.settings);
    const limits = transport.certify(Object.freeze({ wireFingerprint: edit.fingerprint, prompt: edit.prompt,
      images: Object.freeze(images), mask, output }));
    if (!limits || limits.wireFingerprint !== edit.fingerprint || limits.imageInputTokens.length !== images.length) return null;
    const counts = [limits.textInputTokens, ...limits.imageInputTokens, limits.maskTokens, limits.outputTokens];
    if (counts.some(tokens => !Number.isSafeInteger(tokens) || tokens < 0) || limits.outputTokens === 0) return null;
    const imageInputTokens = limits.imageInputTokens.reduce((sum, tokens) => sum + tokens, limits.maskTokens);
    if (!Number.isSafeInteger(imageInputTokens)) return null;
    const submission = Object.freeze({ ...scope, wireFingerprint: edit.fingerprint });
    const usageCeiling = Object.freeze({ textInputTokens: limits.textInputTokens, imageInputTokens, imageOutputTokens: limits.outputTokens });
    const rateCard = Object.freeze(policy.rateCard);
    let dispatched = false;
    return Object.freeze({ submission, usageCeiling, rateCard, dispatch: async (timeoutMs: number | null) => {
      if (dispatched) throw Error("Bounded local patch edit already dispatched");
      dispatched = true;
      const answer = await transport.send({ submission, edit, timeoutMs });
      if (!sameLocalPatchSubmission(submission, answer.submission) || !answer.evidence) return answer;
      const usage = meteredUsage.safeParse(answer.evidence.rawUsage);
      if (!usage.success || answer.evidence.model !== output.model
        || usage.data.input_tokens !== usage.data.input_tokens_details.text_tokens + usage.data.input_tokens_details.image_tokens) {
        return { ...answer, evidence: null, unknownReason: "Bounded edit returned incomplete billing evidence" };
      }
      const { text_tokens, image_tokens } = usage.data.input_tokens_details;
      const metered = text_tokens * rateCard.textInput + image_tokens * rateCard.imageInput + usage.data.output_tokens * rateCard.imageOutput;
      const amountMicroUsd = Math.max(metered, answer.evidence.amountMicroUsd);
      if (!Number.isSafeInteger(amountMicroUsd) || amountMicroUsd < 0)
        return { ...answer, evidence: null, unknownReason: "Bounded edit billing exceeds safe arithmetic" };
      return { ...answer, evidence: { ...answer.evidence, amountMicroUsd },
        chargeBoundViolation: text_tokens > usageCeiling.textInputTokens || image_tokens > usageCeiling.imageInputTokens
          || usage.data.output_tokens > usageCeiling.imageOutputTokens };
    } });
  };
}

/** QA's accepted empirical profile reserves $0.15 for the frozen Sunburst
 * edit and compares the actual metered bill. It is not a provider price cap. */
export function createEmpiricalSunburstEditAdapter(apiKey: string, fetchOnce?: typeof fetch) {
  return async (input: Omit<LocalPatchRenderInput, "timeoutMs"> & { readonly operationFingerprint: string }) => {
    if (input.referenceMode !== LOCAL_PATCH_PHOTO_REFERENCE_MODE || input.subjectQuality !== "high" || input.wholeSourceContext)
      return null;
    const { worldId, requestKey, operationFingerprint } = input;
    const { prepared, policy } = await prepareLocalPatchEdit(input, { ...LOCAL_PATCH_SUNBURST_IMAGE_POLICY, captureRetryAfter: true });
    const submission = Object.freeze({ worldId, requestKey, operationFingerprint, wireFingerprint: prepared.fingerprint });
    let dispatched = false;
    return Object.freeze({ submission, empiricalReserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD,
      dispatch: async (timeoutMs: number | null, dispatchBy: number | null = null) => {
        if (dispatched) throw Error("Empirical local patch edit already dispatched");
        dispatched = true;
        const answer = await sendPreparedLocalPatch(apiKey, submission, prepared, policy, timeoutMs, dispatchBy, fetchOnce);
        return { ...answer, submission, chargeBoundViolation: !!answer.evidence && answer.evidence.amountMicroUsd > SUNBURST_IMAGE_RESERVE_MICRO_USD };
      },
    });
  };
}

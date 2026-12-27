import { createHash } from "node:crypto";
import { ImageCapacityRefusal, UnsentPaint } from "../../domain/generation/image-capacity";
import { openAiCapacityTiming, verifiedOpenAiCapacity429 } from "./openai-capacity-response";
import { IMAGE26, usage26 } from "../../domain/generation/planner/image26";
import { boundedImageBase64, readImageResponse, type ImageReadFailure } from "./openai-image-response";
import sharp from "sharp";
import { z } from "zod";
import { WorldBudget, WorldBudgetError, type WorldBudgetAudit, type WorldChargeEvidence } from "../../domain/generation/world-budget";
import { fixedSourceFailureReceipt, fixedSourceProviderErrorPresent, isSafeFixedSourceRequestId, type FixedSourceFailureReceipt, type FixedSourceFailureSink } from "./fixed-source-diagnostics";

import { approvedTrialTransport, childImageEditGranted } from "./child-transport";
const ENDPOINT = "https://api.openai.com/v1/images/edits";
/** HIGH is admitted only by the explicit Sunburst profile; historical models
 * retain their original LOW/MEDIUM boundary. AUTO is never purchased. */
export type FixedSourceQuality = "low" | "medium" | "high";
export type FixedSourceComplexity = "low" | "medium" | "high";
/**
 * Every size this route may buy, and why each exists.
 *
 *  - `1024x1024` is the single-board sheet every frozen fingerprint was made
 *    with, and is left exactly as it was.
 *  - `1024x2160` is the shared world sheet: three columns of three 341x720
 *    cells. Its width is chosen so a ROW of three cells is exactly 1024, which
 *    lets the proven 1024-square observer read it with no rescaling at all; a
 *    1280-wide sheet would shrink by 0.8 and drop eye-to-chin from 65 pixels to
 *    52 before anything was measured.
 *  - `768x1152` is the local-patch size: a crop of the board with the child
 *    drawn INTO it, at the crop's own 1.5:1 so it maps back without stretching.
 *    The natural 512x768 region is NOT a legal request - 393,216 pixels is under
 *    the documented 655,360 minimum - so it is asked for at 768x1152 and reduced
 *    by exactly two thirds on the way back.
 *  - `1280x2160` and `3840x2160` remain available for the wider layouts that
 *    were costed. Above 2560x1440 the provider documents the resolution as
 *    experimental, which is a quality risk to watch rather than a size error.
 *  - `1024x1536` is the local-patch crop's 2:3 at a STANDARD size, for
 *    gpt-image-1-mini (cost experiment E2), which paints only standard sizes.
 *
 * All are multiples of 16, inside the documented 1:3..3:1 ratio, and within the
 * 655,360..8,294,400 pixel range.
 */
export const FIXED_SOURCE_SIZES = ["768x1024", "768x1152", "1024x1024", "1024x1536", "1024x2160", "1280x2160", "3840x2160"] as const;
export type FixedSourceSize = (typeof FIXED_SOURCE_SIZES)[number];
/** The image models this route may buy. Omitted means gpt-image-2, so every frozen
 * fingerprint stays where it is; gpt-image-1-mini is cost experiment E2's, and it
 * paints only the standard sizes. */
export const FIXED_SOURCE_MODELS = ["gpt-image-2", "gpt-image-1-mini", "gpt-image-2.6-sunburst"] as const;
export type FixedSourceModel = (typeof FIXED_SOURCE_MODELS)[number];
const STANDARD_SIZES: readonly FixedSourceSize[] = ["1024x1024", "1024x1536"];
/** The version names the size, so a new size can never quietly reuse an old
 * identity. The 1024 string is untouched, so no frozen fingerprint moves. */
/**
 * A sprite sheet is cut out and composited, so it must arrive transparent. A
 * local patch is the board's own crop with the child drawn INTO it: it is opaque
 * by definition, and demanding a transparent pixel from it would reject a sheet
 * we had already paid for.
 */
export type FixedSourceBackground = "transparent" | "opaque";
export const fixedSourceVersion = (quality: FixedSourceQuality, size: FixedSourceSize, background: FixedSourceBackground = "transparent",
  model: FixedSourceModel = "gpt-image-2") =>
  model !== "gpt-image-2" ? `fixed-source-${model}-${quality}-${size}${background === "opaque" ? "-opaque" : ""}/v1`
  : size === "1024x1024" && background === "transparent"
    ? `fixed-source-${quality}/v1`
    : `fixed-source-${quality}-${size}${background === "opaque" ? "-opaque" : ""}/v1`;
export const fixedSourceSettings = (quality: FixedSourceQuality, size: FixedSourceSize = "1024x1024", background: FixedSourceBackground = "transparent",
  model: FixedSourceModel = "gpt-image-2", complexity?: FixedSourceComplexity) => Object.freeze({
  version: fixedSourceVersion(quality, size, background, model), model, quality,
  size, background, output_format: "png", n: 1,
  ...(complexity === undefined ? {} : { complexity }),
} as const);
/**
 * The provider's edit endpoint takes many reference images; this route's own
 * bound. Two - a board atlas and the identity - is what the single-board sheet
 * used. A shared sheet needs more, because one 1024-square atlas cannot carry
 * nine boards' worth of local light at a size anyone can see.
 */
export const FIXED_SOURCE_MAX_REFERENCES = 16;
/**
 * Ceiling on the billed base64 payload. It is the base64 of the PNG the
 * checkpoint store accepts, so anything the adapter lets through can still be
 * saved. Exported so the store's own test asserts against THIS value rather than
 * a copy of it: a window where a sheet is billed and then refused at save has
 * already cost money twice on this route.
 */
export const FIXED_SOURCE_PAYLOAD_BYTES = 24 * 1024 * 1024;
/** Retained so existing LOW callers and their frozen fingerprints do not move. */
export const FIXED_SOURCE_SETTINGS = fixedSourceSettings("low");
/** Pixels in a sheet of that size, for decode bounds and payload limits. */
export const fixedSourcePixels = (size: FixedSourceSize) => {
  const [width, height] = size.split("x").map(Number) as [number, number];
  return { width, height, pixels: width * height };
};
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const usageSchema = z.object({
  input_tokens: count, output_tokens: count.positive(), total_tokens: count.optional(),
  input_tokens_details: z.object({ text_tokens: count, image_tokens: count }).passthrough(),
}).passthrough().superRefine((u, ctx) => {
  if (!Number.isSafeInteger(u.input_tokens + u.output_tokens)
    || u.input_tokens !== u.input_tokens_details.text_tokens + u.input_tokens_details.image_tokens
    || u.total_tokens !== undefined && u.total_tokens !== u.input_tokens + u.output_tokens) {
    ctx.addIssue({ code: "custom", message: "Inconsistent usage totals" });
  }
});

export interface FixedSourceRequest {
  worldId: string;
  requestKey: string;
  /** Stable personalized source-bank key, shared by its consuming placements. */
  sourceGroupKey: string;
  prompt: string;
  stylePng: Buffer;
  identityPng: Buffer;
  /** Further reference atlases beyond the board atlas and the identity. Omitted
   * leaves the capture byte-identical to every sheet bought before them. */
  referencePngs?: Buffer[];
  /**
   * Edit mask, same size as the image being edited. Its TRANSPARENT area is what
   * the provider may repaint; everything opaque is meant to survive untouched.
   * Prose alone did not achieve that - a first local patch repainted 14% of the
   * crop it was told to keep - so the region is stated in pixels instead.
   */
  maskPng?: Buffer;
  /** Obtained from prepareFixedSource; a changed reference/prompt cannot resume. */
  expectedFingerprint: string;
  /** The caller can persist and re-claim a proven pre-acceptance refusal. */
  deferCapacity?: boolean;
  paintFingerprint?: string;
  /** Optional final grant for an enrolled QA edit, evaluated against the privately copied inputs. */
  beforeImageSend?: (capture: { identitySha256: string; referenceSha256?: readonly string[] }) => Promise<void>;
}
export interface FixedSourcePolicy {
  /** Omitted means gpt-image-2, so existing callers and their frozen fingerprints do not move. */
  model?: FixedSourceModel;
  /** Sunburst plans the focused edit explicitly. Omission on historical models
   * preserves their exact capture and wire bytes. */
  complexity?: FixedSourceComplexity;
  /** Omitted means LOW, so existing callers and their frozen fingerprints do not move. */
  quality?: FixedSourceQuality;
  /** Omitted means the 1024 single-board sheet, for the same reason. */
  size?: FixedSourceSize;
  /** Omitted means a transparent sprite sheet, for the same reason. */
  background?: FixedSourceBackground;
  /** Explicit reviewed request upper bound, NOT a measured average image price. */
  reserveMicroUsd: number;
  /** Pins account/project billing scope, but must not contain credentials. */
  providerNamespace: string;
  /** Reviewed rate card in integer micro-USD/token. Do not silently use legacy rates. */
  rateCard: { id: string; textInput: number; imageInput: number; imageOutput: number };
  timeoutMs: number;
}
export class FixedSourceError extends Error {
  constructor(readonly code: "invalid_input" | "cost_unknown" | "ledger_unavailable" | "world_held" | "invalid_output", message: string,
    readonly diagnostic?: FixedSourceFailureReceipt, readonly diagnosticStored?: boolean,
    /**
     * What was already established before the failure, for a caller that owns
     * its own accounting.
     *
     * `evidence` is the bill when the response priced cleanly and something
     * LATER went wrong - an image of the wrong shape does not make a known
     * charge unknown, and throwing it away made the ledger record an unknown
     * amount it could have stated exactly.
     *
     * `png` is present only where the bytes have already passed the payload
     * bound and the base64 shape, so nothing unbounded escapes through here.
     * They are evidence, never a result: whatever rejected them still rejects
     * them.
     */
    readonly established?: {
      evidence?: WorldChargeEvidence;
      /** Bytes that passed every check. A caller may use these. */
      png?: Buffer;
      /** Bytes that are bounded and decodable and were REFUSED. Evidence only. */
      rejectedPng?: Buffer;
    }) {
    super(message); this.name = "FixedSourceError";
  }
}
function fail(code: FixedSourceError["code"], message: string): never { throw new FixedSourceError(code, message); }
function text(value: unknown): value is string { return typeof value === "string" && value.trim().length > 0; }
function safeMetadata(value: string) {
  return text(value) && !/(?:\bsk-[\w-]{8,}|\bbearer\s+\S+|:\/\/|[\r\n])/i.test(value);
}
function policyCopy(input: FixedSourcePolicy): FixedSourcePolicy {
  if (!Number.isSafeInteger(input.reserveMicroUsd) || input.reserveMicroUsd <= 0
    || !safeMetadata(input.providerNamespace) || !safeMetadata(input.rateCard?.id)
    || ![input.rateCard.textInput, input.rateCard.imageInput, input.rateCard.imageOutput].every(n => Number.isSafeInteger(n) && n > 0)
    || !Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 240_000) {
    fail("invalid_input", "Invalid fixed-source billing policy");
  }
  // Enforced here, not merely declared in the type. A quality or size arriving
  // from JSON, a script argument or a plain JavaScript caller is not checked by
  // TypeScript at all, and this route reached a dispatchable capture for both
  // `high` and `9999x9999`. The refusal has to happen before the request is
  // built, because afterwards the only options left are a billed rejection or a
  // sheet at a quality nobody approved.
  if (input.quality !== undefined && input.quality !== "low" && input.quality !== "medium"
    && !(input.quality === "high" && input.model === "gpt-image-2.6-sunburst")) {
    fail("invalid_input", "Only LOW and MEDIUM may be bought on this route");
  }
  if (input.model === "gpt-image-2.6-sunburst") {
    if (!["low", "medium", "high"].includes(input.complexity ?? ""))
      fail("invalid_input", "Sunburst requires an explicit supported complexity");
    if (input.rateCard.textInput !== 5 || input.rateCard.imageInput !== 8 || input.rateCard.imageOutput !== 30)
      fail("invalid_input", "Sunburst requires the reviewed full standard-rate card");
  } else if (input.complexity !== undefined) {
    fail("invalid_input", "Complexity is not supported by this historical image policy");
  }
  if (input.size !== undefined && !(FIXED_SOURCE_SIZES as readonly string[]).includes(input.size)) {
    fail("invalid_input", "Sheet size is not one this route may buy");
  }
  if (input.background !== undefined && input.background !== "transparent" && input.background !== "opaque") {
    fail("invalid_input", "Background is not one this route may buy");
  }
  if (input.model !== undefined && !(FIXED_SOURCE_MODELS as readonly string[]).includes(input.model)) {
    fail("invalid_input", "Image model is not one this route may buy");
  }
  if (input.model === "gpt-image-1-mini" && !STANDARD_SIZES.includes(input.size ?? "1024x1024")) {
    fail("invalid_input", "gpt-image-1-mini paints only the standard sizes");
  }
  return structuredClone(input);
}

/** Free, deterministic capture; no credentials, reservation, image edit or network. */
export async function prepareFixedSource(input: Omit<FixedSourceRequest, "worldId" | "requestKey" | "expectedFingerprint">, policyInput: FixedSourcePolicy) {
  const policy = policyCopy(policyInput);
  // A shared sheet cannot be directed inside the single-board budget: at the
  // density the three-cell sheet uses, its cells need about 40,000 characters.
  // Wardrobe and drawing style are per BOARD and may be stated once, but light is
  // per LOCATION and must not be shared: a shaded shop, a sunlit pavement and a
  // spot under a lamp are three different exposures, and collapsing them is
  // exactly the flatness this route exists to avoid. So each cell keeps its own
  // light, fill, shadow and exposure, which lands near 24,000.
  //
  // The provider's reference documents a 32,000-character prompt; this is our own
  // guard, set below that and widened only for the sheet that needs it. The 1024
  // route keeps its original bound exactly.
  const promptLimit = (policy.size ?? "1024x1024") === "1024x1024" ? 8192 : 30_000;
  if (!safeMetadata(input.sourceGroupKey) || !text(input.prompt) || Buffer.byteLength(input.prompt) > promptLimit
    || !Buffer.isBuffer(input.stylePng) || !Buffer.isBuffer(input.identityPng)) fail("invalid_input", "Missing or oversized source inputs");
  // Own copies before any await: caller mutations cannot change dispatched bytes.
  const prompt = input.prompt, sourceGroupKey = input.sourceGroupKey;
  const stylePng = Buffer.from(input.stylePng), identityPng = Buffer.from(input.identityPng);
  const mask = input.maskPng === undefined ? undefined : Buffer.from(input.maskPng);
  const extras = (input.referencePngs ?? []).map(png => {
    if (!Buffer.isBuffer(png)) fail("invalid_input", "Reference list must contain PNG buffers");
    return Buffer.from(png);
  });
  if (2 + extras.length > FIXED_SOURCE_MAX_REFERENCES) fail("invalid_input", "Reference count exceeds the bound for this route");
  for (const png of [stylePng, identityPng, ...extras, ...(mask ? [mask] : [])]) {
    if (png.length === 0 || png.length > 10 * 1024 * 1024) fail("invalid_input", "Reference byte limit exceeded");
    let m;
    try {
      const image = sharp(png, { limitInputPixels: 1024 * 1024, failOn: "warning" });
      m = await image.metadata();
      // Header validity is not image validity: reject truncated IDAT/reference
      // payloads for free instead of handing an undecodable file to paid work.
      await image.raw().toBuffer();
    }
    catch { fail("invalid_input", "Reference is not a readable bounded PNG"); }
    if (m.format !== "png" || !m.width || !m.height || m.width > 1024 || m.height > 1024 || (m.pages ?? 1) !== 1) fail("invalid_input", "Reference must be a single PNG at most 1024 square");
  }
  // With no extra atlases the capture keeps exactly the shape and key order every
  // sheet bought so far was fingerprinted with, so nothing frozen moves.
  const capture = {
    settings: fixedSourceSettings(policy.quality ?? "low", policy.size ?? "1024x1024", policy.background ?? "transparent", policy.model, policy.complexity), sourceGroupKey, policy,
    promptSha256: hash(prompt),
    inputOrder: extras.length ? ["style", "identity", ...extras.map((_, i) => `reference-${i + 1}`)] : (["style", "identity"] as const),
    styleSha256: hash(stylePng), identitySha256: hash(identityPng),
    ...(extras.length ? { referenceSha256: extras.map(hash) } : {}),
    ...(mask ? { maskSha256: hash(mask) } : {}),
  };
  return { fingerprint: hash(JSON.stringify(capture)), capture, prompt, stylePng, identityPng, referencePngs: extras, maskPng: mask };
}

export type FixedSourceResult = {
  kind: "already-recorded";
  fingerprint: string;
  /** Look up the durable source artifact. This result never grants a redispatch. */
  requestState: "pending" | "unknown" | "settled" | "linked";
  audit: WorldBudgetAudit;
} | {
  kind: "generated";
  png: Buffer;
  pngSha256: string;
  fingerprint: string;
  capture: Awaited<ReturnType<typeof prepareFixedSource>>["capture"];
  evidence: WorldChargeEvidence;
  modelProvenance: "response-confirmed" | "requested-endpoint-model-not-returned";
  audit: WorldBudgetAudit;
  semanticApproval: "pending";
};

/**
 * Public source-bank transport. Exactly one fetch after a durable reservation.
 * It never calls the legacy retrying avatar provider or selects HIGH/AUTO.
 * The caller must persist the source artifact and ledger association before
 * consumption; source measurement/style/identity/placement QA remain separate.
 * No production pipeline is enabled merely by constructing this provider.
 *
 * Current API docs (checked 2026-09-08) support Image2 transparency in preview:
 * https://developers.openai.com/api/docs/guides/image-generation#transparency
 * Upper-bound accuracy and a durable WorldBudget repository remain deployment
 * prerequisites. A provider overrun is recorded and stops work, not hidden.
 */
/**
 * The three things this transport does to a ledger, named so that a caller who
 * owns its accounting elsewhere can still reuse the transport.
 *
 * `WorldBudget` satisfies this as it stands; nothing about the existing callers
 * changes. The local-patch route reserves and settles through its own purchase
 * boundary, and passing a recorder here is how it reuses every check below -
 * the payload bounds, the raster validation, the model check, the rate card -
 * instead of growing a second copy of them that would drift.
 */
export interface FixedSourceLedger {
  reserve: WorldBudget["reserve"];
  settle: WorldBudget["settle"];
  markUnknown: WorldBudget["markUnknown"];
}

export class BudgetedOpenAiFixedSourceProvider {
  private readonly policy: FixedSourcePolicy;
  private readonly live: boolean;
  constructor(private readonly apiKey: string, private readonly budget: FixedSourceLedger,
    policy: FixedSourcePolicy, private readonly fetchOnce: typeof fetch = fetch, private readonly onFailure?: FixedSourceFailureSink) {
    if (!text(apiKey)) fail("invalid_input", "Existing API key is required");
    this.live = fetchOnce === fetch;
    this.policy = policyCopy(policy);
  }

  async generate(input: FixedSourceRequest): Promise<FixedSourceResult> {
    const { worldId, requestKey, expectedFingerprint, beforeImageSend } = input;
    if (!safeMetadata(worldId) || !safeMetadata(requestKey) || worldId.length > 500 || requestKey.length > 500) fail("invalid_input", "Nonsecret world and request IDs are required");
    const prepared = await prepareFixedSource(input, this.policy);
    if (prepared.fingerprint !== expectedFingerprint) fail("invalid_input", "Frozen source inputs changed");
    const form = new FormData();
    for (const [key, value] of Object.entries(prepared.capture.settings)) if (key !== "version") form.append(key, String(value));
    form.append("prompt", prepared.prompt);
    form.append("image[]", new Blob([new Uint8Array(prepared.stylePng)], { type: "image/png" }), "style.png");
    form.append("image[]", new Blob([new Uint8Array(prepared.identityPng)], { type: "image/png" }), "identity.png");
    // Order matches capture.inputOrder, so what was fingerprinted is what is sent.
    for (const [index, png] of (prepared.referencePngs ?? []).entries()) {
      form.append("image[]", new Blob([new Uint8Array(png)], { type: "image/png" }), `reference-${index + 1}.png`);
    }
    if (prepared.maskPng) form.append("mask", new Blob([new Uint8Array(prepared.maskPng)], { type: "image/png" }), "mask.png");
    // A live send needs the synthetic QA trial or the approved production grant for this exact form.
    const authorized = () => approvedTrialTransport() || childImageEditGranted(form);
    if (this.live && (prepared.capture.settings.model !== IMAGE26 || !beforeImageSend ||
        !authorized())) fail("invalid_input", "Image dispatch authority required");
    let reservation;
    try {
      reservation = await this.budget.reserve(worldId, {
        requestKey, operationFingerprint: prepared.fingerprint, scope: "image", reserveMicroUsd: this.policy.reserveMicroUsd,
      });
    } catch (error) {
      // Database errors can include connection details. Expose only the budget's
      // typed control code and fixed text, never driver messages or raw causes.
      if (error instanceof WorldBudgetError) throw new WorldBudgetError(error.code, "Fixed-source reservation refused by the world budget");
      fail("ledger_unavailable", "Durable reservation was not confirmed; no image request was sent");
    }
    if (!reservation.acquired) return { kind: "already-recorded", fingerprint: prepared.fingerprint, requestState: reservation.request.state, audit: reservation.audit };

    let response: Response;
    let json: unknown;
    let jsonStatus: FixedSourceFailureReceipt["jsonStatus"] = "not-read", usageValid = false;
    let transport: FixedSourceFailureReceipt["transport"] = null;
    let responseRead: ImageReadFailure | undefined;
    const diagnosticFailure = async (code: FixedSourceError["code"], message: string, reason: FixedSourceFailureReceipt["reason"], billing: FixedSourceFailureReceipt["billing"],
      established?: { evidence?: WorldChargeEvidence; png?: Buffer; rejectedPng?: Buffer }): Promise<never> => {
      const receipt = fixedSourceFailureReceipt({ worldId, requestKey, fingerprint: prepared.fingerprint,
        ...(prepared.capture.settings.model === "gpt-image-2" ? {} : { model: prepared.capture.settings.model }),
        quality: prepared.capture.settings.quality, reason, billing, response, json, jsonStatus, usageValid, transport, responseRead });
      let stored = false;
      // A diagnostic storage failure never authorizes redispatch, zero cost, or
      // returning a paid image. The safe receipt also remains on the typed error.
      try { if (this.onFailure) { await this.onFailure(receipt); stored = true; } } catch { /* no driver/raw error messages */ }
      throw new FixedSourceError(code, message, receipt, stored, established);
    };
    const unknown = async (reason: string, category: FixedSourceFailureReceipt["reason"],
        established?: { png?: Buffer; rejectedPng?: Buffer }): Promise<never> => {
      try { await this.budget.markUnknown(worldId, requestKey, reason); }
      catch { return diagnosticFailure("ledger_unavailable", "Request outcome unresolved; keep its reservation and reconcile the ledger before continuing", category, "unknown", established); }
      return diagnosticFailure("cost_unknown", "Request billing is unknown; reservation retained and no retry dispatched", category, "unknown", established);
    };
    const started = performance.now(), signal = AbortSignal.timeout(this.policy.timeoutMs);
    // Never classify a denied grant as a transport interruption eligible for replacement.
    if (beforeImageSend) {
      try {
        await beforeImageSend({ identitySha256: prepared.capture.identitySha256, referenceSha256: prepared.capture.referenceSha256 });
        signal.throwIfAborted();
        if (this.live && !authorized()) fail("invalid_input", "Image dispatch authority expired or changed");
      } catch (error) {
        if (input.deferCapacity && (error instanceof ImageCapacityRefusal || error instanceof UnsentPaint)) throw error;
        if (input.deferCapacity && input.paintFingerprint)
          throw new UnsentPaint(worldId, requestKey, input.paintFingerprint, signal.aborted ? "timeout" : "authority");
        fail("invalid_input", "Image dispatch authority expired or changed");
      }
    }
    try {
      response = await this.fetchOnce(ENDPOINT, {
        method: "POST", redirect: "error", cache: "no-store",
        headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json", "Accept-Encoding": "identity" },
        body: form, signal,
      });
    } catch (error) {
      transport = error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name) ? "timeout"
        : error instanceof Error && error.name === "TypeError" ? "network-or-runtime" : "unclassified";
      return unknown("image-request-transport-failed", "transport");
    }
    const sunburst = prepared.capture.settings.model === IMAGE26;
    const result = await readImageResponse(response, { started, signal, timeoutMs: this.policy.timeoutMs, rejectDuplicateKeys: sunburst,
      maxBytes: FIXED_SOURCE_PAYLOAD_BYTES + 512 * 1024 });
    if (!result.ok) {
      responseRead = result.failure;
      const decoded = ["empty", "html", "event-stream", "invalid-json", "ambiguous-json"].includes(responseRead.fault);
      jsonStatus = decoded ? "invalid" : "not-read";
      return unknown("image-response-" + responseRead.fault, decoded ? "response-not-json" : "response-read");
    }
    json = result.value;
    jsonStatus = "parsed";
    if (sunburst && input.deferCapacity && response.status === 429 && verifiedOpenAiCapacity429(json).kind === "capacity") {
      const timing = openAiCapacityTiming(response.headers, Date.now());
      throw new ImageCapacityRefusal(timing.retryAfterMs ?? 0, timing.retryProhibited);
    }
    const body = z.object({ model: z.string().optional(), usage: z.unknown().optional(), data: z.unknown().optional() }).passthrough().safeParse(json);

    // THE PICTURE IS EXAMINED BEFORE THE BILL IS JUDGED, and reported after.
    //
    // Whether an image is usable and whether its charge can be stated are
    // independent questions about the same response, and answering the billing
    // one first meant a perfectly good picture was thrown away whenever the
    // usage could not be read: by the time anyone knew there was an image, the
    // failure had already been raised. Nothing about the ORDER OF REPORTING
    // changes - the bill is still recorded before any verdict on the picture,
    // and a bad bill is still reported before a bad picture. What changes is
    // that the bytes exist by then, so a failure can carry them.
    //
    // Every bound that governed this still governs it, and none of them depend
    // on the bill: the payload size, the base64 shape, the decode limit, the
    // raster checks. Examining first is not trusting first.
    const expected = fixedSourcePixels(prepared.capture.settings.size);
    const data = body.success ? body.data.data : undefined;
    // Reject a wrong count before walking potentially many malformed image entries.
    const shape = z.object({ b64_json: z.string().min(1) }).safeParse(Array.isArray(data) && data.length === 1 ? data[0] : undefined);
    const providerError = fixedSourceProviderErrorPresent(json);
    let bounded: Buffer | null = null, usable: Buffer | null = null;
    let pictureProblem: { reason: FixedSourceFailureReceipt["reason"]; message: string } | null = null;
    if (!response.ok || !shape.success) {
      pictureProblem = { reason: "image-data", message: "Billed request did not return exactly one image; no automatic repair" };
    } else {
      const b64 = shape.data.b64_json;
      if (!boundedImageBase64(b64, FIXED_SOURCE_PAYLOAD_BYTES)) {
        pictureProblem = { reason: "image-payload", message: "Billed image payload is invalid" };
      } else {
        bounded = Buffer.from(b64, "base64");
        try {
          const image = sharp(bounded, { limitInputPixels: expected.pixels }), meta = await image.metadata();
          // An alpha channel is required of a sheet that will be CUT OUT, and must
          // not be required of a local patch: an opaque crop legitimately comes back
          // without one, and demanding it rejected a patch we had already been
          // billed for. Every gate on this path has to ask which kind of image it is.
          const transparent = prepared.capture.settings.background === "transparent";
          if (meta.format !== "png" || meta.width !== expected.width || meta.height !== expected.height
            || (transparent && !meta.hasAlpha) || (meta.pages ?? 1) !== 1) throw new Error();
          const raw = await image.ensureAlpha().raw().toBuffer();
          let clear = false, visible = false;
          for (let i = 3; i < raw.length; i += 4) { clear ||= raw[i] === 0; visible ||= raw[i]! > 0; }
          // A cut-out sheet must have somewhere to cut; a local patch must not.
          if (!visible || (transparent ? !clear : clear)) throw new Error();
          usable = bounded;
        } catch {
          pictureProblem = { reason: "image-raster", message: `Billed output lacks a nonempty transparent ${prepared.capture.settings.size} PNG; no automatic repair` };
        }
      }
    }
    // Two different things to hand a caller, and they must not be confused.
    //
    // A BILLING failure says nothing about the picture, so a picture that passed
    // every check is still a picture and goes back as one. A REFUSAL says the
    // opposite - the quality was not the one approved, the world is held, the
    // raster is wrong - and those bytes are evidence only, however well formed
    // they are. Handing a refused image back as usable would be the same mistake
    // as losing a usable one, in the other direction.
    const wrongModel = body.success && body.data.model !== undefined && body.data.model !== prepared.capture.settings.model;
    const wrongQuality = body.success && body.data.quality !== undefined && body.data.quality !== prepared.capture.settings.quality;
    const keptForRefusal = bounded ? { rejectedPng: bounded } : {};
    // Image approval is independent of whether the receipt can be priced. In
    // particular, a missing bill must not hide an explicit quality refusal.
    const keptForBilling = usable && !wrongModel && !wrongQuality && !providerError ? { png: usable } : keptForRefusal;

    const usage = usageSchema.safeParse(body.success ? body.data.usage : undefined);
    // Both 2.6 edit routes send a nonempty prompt and image inputs. A zero category or contradictory
    // usage is not permission to release the whole hold for the price of only the other components.
    const sunburstBill = sunburst && usage.success ? usage26(usage.data) : null;
    usageValid = usage.success && (!sunburst || sunburstBill !== null);
    const requestId = response.headers.get("x-request-id");
    // A model we did not ask for is not a billing problem: it is a different
    // picture than the one that was requested, and it must not come back as
    // usable however well formed it is. Missing usage or an unreadable receipt
    // say nothing about the picture, so those keep it.
    if (!body.success || !usage.success || !usageValid || !isSafeFixedSourceRequestId(requestId) || wrongModel) {
      return unknown("image-charge-evidence-incomplete-or-model-unexpected", "charge-evidence", keptForBilling);
    }
    const u = usage.data, rates = this.policy.rateCard;
    // No cache discount assumed. Extra usage fields are intentionally not
    // persisted (the ledger is metadata-only, never a response/prompt dump).
    const amountMicroUsd = sunburstBill?.amountMicroUsd ?? (u.input_tokens_details.text_tokens * rates.textInput
      + u.input_tokens_details.image_tokens * rates.imageInput + u.output_tokens * rates.imageOutput);
    if (!Number.isSafeInteger(amountMicroUsd) || amountMicroUsd <= 0) return unknown("image-charge-arithmetic-invalid", "charge-arithmetic", keptForBilling);
    const evidence: WorldChargeEvidence = {
      providerNamespace: this.policy.providerNamespace, providerRequestId: requestId, usageId: requestId,
      model: prepared.capture.settings.model, amountMicroUsd, costBasis: "conservative-upper-estimate",
      rawUsage: { input_tokens: u.input_tokens, output_tokens: u.output_tokens,
        input_tokens_details: { text_tokens: u.input_tokens_details.text_tokens, image_tokens: u.input_tokens_details.image_tokens } },
    };
    let settled;
    try { settled = await this.budget.settle(worldId, requestKey, evidence); }
    catch { return unknown("image-charge-settlement-not-confirmed", "charge-settlement", keptForBilling); }
    if (settled.audit.held) return diagnosticFailure("world_held", "Full charge recorded; budget is held and generated output is not released", "budget-held", "settled", { evidence });
    // The bill is recorded BEFORE any verdict on the picture, which is why the
    // examination above deliberately said nothing until now.
    if (providerError) return diagnosticFailure("invalid_output", "Billed response reported a provider error", "image-data", "settled", { evidence, ...keptForRefusal });
    if (wrongQuality) return diagnosticFailure("invalid_output", "Billed response reported an unapproved image quality", "unexpected-quality", "settled", { evidence, ...keptForRefusal });
    if (pictureProblem || !usable) {
      return diagnosticFailure("invalid_output", pictureProblem?.message ?? "Billed request did not return a usable image",
        pictureProblem?.reason ?? "image-data", "settled", { evidence, ...keptForRefusal });
    }
    const png = usable;
    return { kind: "generated", png, pngSha256: hash(png), fingerprint: prepared.fingerprint,
      capture: prepared.capture, evidence, modelProvenance: body.data.model === undefined ? "requested-endpoint-model-not-returned" : "response-confirmed",
      audit: settled.audit, semanticApproval: "pending" };
  }
}

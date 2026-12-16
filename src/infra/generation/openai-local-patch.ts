import { assertWholeSourceContextPlan, WHOLE_SOURCE_CONTEXT_VERSION, type WholeSourceContextPlan } from "../../domain/scene/whole-source-context";
import type { SourceNeighborContract } from "../../domain/scene/local-patch-source-neighbors";
import type { PatchRectangle } from "../../domain/scene/local-patch-return-region";
import { SOURCE_BODY_REPAIR_VERSION } from '../../domain/scene/source-body-repair';
import { GUIDED_FRAME_RECOVERY_VERSION } from '../../domain/generation/guided-frame-recovery';
import { PLACEMENT_GUIDE_VERSION, PLACEMENT_GUIDE_V2_VERSION, type PlacementGuideVersion } from "../../domain/generation/placement-guide";
import { hasLocalPatchCapability } from "../../domain/scene/local-patch-family";
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from "../../domain/generation/sunburst-painter";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { isLocalPatchAdvisoryVersion } from "../../domain/scene/local-patch-catalog";
import {
  BudgetedOpenAiFixedSourceProvider, FixedSourceError, prepareFixedSource,
  type FixedSourceLedger, type FixedSourcePolicy,
} from "./openai-fixed-source";
import { auditWorldBudget, type WorldBudgetAudit, type WorldChargeEvidence } from "../../domain/generation/world-budget";
import type { FixedSourceFailureReceipt } from "./fixed-source-diagnostics";
import { DispatchWindowElapsed } from "../../domain/generation/retained-purchase";

/**
 * Buying one local patch: the painter this engine has been missing.
 *
 * Everything above this - the purchase boundary, the real ledger, the retained
 * store, the hide runner, the queue - has been built and proved against a
 * synthetic painter. Nothing could actually buy a patch, and `localPatchPainter`
 * is what closes that.
 *
 * IT DOES NOT REIMPLEMENT THE TRANSPORT. `BudgetedOpenAiFixedSourceProvider`
 * already sends this exact request and already carries the checks that were
 * learned the expensive way: the payload bound tied to what the store will
 * accept, the raster validation that knows an opaque local patch legitimately
 * has no alpha, the model check, the usage schema, the rate card. A second copy
 * of that would drift from it, and the drift would be discovered by being
 * billed for something nobody could save.
 *
 * What it DOES own is the accounting boundary. The provider was written to
 * reserve and settle against the world budget itself; this route reserves and
 * settles exactly once through `purchaseOnce`, which retains the bytes with the
 * bill before the ledger is touched. So the provider is handed a RECORDER
 * rather than a ledger - it is not a permissive fake standing in for one, it is
 * how the provider's billing decision is carried back out to the boundary that
 * owns it. The real world budget sees this purchase exactly once, from there.
 *
 * The settings are the ones a paid round actually produced good patches with
 * (work/local-patch-experiment-20260910, 10 September): medium quality, an
 * opaque 768x1152 - the smallest legal request at the crop's own 2:3 - reduced
 * by exactly two thirds on the way back.
 */

/** How long one paint may take. Published so a caller can budget a slice around it. */
export const LOCAL_PATCH_IMAGE_TIMEOUT_MS = 240_000;
export const LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE = "canonical-portrait-only/v1" as const;
export const LOCAL_PATCH_PHOTO_REFERENCE_MODE = "photo-and-canonical-portrait/v1" as const;
export type LocalPatchReferenceMode = typeof LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE | typeof LOCAL_PATCH_PHOTO_REFERENCE_MODE;

export const LOCAL_PATCH_IMAGE_POLICY: FixedSourcePolicy = Object.freeze({
  quality: "medium",
  size: "768x1152",
  background: "opaque",
  // Only `purchaseOnce` reserves on this route; the provider's own reservation
  // goes to the recorder. The figure is kept truthful anyway, because it is
  // what an operator reading a diagnostic receipt would expect to see.
  reserveMicroUsd: 150_000,
  providerNamespace: "openai:find-me-existing",
  timeoutMs: LOCAL_PATCH_IMAGE_TIMEOUT_MS,
  rateCard: { id: "existing-reviewed-image2-5-8-30-microusd-v1", textInput: 5, imageInput: 8, imageOutput: 30 },
});

/** The public v7 pilot's LOW comparison was explicitly accepted by the owner.
 * Keep the original object and hash for v6 and historical callers: quality is
 * part of a paid request's identity, not a global setting to rewrite on replay.
 * Initial character creation uses its separate MEDIUM contract, unchanged. */
const FIVE_HIDE_IMAGE_POLICY: FixedSourcePolicy = Object.freeze({ ...LOCAL_PATCH_IMAGE_POLICY, quality: "low" });
export const localPatchImagePolicyForVersion = (contentVersion?: number): FixedSourcePolicy =>
  hasLocalPatchCapability(contentVersion, "mediumPainter") ? LOCAL_PATCH_IMAGE_POLICY : isLocalPatchAdvisoryVersion(contentVersion) ? FIVE_HIDE_IMAGE_POLICY : LOCAL_PATCH_IMAGE_POLICY;
/** Cost experiment E2 only (docs/CLAUDE_COST_EXPERIMENTS_PLAN_20261014.md); no version
 * selects either. LOW is today's v12 request at low quality: the five-hide policy. */
export const LOCAL_PATCH_LOW_IMAGE_POLICY: FixedSourcePolicy = FIVE_HIDE_IMAGE_POLICY;
/** gpt-image-1-mini at MEDIUM. It paints only the standard sizes, so the crop's 2:3 is
 * asked at 1024x1536, half its size back. Its published rates are $2 text, $2.50
 * image input and $8 image output per million tokens; the input rate is rounded UP to
 * a whole micro-USD per token, so a bill is never stated below what was charged. */
export const LOCAL_PATCH_MINI_IMAGE_POLICY: FixedSourcePolicy = Object.freeze({ ...LOCAL_PATCH_IMAGE_POLICY,
  model: "gpt-image-1-mini", size: "1024x1536", rateCard: { id: "gpt-image-1-mini-2-3-8-microusd-v1", textInput: 2, imageInput: 3, imageOutput: 8 } });

/** New explicit painter candidate. This declaration grants no spending or
 * visual qualification and never changes a previously purchased policy. */
export const LOCAL_PATCH_SUNBURST_IMAGE_POLICY: FixedSourcePolicy = Object.freeze({ ...LOCAL_PATCH_IMAGE_POLICY,
  model: "gpt-image-2.6-sunburst", quality: "high", complexity: "low", reserveMicroUsd: SUNBURST_IMAGE_RESERVE_MICRO_USD,
  rateCard: { id: "sunburst-2.6-standard-5-8-30-20261109-v1", textInput: 5, imageInput: 8, imageOutput: 30 } });

/** The only admitted new profile. Legacy policies keep their original hashes. */
export const isSunburstImagePolicy = (policy: FixedSourcePolicy) =>
  localPatchRenderPolicySha256(policy) === localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY)
  && policy.reserveMicroUsd === LOCAL_PATCH_SUNBURST_IMAGE_POLICY.reserveMicroUsd;

/**
 * What the render fingerprint pins, beside the prompt and the pictures: change
 * the model, the quality, the size or the rate card and it is a different
 * purchase that must never replay the previous one.
 */
export const localPatchRenderPolicySha256 = (policy: FixedSourcePolicy = LOCAL_PATCH_IMAGE_POLICY) =>
  createHash("sha256").update(JSON.stringify({
    version: "local-patch-painter/v1", ...(policy.model && policy.model !== "gpt-image-2" ? { model: policy.model } : {}),
    quality: policy.quality, size: policy.size,
    background: policy.background, rateCard: policy.rateCard, timeoutMs: policy.timeoutMs,
    ...(policy.complexity === undefined ? {} : { complexity: policy.complexity }),
  })).digest("hex");

/** Explicit native context; historical policies and fingerprints stay unchanged. */
export function wholeSourceContextImagePolicy(base: FixedSourcePolicy): FixedSourcePolicy {
  if ((base.quality !== "low" && base.quality !== "medium") || base.size !== "768x1152" || base.background !== "opaque"
    || (base.model && base.model !== "gpt-image-2")
    || localPatchRenderPolicySha256(base) !== localPatchRenderPolicySha256(base.quality === "low" ? LOCAL_PATCH_LOW_IMAGE_POLICY : LOCAL_PATCH_IMAGE_POLICY))
    throw Error("WHOLE_SOURCE_CONTEXT: original image policy must be preserved");
  return Object.freeze({ ...base, size: "768x1024", reserveMicroUsd: 150_000 });
}
export type WholeSourceContextTransport = Readonly<{ plan: WholeSourceContextPlan; contract: SourceNeighborContract; child: PatchRectangle }>;

export type LocalPatchRenderInput = {
  readonly worldId: string;
  readonly requestKey: string;
  readonly prompt: string;
  readonly stylePng: Buffer;
  readonly identityPng: Buffer;
  /** Explicit v9 recipe: the scene and approved portrait are the only two images. */
  readonly referenceMode?: LocalPatchReferenceMode;
  /** Enrolled subject redraw only: an owned, hash-checked, bounded original photo. */
  readonly subjectPhotoPng?: Buffer;
  readonly subjectQuality?: "low" | "medium" | "high";
  /** v8 only: full approved sheet corroborates the high-resolution portrait. */
  readonly canonicalIdentityPng?: Buffer;
  readonly boardPeoplePng?: Buffer;
  readonly maskPng: Buffer;
  readonly placementGuidePng?: Buffer;
  readonly placementGuideVersion?: typeof GUIDED_FRAME_RECOVERY_VERSION | typeof SOURCE_BODY_REPAIR_VERSION | typeof WHOLE_SOURCE_CONTEXT_VERSION | PlacementGuideVersion;
  readonly wholeSourceContext?: WholeSourceContextTransport;
  /**
   * What is left of the caller's request, when it has a deadline.
   *
   * The paint gets the SMALLER of this and its own allowance, so a call can
   * never outlive the request paying for it - which is what keeps the answer
   * and the writing down of the answer on the same side of the host's timeout.
   */
  readonly timeoutMs?: number;
};

/**
 * A charge that happened, carried back to whoever owns the accounting.
 *
 * Deliberately NOT a budget. It authorises nothing, caps nothing and holds
 * nothing; it writes down what the provider decided about the bill so the
 * purchase boundary can do all of that, once.
 */
class CapturedCharge implements FixedSourceLedger {
  evidence: WorldChargeEvidence | null = null;
  unknownReason: string | null = null;

  reserve = async () => ({
    acquired: true as const,
    request: { requestKey: "captured", scope: "image" as const, operationFingerprint: "captured", reserveMicroUsd: 0,
      origin: "reserved" as const, state: "pending" as const, unknownReasons: [], conflicts: [] },
    audit: this.audit(),
  });

  settle = async (_worldId: string, _requestKey: string, evidence: WorldChargeEvidence) => {
    this.evidence = evidence;
    // `held: false`, because holding is the real ledger's decision and it makes
    // it a moment later with the full picture. Answering otherwise here would
    // make the provider discard an image this route has already paid for.
    return { request: { requestKey: "captured" } as never, audit: this.audit() };
  };

  markUnknown = async (_worldId: string, _requestKey: string, reason: string) => {
    this.unknownReason = reason;
    return { request: { requestKey: "captured" } as never, audit: this.audit() };
  };

  private audit(): WorldBudgetAudit {
    return auditWorldBudget({ worldId: "captured", requests: [] });
  }
}

/**
 * What one dispatch established, kept apart on purpose.
 *
 * Whether the picture may be used and whether the charge can be stated are two
 * different questions, and collapsing them lost a known bill: an image of the
 * wrong shape was refused, the error was flattened, and a charge the response
 * had priced exactly went into the ledger as unknown. A rejected image is a
 * rejected image; the money still moved and we still know how much.
 */
export type LocalPatchPurchase = {
  readonly failureReceipt?: FixedSourceFailureReceipt;
  readonly submission?: LocalPatchSubmission;
  readonly chargeBoundViolation?: boolean;
  /** The picture, when there is a usable one. */
  readonly png: Buffer | null;
  /** Why there is no usable picture. Null when `png` is the picture. */
  readonly rejected: string | null;
  /**
   * Bounded bytes worth keeping even though nothing may draw them: what was
   * refused, so a person can see WHY a spot keeps failing.
   */
  readonly quarantined: Buffer | null;
  readonly evidence: WorldChargeEvidence | null;
  /** Why the bill cannot be stated. Null when `evidence` is the bill. */
  readonly unknownReason: string | null;
};

export type LocalPatchSubmission = {
  readonly worldId: string;
  readonly requestKey: string;
  readonly operationFingerprint: string;
  readonly wireFingerprint: string;
};

/**
 * One patch, one HTTP request, ever.
 *
 * Throws when there is no image to hand back - a transport failure, a reply
 * that could not be trusted, an image the checks refused. `purchaseOnce` turns
 * a throw into an unknown charge with the reservation retained, which is the
 * correct reading of "we dispatched and cannot say what came back".
 */
export async function prepareLocalPatchEdit(input: LocalPatchRenderInput, chosen: FixedSourcePolicy) {
  if (input.wholeSourceContext) {
    const owned = structuredClone(input.wholeSourceContext);
    assertWholeSourceContextPlan(owned.plan, owned.contract, owned.child);
    input = { ...input, wholeSourceContext: owned, stylePng: Buffer.from(input.stylePng), identityPng: Buffer.from(input.identityPng),
      maskPng: Buffer.from(input.maskPng), ...(input.subjectPhotoPng ? { subjectPhotoPng: Buffer.from(input.subjectPhotoPng) } : {}),
      ...(input.placementGuidePng ? { placementGuidePng: Buffer.from(input.placementGuidePng) } : {}) };
  }
  if (input.wholeSourceContext) {
    const expected = wholeSourceContextImagePolicy(input.subjectQuality === "low" ? LOCAL_PATCH_LOW_IMAGE_POLICY : LOCAL_PATCH_IMAGE_POLICY);
    if (localPatchRenderPolicySha256(chosen) !== localPatchRenderPolicySha256(expected) || chosen.reserveMicroUsd !== expected.reserveMicroUsd
      || input.placementGuideVersion !== WHOLE_SOURCE_CONTEXT_VERSION || !input.placementGuidePng)
      throw Error("WHOLE_SOURCE_CONTEXT: native output and placement policy required");
  } else if (chosen.size === "768x1024" || input.placementGuideVersion === WHOLE_SOURCE_CONTEXT_VERSION) {
    throw Error("WHOLE_SOURCE_CONTEXT: new raster requires its exact source mapping");
  }
  const policy: FixedSourcePolicy = input.timeoutMs === undefined ? chosen
    : { ...chosen, timeoutMs: Math.max(1_000, Math.min(chosen.timeoutMs, input.timeoutMs)) };
  // The crop goes as the reference at its own size - references are capped at
  // 1024 square and 512x768 is inside that. Only the OUTPUT is asked for larger.
  if (input.referenceMode !== undefined && input.referenceMode !== LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE
    && input.referenceMode !== LOCAL_PATCH_PHOTO_REFERENCE_MODE) {
    throw new Error("LOCAL_PATCH_PAINTER: unsupported reference mode");
  }
  const photoReference = input.referenceMode === LOCAL_PATCH_PHOTO_REFERENCE_MODE;
  if (chosen.model === "gpt-image-2.6-sunburst" && !photoReference)
    throw Error("LOCAL_PATCH_PAINTER: Sunburst paints only photo-backed enrolled appearances");
  if (photoReference && (!input.subjectPhotoPng || !input.subjectQuality || chosen.quality !== input.subjectQuality || chosen.size !== (input.wholeSourceContext ? "768x1024" : "768x1152")
    || (chosen.model && chosen.model !== "gpt-image-2") && !isSunburstImagePolicy(chosen))) throw new Error("LOCAL_PATCH_PAINTER: subject redraw requires its photograph and declared quality policy");
  if (!photoReference && (input.subjectPhotoPng || input.subjectQuality)) throw new Error("LOCAL_PATCH_PAINTER: photograph requires its explicit reference mode");
  if ((input.placementGuidePng !== undefined || input.placementGuideVersion !== undefined)
    && (!photoReference || ![GUIDED_FRAME_RECOVERY_VERSION,SOURCE_BODY_REPAIR_VERSION,WHOLE_SOURCE_CONTEXT_VERSION,PLACEMENT_GUIDE_VERSION,PLACEMENT_GUIDE_V2_VERSION].includes(input.placementGuideVersion as typeof GUIDED_FRAME_RECOVERY_VERSION) || !Buffer.isBuffer(input.placementGuidePng)))
    throw new Error('LOCAL_PATCH_PAINTER: layout guide requires its explicit version and photograph mode');
  // v2 shows the painter exactly one framing: the edited crop, its mask and its guide are one raster.
  if (input.placementGuideVersion === PLACEMENT_GUIDE_V2_VERSION) {
    for (const png of [input.stylePng, input.maskPng, input.placementGuidePng!]) {
      const meta = await sharp(png, { limitInputPixels: 8294400, failOn: "warning" }).metadata();
      if (meta.format !== "png" || meta.width !== 512 || meta.height !== 768 || (meta.pages ?? 1) !== 1)
        throw Error("PLACEMENT_GUIDE: v2 source, mask and guide must share the 512x768 crop frame");
    }
    if (!(await sharp(input.maskPng).metadata()).hasAlpha) throw Error("PLACEMENT_GUIDE: v2 edit mask requires its alpha channel");
  }
  if (input.wholeSourceContext) {
    if (!photoReference) throw Error("WHOLE_SOURCE_CONTEXT: enrolled subject references required");
    for (const png of [input.stylePng, input.maskPng, input.placementGuidePng!]) {
      const meta = await sharp(png, { limitInputPixels: 8294400, failOn: "warning" }).metadata();
      if (meta.format !== "png" || meta.width !== 768 || meta.height !== 1024 || (meta.pages ?? 1) !== 1)
        throw Error("WHOLE_SOURCE_CONTEXT: native source, mask and guide must agree");
    }
  }
  const portraitOnly = input.referenceMode === LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE || photoReference;
  if (portraitOnly && (input.boardPeoplePng || input.canonicalIdentityPng)) {
    throw new Error("LOCAL_PATCH_PAINTER: portrait-only mode forbids additional face or body references");
  }
  // The new portrait is already prepared and bounded. Preserve its exact bytes
  // (including native resolution) rather than enlarging it or adding strangers.
  // prepareFixedSource still validates it before any provider dispatch.
  const identityPng = portraitOnly ? Buffer.from(input.identityPng)
    : await sharp(input.identityPng).resize(1024, 1024, { fit: "inside", withoutEnlargement: !!input.boardPeoplePng }).png().toBuffer();
  if (input.canonicalIdentityPng && !input.boardPeoplePng) throw new Error("LOCAL_PATCH_PAINTER: canonical references require their explicit board reference");
  const canonical = input.canonicalIdentityPng
    ? await sharp(input.canonicalIdentityPng).resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).png().toBuffer() : null;
  const request = {
    sourceGroupKey: `local-patch:${input.requestKey}`,
    prompt: input.prompt, stylePng: input.stylePng, identityPng, maskPng: input.maskPng,
    ...(photoReference ? { referencePngs: [input.subjectPhotoPng!, ...(input.placementGuidePng ? [input.placementGuidePng] : [])] }
      : input.boardPeoplePng ? { referencePngs: [input.boardPeoplePng, ...(canonical ? [canonical] : [])] } : {}),
  };
  const prepared = await prepareFixedSource(request, policy);
  return { request, prepared, policy };
}

export async function buyLocalPatch(apiKey: string, input: LocalPatchRenderInput, options: {
  readonly policy?: FixedSourcePolicy;
  readonly fetchOnce?: typeof fetch;
} = {}): Promise<LocalPatchPurchase> {
  const { request, prepared, policy } = await prepareLocalPatchEdit(input, options.policy ?? LOCAL_PATCH_IMAGE_POLICY);
  return captureLocalPatchAnswer(apiKey, input.requestKey, policy, options.fetchOnce,
    provider => provider.generate({ ...request, worldId: input.worldId, requestKey: input.requestKey, expectedFingerprint: prepared.fingerprint }));
}

export function sendPreparedLocalPatch(apiKey: string, submission: LocalPatchSubmission,
  edit: Awaited<ReturnType<typeof prepareLocalPatchEdit>>["prepared"], policy: FixedSourcePolicy,
  timeoutMs: number | null, dispatchBy: number | null, fetchOnce?: typeof fetch) {
  const timed = timeoutMs === null ? policy : { ...policy, timeoutMs: Math.max(1, Math.min(policy.timeoutMs, timeoutMs)) };
  return captureLocalPatchAnswer(apiKey, submission.requestKey, timed, fetchOnce,
    provider => provider.generatePrepared({ ...submission, expectedFingerprint: submission.wireFingerprint }, edit, dispatchBy));
}

async function captureLocalPatchAnswer(apiKey: string, requestKey: string, policy: FixedSourcePolicy,
  fetchOnce: typeof fetch | undefined, send: (provider: BudgetedOpenAiFixedSourceProvider) => ReturnType<BudgetedOpenAiFixedSourceProvider["generate"]>) {
  const charge = new CapturedCharge();
  const provider = new BudgetedOpenAiFixedSourceProvider(apiKey, charge, policy, fetchOnce);

  let answer;
  try {
    answer = await send(provider);
  } catch (error) {
    if (error instanceof DispatchWindowElapsed) throw error;
    const why = error instanceof FixedSourceError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
    const rejected = `${requestKey} was dispatched and no usable image came back (${why})`;
    // What the transport had already established survives the refusal. A bill
    // it computed cleanly is still that bill, and bytes it had already bounded
    // and decoded are still worth keeping - the image is refused either way.
    const established = error instanceof FixedSourceError ? error.established : undefined;
    const failureReceipt = error instanceof FixedSourceError ? error.diagnostic : undefined;
    const evidence = established?.evidence ?? charge.evidence;
    // A PICTURE THAT PASSED EVERY CHECK IS A PICTURE, whatever happened to its
    // bill. The transport only offers one here when the failure was about the
    // money - a refusal of the image itself offers the bytes as evidence and
    // nothing more - so this cannot quietly promote something that was refused.
    if (established?.png !== undefined) {
      return {
        png: established.png, rejected: null, quarantined: null,
        evidence: evidence ?? null,
        unknownReason: evidence ? null : charge.unknownReason ?? `the picture arrived and its charge cannot be stated (${why})`,
        ...(failureReceipt ? { failureReceipt } : {}),
      };
    }
    if (!evidence && !established?.rejectedPng) {
      // Keep the transport's sanitized facts even when no picture arrived.
      // This still marks billing unknown; it never invents a zero-cost receipt.
      if (failureReceipt) return { png: null, rejected, quarantined: null, evidence: null,
        unknownReason: charge.unknownReason ?? "image-request-outcome-unresolved", failureReceipt };
      throw new Error(`LOCAL_PATCH_PAINTER: ${rejected}`);
    }
    return {
      png: null, rejected, quarantined: established?.rejectedPng ?? null,
      evidence: evidence ?? null,
      unknownReason: evidence ? null : charge.unknownReason ?? "the provider answered and its charge was never stated",
      ...(failureReceipt ? { failureReceipt } : {}),
    };
  }
  if (answer.kind !== "generated") {
    throw new Error(`LOCAL_PATCH_PAINTER: ${requestKey} was already recorded by the transport (${answer.requestState}); reconcile rather than re-buying`);
  }
  // Handed back at the size it came, not the size it will be used at: these are
  // the bytes that were paid for, and they are what gets retained. Fitting them
  // to the crop is the renderer's business and it already does it.
  return {
    png: answer.png, rejected: null, quarantined: null,
    evidence: charge.evidence,
    unknownReason: charge.evidence ? null : charge.unknownReason ?? "the provider answered and its charge was never stated",
  };
}

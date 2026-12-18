/** A prospective purchase allowance, never an observed provider price. A new
 * painting must leave the full ordinary assessment allowance available too. */
export const SUNBURST_IMAGE_RESERVE_MICRO_USD = 150_000;
export const SUNBURST_REVIEW_COVERAGE_MICRO_USD = 250_000;
export const SUNBURST_MIN_CAPACITY_MICRO_USD = SUNBURST_IMAGE_RESERVE_MICRO_USD + SUNBURST_REVIEW_COVERAGE_MICRO_USD;

/** A complete HTTP status line can precede an unreadable body. Only the exact
 * empty response recorded by the painter can use the ordinary interruption
 * allowance. The original purchase remains unavailable and fully reserved. */
export function missingSunburstImage(receipt: {
  reason: string; httpStatus: number | null; jsonStatus: string; requestIdStatus: string; requestId: string | null;
  requestedModel: string; requestedQuality: string; returnedModel: string; transport: string | null;
  providerErrorCode: string | null; providerErrorType: string | null; billing: string;
  responseRead?: { fault: string };
  usage: { present: boolean; valid: boolean; inconsistentTotals: boolean };
}, stored: { requestKey: string; reserveMicroUsd: number; unknownReasons: readonly string[];
  unknownReason: string | undefined | null; rejected: unknown; bytesBase64: unknown }) {
  const key = stored.requestKey;
  const fault = receipt.responseRead?.fault;
  const unreadable = receipt.reason === "response-not-json" && receipt.jsonStatus === "invalid"
    && (!fault || ["empty", "html", "event-stream", "invalid-json"].includes(fault));
  const interrupted = receipt.reason === "response-read" && receipt.jsonStatus === "not-read" && !!fault
    && ["deadline", "aborted", "disconnect", "decoding", "stream-error", "length-mismatch", "invalid-utf8"].includes(fault);
  const unknownReason = fault ? "image-response-" + fault : "image-response-not-json";
  return receipt.httpStatus === 200 && (unreadable || interrupted)
    && receipt.requestIdStatus === "safe" && !!receipt.requestId && receipt.transport === null
    && receipt.requestedModel === "gpt-image-2.6-sunburst" && receipt.requestedQuality === "high"
    && receipt.returnedModel === "absent" && receipt.billing === "unknown"
    && !receipt.usage.present && !receipt.usage.valid && !receipt.usage.inconsistentTotals
    && receipt.providerErrorCode === null && receipt.providerErrorType === null
    && stored.reserveMicroUsd === SUNBURST_IMAGE_RESERVE_MICRO_USD && stored.bytesBase64 === null
    && stored.rejected === `${key} was dispatched and no usable image came back (cost_unknown: Request billing is unknown; reservation retained and no retry dispatched)`
    && stored.unknownReason === unknownReason && stored.unknownReasons.length === 1
    && stored.unknownReasons[0] === `${key}: the provider answered and its charge cannot be stated (${unknownReason}); the result is kept and the charge is unknown`;
}

/** Each unreviewed paid picture still owes its own complete assessment. */
export function sunburstPaintRequiredCapacity(unreviewedPictures: number): number {
  if (!Number.isSafeInteger(unreviewedPictures) || unreviewedPictures < 0 || unreviewedPictures > 26)
    throw Error("Sunburst review debt must belong to the other26 appearances");
  return SUNBURST_IMAGE_RESERVE_MICRO_USD + SUNBURST_REVIEW_COVERAGE_MICRO_USD * (1 + unreviewedPictures);
}

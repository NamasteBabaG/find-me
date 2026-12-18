import { matchesRetainedCharge } from "./retained-charge";

/** A prospective purchase allowance, never an observed provider price. A new
 * painting must leave the full ordinary assessment allowance available too. */
export const SUNBURST_IMAGE_RESERVE_MICRO_USD = 150_000;
export const SUNBURST_REVIEW_COVERAGE_MICRO_USD = 250_000;
export const SUNBURST_MIN_CAPACITY_MICRO_USD = SUNBURST_IMAGE_RESERVE_MICRO_USD + SUNBURST_REVIEW_COVERAGE_MICRO_USD;

/** A complete HTTP status line can precede an unreadable body. Only the exact
 * empty response recorded by the painter can use the ordinary interruption
 * allowance. The original purchase remains unavailable and fully reserved. */
export function missingSunburstOutput(receipt: {
  reason: string; httpStatus: number | null; jsonStatus: string; requestIdStatus: string; requestId: string | null;
  requestedModel: string; requestedQuality: string; returnedModel: string; transport: string | null;
  providerErrorCode: string | null; providerErrorType: string | null; billing: string;
  responseRead?: { fault: string; type: string };
  imageContentPresent?: boolean; providerErrorPresent?: boolean;
  usage: { present: boolean; valid: boolean; inconsistentTotals: boolean };
}, stored: { requestKey: string; reserveMicroUsd: number;
  unknownReason: string | undefined | null; rejected: unknown; bytesBase64: unknown }) {
  const key = stored.requestKey;
  const fault = receipt.responseRead?.fault;
  if (receipt.requestedModel !== "gpt-image-2.6-sunburst" || receipt.requestedQuality !== "high"
    || receipt.billing !== "unknown" || receipt.imageContentPresent || receipt.usage.present
    || receipt.usage.valid || receipt.usage.inconsistentTotals
    || stored.reserveMicroUsd !== SUNBURST_IMAGE_RESERVE_MICRO_USD || stored.bytesBase64 !== null
    || stored.rejected !== `${key} was dispatched and no usable image came back (cost_unknown: Request billing is unknown; reservation retained and no retry dispatched)`) return false;
  const code = receipt.providerErrorCode, type = receipt.providerErrorType;
  const noError = !receipt.providerErrorPresent && code === null && type === null;
  if (receipt.reason === "transport") {
    return noError && !fault && receipt.httpStatus === null && receipt.requestIdStatus === "missing" && !receipt.requestId
      && receipt.jsonStatus === "not-read" && receipt.returnedModel === "absent"
      && (receipt.transport === "timeout" || receipt.transport === "network-or-runtime")
      && stored.unknownReason === "image-request-transport-failed";
  }
  const status = receipt.httpStatus;
  if (status === null || receipt.transport !== null || receipt.requestIdStatus !== "safe" || !receipt.requestId
    || ![200, 408, 429, 500, 502, 503, 504].includes(status)) return false;
  // A transient status alone is not proof. A parsed error must explicitly
  // identify a retryable failure, with no output or usage to account for.
  if (receipt.reason === "charge-evidence") {
    if (fault || receipt.jsonStatus !== "parsed" || !receipt.providerErrorPresent || receipt.imageContentPresent !== false
      || !["expected", "absent"].includes(receipt.returnedModel)
      || stored.unknownReason !== "image-charge-evidence-incomplete-or-model-unexpected") return false;
    if (status === 429) return (code === "rate_limit_exceeded" || type === "rate_limit_error")
      && (code === null || code === "rate_limit_exceeded") && (type === null || type === "rate_limit_error");
    return status !== 200 && (code === "server_error" || type === "server_error")
      && (code === null || code === "server_error") && (type === null || type === "server_error" || type === "api_error");
  }
  // Even a disconnected SSE response can contain an error or a billed
  // final frame. We requested JSON. Never buy again on an unsupported format.
  if (status !== 200 || !noError || receipt.returnedModel !== "absent"
    || receipt.responseRead && !["json", "absent"].includes(receipt.responseRead.type)) return false;
  const unreadable = receipt.reason === "response-not-json" && receipt.jsonStatus === "invalid"
    && (!fault || fault === "empty" || fault === "invalid-json");
  const interrupted = receipt.reason === "response-read" && receipt.jsonStatus === "not-read" && !!fault
    && ["deadline", "aborted", "disconnect", "decoding", "stream-error", "length-mismatch", "invalid-utf8"].includes(fault);
  return (unreadable || interrupted) && stored.unknownReason === (fault ? "image-response-" + fault : "image-response-not-json");
}

export function missingSunburstImage(receipt: Parameters<typeof missingSunburstOutput>[0],
  stored: Parameters<typeof missingSunburstOutput>[1] & { unknownReasons: readonly string[] }) {
  return missingSunburstOutput(receipt, stored) && !!stored.unknownReason
    && matchesRetainedCharge(stored.requestKey, stored.unknownReason, stored.unknownReasons);
}

/** Each unreviewed paid picture still owes its own complete assessment. */
export function sunburstPaintRequiredCapacity(unreviewedPictures: number): number {
  if (!Number.isSafeInteger(unreviewedPictures) || unreviewedPictures < 0 || unreviewedPictures > 26)
    throw Error("Sunburst review debt must belong to the other26 appearances");
  return SUNBURST_IMAGE_RESERVE_MICRO_USD + SUNBURST_REVIEW_COVERAGE_MICRO_USD * (1 + unreviewedPictures);
}

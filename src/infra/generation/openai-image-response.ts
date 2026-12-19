import { z } from "zod";
import { duplicates } from "../../domain/generation/planner/evidence";

/** These are transport facts only. Do not persist content, URLs, raw header
 * values or exception text. A failed body read never starts another request. */
const natural = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const imageReadFailureSchema = z.object({
  version: z.literal("image-response-read/v1"),
  fault: z.enum(["deadline", "aborted", "disconnect", "decoding", "stream-error", "body-used",
    "too-large", "length-mismatch", "invalid-utf8", "empty", "html", "event-stream", "invalid-json", "ambiguous-json"]),
  type: z.enum(["json", "html", "event-stream", "other", "absent"]),
  encoding: z.enum(["identity", "br", "gzip", "deflate", "other"]),
  declaredBytes: natural.nullable(), receivedBytes: natural, chunks: natural,
  complete: z.boolean(), timeoutMs: natural, headersMs: natural, totalMs: natural,
}).strict().refine(x => x.totalMs >= x.headersMs && (x.fault !== "length-mismatch"
  || x.encoding === "identity" && x.declaredBytes !== null && x.declaredBytes !== x.receivedBytes)
  && (x.fault !== "empty" || x.receivedBytes === 0)
  && (!["empty", "html", "event-stream", "invalid-json"].includes(x.fault) || x.complete));
export type ImageReadFailure = z.infer<typeof imageReadFailureSchema>;

/** A flat character class avoids a backtracking stack per four characters.
 * Repeating a group over a multi-MiB input can raise a RangeError in V8. */
export function boundedImageBase64(value: string, maxBytes: number): boolean {
  if (value.length < 4 || value.length > maxBytes || value.length % 4 !== 0) return false;
  const end = value.length - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0);
  return !/[^A-Za-z0-9+/]/.test(value.slice(0, end));
}

function readFault(error: unknown, signal: AbortSignal): ImageReadFailure["fault"] {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  const name = error instanceof Error ? error.name : "";
  if (signal.aborted && signal.reason?.name === "TimeoutError" || name === "TimeoutError") return "deadline";
  if (signal.aborted || name === "AbortError") return "aborted";
  if (code === "UND_ERR_SOCKET" || code === "ECONNRESET" || code === "EPIPE") return "disconnect";
  if (code === "Z_DATA_ERROR" || code === "Z_BUF_ERROR") return "decoding";
  return "stream-error";
}

export async function readImageResponse(response: Response, input: {
  started: number; timeoutMs: number; signal: AbortSignal; maxBytes: number;
  rejectDuplicateKeys?: boolean;
}): Promise<{ ok: true; value: unknown } | { ok: false; failure: ImageReadFailure }> {
  const elapsed = () => Math.max(0, Math.round(performance.now() - input.started));
  const headersMs = elapsed();
  const rawType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const type = !rawType ? "absent" : rawType === "application/json" || rawType.endsWith("+json")
    ? "json" : rawType === "text/html" ? "html" : rawType === "text/event-stream" ? "event-stream" : "other";
  const rawEncoding = response.headers.get("content-encoding")?.trim().toLowerCase() || "identity";
  const encoding = rawEncoding === "identity" || rawEncoding === "br" || rawEncoding === "gzip"
    || rawEncoding === "deflate" ? rawEncoding : "other";
  const length = response.headers.get("content-length");
  const declaredBytes = length && /^\d+$/.test(length) && Number.isSafeInteger(Number(length)) ? Number(length) : null;
  let receivedBytes = 0, chunks = 0, complete = false;
  const fail = (fault: ImageReadFailure["fault"]): { ok: false; failure: ImageReadFailure } => ({
    ok: false, failure: { version: "image-response-read/v1", fault, type, encoding, declaredBytes,
      receivedBytes, chunks, complete, timeoutMs: input.timeoutMs, headersMs, totalMs: Math.max(headersMs, elapsed()) },
  });
  const stream = response.body;
  if (response.bodyUsed || stream?.locked) return fail("body-used");
  if (!stream) {
    complete = true;
    return fail(encoding === "identity" && declaredBytes ? "length-mismatch" : "empty");
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const signal = input.signal;
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) return fail(readFault(null, signal));
    // Fetch decodes content-encoded bodies. Their wire length is not their
    // decoded length. Bound the decoded bytes in every case before parsing.
    if (encoding === "identity" && declaredBytes !== null && declaredBytes > input.maxBytes) return fail("too-large");
    for (;;) {
      const part = await reader.read();
      if (signal.aborted) return fail(readFault(null, signal));
      if (part.done) { complete = true; break; }
      receivedBytes += part.value.byteLength;
      chunks++;
      if (receivedBytes > input.maxBytes) return fail("too-large");
      try { text += decoder.decode(part.value, { stream: true }); }
      catch { return fail("invalid-utf8"); }
    }
  } catch (error) {
    return fail(readFault(error, signal));
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!complete) cancel();
    reader.releaseLock();
  }
  if (encoding === "identity" && declaredBytes !== null && receivedBytes !== declaredBytes) return fail("length-mismatch");
  try { text += decoder.decode(); } catch { return fail("invalid-utf8"); }
  if (!receivedBytes) return fail("empty");
  try {
    const value: unknown = JSON.parse(text);
    // An ambiguous bill is never the same as a missing response, even if JSON.parse kept only its last value.
    if (input.rejectDuplicateKeys && duplicates(text)) return fail("ambiguous-json");
    return { ok: true, value };
  }
  catch {
    if (type === "html" || /^\s*</.test(text)) return fail("html");
    if (type === "event-stream" || /^\s*(?:event|data):/.test(text)) return fail("event-stream");
    return fail("invalid-json");
  }
}

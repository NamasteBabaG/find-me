import { describe, expect, it } from "vitest";
import { boundedImageBase64, imageReadFailureSchema, readImageResponse } from "../openai-image-response";

const bytes = (text: string) => new TextEncoder().encode(text);
const read = (response: Response, options: { maxBytes?: number; signal?: AbortSignal } = {}) =>
  readImageResponse(response, { started: performance.now(), maxBytes: 2048, timeoutMs: 60_000,
    signal: new AbortController().signal, ...options });
const streamed = (chunks: Uint8Array[], headers?: HeadersInit) => new Response(new ReadableStream<Uint8Array>({
  start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); },
}), { headers });

describe("single bounded image response read", () => {
  it("preserves split UTF-8, BOM and JSON across arbitrary chunks", async () => {
    const value = { label: "הרפתקה", data: [{ b64_json: "YWJj" }] };
    const body = bytes("\uFEFF" + JSON.stringify(value));
    const response = streamed([...body].map(n => Uint8Array.of(n)), { "Content-Length": String(body.byteLength) });
    expect(await read(response)).toEqual({ ok: true, value });
    expect(response.body?.locked).toBe(false);
    expect(await read(response)).toMatchObject({ ok: false, failure: { fault: "body-used" } });
  });
  it("compares wire length only for identity and never accepts a truncated object even when syntactically valid", async () => {
    const body = bytes('{"data":[]}');
    expect(await read(streamed([body], { "Content-Length": "31" }))).toMatchObject({ ok: false,
      failure: { fault: "length-mismatch", declaredBytes: 31, receivedBytes: body.length, chunks: 1 } });
    expect(await read(streamed([body], { "Content-Encoding": "gzip", "Content-Length": "31" })))
      .toEqual({ ok: true, value: { data: [] } });
  });
  it.each([
    ["empty", new Uint8Array()], ["invalid-utf8", Uint8Array.of(0xc3, 0x28)],
    ["invalid-utf8", Uint8Array.of(0xc3)], ["invalid-json", bytes('{"data":[')],
    ["html", bytes("<html>synthetic-private-body</html>")],
    ["event-stream", bytes("event: image_edit.completed\ndata: synthetic-private-body")],
  ] as const)("distinguishes %s without retaining any text", async (fault, raw) => {
    const result = await read(streamed([raw], { "content-type": "other/synthetic-private-type", "x-test": "synthetic-private-header" }));
    expect(result).toMatchObject({ ok: false, failure: { fault, receivedBytes: raw.length } });
    if (result.ok) throw Error("Unexpected response");
    expect(imageReadFailureSchema.safeParse(result.failure).success).toBe(true);
    expect(imageReadFailureSchema.safeParse({ ...result.failure, cause: "synthetic-private-error" }).success).toBe(false);
    expect(JSON.stringify(result)).not.toContain("synthetic-private");
  });
  it.each([["UND_ERR_SOCKET", "disconnect"], ["ECONNRESET", "disconnect"], ["Z_DATA_ERROR", "decoding"],
    ["unlisted", "stream-error"]] as const)("keeps a partial %s distinct from a JSON parse failure", async (code, fault) => {
    let sent = false;
    const response = new Response(new ReadableStream({
      pull(controller) {
        if (!sent) { sent = true; controller.enqueue(bytes("{}")); }
        else controller.error(new TypeError("synthetic-private-error", { cause: { code } }));
      },
    }));
    const result = await read(response);
    expect(result).toMatchObject({ ok: false, failure: { fault, receivedBytes: 2, chunks: 1, complete: false } });
    expect(JSON.stringify(result)).not.toMatch(/synthetic-private-error|UND_ERR_SOCKET|ECONNRESET|Z_DATA_ERROR/);
  });
  it.each(["TimeoutError", "AbortError"])("cancels a stalled body on %s after headers", async name => {
    const abort = new AbortController();
    let cancelled = 0;
    const stream = new ReadableStream({ start(c) { c.enqueue(bytes("{}")); }, cancel() { cancelled++; } });
    const result = read(new Response(stream), { signal: abort.signal });
    await Promise.resolve();
    abort.abort(new DOMException("private", name));
    expect(await result).toMatchObject({ ok: false, failure: { fault: name === "TimeoutError" ? "deadline" : "aborted", complete: false } });
    expect(cancelled).toBe(1);
    expect(stream.locked).toBe(false);
  });
  it("bounds decoded bytes with and without a declared length", async () => {
    expect(await read(streamed([bytes("{}")], { "Content-Length": "9000" }))).toMatchObject({
      ok: false, failure: { fault: "too-large", chunks: 0, receivedBytes: 0 } });
    expect(await read(streamed([bytes("{}"), bytes("   ")], { "Content-Encoding": "br" }), { maxBytes: 4 }))
      .toMatchObject({ ok: false, failure: { fault: "too-large", receivedBytes: 5, chunks: 2 } });
  });
  it("checks an entire allowed image without recursion or a stack overflow", () => {
    const limit = 24 * 1024 * 1024;
    expect(boundedImageBase64("A".repeat(limit), limit)).toBe(true);
    expect(boundedImageBase64("A".repeat(limit - 1) + "?", limit)).toBe(false);
    expect(boundedImageBase64("A".repeat(limit + 4), limit)).toBe(false);
    for (const valid of ["YWJj", "YWI=", "YQ==", "/+01"]) expect(boundedImageBase64(valid, limit)).toBe(true);
    for (const invalid of ["", "=", "==", "A===", "AAAA=", "AB=Z", "AB==AAAA", "AAA\n", "A A=", "A_=="])
      expect(boundedImageBase64(invalid, limit)).toBe(false);
  });
});

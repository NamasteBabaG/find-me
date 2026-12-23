type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const standard = ["rate_limit_exceeded", "rate_limit_error", "slow_down"];

/** A bare provider error can prove refusal. Never infer non-acceptance from a
 * status alone, or from a body that also carries output, usage or a response id. */
export function verifiedOpenAiCapacity429(body: unknown, allowFlex = false):
    { kind: "capacity"; code: string } | { kind: "other" | "ambiguous" } {
  const error = object(body) ? body.error : null;
  if (!object(body) || Object.keys(body).length !== 1 || !object(error) ||
      Object.keys(error).some(key => !["type", "code", "message", "param"].includes(key)) ||
      ![error.type, error.code].some(value => typeof value === "string" && value.length) ||
      [error.type, error.code, error.message, error.param].some(value => value != null && typeof value !== "string"))
    return { kind: "ambiguous" };
  if (error.param != null || /quota|billing|credit|credential|permission|access denied|content[_ ]policy|safety|resp_/i.test(String(error.message)))
    return { kind: "other" };
  const code = error.code ?? error.type;
  if (typeof code !== "string") return { kind: "other" };
  const type = error.type;
  if (allowFlex && error.code === "flex_unavailable" &&
      (type == null || ["flex_unavailable", "server_error", "resource_unavailable", ...standard].includes(String(type))))
    return { kind: "capacity", code };
  if (standard.includes(code) && (type == null || [...standard, "tokens", "requests"].includes(String(type))))
    return { kind: "capacity", code };
  return { kind: "other" };
}

export type OpenAiCapacityTiming = { retryAfterMs?: number; retryProhibited?: true };

/** Only retain the interpreted delay and explicit retry veto, never raw headers. */
export function openAiCapacityTiming(headers: Headers, now: number): OpenAiCapacityTiming {
  if (headers.get("x-should-retry")?.trim().toLowerCase() === "false") return { retryProhibited: true };
  const asNumber = (value: string | null) => value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : undefined;
  const millis = asNumber(headers.get("retry-after-ms"));
  const retryAfter = headers.get("retry-after");
  const seconds = asNumber(retryAfter);
  const date = retryAfter && /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(retryAfter)
    ? Date.parse(retryAfter) : NaN;
  const delay = millis ?? (seconds === undefined ? Number.isFinite(date) ? Math.max(0, date - now) : undefined : seconds * 1000);
  if (delay === undefined) return {};
  const retryAfterMs = Math.ceil(delay);
  const eligibleAt = now + retryAfterMs;
  return Number.isSafeInteger(eligibleAt) && Number.isFinite(new Date(eligibleAt).getTime()) ? { retryAfterMs } : { retryProhibited: true };
}

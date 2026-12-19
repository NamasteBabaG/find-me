import { isBackgroundReviewPolicy, isStructuredMediumPolicy, STRUCTURED_MEDIUM_REVIEW, type VisualReviewEffort, type VisualReviewPolicy } from "../../domain/generation/visual-review-policy";
import { structuredMediumFormat, type StructuredMediumTarget } from "../../domain/generation/structured-medium-review";
import { duplicates } from "../../domain/generation/planner/evidence";
import { BackgroundReviewRefused, type BackgroundReviewState, type BackgroundReviewTransport } from "./types";
import { providerErrorCode, sanitizeProviderError } from "../../domain/generation/background-provider-error";
import { permanentProviderFailure } from "../../domain/generation/lean-review-recovery";

/**
 * OpenAI Responses in background mode over raw HTTP, like the synchronous Sol
 * transport: one request per call, no hidden retry, `redirect: "error"` so the key
 * never follows a redirect. Endpoints (developers.openai.com, checked 2026-10-18):
 * POST /v1/responses with `background: true` answers at once with the response id
 * and `queued`/`in_progress`; GET /v1/responses/{id} reads it until a terminal
 * status (`completed`, `failed`, `cancelled`, `incomplete`); POST
 * /v1/responses/{id}/cancel. With `store: false` the provider keeps a background
 * response only about ten minutes for polling; after that it is gone (404).
 *
 * Results are read only from the documented path of a checked response id.
 */
const BASE = "https://api.openai.com";
const RESPONSE_ID = /^resp_[A-Za-z0-9_-]{1,200}$/;
/** Documented refusals answered before anything is created; only these, with their error envelope, prove absence. */
const REFUSALS: ReadonlySet<number> = new Set([400, 401, 403, 404, 413, 429]);
const CREATE_TIMEOUT_MS = 90_000, READ_TIMEOUT_MS = 30_000;

const parse = (text: string): Record<string, unknown> | null => {
  try { const value: unknown = JSON.parse(text); return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; }
  catch { return null; }
};
const checked = (responseId: string) => {
  if (typeof responseId !== "string" || !RESPONSE_ID.test(responseId)) throw Error("BACKGROUND_REVIEW: not a response id");
  return responseId;
};

/** A proxy, route, model, permission or project 404 cannot establish the
 * absence of the particular response we paid for. Do not log the body. */
function responseMissing(error: unknown, id: string): boolean {
  if (!error || typeof error !== "object" || Array.isArray(error)) return false;
  const { code, type, param, message } = error as Record<string, unknown>;
  if (type !== "invalid_request_error" && type !== "not_found_error") return false;
  if (param != null && param !== "response_id" && param !== "id") return false;
  if (code != null && code !== "response_not_found" && code !== "not_found") return false;
  const line = typeof message === "string" ? message.slice(0, 1024) : "";
  if ((line.match(/resp_[A-Za-z0-9_-]+/g) ?? []).some(value => value !== id)) return false;
  return code === "response_not_found" || /^(?:no response found\b|response (?:with (?:id|ID) )?(?:['"]?resp_[\w-]+['"]? )?(?:was )?not found\b)/i.test(line);
}

/** The exact background body of one prepared Sol question: the synchronous question's
 * model, effort, output cap, JSON answer and evidence order, each label adjacent to its image.
 * A lean question (local-patch-lean/v1) asks the tier its policy names; every other the default. */
export function solBackgroundReviewBody(question: { policy: VisualReviewPolicy; effort: VisualReviewEffort; prompt: string;
  images: readonly Buffer[]; labels: readonly string[]; structured?: StructuredMediumTarget }): Record<string, unknown> {
  const { policy } = question;
  if (!isBackgroundReviewPolicy(policy) || policy.model !== "gpt-6.1-sol" || question.effort !== policy.effort
    || isStructuredMediumPolicy(policy) !== !!question.structured
    || !question.prompt.trim() || !question.images.length || question.images.length !== question.labels.length)
    throw Error("BACKGROUND_REVIEW: only a prepared Sol background question has a background body");
  return {
    model: policy.model, background: true, store: false, service_tier: policy.serviceTier ?? "default",
    reasoning: { effort: policy.effort }, max_output_tokens: policy.maxOutputTokens,
    text: { format: question.structured ? structuredMediumFormat(question.structured) : { type: "json_object" } },
    input: [{ role: "user", content: [{ type: "input_text", text: question.prompt },
      ...question.images.flatMap((png, i) => [{ type: "input_text", text: question.labels[i]! },
        { type: "input_image", image_url: `data:image/png;base64,${png.toString("base64")}`, detail: "high" }])] }],
  };
}

type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
/** A reasoning item is not an answer. A refusal or a second message is never
 * discarded to recover a plausible looking first fragment. */
function structuredContent(body: Json) {
  const items = Array.isArray(body.output) ? body.output : [];
  const refusal = (v: unknown) => object(v) && (v.type === 'refusal' || v.refusal != null);
  const error = sanitizeProviderError(body.error);
  if (refusal(body) || ['content_filter', 'image_content_policy_violation', 'content_policy_violation', 'moderation_blocked'].includes(error?.code ?? '') ||
      object(body.incomplete_details) && body.incomplete_details.reason === 'content_filter' ||
      items.some(x => refusal(x) || object(x) && Array.isArray(x.content) && x.content.some(refusal)))
    return { raw: null, structuredIssue: 'refusal' } as const;
  if (body.status !== 'completed') return { raw: null } as const;
  const messages = items.filter(x => !object(x) || x.type !== 'reasoning' || x.content != null || x.text != null ||
    x.output_text != null || x.status != null && x.status !== 'completed' ||
    x.summary != null && (!Array.isArray(x.summary) || x.summary.length));
  if (!messages.length) return { raw: null, structuredIssue: 'empty' } as const;
  const message: unknown = messages[0];
  if (body.error != null || body.incomplete_details != null || body.output_text != null || body.content != null ||
      messages.length !== 1 || !object(message) || message.type !== 'message' || message.status !== 'completed' ||
      message.role !== 'assistant' || message.text != null || message.output_text != null ||
      !Array.isArray(message.content) || message.content.length !== 1)
    return { raw: null, structuredIssue: 'ambiguous' } as const;
  const part: unknown = message.content[0];
  if (!object(part) || part.type !== 'output_text' || typeof part.text !== 'string' ||
      part.annotations != null && (!Array.isArray(part.annotations) || part.annotations.length))
    return { raw: null, structuredIssue: 'ambiguous' } as const;
  return { raw: part.text } as const;
}

export class OpenAiBackgroundReviews implements BackgroundReviewTransport {
  readonly namespace = "openai:find-me-existing";
  constructor(private readonly apiKey: string, private readonly fetchOnce: typeof fetch = fetch) {
    if (!apiKey.trim()) throw Error("OPENAI_API_KEY is required for background reviews");
  }

  /** The whole answer, body included, inside one deadline. A throw here is a lost answer. */
  private async call(path: string, init: { method: "GET" | "POST"; body?: string }, timeoutMs: number) {
    const abort = new AbortController(), timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const response = await this.fetchOnce(`${BASE}${path}`, { ...init, redirect: "error", signal: abort.signal,
        headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" } });
      return { status: response.status, ok: response.ok, text: await response.text() };
    } finally { clearTimeout(timer); }
  }

  async create(body: Readonly<Record<string, unknown>>) {
    if (body.background !== true || body.store !== false) throw Error("BACKGROUND_REVIEW: only a background, unstored request is created here");
    const answer = await this.call("/v1/responses", { method: "POST", body: JSON.stringify(body) }, CREATE_TIMEOUT_MS);
    const parsed = parse(answer.text);
    if (object(body.text) && object(body.text.format) && body.text.format.type === 'json_schema' && parsed && duplicates(answer.text))
      throw Error('BACKGROUND_REVIEW: ambiguous structured creation response');
    if (!answer.ok) {
      const error = parsed?.error && typeof parsed.error === "object" ? parsed.error as { type?: unknown; code?: unknown } : null;
      // Recorded in the round, its zero receipt and the hold: only through the same filter as a failed response's code.
      const code = providerErrorCode(error?.code), category = providerErrorCode(error?.type);
      const type = permanentProviderFailure(category) && !permanentProviderFailure(code) ? category : code ?? category;
      if (REFUSALS.has(answer.status) && error) throw new BackgroundReviewRefused(answer.status, type);
      throw Error(`BACKGROUND_REVIEW: create answered ${answer.status}; whether a response exists is uncertain`);
    }
    if (typeof parsed?.id !== "string" || !RESPONSE_ID.test(parsed.id)) throw Error("BACKGROUND_REVIEW: create answered without a response id; whether a response exists is uncertain");
    return { responseId: parsed.id };
  }

  async retrieve(responseId: string, structured?: typeof STRUCTURED_MEDIUM_REVIEW): Promise<BackgroundReviewState> {
    const answer = await this.call(`/v1/responses/${checked(responseId)}`, { method: "GET" }, READ_TIMEOUT_MS);
    const body = parse(answer.text);
    if (structured && body && duplicates(answer.text)) throw Error('BACKGROUND_REVIEW: ambiguous structured response');
    if (answer.status === 404 && responseMissing(body?.error, responseId)) return { status: "missing" };
    if (!answer.ok || !body || body.id !== responseId) throw Error(`BACKGROUND_REVIEW: ${responseId} answered ${answer.status} without its record`);
    const status = body.status;
    if (status === "queued" || status === "in_progress") return { status };
    if (status !== "completed" && status !== "failed" && status !== "cancelled" && status !== "incomplete")
      throw Error(`BACKGROUND_REVIEW: ${responseId} has no recognised status`);
    const content = structured ? structuredContent(body) : legacyContent(body);
    const incomplete = body.incomplete_details && typeof body.incomplete_details === "object" ? (body.incomplete_details as { reason?: unknown }).reason : null;
    const usage = body.usage && typeof body.usage === "object" && !Array.isArray(body.usage) ? body.usage as Record<string, unknown> : null;
    // A response that did not complete says why in its own `error` (code, message): kept scrubbed, never the body. One the
    // provider's content filter cut short says so only in `incomplete_details`: a content-policy failure as well.
    const providerError = 'structuredIssue' in content && content.structuredIssue === 'refusal'
      ? { code: 'content_filter', message: null } : !structured && status === "completed" ? null : sanitizeProviderError(body.error)
      ?? (status === "incomplete" && incomplete === "content_filter" ? { code: "content_filter", message: null } : null);
    return { status, reading: { responseId, ...content, usage,
      model: typeof body.model === "string" ? body.model : null,
      finishReason: status === "completed" ? "stop" : incomplete === "max_output_tokens" ? "length" : typeof incomplete === "string" ? incomplete : status,
      serviceTier: typeof body.service_tier === "string" ? body.service_tier : null, ...(providerError ? { providerError } : {}) } };
  }

  async cancel(responseId: string) {
    const answer = await this.call(`/v1/responses/${checked(responseId)}/cancel`, { method: "POST" }, READ_TIMEOUT_MS);
    if (!answer.ok) throw Error(`BACKGROUND_REVIEW: cancel of ${responseId} answered ${answer.status}`);
  }
}

function legacyContent(body: Json) {
  const output = Array.isArray(body.output) ? body.output as Record<string, unknown>[] : [];
  const texts = output.filter(item => item?.type === "message").flatMap(item => Array.isArray(item.content) ? item.content as Record<string, unknown>[] : [])
    .filter(part => part?.type === "output_text" && typeof part.text === "string").map(part => part.text as string);
  return { raw: texts.length ? texts.join("\n") : null };
}

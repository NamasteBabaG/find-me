/**
 * The real-child provider grant: the only record that can let a production
 * game send a family's child data (the source photo, a face crop, an identity
 * sheet or a board crop with the painted child) to an AI provider.
 *
 * Three things must hold together for any call to pass:
 *   1. this record is approved (approvedBy, approvedAt and decision all set);
 *   2. the deployment is APP_ENV=production and CHILD_PROVIDER_GRANT equals `version`;
 *   3. the call exactly matches one listed route: endpoint, method, model,
 *      the required privacy options, and no body key outside the route's list.
 *
 * An environment variable alone can never open a route, and an approval alone
 * opens nothing until the deployment names this exact version. A changed route
 * list is a new grant: bump `version`, so an old env value stops matching.
 *
 * The synthetic QA trial (child-image-policy.ts, child-transport.ts) is a
 * separate authority and is not affected by this record.
 *
 * Pure TypeScript. Never import infrastructure here.
 */

export type GrantValue = string | number | boolean;

export type ChildProviderRoute = Readonly<{
  id: string;
  provider: "openai";
  method: "POST";
  /** Compared as an exact string. No prefix, query, redirect or other host matches. */
  endpoint: string;
  body: "json" | "multipart";
  model: string;
  /** Dotted body path -> the one value it must have. A missing key fails. */
  required: Readonly<Record<string, GrantValue>>;
  /** Dotted body path -> the values it may have. A missing key fails. */
  oneOf?: Readonly<Record<string, readonly GrantValue[]>>;
  /** Every top-level body key (multipart field name) the route may carry. */
  keys: readonly string[];
  /** Multipart only: the most `image[]` files one request may carry. */
  maxImages?: number;
  /** What child data the engine sends on this route, for the reader of the record. */
  childData: string;
  /** Where the live production engine already makes this call (commit 77e5c20c). */
  production: string;
}>;

export type ChildProviderGrant = Readonly<{
  version: string;
  approvedBy: string | null;
  /** ISO date (YYYY-MM-DD). null means no route is allowed. */
  approvedAt: string | null;
  decision: string | null;
  scope: string;
  routes: readonly ChildProviderRoute[];
}>;

const OPENAI = "https://api.openai.com/v1";
const CHAT_KEYS = ["model", "reasoning_effort", "max_completion_tokens", "service_tier", "store", "response_format", "messages"] as const;

/**
 * The routes the live production engine (77e5c20c) already uses for a paid game,
 * restricted to what this engine needs, with the same or stricter options.
 * Nothing here is new to production: no new provider, endpoint or model, and no
 * route sends more child data than production sends on it today.
 */
export const PRODUCTION_PARITY_ROUTES: readonly ChildProviderRoute[] = Object.freeze([
  Object.freeze({
    id: "openai-images-edits-sunburst",
    provider: "openai", method: "POST", endpoint: `${OPENAI}/images/edits`, body: "multipart", model: "gpt-image-2.6-sunburst",
    required: Object.freeze({ n: "1", output_format: "png" }),
    keys: Object.freeze(["model", "quality", "size", "background", "output_format", "n", "complexity", "prompt", "image[]", "mask"]),
    maxImages: 4,
    childData: "Hide painting: board crop, painted identity portrait, the child's photo reference and a placement guide, plus a mask. " +
      "Identity sheet: the selected face crop and the board style atlas only (never the full photo).",
    production: "Hide painting on this endpoint and model with the original photo as a reference (openai-fixed-source.ts, sunburst-v1).",
  }),
  Object.freeze({
    id: "openai-chat-sol61-review",
    provider: "openai", method: "POST", endpoint: `${OPENAI}/chat/completions`, body: "json", model: "gpt-6.1-sol",
    required: Object.freeze({ store: false, service_tier: "default" }),
    oneOf: Object.freeze({ reasoning_effort: Object.freeze(["high", "medium"]), "response_format.type": Object.freeze(["json_object", "json_schema"]) }),
    keys: CHAT_KEYS,
    childData: "Identity review (strict v5, soft v1 and soft v2, the same images): face crop or photo, the new identity sheet, board art. " +
      "Structured judge and player choice: board crops with the painted child, the identity portrait.",
    production: "Full-source identity review, Sol HIGH, store:false (identity-style-reviewer.ts); player choice, Sol MEDIUM.",
  }),
  Object.freeze({
    id: "openai-responses-sol61-background-review",
    provider: "openai", method: "POST", endpoint: `${OPENAI}/responses`, body: "json", model: "gpt-6.1-sol",
    required: Object.freeze({ store: false, background: true }),
    oneOf: Object.freeze({ service_tier: Object.freeze(["flex", "default"]), "reasoning.effort": Object.freeze(["low", "medium", "high"]),
      "text.format.type": Object.freeze(["json_object", "json_schema"]) }),
    keys: Object.freeze(["model", "background", "store", "service_tier", "reasoning", "max_output_tokens", "text", "input"]),
    childData: "Scene and subject review: board crops with the painted child, the identity portrait, the face crop (768).",
    production: "Sol background review, store:false, Flex or default (openai-background-review.ts).",
  }),
  Object.freeze({
    id: "openai-chat-sol56-repair-diagnosis",
    provider: "openai", method: "POST", endpoint: `${OPENAI}/chat/completions`, body: "json", model: "gpt-5.6-sol",
    required: Object.freeze({ store: false, service_tier: "default", reasoning_effort: "medium", max_completion_tokens: 4000,
      "response_format.type": "json_object" }),
    keys: CHAT_KEYS,
    childData: "Repair diagnosis: original board crop, identity portrait, earlier painted outputs and refused crops.",
    production: "Self-repair diagnosis, gpt-5.6-sol MEDIUM/4000, store:false (local-patch-self-repair.ts).",
  }),
  Object.freeze({
    id: "openai-moderations-photo-safety",
    provider: "openai", method: "POST", endpoint: `${OPENAI}/moderations`, body: "json", model: "omni-moderation-latest",
    required: Object.freeze({}),
    keys: Object.freeze(["model", "input"]),
    childData: "Photo safety: the whole uploaded photo (JPEG, at most 1280 px, EXIF removed).",
    production: "Upload moderation in production (photo-safety/openai.ts). The endpoint takes no store option.",
  }),
  Object.freeze({
    id: "openai-chat-photo-safety-face",
    provider: "openai", method: "POST", endpoint: `${OPENAI}/chat/completions`, body: "json", model: "gpt-5.4-mini-2026-03-17",
    required: Object.freeze({ store: false, reasoning_effort: "none", max_completion_tokens: 150, "response_format.type": "json_schema",
      "response_format.json_schema.strict": true }),
    keys: Object.freeze(["model", "store", "max_completion_tokens", "reasoning_effort", "messages", "response_format"]),
    childData: "Photo safety: the framed face region (JPEG, at most 768 px).",
    production: "Upload face check after moderation passes (photo-safety/openai.ts).",
  }),
]);

/**
 * The shipped grant. `approvedAt: null` would mean NO route is allowed, whatever
 * the environment says. Only the product owner may change approvedBy, approvedAt
 * and decision. Enabling also needs CHILD_PROVIDER_GRANT=<version> in production.
 *
 * TEMPORARY: approved on 2026-12-22 until OpenAI answers the ZDR request filed on
 * 2026-12-21. When that answer arrives (or the new privacy rules land), replace
 * this record with a new version; never widen this one.
 */
export const CHILD_PROVIDER_GRANT: ChildProviderGrant = Object.freeze({
  version: "prod-parity-77e5c20c/v1",
  approvedBy: "Guy (product owner)",
  approvedAt: "2026-12-22",
  decision: "\"מאשר את המסלולים כמו בפרודקשן היום\" (I approve the routes as in production today.) " +
    "Temporary, pending OpenAI's answer to the ZDR request; the new privacy rules come later.",
  scope: "Temporary: only the provider routes the live production engine (77e5c20c) uses today, no more, until OpenAI answers " +
    "the ZDR request. No DPA or active ZDR is recorded (docs/PROVIDER_PRIVACY_QUESTIONS_HE.md).",
  routes: PRODUCTION_PARITY_ROUTES,
});

const VERSION = /^[a-z0-9][a-z0-9._/-]{2,79}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const filled = (v: unknown) => typeof v === "string" && v.trim().length > 0;

/** Approved means every approval field is filled and there is at least one route. */
export function grantApproved(g: ChildProviderGrant): boolean {
  return VERSION.test(g.version) && filled(g.approvedBy) && filled(g.decision) &&
    typeof g.approvedAt === "string" && DATE.test(g.approvedAt) && !Number.isNaN(Date.parse(g.approvedAt)) && g.routes.length > 0;
}

/** Active only in production, for an approved record, when the deployment names its exact version. */
export function grantActive(g: ChildProviderGrant, deployment: { appEnv?: string; grantVersion?: string }): boolean {
  return deployment.appEnv === "production" && grantApproved(g) && deployment.grantVersion === g.version;
}

export type GrantCall =
  | { url: string; method: string; kind: "json"; body: unknown }
  | { url: string; method: string; kind: "multipart"; fields: readonly { name: string; value: string | null }[] };

const own = (o: unknown, k: string) => !!o && typeof o === "object" && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k);
function at(body: unknown, path: string): { found: boolean; value: unknown } {
  let node: unknown = body;
  for (const part of path.split(".")) {
    if (!own(node, part)) return { found: false, value: undefined };
    node = (node as Record<string, unknown>)[part];
  }
  return { found: true, value: node };
}

function jsonMatches(route: ChildProviderRoute, body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (Object.keys(body).some(k => !route.keys.includes(k))) return false;
  if (at(body, "model").value !== route.model) return false;
  for (const [path, value] of Object.entries(route.required)) {
    const v = at(body, path);
    if (!v.found || v.value !== value) return false;
  }
  for (const [path, values] of Object.entries(route.oneOf ?? {})) {
    const v = at(body, path);
    if (!v.found || !values.includes(v.value as GrantValue)) return false;
  }
  // A json_schema answer is accepted only in strict mode, on every route.
  for (const format of [at(body, "response_format").value, at(body, "text.format").value])
    if (own(format, "type") && (format as Record<string, unknown>).type === "json_schema") {
      const f = format as Record<string, unknown>;
      const strict = own(f, "json_schema") ? at(f, "json_schema.strict").value : f.strict;
      if (strict !== true) return false;
    }
  return true;
}

function multipartMatches(route: ChildProviderRoute, fields: readonly { name: string; value: string | null }[]): boolean {
  if (fields.some(f => !route.keys.includes(f.name))) return false;
  const text = (name: string) => {
    const all = fields.filter(f => f.name === name);
    return all.length === 1 && typeof all[0]!.value === "string" ? all[0]!.value : undefined;
  };
  if (text("model") !== route.model) return false;
  for (const [name, value] of Object.entries(route.required)) if (text(name) !== String(value)) return false;
  for (const [name, values] of Object.entries(route.oneOf ?? {})) {
    const v = text(name);
    if (v === undefined || !values.map(String).includes(v)) return false;
  }
  const images = fields.filter(f => f.name === "image[]");
  if (!images.length || images.some(f => f.value !== null) || images.length > (route.maxImages ?? 0)) return false;
  if (fields.filter(f => f.name === "mask").some(f => f.value !== null) || fields.filter(f => f.name === "mask").length > 1) return false;
  // Every non-file field appears once, so a second "model" cannot ride along.
  const names = fields.filter(f => f.value !== null).map(f => f.name);
  return new Set(names).size === names.length;
}

/** The one route this call matches under an active grant, or null. Never throws. */
export function grantedRoute(g: ChildProviderGrant, deployment: { appEnv?: string; grantVersion?: string },
  call: GrantCall): ChildProviderRoute | null {
  if (!grantActive(g, deployment) || call.method !== "POST") return null;
  for (const route of g.routes) {
    if (route.endpoint !== call.url || route.method !== call.method || route.body !== call.kind) continue;
    try {
      if (call.kind === "json" ? jsonMatches(route, call.body) : multipartMatches(route, call.fields)) return route;
    } catch { return null; }
  }
  return null;
}

import { createHash } from "node:crypto";
import { syntheticProviderScope } from "../../domain/generation/child-image-policy";
import { CHILD_PROVIDER_GRANT, grantedRoute, type GrantCall } from "../../domain/generation/child-provider-grant";
import { env } from "../../lib/env";

/** The synthetic QA trial. Only synthetic edits, the bound HIGH identity review, the recovery
 * diagnosis and the structured judge have a QA route. Retrieve, cancel and purge stay available
 * for existing purchases. A real child is admitted only by the production grant below. */
export function approvedTrialTransport(source?: Buffer) {
  const settings = env();
  return syntheticProviderScope(settings) && (!source ||
    !!settings.QA_IMAGE26_SYNTHETIC_SHA256?.split(",").includes(createHash("sha256").update(source).digest("hex")));
}

/** The deployment half of the grant: production, and the exact grant version named by the
 * operator. Read at every call, so removing the variable closes every route at once. */
function deployment() {
  return { appEnv: env().APP_ENV, grantVersion: process.env.CHILD_PROVIDER_GRANT };
}

function grantCall(url: Parameters<typeof fetch>[0], init?: RequestInit): GrantCall | null {
  if (url instanceof Request || (typeof url !== "string" && !(url instanceof URL))) return null;
  const method = init?.method ?? "GET";
  if (typeof init?.body === "string") {
    let body: unknown;
    try { body = JSON.parse(init.body); } catch { return null; }
    // Only a canonical serialization: no duplicate key can hide a second "store" or "model".
    return JSON.stringify(body) === init.body ? { url: String(url), method, kind: "json", body } : null;
  }
  if (init?.body instanceof FormData) return { url: String(url), method, kind: "multipart",
    fields: [...init.body.entries()].map(([name, value]) => ({ name, value: typeof value === "string" ? value : null })) };
  return null;
}

/** The id of the approved production route this exact request matches, or null. */
export function grantedChildRouteId(url: Parameters<typeof fetch>[0], init?: RequestInit): string | null {
  const call = grantCall(url, init);
  return call ? grantedRoute(CHILD_PROVIDER_GRANT, deployment(), call)?.id ?? null : null;
}

/** The image edit route, for the painters that dispatch on the platform fetch. */
export function childImageEditGranted(form: FormData): boolean {
  return grantedChildRouteId("https://api.openai.com/v1/images/edits", { method: "POST", body: form }) === "openai-images-edits-sunburst";
}

export const privateProviderFetch: typeof fetch = async (url, init) => {
  if (url instanceof Request || (init?.body != null && init.method !== "POST"))
    throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
  if (init?.method === "POST" && init.body != null && !grantedChildRouteId(url, init)) {
    const endpoint = String(url);
    if (!approvedTrialTransport() || typeof init.body !== "string" ||
        !["https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1/responses"].includes(endpoint))
      throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
    const body = JSON.parse(init.body);
    if (body?.store !== false || body.model !== "gpt-6.1-sol" ||
        (endpoint.endsWith("/responses") ? body.background !== true || body.text?.format?.type !== "json_schema" ||
          body.text?.format?.strict !== true : !["high", "medium"].includes(body.reasoning_effort)))
      throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
  }
  return fetch(url, { ...init, redirect: "error" });
};

/** The repair planner uses its own existing, priced diagnostic question.
 * It never judges acceptance. No historical request inherits this transport. */
export const trialDiagnosisFetch: typeof fetch = async (url, init) => {
  if (grantedChildRouteId(url, init) === "openai-chat-sol56-repair-diagnosis") return fetch(url, { ...init, redirect: "error" });
  if (!approvedTrialTransport() || String(url) !== "https://api.openai.com/v1/chat/completions" ||
      init?.method !== "POST" || typeof init.body !== "string") throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
  const body = JSON.parse(init.body);
  if (body?.model !== "gpt-5.6-sol" || body.store !== false || body.service_tier !== "default" ||
      body.reasoning_effort !== "medium" || body.max_completion_tokens !== 4000 ||
      body.response_format?.type !== "json_object") throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
  return fetch(url, { ...init, redirect: "error" });
};

/** Photo safety has no QA route. Only an approved production grant sends the upload. */
export const grantedChildTransport: typeof fetch = async (url, init) => {
  if (!grantedChildRouteId(url, init)) throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
  return fetch(url, { ...init, redirect: "error" });
};

/** A historic serializer can still be read and tested. No credentialed POST
 * is available without an explicit, approved delivery route. */
export const retiredChildTransport: typeof fetch = async () => {
  throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
};

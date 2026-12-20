import { createHash } from "node:crypto";
import { syntheticProviderScope } from "../../domain/generation/child-image-policy";
import { env } from "../../lib/env";

/** No real-child grant is installed. Only synthetic edits, the bound HIGH
 * identity review, the recovery diagnosis and the structured judge have a QA route.
 * Retrieve, cancel and purge stay available for existing purchases. */
export function approvedTrialTransport(source?: Buffer) {
  const settings = env();
  return syntheticProviderScope(settings) && (!source ||
    !!settings.QA_IMAGE26_SYNTHETIC_SHA256?.split(",").includes(createHash("sha256").update(source).digest("hex")));
}

export const privateProviderFetch: typeof fetch = async (url, init) => {
  if (url instanceof Request || (init?.body != null && init.method !== "POST"))
    throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
  if (init?.method === "POST" && init.body != null) {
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
  if (!approvedTrialTransport() || String(url) !== "https://api.openai.com/v1/chat/completions" ||
      init?.method !== "POST" || typeof init.body !== "string") throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
  const body = JSON.parse(init.body);
  if (body?.model !== "gpt-5.6-sol" || body.store !== false || body.service_tier !== "default" ||
      body.reasoning_effort !== "medium" || body.max_completion_tokens !== 4000 ||
      body.response_format?.type !== "json_object") throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
  return fetch(url, { ...init, redirect: "error" });
};

/** A historic serializer can still be read and tested. No credentialed POST
 * is available without an explicit, approved delivery route. */
export const retiredChildTransport: typeof fetch = async () => {
  throw Error("CHILD_PROVIDER_AUTHORITY_REQUIRED");
};

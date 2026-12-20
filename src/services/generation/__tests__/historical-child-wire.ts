import { vi } from "vitest";

/** Exercise the historical serializers only with an explicitly installed
 * Vitest response. Never fall through to the machine's network transport. */
export const historicalTestWire: typeof fetch = async (url, init) => {
  const fixture = globalThis.fetch;
  if (!vi.isMockFunction(fixture) || init?.method !== "POST" ||
      !["https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1/images/edits"].includes(String(url)))
    throw Error("Historical fixture requires a synthetic transport");
  return fixture(url, init);
};

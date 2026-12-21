import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { FULL_SOURCE_STRICT_RESPONSE_FORMAT, OpenAiIdentityStyleReviewer } from "../identity-style-reviewer";
import { SOFT_IDENTITY_RESPONSE_FORMAT } from "../../../domain/generation/identity-sheet-decision";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const sol = { model: "gpt-6.1-sol", effort: "high" as const, maxOutputTokens: 6500 };
async function sent(input: Parameters<OpenAiIdentityStyleReviewer["review"]>[0]) {
  const fetcher = vi.fn(async (_url: unknown, _init: unknown) => Response.json({}));
  await new OpenAiIdentityStyleReviewer("synthetic-never-live", fetcher as typeof fetch).review(input);
  return JSON.parse(String((fetcher.mock.calls[0]![1] as RequestInit).body)) as { response_format: unknown };
}

/** Old review versions must send exactly the bytes they always sent. */
describe("identity review wire format pins (no provider)", () => {
  it("keeps the strict v5 rejudge schema byte-identical", async () => {
    expect(sha(JSON.stringify(FULL_SOURCE_STRICT_RESPONSE_FORMAT))).toBe("e8f34e8e68598130d033fcf68477e4876d8e7394b1c524a87fa1fd60e42e0a81");
    const body = await sent({ prompt: "synthetic", images: [], timeoutPolicy: "full-source-v1", responseFormatPolicy: "full-source-strict-v1", settings: sol });
    expect(sha(JSON.stringify(body.response_format))).toBe("e8f34e8e68598130d033fcf68477e4876d8e7394b1c524a87fa1fd60e42e0a81");
  });
  it("keeps json_object for the v5 review and every older review", async () => {
    expect(JSON.stringify((await sent({ prompt: "synthetic", images: [], timeoutPolicy: "full-source-v1", settings: sol })).response_format)).toBe('{"type":"json_object"}');
    expect(JSON.stringify((await sent({ prompt: "synthetic", images: [] })).response_format)).toBe('{"type":"json_object"}');
  });
  it("sends the soft schema only under its own policy and only on the Sol HIGH contract", async () => {
    const body = await sent({ prompt: "synthetic", images: [], timeoutPolicy: "full-source-v1", responseFormatPolicy: "identity-soft-v1", settings: sol });
    expect(body.response_format).toEqual(SOFT_IDENTITY_RESPONSE_FORMAT);
    await expect(sent({ prompt: "synthetic", images: [], responseFormatPolicy: "identity-soft-v1" })).rejects.toThrow("full-source HIGH contract");
  });
});

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { FULL_SOURCE_STRICT_RESPONSE_FORMAT, IdentityReviewCapacityRefusal, OpenAiIdentityStyleReviewer } from "../identity-style-reviewer";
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

describe("soft identity reviewer capacity proof", () => {
  const input = { prompt: "synthetic", images: [], timeoutPolicy: "full-source-v1",
    responseFormatPolicy: "identity-soft-v1", settings: sol, deferCapacity: true } as const;
  const capacity = { error: { code: "rate_limit_exceeded", type: "tokens", message: "Synthetic rate limit", param: null } };
  const reviewer = (response: Response) =>
    new OpenAiIdentityStyleReviewer("synthetic-never-live", async () => response);

  it("retains only the verified retry timing for a bare standard capacity refusal", async () => {
    const request = reviewer(Response.json(capacity, { status: 429, headers: { "Retry-After": "190" } }));
    await expect(request.review(input)).rejects.toBeInstanceOf(IdentityReviewCapacityRefusal);
    await expect(reviewer(Response.json(capacity, { status: 429, headers: { "x-should-retry": "false" } }))
      .review(input)).rejects.toMatchObject({ timing: { retryProhibited: true } });
    await expect(reviewer(Response.json(capacity, { status: 429, headers: { "retry-after-ms": "190000" } }))
      .review(input)).rejects.toMatchObject({ timing: { retryAfterMs: 190_000 } });
  });

  it.each([
    () => Response.json({ ...capacity, usage: { prompt_tokens: 100 } }, { status: 429 }),
    () => Response.json({ error: { type: "server_error", code: "flex_unavailable" } }, { status: 429 }),
    () => Response.json({ error: { type: "insufficient_quota", code: "insufficient_quota" } }, { status: 429 }),
    () => new Response('{"error":{"code":"insufficient_quota","code":"rate_limit_exceeded"}}', { status: 429 }),
  ])("keeps ambiguous, Flex-only and permanent 429 responses on ordinary reconciliation %#", async response => {
    await expect(reviewer(response()).review(input)).resolves.toMatchObject({ httpOk: false, httpStatus: 429 });
  });

  it("keeps opt-in capacity handling out of the legacy request", async () => {
    await expect(reviewer(Response.json(capacity, { status: 429 }))
      .review({ ...input, deferCapacity: undefined })).resolves.toMatchObject({ httpOk: false, body: capacity });
  });
});

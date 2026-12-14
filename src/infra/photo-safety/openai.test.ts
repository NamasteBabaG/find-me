import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { OpenAiPhotoSafety } from "./openai";

let image: Buffer;
beforeAll(async () => {
  image = await sharp({ create: { width: 420, height: 400, channels: 3, background: "black" } }).png().toBuffer();
});

const flags = { sexual: false, "sexual/minors": false, "violence/graphic": false,
  "self-harm": false, "self-harm/intent": false, "self-harm/instructions": false };
const moderation = (categories: typeof flags) => Response.json({ results: [{
  categories, category_applied_input_types: Object.fromEntries(Object.keys(flags).map(key => [key, key === "sexual/minors" ? [] : ["image"]])),
}] });
const reply = (face: unknown) => Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(face) } }] });

describe("OpenAI upload safety", () => {
  it("refuses a broken image locally without counting it as an upstream outage", async () => {
    const transport = vi.fn<typeof fetch>();
    expect(await new OpenAiPhotoSafety("synthetic", transport).check(Buffer.from("invalid"))).toEqual({ kind: "unreadable" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("asks a bounded structured vision question only after successful content screening", async () => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(moderation(flags))
      .mockResolvedValueOnce(reply({ faceCount: 1, faceClear: true, realPhoto: true }));
    expect(await new OpenAiPhotoSafety("synthetic", transport).check(image)).toEqual({
      kind: "content-clear", face: { faceCount: 1, faceClear: true, realPhoto: true },
    });
    expect(transport.mock.calls.map(call => call[0])).toEqual([
      "https://api.openai.com/v1/moderations", "https://api.openai.com/v1/chat/completions",
    ]);
    const request = JSON.parse(String(transport.mock.calls[1]?.[1]?.body));
    expect(request).toMatchObject({ model: "gpt-5.4-mini-2026-03-17", store: false, max_completion_tokens: 100, response_format: {
      type: "json_schema", json_schema: { strict: true },
    } });
  });

  it.each(["sexual", "sexual/minors", "violence/graphic", "self-harm/intent"] as const)(
    "does not send a %s image to the separate vision model", async category => {
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(moderation({ ...flags, [category]: true }));
      expect(await new OpenAiPhotoSafety("synthetic", transport).check(image)).toEqual({ kind: "blocked", category });
      expect(transport).toHaveBeenCalledOnce();
    },
  );

  it("fails closed on a failed or incomplete moderation result", async () => {
    for (const response of [new Response("fixture unavailable", { status: 503 }), Response.json({ results: [{ categories: { sexual: false } }] })]) {
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(response);
      expect(await new OpenAiPhotoSafety("synthetic", transport).check(image)).toEqual({ kind: "content-unavailable" });
      expect(transport).toHaveBeenCalledOnce();
    }
  });

  it("allows a clean image through an unavailable or unreadable face result", async () => {
    for (const response of [new Response(null, { status: 429 }), reply({ faceCount: -1 })]) {
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(moderation(flags)).mockResolvedValueOnce(response);
      expect(await new OpenAiPhotoSafety("synthetic", transport).check(image)).toEqual({ kind: "content-clear", face: null });
    }
  });
});

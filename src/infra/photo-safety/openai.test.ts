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
const child = { photoFaceCount: 1, faceCount: 1, faceClear: true, realPhoto: true, apparentAdult: "no" };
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
      .mockResolvedValueOnce(reply(child));
    expect(await new OpenAiPhotoSafety("synthetic", transport).check(image)).toEqual({ kind: "content-clear", face: child });
    expect(transport.mock.calls.map(call => call[0])).toEqual([
      "https://api.openai.com/v1/moderations", "https://api.openai.com/v1/chat/completions",
    ]);
    const request = JSON.parse(String(transport.mock.calls[1]?.[1]?.body));
    expect(request).toMatchObject({ model: "gpt-5.4-mini-2026-03-17", store: false, max_completion_tokens: 150, response_format: {
      type: "json_schema", json_schema: { strict: true },
    } });
  });

  it("shows the judge the whole photo and, separately, the circle the parent confirmed", async () => {
    // Synthetic: a red left half and a blue right half. The circle is the blue half only.
    const halves = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#ff0000" } })
      .composite([{ input: { create: { width: 200, height: 200, channels: 3, background: "#0000ff" } }, left: 200, top: 0 }]).png().toBuffer();
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(moderation(flags)).mockResolvedValueOnce(reply({ ...child, apparentAdult: "yes" }));
    expect(await new OpenAiPhotoSafety("synthetic", transport).check(halves, { crop: { x: 0.5, y: 0, w: 0.5, h: 1 } }))
      .toEqual({ kind: "content-clear", face: { ...child, apparentAdult: "yes" } });
    const request = JSON.parse(String(transport.mock.calls[1]?.[1]?.body));
    const [whole, circle] = request.messages[1].content as { image_url: { url: string; detail: string } }[];
    const decode = async (url: string) => sharp(Buffer.from(url.split(",")[1]!, "base64")).stats();
    expect(whole!.image_url.detail).toBe("low");
    expect(circle!.image_url.detail).toBe("high");
    const [w, c] = await Promise.all([decode(whole!.image_url.url), decode(circle!.image_url.url)]);
    expect(w.channels[0]!.mean).toBeGreaterThan(100); // both halves
    expect(c.channels[0]!.mean).toBeLessThan(20); // blue only: the red half is outside the circle
    expect(c.channels[2]!.mean).toBeGreaterThan(200);
    // The moderation model saw the whole photo, never just the circle.
    expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body)).input[0].image_url.url).toBe(whole!.image_url.url);
    expect(request.response_format.json_schema.schema.properties.apparentAdult.enum).toEqual(["yes", "no", "unsure"]);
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
    for (const response of [new Response(null, { status: 429 }), reply({ ...child, faceCount: -1 }), reply({ ...child, apparentAdult: "maybe" }), reply({ faceCount: 1, faceClear: true, realPhoto: true })]) {
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(moderation(flags)).mockResolvedValueOnce(response);
      expect(await new OpenAiPhotoSafety("synthetic", transport).check(image)).toEqual({ kind: "content-clear", face: null });
    }
  });
});

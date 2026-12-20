import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { OpenAiPhotoSafety } from "./openai";
import type { PreparedPhoto } from "./types";

let image: Buffer;
beforeAll(async () => {
  image = await sharp({ create: { width: 420, height: 400, channels: 3, background: "black" } }).png().toBuffer();
});

const flags = { sexual: false, "sexual/minors": false, "violence/graphic": false,
  "self-harm": false, "self-harm/intent": false, "self-harm/instructions": false };
const moderation = (categories: typeof flags) => Response.json({ results: [{
  categories, category_applied_input_types: Object.fromEntries(Object.keys(flags).map(key => [key, key === "sexual/minors" ? [] : ["image"]])),
}] });
const child = { faceCount: 1, faceClear: true, realPhoto: true, apparentAdult: "no" };
const reply = (face: unknown) => Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(face) } }] });
const open = () => ({ notAfter: Date.now() + 60_000 });

async function screened(transport: typeof fetch, buffer = image, crop: { x: number; y: number; w: number; h: number } | null = null) {
  const provider = new OpenAiPhotoSafety("synthetic", transport);
  const photo = await provider.prepare(buffer, { crop });
  return photo ? provider.check(photo, open()) : null;
}

describe("OpenAI upload safety", () => {
  it("keeps safety unavailable when there is no authenticated grant for the full upload", async () => {
    const provider = new OpenAiPhotoSafety("synthetic");
    const prepared = await provider.prepare(image, { crop: null });
    expect(prepared).toBeTruthy();
    expect(await provider.check(prepared!, open())).toEqual({ kind: "content-unavailable" });
  });

  it("refuses a broken image locally, before anything is sent", async () => {
    const transport = vi.fn<typeof fetch>();
    expect(await new OpenAiPhotoSafety("synthetic", transport).prepare(Buffer.from("invalid"), { crop: null })).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it("asks a bounded structured vision question only after successful content screening", async () => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(moderation(flags))
      .mockResolvedValueOnce(reply(child));
    expect(await screened(transport)).toEqual({ kind: "content-clear", face: child });
    expect(transport.mock.calls.map(call => call[0])).toEqual([
      "https://api.openai.com/v1/moderations", "https://api.openai.com/v1/chat/completions",
    ]);
    const request = JSON.parse(String(transport.mock.calls[1]?.[1]?.body));
    expect(request).toMatchObject({ model: "gpt-5.4-mini-2026-03-17", store: false, max_completion_tokens: 150, response_format: {
      type: "json_schema", json_schema: { strict: true },
    } });
  });

  it("shows the face estimate only the circle the parent confirmed, and moderation the whole photo", async () => {
    // Synthetic: a red left half and a blue right half. The circle is the blue half only.
    const halves = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#ff0000" } })
      .composite([{ input: { create: { width: 200, height: 200, channels: 3, background: "#0000ff" } }, left: 200, top: 0 }]).png().toBuffer();
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(moderation(flags)).mockResolvedValueOnce(reply({ ...child, apparentAdult: "yes" }));
    expect(await screened(transport, halves, { x: 0.5, y: 0, w: 0.5, h: 1 }))
      .toEqual({ kind: "content-clear", face: { ...child, apparentAdult: "yes" } });
    const request = JSON.parse(String(transport.mock.calls[1]?.[1]?.body));
    const images = (request.messages[1].content as { type: string; image_url?: { url: string; detail: string } }[]).filter(part => part.type === "image_url");
    // Keren, 15.12 (round 4): the face estimate needs the circle only; nothing reads a count of faces in the whole photo.
    expect(images).toHaveLength(1);
    expect(images[0]!.image_url!.detail).toBe("high");
    const decode = async (url: string) => sharp(Buffer.from(url.split(",")[1]!, "base64")).stats();
    const circle = await decode(images[0]!.image_url!.url);
    expect(circle.channels[0]!.mean).toBeLessThan(20); // blue only: the red half is outside the circle
    expect(circle.channels[2]!.mean).toBeGreaterThan(200);
    const whole = await decode(JSON.parse(String(transport.mock.calls[0]?.[1]?.body)).input[0].image_url.url);
    expect(whole.channels[0]!.mean).toBeGreaterThan(100); // moderation saw both halves
    const schema = request.response_format.json_schema.schema;
    expect(schema.properties.apparentAdult.enum).toEqual(["yes", "no", "unsure"]);
    expect(Object.keys(schema.properties)).not.toContain("photoFaceCount");
    expect(JSON.stringify(request.messages)).not.toMatch(/photoFaceCount|image 1|whole photo/i);
  });

  it.each(["sexual", "sexual/minors", "violence/graphic", "self-harm/intent"] as const)(
    "does not send a %s image to the separate vision model", async category => {
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(moderation({ ...flags, [category]: true }));
      expect(await screened(transport)).toEqual({ kind: "blocked", category });
      expect(transport).toHaveBeenCalledOnce();
    },
  );

  it("fails closed on a failed or incomplete moderation result", async () => {
    for (const response of [new Response("fixture unavailable", { status: 503 }), Response.json({ results: [{ categories: { sexual: false } }] })]) {
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(response);
      expect(await screened(transport)).toEqual({ kind: "content-unavailable" });
      expect(transport).toHaveBeenCalledOnce();
    }
  });

  it("allows a clean image through an unavailable or unreadable face result", async () => {
    for (const response of [new Response(null, { status: 429 }), reply({ ...child, faceCount: -1 }), reply({ ...child, apparentAdult: "maybe" }), reply({ faceCount: 1, faceClear: true, realPhoto: true })]) {
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(moderation(flags)).mockResolvedValueOnce(response);
      expect(await screened(transport)).toEqual({ kind: "content-clear", face: null });
    }
  });

  // Codex, 15.12 (third review): a check paused past midnight was paid from yesterday's five and sent today.
  it("starts no request at or after the end of its paid slot's day", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(moderation(flags));
    const provider = new OpenAiPhotoSafety("synthetic", transport);
    const photo = (await provider.prepare(image, { crop: null })) as PreparedPhoto;
    expect(await provider.check(photo, { notAfter: Date.now() - 1 })).toEqual({ kind: "content-unavailable" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("starts no face request once the end of the day passed during moderation", async () => {
    const transport = vi.fn<typeof fetch>().mockImplementationOnce(async () => { await new Promise(resolve => setTimeout(resolve, 120)); return moderation(flags); });
    const provider = new OpenAiPhotoSafety("synthetic", transport);
    const photo = (await provider.prepare(image, { crop: null })) as PreparedPhoto;
    // The day ends while moderation answers: the clean image goes through without its face estimate.
    expect(await provider.check(photo, { notAfter: Date.now() + 60 })).toEqual({ kind: "content-clear", face: null });
    expect(transport).toHaveBeenCalledOnce();
  });
});

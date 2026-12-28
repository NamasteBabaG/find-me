import { createHash } from "node:crypto";
import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { TIME_RENDER, TIME_RENDER_EXPLORERS_V2, TIME_RENDER_STORYBOOK_V2 } from "../../../domain/generation/time-render";
import { STORYBOOK_REPAIR, STORYBOOK_RESPONSE_FORMAT } from "../../../domain/generation/identity-sheet-decision";
import { DIRECT_IDENTITY26 } from "../../../domain/generation/identity-recovery26";
import { costCentsFrom, OpenAiAvatarProvider } from "../openai";
import { Identity26Error } from "../openai-identity26";
import { readImageResponse } from "../openai-image-response";
import type { CharacterInput } from "../types";

const usage = { input_tokens: 103, output_tokens: 11, total_tokens: 114,
  input_tokens_details: { text_tokens: 3, image_tokens: 100 } };
const receipt = { model: IMAGE26, providerRequestId: "req_synthetic", costMicroUsd: 1145, costCents: 0.1145,
  usage: { textInputTokens: 3, imageInputTokens: 100, inputTokens: 103, outputTokens: 11, totalTokens: 114 } };
let source: Buffer, atlas: Buffer, output: string;
const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
beforeAll(async () => {
  const green = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#00ff00" } }).png().toBuffer();
  source = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ff0000" } })
    .composite([{ input: green, top: 16, left: 16 }]).withMetadata().png().toBuffer();
  atlas = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: "#628ad9" } }).png().toBuffer();
  output = (await sharp(atlas).withMetadata().png().toBuffer()).toString("base64");
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function input(full = false): CharacterInput {
  return { childName: "PRIVATE_SYNTHETIC_LABEL", mimeType: "image/png", originalPhoto: source,
    crop: { x: .245, y: .245, w: .51, h: .51 }, ageYears: 6, styleRef: atlas, imageModel: IMAGE26, beforeImageSend: async () => {},
    qaStyleContract: { version: full ? "board-matched-identity/v6" : "board-matched-identity/v5",
      atlasSha256: hash(atlas), catalogSha256: "b".repeat(64) }, ...(full ? { allowFullSource26: true } : {}) };
}
const provider = (timeoutMs = 10_000) => new OpenAiAvatarProvider("synthetic-never-live", { timeoutMs, tries: 5, identityTransport: fetch });
const body = (fields: object = {}) => ({ data: [{ b64_json: output }], model: IMAGE26, usage, ...fields });
function wire(value: unknown, status = 200, id = "req_synthetic") {
  const send = vi.fn(async (_url: string, _init: RequestInit) =>
    new Response(typeof value === "string" ? value : JSON.stringify(value),
      { status, headers: { "content-type": "application/json", "x-request-id": id } }));
  vi.stubGlobal("fetch", send);
  return send;
}

describe("explicit single-dispatch Image 2.6 identity provider", () => {
  // Captured from b928b55f before changing the repair adapter. Includes pre-upgrade storybook checkpoints.
  it.each([
    [undefined, "3928a5e6e4e5ae0083a103d09ba5ffb7360daf6cbbb49099fbade542f029132b"],
    [TIME_RENDER, "7252d4685324a823a3e130c7359be371039b7b1a0a39452f1e6dbf0d130e364e"],
    [TIME_RENDER_STORYBOOK_V2, "a870e7f71ccca88e2322d7bac303718533291d0f6b128845d9aa7960f4606eb4"],
    [TIME_RENDER_EXPLORERS_V2, "206d8a4f73015fa2a2b3f1f8a7b7c2b9415e2584d382745dac9df701b2f2aa82"],
  ] as const)("preserves the prior soft repair bytes for %s", async (render, expected) => {
    const send = wire(body());
    const request = input(true);
    delete request.allowFullSource26;
    request.faceCrop26 = "face-crop-v1";
    request.qaStyleContract = { ...request.qaStyleContract!, render };
    const coded = { order: STORYBOOK_REPAIR, attempt: 2, style: "style-too-flat", features: ["skinTone"] };
    for (const report of [
      { order: "soft-fixes/v1", attempt: 2, fixes: ["PRIVATE"] },
      { ...coded, features: ["skinTone", "PRIVATE"] }, { ...coded, style: "style-too-flat PRIVATE" },
      { ...coded, note: "PRIVATE" }, ...(!render || render === TIME_RENDER ? [coded] : []),
    ]) {
      request.identityRepair = { reason: JSON.stringify(report) };
      await provider().createCharacter(request);
      const form = send.mock.calls.at(-1)![1].body as FormData;
      expect(hash(Buffer.from(String(form.get("prompt"))))).toBe(expected);
    }
    expect(hash(Buffer.from(JSON.stringify(STORYBOOK_RESPONSE_FORMAT))))
      .toBe("8f92ce9df903db6007b6d470b18bc9b7798305b39d40586ca9c4c5f5611963e1");
  });

  it("uses only closed face-repair instructions, never free text, extra images or an enlarged prompt", async () => {
    const send = wire(body());
    const render = async (attempt: number, policy = String(DIRECT_IDENTITY26), face = true) => {
      const request = input(true);
      if (face) {
        delete request.allowFullSource26;
        request.faceCrop26 = "face-crop-v1";
      }
      request.identityRepair = { reason: JSON.stringify({ policy, attempt,
        checks: { identity: "fail", PRIVATE_KEY: "fail" }, strategy: ["PRIVATE_DIRECTIVE"], reason: "PRIVATE_REVIEW_TEXT" }) };
      await provider().createCharacter(request);
      const form = send.mock.calls.at(-1)![1].body as FormData;
      const prompt = String(form.get("prompt"));
      expect(prompt).not.toContain("PRIVATE_");
      expect(form.getAll("image[]")).toHaveLength(face ? 2 : 3);
      expect(prompt).toContain("Recheck these visual details: identity.");
      return prompt;
    };
    const previous = await render(3);
    expect(previous).not.toContain("Rebuild directly");
    expect(await render(4, "identity-direct-split/v1 PRIVATE_DIRECTIVE")).toEqual(previous);
    expect(await render(7)).toEqual(previous);
    expect(await render(4, DIRECT_IDENTITY26, false)).not.toContain("Rebuild directly");
    const prompts = [];
    for (const attempt of [4, 5, 6]) {
      const prompt = await render(attempt);
      expect(prompt).toContain("Rebuild directly from Image 1");
      expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(Buffer.byteLength(previous));
      prompts.push(prompt);
    }
    expect(new Set(prompts).size).toBe(3);
  });
  it.each([false, true])("keeps the crop and atlas only, including repair=%s", async repair => {
    const send = wire(body());
    const request = input();
    const before = vi.fn(async () => { expect(send).not.toHaveBeenCalled(); });
    request.beforeImageSend = before;
    if (repair) request.identityRepair = { reason: JSON.stringify({
      checks: { age: "fail", unsafe: "fail", paintedStyle: "pass" }, reason: "PRIVATE_REVIEW_TEXT" }) };
    const result = await provider().createCharacter(request);
    expect(before).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    const [url, init] = send.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/images/edits");
    expect(init).toMatchObject({ method: "POST", cache: "no-store", redirect: "error" });
    const form = init.body as FormData;
    expect(Object.fromEntries(form)).toMatchObject({ model: IMAGE26, size: "1024x1024", n: "1",
      quality: "medium", complexity: "high", output_format: "png" });
    expect([...form.keys()].sort()).toEqual(["complexity","image[]","image[]","model","n","output_format","prompt","quality","size"]);
    expect(form.get("prompt")).not.toMatch(/image\s*3|PRIVATE_|unsafe/i);
    if (repair) expect(form.get("prompt")).toContain("Recheck these visual details: age.");
    const files = form.getAll("image[]") as File[];
    expect(files.map(f => f.name)).toEqual(["photo.png", "style.png"]);
    expect(Buffer.from(await files[1]!.arrayBuffer()).equals(atlas)).toBe(true);
    const selected = sharp(Buffer.from(await files[0]!.arrayBuffer()));
    expect((await selected.metadata()).exif).toBeUndefined();
    const pixels = await selected.stats();
    expect(pixels.channels[0]!.max).toBe(0); // even the edge pixels exclude the red surroundings
    expect(pixels.channels[1]!.min).toBe(255);
    expect(result).toMatchObject({ ...receipt, attempts: 1, sheetWidth: 1024, sheetHeight: 1024,
      avatarWidth: 512, avatarHeight: 512 });
    expect((await sharp(result.sheetPng).metadata()).exif).toBeUndefined();
    expect((await sharp(result.avatarPng).metadata()).width).toBe(512);
  });
  it.each([false, true])("uses the separately authorized v6 evidence exactly once on repair=%s", async repair => {
    const send = wire(body());
    const request = input(true);
    if (repair) request.identityRepair = { reason: "PRIVATE_REVIEW_TEXT" };
    await provider().createCharacter(request);
    expect(send).toHaveBeenCalledOnce();
    const form = send.mock.calls[0]![1].body as FormData, files = form.getAll("image[]") as File[];
    expect(files.map(f => f.name)).toEqual(["photo.png", "style.png", "full-photo-context.png"]);
    expect(form.get("prompt")).toContain("Image 3");
    expect(form.get("prompt")).not.toContain("PRIVATE_");
    const context = sharp(Buffer.from(await files[2]!.arrayBuffer()));
    expect((await context.metadata()).exif).toBeUndefined();
    expect((await context.stats()).channels[0]!.max).toBe(255);
  });
  it("requires explicit model and source agreement before a request", async () => {
    const send = wire(body());
    const partial = input();
    const invalid: CharacterInput[] = [
      { ...partial, crop: null }, { ...partial, crop: { x: 0, y: 0, w: 1, h: 1 } },
      { ...partial, crop: { x: -.01, y: .5, w: .1, h: .3 } }, { ...partial, crop: { x: 0, y: .5, w: .001, h: .3 } },
      { ...partial, crop: { x: 0, y: .5, w: NaN, h: .3 } }, { ...partial, allowFullSource26: true },
      { ...input(true), allowFullSource26: false }, { ...input(true), imageModel: undefined },
      { ...partial, imageModel: "other" as typeof IMAGE26 }, { ...partial, qaStyleContract: undefined },
      { ...partial, qaStyleContract: { ...partial.qaStyleContract!, version: "board-matched-identity/v4" } },
      { ...partial, styleRef: source }, { ...partial, ageYears: null }, { ...partial, originalPhoto: Buffer.from("broken") },
      { ...partial, qaStyleContract: { ...partial.qaStyleContract!, catalogSha256: "unverified" } },
    ];
    for (const request of invalid) await expect(provider().createCharacter(request)).rejects.toBeInstanceOf(Identity26Error);
    await expect(new OpenAiAvatarProvider("synthetic", { quality: "high" }).createCharacter(partial)).rejects.toThrow("IMAGE26_INPUT");
    await expect(new OpenAiAvatarProvider("synthetic", { model: IMAGE26 })
      .createCharacter({ ...partial, imageModel: undefined })).rejects.toThrow("IMAGE26_MODEL");
    expect(send).not.toHaveBeenCalled();
  });
  it("blocks cancellation and expiration before dispatch without exposing callback text", async () => {
    const send = wire(body());
    await expect(provider().createCharacter({ ...input(), beforeImageSend: async () => { throw Error("PRIVATE_AUTHORITY"); } }))
      .rejects.toMatchObject({ message: "IMAGE26_AUTHORITY" });
    await expect(provider().createCharacter({ ...input(), deadlineAt: 0 })).rejects.toMatchObject({ code: "DEADLINE" });
    await expect(provider(25).createCharacter({ ...input(), beforeImageSend: async () => new Promise<void>(() => {}) }))
      .rejects.toMatchObject({ code: "DEADLINE" });
    expect(send).not.toHaveBeenCalled();
  });
  it.each([false, true])("requires a final authority check on repair=%s", async repair => {
    const send = wire(body());
    const request = input(true);
    if (repair) request.identityRepair = { reason: "synthetic" };
    delete request.beforeImageSend;
    await expect(provider().createCharacter(request)).rejects.toMatchObject({ code: "AUTHORITY" });
    expect(send).not.toHaveBeenCalled();
  });
  it("refuses legacy slot edits and mattes when the container selects Sunburst", async () => {
    const send = wire(body());
    const trial = new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, tries: 5 });
    await expect(trial.editSlotCrop({ crop: source, paintMask: source, reference: atlas, prompt: "synthetic", label: "slot" }))
      .rejects.toMatchObject({ code: "MODEL" });
    await expect(trial.matteSlotCrop({ edited: source, original: source, hint: "synthetic", label: "matte" }))
      .rejects.toMatchObject({ code: "MODEL" });
    expect(send).not.toHaveBeenCalled();
  });
  it("never sends an unpinned or retired model through an identity fallback", async () => {
    const send = wire(body({ model: "gpt-image-2" }));
    for (const model of [undefined, "gpt-image-1", "gpt-image-2", IMAGE26]) {
      const adapter = new OpenAiAvatarProvider("synthetic-never-live", { model });
      await expect(adapter.createCharacter({ ...input(), imageModel: undefined, beforeImageSend: undefined })).rejects.toThrow();
      await expect(adapter.createCharacter({ ...input(true), identityRepair: { reason: "synthetic" } })).rejects.toThrow();
    }
    expect(send).not.toHaveBeenCalled();
  });
  it("uses the pinned rate card down to the microdollar and never substitutes unknown usage", () => {
    expect(costCentsFrom(IMAGE26, usage)).toBe(0.1145);
    expect(() => costCentsFrom(IMAGE26, undefined)).toThrow("IMAGE26_RECEIPT");
    expect(() => costCentsFrom(IMAGE26, { ...usage, total_tokens: 0 })).toThrow("IMAGE26_RECEIPT");
  });
  it.each([
    ["MISSING_PIXELS", { data: [], status: "completed" }],
    ["MISSING_PIXELS", { data: [], status: "completed", complexity: "high" }],
    ["RESPONSE", { data: [], status: "completed", complexity: "low" }],
    ["RESPONSE", { data: [] }],
    ["REFUSAL", { data: [], refusal: "PRIVATE_REFUSAL" }],
    ["REFUSAL", { data: [{ refusal: "PRIVATE_REFUSAL" }] }],
    ["RESPONSE", { data: [], status: "completed", model: undefined }],
    ["RESPONSE", { data: [], status: "completed", warning: "PRIVATE_WARNING" }],
    ["RESPONSE", { data: [], status: "incomplete" }],
    ["RESPONSE", { data: [], quality: "low" }],
    ["RESPONSE", { data: [], error: { message: "PRIVATE_ERROR" } }],
    ["RESPONSE", { data: [{}, {}] }],
    ["SHEET", { data: [{ b64_json: "broken" }] }],
    ["SHEET", { data: [{ b64_json: "YWJj" }] }],
  ] as const)("retains a bill on %s while withholding unusable output (case %#)", async (code, fields) => {
    const send = wire(body(fields));
    const err = await provider().createCharacter(input()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Identity26Error);
    expect(err).toMatchObject({ code, receipt });
    expect(JSON.stringify(err)).not.toContain("PRIVATE_");
    expect(send).toHaveBeenCalledOnce();
  });
  it("records a verified overrun and withholds the sheet", async () => {
    wire(body({ usage: { ...usage, output_tokens: 20_000, total_tokens: 20_103 } }));
    await expect(provider().createCharacter(input())).rejects.toMatchObject({
      code: "RECEIPT", receipt: { costMicroUsd: 600815 } });
  });
  it("rejects an incorrectly sized raster even with verified usage", async () => {
    wire(body({ data: [{ b64_json: source.toString("base64") }] }));
    await expect(provider().createCharacter(input())).rejects.toMatchObject({ code: "SHEET", receipt });
  });
  it.each([
    ["MODEL", { model: "gpt-image-2" }, "req_ok"],
    ["RECEIPT", { usage: null }, "req_ok"],
    ["RECEIPT", { usage: { ...usage, total_tokens: 1 } }, "req_ok"],
    ["RECEIPT", {}, "req_Bearer_secret"],
  ] as const)("never invents a receipt on %s (case %#)", async (code, fields, id) => {
    const send = wire(body(fields), 200, id);
    await expect(provider().createCharacter(input())).rejects.toMatchObject({ code, receipt: undefined });
    expect(send).toHaveBeenCalledOnce();
  });
  it("rejects ambiguous receipts, including escaped duplicate keys, only with the new reader option", async () => {
    const text = JSON.stringify(body({ data: [] })).replace('"output_tokens":11', '"output_tokens":7,"\\u006futput_tokens":11');
    const send = wire(text);
    await expect(provider().createCharacter(input())).rejects.toMatchObject({ code: "RESPONSE", receipt: undefined });
    expect(send).toHaveBeenCalledOnce();
    const legacy = await readImageResponse(new Response(text), { started: performance.now(), signal: AbortSignal.timeout(5000),
      timeoutMs: 5000, maxBytes: 8192 });
    expect(legacy).toMatchObject({ ok: true, value: { usage } });
  });
  it.each([206, 400, 429, 500])("does not retry or expose error bodies on status %i", async status => {
    const send = wire("PRIVATE_EXCEPTION", status);
    await expect(provider().createCharacter(input())).rejects.toMatchObject({ message: "IMAGE26_HTTP" });
    expect(send).toHaveBeenCalledOnce();
  });
  it("accounts for a confirmed HTTP error overrun and never infers a missing completion", async () => {
    const send = wire(body({ status: "completed", data: [], usage: { ...usage, output_tokens: 20_000, total_tokens: 20_103 } }), 500);
    await expect(provider().createCharacter(input())).rejects.toMatchObject({ code: "HTTP", receipt: { costMicroUsd: 600815 } });
    expect(send).toHaveBeenCalledOnce();
  });
  it.each([{ status: 206, model: IMAGE26 }, { status: 500, model: "gpt-image-2" }, { status: 400, model: undefined }])(
    "does not settle partial or unconfirmed error responses (case %#)", async ({ status, model }) => {
      wire(body({ model }), status);
      await expect(provider().createCharacter(input())).rejects.toMatchObject({ code: "HTTP", receipt: undefined });
    });
  it("bounds a stalled or disconnected fetch and never buys a second sheet", async () => {
    const send = vi.fn().mockRejectedValueOnce(Error("PRIVATE_TRANSPORT")).mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal("fetch", send);
    await expect(provider().createCharacter(input())).rejects.toMatchObject({ message: "IMAGE26_TRANSPORT" });
    await expect(provider(25).createCharacter(input())).rejects.toMatchObject({ message: "IMAGE26_DEADLINE" });
    expect(send).toHaveBeenCalledTimes(2);
  });
});

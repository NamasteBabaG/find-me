import { createHash } from "node:crypto";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { createBoundedSunburstEditAdapter, type CertifiedEditTransport } from "../bounded-local-patch-edit";
import { LOCAL_PATCH_PHOTO_REFERENCE_MODE } from "../openai-local-patch";

const digest = (png: Buffer) => createHash("sha256").update(png).digest("hex");
const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 4, background: "#123456" } }).png().toBuffer();
const answer = { png: null, rejected: null, quarantined: null, evidence: null, unknownReason: "synthetic" };

async function request(id: string) {
  return { worldId: "game_synthetic:board-wizard", requestKey: `${id}:behind:render:1`,
    operationFingerprint: id.repeat(64), prompt: "Synthetic crown 👑", stylePng: await png(8, 12),
    identityPng: await png(5, 6), subjectPhotoPng: await png(6, 5), maskPng: await png(8, 12),
    referenceMode: LOCAL_PATCH_PHOTO_REFERENCE_MODE, subjectQuality: "high" as const };
}

it("requires a certified bound for the prompt, each exact reference, mask and output", async () => {
  const input = await request("a");
  const send = vi.fn<CertifiedEditTransport["send"]>(async ({ submission, edit }) => {
    expect(digest(edit.stylePng)).toBe(originalStyle);
    return { submission, ...answer };
  });
  const originalStyle = digest(input.stylePng);
  const certify = vi.fn((spec: Parameters<CertifiedEditTransport["certify"]>[0]) => ({
    wireFingerprint: spec.wireFingerprint, textInputTokens: 7, imageInputTokens: [10, 20, 30], maskTokens: 13, outputTokens: 100,
  }));
  const prepare = createBoundedSunburstEditAdapter({ certify, send });
  const prepared = (await prepare(input))!;
  expect(send).not.toHaveBeenCalled();
  expect(certify).toHaveBeenCalledWith(expect.objectContaining({
    prompt: input.prompt, output: expect.objectContaining({ model: "gpt-image-2.6-sunburst", size: "768x1152", quality: "high" }),
    images: [input.stylePng, input.identityPng, input.subjectPhotoPng].map(value => expect.objectContaining({ sha256: digest(value) })),
    mask: expect.objectContaining({ sha256: digest(input.maskPng), width: 8, height: 12 }),
  }));
  expect(prepared).toMatchObject({ usageCeiling: { textInputTokens: 7, imageInputTokens: 73, imageOutputTokens: 100 },
    rateCard: { textInput: 5, imageInput: 8, imageOutput: 30 } });
  input.stylePng.fill(0);
  expect(await prepared.dispatch(2500)).toMatchObject({ submission: prepared.submission });
  await expect(prepared.dispatch(2500)).rejects.toThrow(/already dispatched/);
  expect(send).toHaveBeenCalledTimes(1);
  for (const missing of [null, { wireFingerprint: "0".repeat(64), imageInputTokens: [10, 20, 30] },
    { imageInputTokens: [10, 20], maskTokens: NaN }]) {
    const invalid = createBoundedSunburstEditAdapter({ certify: spec => missing && { ...certify(spec), ...missing }, send });
    expect(await invalid(await request("a"))).toBeNull();
  }
  expect(send).toHaveBeenCalledTimes(1);
});

it("carries the returned submission through two successful replies delivered to the opposite calls", async () => {
  const a = await request("a"), b = await request("b");
  const success = await png(8, 12);
  const send = vi.fn();
  const prepare = createBoundedSunburstEditAdapter({
    certify: spec => ({ wireFingerprint: spec.wireFingerprint, textInputTokens: 7, imageInputTokens: [10, 20, 30],
      maskTokens: 13, outputTokens: 100 }), send,
  });
  const [first, second] = (await Promise.all([prepare(a), prepare(b)])).map(result => result!);
  send.mockResolvedValueOnce({ ...answer, submission: second!.submission, png: success })
    .mockResolvedValueOnce({ ...answer, submission: first!.submission, png: success });
  expect((await first!.dispatch(1000)).submission).toEqual(second!.submission);
  expect((await second!.dispatch(1000)).submission).toEqual(first!.submission);
});

it("reconciles the exact list-price usage and flags a broken token limit", async () => {
  const input = await request("a");
  const send: CertifiedEditTransport["send"] = async ({ submission }) => ({
    ...answer, submission, evidence: { providerNamespace: "synthetic", providerRequestId: "synthetic-call",
      usageId: "synthetic-usage", model: "gpt-image-2.6-sunburst", costBasis: "conservative-upper-estimate", amountMicroUsd: 1,
      rawUsage: { input_tokens: 16, input_tokens_details: { text_tokens: 8, image_tokens: 8 }, output_tokens: 100 } },
  });
  const prepared = await createBoundedSunburstEditAdapter({ send, certify: spec => ({ wireFingerprint: spec.wireFingerprint,
    textInputTokens: 7, imageInputTokens: [10, 20, 30], maskTokens: 13, outputTokens: 100 }) })(input);
  expect(await prepared!.dispatch(null)).toMatchObject({ evidence: { amountMicroUsd: 3104 }, chargeBoundViolation: true });
});

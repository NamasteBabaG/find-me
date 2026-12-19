import { afterEach, expect, it, vi } from "vitest";
import { retainedPayloadDigest } from "../../../domain/generation/retained-purchase";
import { PrismaRetainedPurchaseStore, retainedPurchaseKeysFor } from "../prisma-retained-purchase-store";

const id = "resp_synthetic_test";
const world = "synthetic:board-wizard";
const request = "self-repair:board:paris:" + "a".repeat(64);
const prefix = { type: "reasoning", content: [], summary: [] };
const capture = Buffer.from(JSON.stringify({
  id, model: "gpt-6.1-sol", status: "completed", service_tier: "flex", error: null,
  usage: { input_tokens: 2000, output_tokens: 500, total_tokens: 2500 },
  output: [prefix, prefix, { type: "message", status: "completed", role: "assistant",
    content: [{ type: "output_text", text: '{"example":"fail"}', annotations: [] }] }],
}));

function setup() {
  vi.stubEnv("APP_ENV", "qa");
  vi.stubEnv("PAYMENT_PROVIDER", "mock");
  vi.stubEnv("QA_IMAGE26_TRIAL", "a".repeat(20));
  vi.stubEnv("QA_IMAGE26_REVIEW_DIGESTS", retainedPayloadDigest(capture));
  const rows = new Map<string, { data: Uint8Array; contentType: string }>();
  const fileBlob = {
    findUnique: vi.fn(async ({ where }) => rows.get(where.key) ?? null),
    create: vi.fn(async ({ data }) => { rows.set(data.key, data); }),
  };
  return { rows, fileBlob, store: new PrismaRetainedPurchaseStore({ fileBlob } as never) };
}
afterEach(() => vi.unstubAllEnvs());

it("binds a captured GET to the submitted response without creating a new purchase or a second copy", async () => {
  const { store, rows, fileBlob } = setup();
  await store.attachSubmittedGet(world, request, id, capture);
  await store.attachSubmittedGet(world, request, id, capture);
  expect(fileBlob.create).toHaveBeenCalledTimes(1);
  expect(await store.original(world, request)).toBeNull();
  expect(await store.cachedSubmittedGet(world, request, id)).toMatchObject({
    status: "completed", reading: { responseId: id, raw: '{"example":"fail"}' },
  });
  expect(await store.cachedSubmittedGet("other:board-wizard", request, id)).toBeNull();
  await expect(store.cachedSubmittedGet(world, request, "resp_other")).rejects.toThrow();
  const keys = retainedPurchaseKeysFor(world, [request]);
  expect(keys).toContain([...rows.keys()][0]);
  expect([...rows.keys()][0]).not.toBe(keys[0]);
  rows.get([...rows.keys()][0]!)!.data[0] = 0;
  await expect(store.cachedSubmittedGet(world, request, id)).rejects.toThrow();
});

it.each([["APP_ENV", "production"], ["PAYMENT_PROVIDER", "payplus"], ["QA_IMAGE26_TRIAL", ""],
  ["QA_IMAGE26_REVIEW_DIGESTS", ""]])("disables captured GETs without the QA restriction %s", async (key, value) => {
  const { store, fileBlob } = setup();
  vi.stubEnv(key, value);
  expect(await store.cachedSubmittedGet(world, request, id)).toBeNull();
  await expect(store.attachSubmittedGet(world, request, id, capture)).rejects.toThrow();
  expect(fileBlob.findUnique).not.toHaveBeenCalled();
  expect(fileBlob.create).not.toHaveBeenCalled();
});

it("refuses unpinned replies and never stores a correction as a purchase", async () => {
  const { store, fileBlob } = setup();
  await expect(store.attachSubmittedGet(world, request, id, Buffer.from("{}"))).rejects.toThrow();
  await expect(store.put(world, request, { recoveredFromPayloadSha256: "a".repeat(64) } as never)).rejects.toThrow();
  expect(fileBlob.create).not.toHaveBeenCalled();
});
